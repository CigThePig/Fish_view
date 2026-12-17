import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas } from "@napi-rs/canvas";
import { CanvasSceneRenderer } from "../src/render/canvas-renderer.js";
import { createMotionRenderer, render } from "../src/render/render.js";
import { glyphsForObject } from "../src/render/scene.js";
import { motionSample } from "../src/render/motion.js";
import { turnPose } from "../src/sim/fish-motion.js";
import { createAquariumState } from "../src/sim/state.js";
import { tick } from "../src/sim/tick.js";
import { stocked } from "../tools/stocked-aquarium.mjs";

const tank = () => stocked(createAquariumState({ seed: 83, wallClockHours: 12 }), 395);

test("a wrapping tail keeps travelling forward as a pivot is reconsidered", () => {
  const start = tick(tank(), 0.1);
  const fish = start.individuals[0];
  fish.swim.phase = 2 * Math.PI - 0.1;
  Object.assign(fish.visual, { facing: 1, targetFacing: -1, turnProgress: 0.32 });
  const next = structuredClone(start);
  const after = next.individuals[0];
  after.swim.phase = 0.3;
  Object.assign(after.visual, { facing: -1, targetFacing: 1, turnProgress: 0.8 });
  const middle = motionSample(start, next, 0.5).individuals[0];
  assert.ok(Math.abs(middle.swim.phase - 0.1) < 1e-9);
  assert.equal(turnPose(middle).facing, 1);
  assert.ok(turnPose(fish).widthScale < turnPose(middle).widthScale);
  assert.ok(turnPose(middle).widthScale < turnPose(after).widthScale);
  assert.equal(motionSample(start, next, 0), start);
  assert.equal(motionSample(start, next, 1), next);
  after.seed += 1;
  assert.equal(motionSample(start, next, 0.5).individuals[0], fish);
});

test("a steep climbing turn carries the dorsal fin through the centre", () => {
  const state = stocked(createAquariumState({ seed: 239, wallClockHours: 12 }), 395);
  const fish = state.individuals[3];
  Object.assign(fish, { x: 21, y: 6 });
  function dorsalX(turnProgress) {
    fish.visual = { pitch: -32, facing: -1, targetFacing: 1, turnProgress };
    const scene = render(state);
    const body = scene.objects.find((o) => o.id.startsWith("individual:3:"));
    const fin = glyphsForObject(scene, body).reduce((a, b) => a.y < b.y ? a : b);
    return fin.x + 6 * fin.scaleX;
  }
  // A flip of the full projected lean used to move the tip several
  // character strokes sideways, even as the time interval approached zero.
  assert.ok(Math.abs(dorsalX(0.48) - dorsalX(0.52)) < 6);
});

test("intermediate poses repaint exactly and leave the next motor tick unchanged", () => {
  const canvas = createCanvas(800, 480);
  const clean = createCanvas(800, 480);
  const incremental = new CanvasSceneRenderer(canvas);
  const reference = new CanvasSceneRenderer(clean);
  const present = createMotionRenderer();
  let state = tank();
  let control = tank();
  let partialFrames = 0;
  for (let step = 0; step < 12; step++) {
    const previous = state;
    state = tick(previous, 0.1);
    control = tick(control, 0.1);
    const samples = step % 2 ? [0.5, 1] : [1 / 3, 2 / 3, 1];
    for (const t of samples) {
      const scene = present(previous, state, t);
      const damage = incremental.draw(scene);
      if (t < 1 && !damage.full && damage.damagedPixels > 0) partialFrames++;
      reference.reset();
      reference.draw(t === 1 ? render(control) : scene);
      assert.ok(canvas.data().equals(clean.data()), `pixels differ at tick ${step} fraction ${t}`);
    }
    assert.deepEqual(state, control);
  }
  assert.ok(partialFrames >= 16);
});
