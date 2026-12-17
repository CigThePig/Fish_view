import { DeveloperGesture, aquariumPoint } from "./platform/aquarium-input.js";
import { CanvasSceneRenderer } from "./render/canvas-renderer.js";
import { createMotionRenderer } from "./render/render.js";
import { clearPersistedState, loadPersistedState, savePersistedState } from "./platform/storage.js";
import { VisibilityClock } from "./platform/visibility-clock.js";
import { advanceAquariumHistory, historyDiagnostics } from "./sim/aquarium-history.js";
import { DEFAULT_SEED } from "./sim/config.js";
import { MAX_HOLD_SECONDS } from "./sim/interaction-events.js";
import { topAffinities } from "./sim/fish-personality.js";
import { hashSeed } from "./sim/prng.js";
import {
  advanceOffline,
  applyContact,
  applyRelease,
  applyTouch,
  createAquariumState,
  withSettings,
} from "./sim/state.js";
import { tick } from "./sim/tick.js";

const TICK_INTERVAL = 1 / 10;
const query = new URLSearchParams(globalThis.location.search);
// Browser presentations per motor tick. A slower panel can display just
// the endpoints without changing the path, biology or input cadence.
const poses = ({ 10: 1, 20: 2, 30: 3 })[Number(query.get("fps"))] ?? 2;
const present = createMotionRenderer();
const requestedSeed = query.get("seed");
const seed = requestedSeed ? hashSeed(requestedSeed) : DEFAULT_SEED;
// Read when an aquarium is created rather than once at load: this page is a
// nightlight that stays open for hours, and a reset in the evening must not
// start the new aquarium at whatever hour the page happened to be opened.
function wallClockHours(date = new Date()) {
  return date.getHours() + date.getMinutes() / 60;
}
const now = new Date();
const visibilityClock = new VisibilityClock();
if (document.visibilityState === "hidden") visibilityClock.pause(now.getTime());

// A shareable, disposable daylight tank. Previewing a full cast must never
// load, overwrite or clear the viewer's own growing aquarium.
const preview = query.get("preview") === "mature";
function previewState() {
  const fresh = createAquariumState({ seed: requestedSeed ? seed : 83, wallClockHours: 12 });
  // Let the arrivals disperse from the edges, matching capture:motion.
  let aquarium = advanceAquariumHistory(fresh, 395);
  for (let frame = 0; frame < 350; frame += 1) aquarium = tick(aquarium, TICK_INTERVAL);
  return aquarium;
}
let state = preview ? previewState()
  : loadPersistedState(createAquariumState({ seed, wallClockHours: wallClockHours(now) }));
const canvas = document.querySelector("#aquarium-canvas");
const renderer = new CanvasSceneRenderer(canvas);
const debugPanel = document.querySelector("#debug-panel");
const gesture = new DeveloperGesture();

let lastPose = poses;
let previousState = state;
let lastFrameTime = performance.now();
let accumulator = 0;
let sampleStartedAt = lastFrameTime;
let sampledFrames = 0;
let sampledDamage = 0;
let sampledTotal = 0;
let sampledRectangles = 0;
let sampledPlantChanges = 0;
let sampledPlantFrames = 0;
let previousPlantSignatures = new Map();
let latestPlantMetrics = null;

function updatePersonalityDiagnostics(state) {
  const lines = state.individuals.map((fish, index) => {
    const affinities = topAffinities(fish.seed)
      .map(({ key, value }) => `${key} ${value.toFixed(2)}`)
      .join(", ");
    const target = fish.activity?.targetType
      ? `${fish.activity.targetType}:${fish.activity.targetId ?? "point"}`
      : "none";
    const companion = fish.history?.socialMemory?.[0];
    const familiar = companion
      ? `${companion.seed.toString(16)} ${companion.familiarity.toFixed(2)}`
      : "none";
    return [
      `${index + 1} / ${fish.seed.toString(16)}`,
      `${fish.behavior.current} > ${fish.activity?.current ?? "default"}`,
      `target ${target}`,
      `likes ${affinities}`,
      `familiar ${familiar}`,
    ].join(" · ");
  });
  document.querySelector("#personality-output").textContent = lines.join("\n");
}

