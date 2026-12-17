// Native-size observation with the same tick and incremental draw as app.js.
// To compare another checkout, pass --source=../other (no install needed there).
import { focusScene } from "../src/dev/focus-scene.js";
import { createCanvas } from "@napi-rs/canvas";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    source: { type: "string", default: fileURLToPath(new URL("../", import.meta.url)) },
    fps: { type: "string" },
    scene: { type: "string" },
    focus: { type: "boolean" },
    seed: { type: "string", default: "83" },
    day: { type: "string", default: "395" },
    hour: { type: "string", default: "12" },
    warmup: { type: "string", default: "35" },
    seconds: { type: "string", default: "40" },
    mode: { type: "string", default: "natural" },
    output: { type: "string", default: ".audit-output/motion.mp4" },
    trace: { type: "boolean" },
  },
});
function integer(name, min, max) {
  const number = Number(values[name]);
  if (!(Number.isInteger(number) && number >= min && number <= max)) {
    throw new Error(`--${name} must be an integer in ${min}..${max}`);
  }
  return number;
}
const seed = integer("seed", 1, 0xffffffff);
const day = integer("day", 0, 36500);
const wallClockHours = integer("hour", 0, 23);
const warmup = integer("warmup", 0, 3600);
const seconds = integer("seconds", 1, 3600);
const { mode, output } = values;
if (!["solo", "natural", "press"].includes(mode)) throw new Error("Use --mode=natural, solo or press");
if (!output.endsWith(".mp4")) throw new Error("Specify an .mp4 output path");
const load = (path) => import(pathToFileURL(resolve(values.source, "src", path)));
const { createAquariumState, applyTouch, applyContact, applyRelease } = await load("sim/state.js");
const { advanceAquariumHistory } = await load("sim/aquarium-history.js");
const { tick } = await load("sim/tick.js");
const { render, createMotionRenderer } = await load("render/render.js");
const { CanvasSceneRenderer } = await load("render/canvas-renderer.js");
const canvas = createCanvas(800, 480);
const renderer = new CanvasSceneRenderer(canvas);
const fps = values.fps !== undefined ? integer("fps", 10, 30) : createMotionRenderer ? 20 : 10;
const ticks = 10;
if (fps % ticks || (!createMotionRenderer && fps !== ticks)) throw new Error("Unsupported presentation rate");
const draw = createMotionRenderer?.() ?? ((_, state) => render(state));
// Stage just the initial conditions. The regular aquarium owns every tick,
// including decisions to leave the scene. Focus only affects the drawing.
const showcase = values.scene && await load("dev/behavior-showcase.js");
const scene = showcase && showcase.SHOWCASE_SCENARIOS.find((s) => s.id === values.scene);
if (values.scene && (!scene || mode !== "natural")) throw new Error("Choose a showcase scene without --mode");
if (values.focus && !scene) throw new Error("--focus requires --scene");

async function* frames() {
  let state = scene ? showcase.createShowcaseState({ scenario: scene.id, seed })
    : advanceAquariumHistory(createAquariumState({ seed, wallClockHours }), day);
  if (mode === "solo") {
    // Stage an adult; hide shoals only in the drawing, not the simulation.
    const actor = { ...state.individuals[0], ageDays: 395, x: 27, y: 8, vx: 0.45, vy: 0 };
    state = { ...state, individuals: [actor] };
  }
  for (let i = 0; !scene && i < warmup * ticks; i += 1) state = tick(state, 1 / ticks);
  let previous = state;
  for (let i = 0; i < seconds * ticks; i += 1) {
    if (mode === "press") {
      if (i === 20) state = applyTouch(state, 26, 10);
      if (i >= 20 && i < 100) state = applyContact(state, 26 + Math.max(0, i - 60) * 0.36, 10, (i - 20) / ticks);
      if (i === 100) state = applyRelease(state);
    }
    state = tick(state, 1 / ticks);
    for (let frame = 1; frame <= fps / ticks; frame++) {
      const view = draw(previous, state, frame / (fps / ticks));
      renderer.draw(values.focus || mode === "solo" ? focusScene(view, scene) : view);
      yield Buffer.from(canvas.data());
    }
    previous = state;
    if (values.trace) {
      const fish = state.individuals.map(({ seed, activity, x, y, vx, vy, swim, visual }) =>
        ({ seed, activity: activity.current, targetId: activity.targetId, age: activity.ageRealSeconds, x, y, vx, vy, swim, visual }));
      if (!process.stdout.write(JSON.stringify({ seconds: i / ticks, fish }) + "\n")) {
        await once(process.stdout, "drain");
      }
    }
  }
}

await mkdir(dirname(output), { recursive: true });
const encoder = spawn("ffmpeg", [
  "-loglevel", "error", "-n", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "800x480",
  "-r", String(fps), "-i", "-", "-an", "-c:v", "libx264", "-threads", "3",
  "-preset", "veryfast", "-crf", "14", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output,
], { stdio: ["pipe", "ignore", "inherit"] });
const [[code]] = await Promise.all([once(encoder, "close"), pipeline(frames(), encoder.stdin)]);
if (code !== 0) throw new Error(`ffmpeg failed with exit code ${code}`);
console.error(`${output} · ${scene ? scene.id : mode} · seed ${seed} · ${seconds}s at ${fps} fps`);