// Developer tooling only, hidden behind the tuning panel. The aquarium itself
// never shows an age, a countdown, a plant tally, or any other historical
// statistic: the child is meant to discover a history by noticing the world.
function updateHistoryDiagnostics(state) {
  const diagnostics = historyDiagnostics(state);
  const lines = [
    `age ${diagnostics.ageDays.toFixed(2)} days · `
      + `fish ${diagnostics.individualCount}/${diagnostics.individualCap} · `
      + `plants ${diagnostics.plantCount}/${diagnostics.plantCap}`,
    `content v${diagnostics.content.version} · `
      + `propagation epoch ${diagnostics.content.propagationEpoch} · `
      + `milestone mask 0b${diagnostics.content.milestones.toString(2).padStart(4, "0")}`,
    `next milestone ${diagnostics.nextMilestone ?? "none"} · `
      + `arrived ${diagnostics.arrivedSeeds.map((seed) => seed.toString(16)).join(", ") || "none"}`,
    ...diagnostics.milestones.map((milestone) => [
      milestone.id.padEnd(18),
      `day ${milestone.day.toFixed(1)}`,
      milestone.resolved ? "resolved" : "pending",
      milestone.speciesId ?? (milestone.fishSeed === null ? "" : milestone.fishSeed.toString(16)),
    ].join(" · ")),
    `plants grown since creation: ${diagnostics.grownPlantCount}`,
  ];
  document.querySelector("#history-output").textContent = lines.join("\n");
}

// Growth is deliberately illegible inside a session, which makes it exactly the
// thing a developer cannot check by looking at the tank. Ages, stages, paces and
// the stage each fish will stop at are therefore readable here and nowhere else.
function updateGrowthDiagnostics(state) {
  const lines = historyDiagnostics(state).growth.map((fish, index) => [
    `${index + 1} / ${fish.seed.toString(16)}`,
    `${fish.speciesId} ${fish.label}`,
    `stage ${fish.stageIndex}/${fish.stageCount - 1}`,
    fish.grown ? `stops here (${fish.terminalStage})` : `grows to ${fish.terminalStage}`,
    `age ${fish.ageDays.toFixed(1)}d`,
    fish.nextStageDay === null ? "finished" : `next at ${fish.nextStageDay.toFixed(1)}d`,
  ].join(" · "));
  document.querySelector("#growth-output").textContent = lines.join("\n");
}

function drawVisible(pose = poses) {
  lastPose = pose;
  const scene = present(previousState, state, pose / poses);
  const result = renderer.draw(scene);
  latestPlantMetrics = scene.metadata.plants;
  const previous = previousPlantSignatures;
  const next = new Map(scene.objects
    .filter((object) => object.id.startsWith("plant:"))
    .map((object) => [object.id, object.signature]));
  let changed = 0;
  for (const [id, signature] of next) {
    if (previous.get(id) !== signature) changed += 1;
  }
  for (const id of previous.keys()) {
    if (!next.has(id)) changed += 1;
  }
  previousPlantSignatures = next;
  sampledPlantChanges += changed;
  sampledPlantFrames += 1;
  sampledDamage += result.damagedPixels;
  sampledTotal += result.totalPixels;
  sampledRectangles += result.damageRectangles;
  sampledFrames += 1;
}

function updateMetrics(timestamp) {
  if (timestamp - sampleStartedAt < 1000) return;
  const seconds = (timestamp - sampleStartedAt) / 1000;
  document.querySelector("#fps-output").textContent = `${(sampledFrames / seconds).toFixed(1)} fps`;
  const damagePercent = sampledTotal ? (sampledDamage / sampledTotal) * 100 : 0;
  document.querySelector("#damage-output").textContent = `${damagePercent.toFixed(1)}%`;
  document.querySelector("#rect-output").textContent = sampledFrames
    ? (sampledRectangles / sampledFrames).toFixed(1)
    : "0";
  const metrics = latestPlantMetrics;
  document.querySelector("#age-output").textContent = `${state.totalDays.toFixed(1)} days`;
  document.querySelector("#plant-output").textContent = metrics ? String(metrics.instances) : "—";
  document.querySelector("#plant-joints-output").textContent = metrics ? String(metrics.activeJoints) : "—";
  document.querySelector("#plant-glyphs-output").textContent = metrics ? String(metrics.glyphs) : "—";
  document.querySelector("#plant-changed-output").textContent = sampledPlantFrames
    ? (sampledPlantChanges / sampledPlantFrames).toFixed(1)
    : "0";
  updatePersonalityDiagnostics(state);
  updateHistoryDiagnostics(state);
  updateGrowthDiagnostics(state);
  sampledFrames = 0;
  sampledDamage = 0;
  sampledTotal = 0;
  sampledRectangles = 0;
  sampledPlantChanges = 0;
  sampledPlantFrames = 0;
  sampleStartedAt = timestamp;
}

function frame(timestamp) {
  if (document.visibilityState === "hidden") {
    lastFrameTime = timestamp;
    requestAnimationFrame(frame);
    return;
  }
  const elapsed = Math.min((timestamp - lastFrameTime) / 1000, 0.25);
  lastFrameTime = timestamp;
  // Keep the same 100 ms motor steps as the recorder, including on
  // 60/90/120 Hz displays. Carry the fraction forward. The elapsed cap
  // permits at most three steps after a stall, with a single repaint.
  accumulator += Math.max(0, elapsed);
  const steps = Math.floor((accumulator + 1e-9) / TICK_INTERVAL);
  for (let step = 0; step < steps; step += 1) {
    accumulator -= TICK_INTERVAL;
    // A finger on the glass is told to the aquarium once per tick, before the
    // tick, so the contact the fish read is the one that is there now - where
    // it is and how long it has been down. What that amounts to (a presence, a
    // drag, a swipe) is the simulation's judgement. The clock lives here
    // because a simulation may not have one.
    if (contact) {
      const heldSeconds = Math.max(0, (timestamp - contact.time) / 1000 - accumulator);
      // Past the longest hold the simulation will describe, stop confirming it.
      // A pointer event can go missing - a lost `pointerup`, a contact the
      // browser stopped telling us about - and a contact nothing ever clears
      // would pin a fish to the glass for as long as the page was open. This
      // needs no event to arrive, which is the point of it.
      if (heldSeconds > MAX_HOLD_SECONDS) endContact();
      else state = applyContact(state, contact.x, contact.y, heldSeconds);
    }
    previousState = state;
    state = tick(state, TICK_INTERVAL);
  }
  const pose = Math.min(poses, 1 + Math.floor((accumulator + 1e-9) * poses / TICK_INTERVAL));
  if (steps > 0 || pose > lastPose) drawVisible(pose);
  updateMetrics(timestamp);
  requestAnimationFrame(frame);
}

function syncControls() {
  document.querySelectorAll("[data-setting]").forEach((input) => {
    const value = String(state.settings[input.dataset.setting]);
    input.value = value;
    document.querySelector(`[data-output="${input.dataset.setting}"]`).textContent = value;
  });
  document.querySelector("#time-scale").value = String(state.settings.timeScale);
  document.querySelector("#clock-control").value = String(state.timeOfDayHours);
  document.querySelector("#clock-output").textContent = formatClock(state.timeOfDayHours);
}

syncControls();
let pointerStart = null;
// The finger currently on the aquarium, in world cells, and when it landed.
// There is at most one because the aquarium answers the primary pointer only.
//
// Ending it is the platform's job and it is deliberately over-covered, because
// the simulation's own staleness guard cannot help while this file is still
// confirming a finger every frame: a `pointerup` the page never receives leaves
// `contact` set, and a hold that is refreshed forever is never stale. So the
// contact is ended by the release, by a cancelled contact, by the pointer
// capture being lost, by a release that landed anywhere else on the page, by
// the drawer opening, by the tab going away - and, whatever any of those did,
// by the frame loop once the contact passes the longest hold the simulation
// will describe. That last one needs no event to arrive at all.
let contact = null;
/**
 * The finger has gone, and this is the last the aquarium hears of it.
 *
 * The final position is told to the simulation *before* the release, because
 * the frame loop only confirms a contact once a tick and a gesture can be over
 * before the next one arrives. A swipe delivered inside a hundred milliseconds
 * - which is what a flick across a seven-inch panel is - would otherwise reach
 * the aquarium as a press and a release with nothing in between, and be
 * received as an ordinary tap: no direction, no wake, no swipe.
 *
 * `point` is where the pointer event that ended the contact says the finger
 * was. The ways a contact can end without one - the drawer opening, the tab
 * going away, the frame loop's ceiling - fall back to the last place a
 * `pointermove` reported.
 */
function endContact(point = null) {
  if (!contact) return;
  const finished = point ? { ...contact, x: point.x, y: point.y } : contact;
  contact = null;
  const heldSeconds = (performance.now() - finished.time) / 1000;
  // Past the ceiling the frame loop has already stopped confirming this
  // contact, and telling the simulation about it again would hand it a clock it
  // has deliberately stopped reading.
  if (heldSeconds <= MAX_HOLD_SECONDS) {
    state = applyContact(state, finished.x, finished.y, heldSeconds);
  }
  state = applyRelease(state);
  drawVisible();
}
canvas.addEventListener("pointerdown", (event) => {
  if (!event.isPrimary || event.button !== 0 || !debugPanel.hidden) return;
  event.preventDefault();
  const point = aquariumPoint(event, canvas.getBoundingClientRect());
  pointerStart = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now() };
  if (event.isTrusted) canvas.setPointerCapture?.(event.pointerId);
  if (!point.hotspot) {
    gesture.reset();
    // There is one contact, so a press that finds one still live is a finger
    // whose release never arrived - or a mouse pressed while a finger rests on
    // a hybrid panel, where both are primary. `applyTouch` lets go of it either
    // way; ending it here first lets it go the way every other contact goes,
    // confirmed where it was last seen, rather than wherever the last tick left
    // it.
    endContact();
    state = applyTouch(state, point.x, point.y);
    contact = { id: event.pointerId, x: point.x, y: point.y, time: pointerStart.time };
    drawVisible();
  }
});
canvas.addEventListener("pointermove", (event) => {
  if (!contact || event.pointerId !== contact.id) return;
  // Where the finger is now. Whether that makes it a presence, a drag or a
  // swipe is the simulation's judgement, not this file's.
  const point = aquariumPoint(event, canvas.getBoundingClientRect());
  contact = { ...contact, x: point.x, y: point.y };
});
canvas.addEventListener("pointerup", (event) => {
  const start = pointerStart;
  pointerStart = null;
  const point = aquariumPoint(event, canvas.getBoundingClientRect());
  // The release carries a position of its own, and it need not be one any
  // `pointermove` reported: a finger can lift from somewhere it was never seen
  // moving through.
  if (contact && event.pointerId === contact.id) endContact(point);
  if (!start || start.id !== event.pointerId) return;
  const now = performance.now();
  if (now - start.time > 600 || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) {
    gesture.reset();
    return;
  }
  const startPoint = aquariumPoint({ clientX: start.x, clientY: start.y }, canvas.getBoundingClientRect());
  if (!startPoint.hotspot) return;
  if (gesture.tap(point.hotspot, now)) setDebugOpen(true);
});
canvas.addEventListener("contextmenu", (event) => event.preventDefault());
canvas.addEventListener("pointercancel", (event) => {
  pointerStart = null;
  // Only the finger that owns the contact may end it. A second finger on the
  // five-point panel reaches nothing, and that has to include the way it
  // leaves: cancelling any pointer used to release the primary hold.
  if (contact && event.pointerId === contact.id) endContact();
  gesture.reset();
});
// The browser tells us the contact is no longer ours - which it does after an
// ordinary release too, and, unlike `pointerup`, in the cases where the release
// itself never reaches the canvas.
canvas.addEventListener("lostpointercapture", (event) => {
  if (contact && event.pointerId === contact.id) endContact();
});
// A finger that went up somewhere other than the aquarium is still a finger
// that went up. Without capture - a synthetic pointer, a browser that declined
// it - the canvas handler never hears about it.
for (const type of ["pointerup", "pointercancel"]) {
  document.addEventListener(type, (event) => {
    if (event.target === canvas || !contact || event.pointerId !== contact.id) return;
    // A release still says where the finger was, even when it happened over the
    // page rather than over the glass. A cancellation says nothing.
    endContact(type === "pointerup" ? aquariumPoint(event, canvas.getBoundingClientRect()) : null);
  });
}
document.addEventListener("pointerdown", (event) => {
  if (event.target !== canvas) gesture.reset();
});
function setDebugOpen(open) {
  gesture.reset();
  // Opening the drawer takes the viewer's attention off the aquarium; leaving a
  // presence pinned to the glass behind it would hold a fish there.
  if (open) endContact();
  debugPanel.hidden = !open;
  canvas.setAttribute("aria-expanded", String(open));
  if (open) { syncControls(); document.querySelector("#debug-close").focus(); }
  else canvas.focus({ preventScroll: true });
}
canvas.addEventListener("keydown", (event) => {
  if (!event.repeat && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    setDebugOpen(true);
  }
});
document.querySelector("#debug-close").addEventListener("click", () => setDebugOpen(false));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") setDebugOpen(false); });

document.querySelectorAll("[data-setting]").forEach((input) => {
  input.addEventListener("input", () => {
    const name = input.dataset.setting;
    const value = Number(input.value);
    state = withSettings(state, { [name]: value });
    document.querySelector(`[data-output="${name}"]`).textContent = input.value;
  });
});

const timeScale = document.querySelector("#time-scale");
timeScale.addEventListener("change", () => {
  const value = Number(timeScale.value);
  state = withSettings(state, { timeScale: value });
});

const clockControl = document.querySelector("#clock-control");
const clockOutput = document.querySelector("#clock-output");
function formatClock(hours) {
  const wholeHours = Math.floor(hours) % 24;
  const minutes = Math.floor((hours - Math.floor(hours)) * 60);
  return `${String(wholeHours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}
clockControl.addEventListener("input", () => {
  const value = Number(clockControl.value);
  state = { ...state, timeOfDayHours: value };
  clockOutput.textContent = formatClock(value);
});

document.querySelector("#fullscreen-toggle").addEventListener("click", async () => {
  if (!document.fullscreenElement) {
    try { await document.documentElement.requestFullscreen?.(); } catch { /* Viewport fitting remains available. */ }
  } else {
    try { await document.exitFullscreen?.(); } catch { /* The user can still close the drawer. */ }
  }
});

function saveAquarium() {
  if (preview) return;
  const savedAtMs = visibilityClock.saveTimestamp(Date.now());
  savePersistedState(state, savedAtMs);
}

setInterval(saveAquarium, 12_000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    // The frame loop stops here, so a contact left on the glass would come back
    // claiming however long the tab was away. Let go of it instead; a gesture
    // does not survive the aquarium not being looked at.
    endContact();
    visibilityClock.pause(Date.now());
    saveAquarium();
  } else {
    const elapsed = visibilityClock.resume(Date.now());
    state = advanceOffline(state, elapsed);
    lastFrameTime = performance.now();
    accumulator = 0;
    drawVisible();
  }
});
globalThis.addEventListener("pagehide", saveAquarium);

document.querySelector("#reset-simulation").addEventListener("click", () => {
  if (!preview) clearPersistedState(state);
  state = preview ? previewState() : createAquariumState({ seed, wallClockHours: wallClockHours() });
  syncControls();
  renderer.reset();
  previousPlantSignatures.clear();
  drawVisible();
});

drawVisible();
requestAnimationFrame(frame);
