import assert from "node:assert/strict";
import test from "node:test";
import { createAquariumState, advanceOffline, serializePersistentState } from "../src/sim/state.js";
import { steerActivityVelocity, choreographyFor } from "../src/sim/fish-choreography.js";
import { swimStroke, passingBias } from "../src/sim/swim.js";
import { tick } from "../src/sim/tick.js";
import { stocked } from "../tools/stocked-aquarium.mjs";
import { plantTargetPosition } from "../src/sim/fish-activities.js";
import { swimmingFloor, turnPose } from "../src/sim/fish-motion.js";
import { poseSprite } from "../src/render/fish-pose.js";
import { fishSpriteWidth, spriteForFish } from "../src/sim/fish-growth.js";

const tank = () => stocked(createAquariumState({ seed: 83, wallClockHours: 12 }), 395);
const tau = Math.PI * 2;

test("a fish that grew at the glass swims back inside its new bounds on either side", () => {
  for (const side of [1, -1]) {
    let state = tank();
    const fish = state.individuals[0];
    const inset = fishSpriteWidth(fish) / 2;
    const gap = (x) => side > 0 ? x : state.cols - x;
    fish.x = side > 0 ? 1 : state.cols - 1;
    fish.vx = -side * 0.8;
    assert.ok(inset > 1);
    for (let i = 0; i < 100 && gap(state.individuals[0].x) < inset; i++) {
      const before = gap(state.individuals[0].x);
      state = tick(state, 0.1);
      const travel = gap(state.individuals[0].x) - before;
      assert.ok(travel > 0 && travel <= 0.400001);
    }
    assert.ok(gap(state.individuals[0].x) >= inset);
  }
});

test("open water alternates powered sweeps and glides inside the steering limits", () => {
  let fish = { ...tank().individuals[0], x: 20, y: 9, vx: 0.2, vy: 0 };
  const choreography = choreographyFor(null, "cruise");
  const target = { x: 44, y: 9, speed: 0.55, choreography };
  let pushes = 0;
  let glides = 0;
  let lastSpeed = fish.vx;
  for (let frame = 0; frame < 300; frame += 1) {
    const { vx, vy, swim } = steerActivityVelocity(fish, target, { activity: "cruise", realDelta: 0.1 });
    const speed = Math.hypot(vx, vy);
    assert.ok(speed > 0 && speed <= choreography.maximumSpeed + 1e-9);
    if (speed > lastSpeed + 0.03 && swim.effort > 0.42) pushes++;
    if (speed < lastSpeed && swim.effort < 0.18) glides++;
    fish = { ...fish, vx, vy, swim };
    lastSpeed = speed;
  }
  assert.ok(pushes > 15 && glides > 25, `${pushes} thrusts, ${glides} coasting frames`);
});

test("identical approach speeds can produce different stroke lengths and cadence", () => {
  const fish = { ...tank().individuals[0], swim: { phase: 6.27, cycles: 0, effort: 0.25, bend: 0 } };
  const take = (boldness, activity) => swimStroke(fish, { boldness, activity }, {
    travel: true, speed: 0.12, demand: 0.6, headingChange: 0, lift: 0, delta: 0.1, motionScale: 1,
  }).swim;
  const shy = take(0.24, 0.3);
  const bold = take(0.8, 0.86);
  assert.ok(bold.cycles > shy.cycles && bold.phase > shy.phase);
  assert.deepEqual(take(0.24, 0.3), shy);
});

test("a projected meeting splits a pair, with room to pass in another plane", () => {
  const a = { seed: 2, x: 20, y: 9, vx: 1, depth: 0.25, radius: 3 };
  const b = { seed: 3, x: 27, y: 9, vx: -1, depth: 0.25, radius: 3 };
  const traits = { boldness: 0.25, sociability: 0.4 };
  const bias = passingBias(a, 0, [a, b], traits);
  assert.ok(bias < 0);
  assert.equal(passingBias(b, 1, [a, b], traits), -bias);
  assert.ok(Math.abs(passingBias(a, 0, [a, b], { ...traits, boldness: 0.85 })) < -bias);
  assert.equal(passingBias(a, 0, [a, { ...b, depth: 0.9 }], traits), 0);
});

test("the plant feature is reachable and the caudal wave leaves the nose registered", () => {
  const state = tank();
  for (const [index, fish] of state.individuals.entries()) {
    for (const plant of state.plants) {
      const point = plantTargetPosition(fish, plant, state);
      assert.ok(point.y <= swimmingFloor(fish, state, point.x, index));
    }
    const sprite = spriteForFish(fish);
    const flex = poseSprite(sprite, { phase: 1.2, bend: -0.8, trail: 0.5 });
    const flat = poseSprite(sprite, { deformationStrength: 0 });
    const nose = flex.findIndex((p) => p.tail === 0);
    assert.deepEqual(flex[nose], flat[nose]);
    assert.ok(flex.some((p, i) => p.tail === 1 && Math.abs(p.y - flat[i].y) > 0.02));
  }
});

test("motor memory stays bounded and continuous across real intent changes, then expires offline", () => {
  let state = tank();
  let changes = 0;
  let delayed = 0;
  for (let frame = 0; frame < 800; frame++) {
    const previous = state;
    state = tick(previous, 0.1);
    for (const [index, fish] of state.individuals.entries()) {
      const before = previous.individuals[index];
      const { swim } = fish;
      assert.equal(Object.keys(swim).length, 6);
      assert.ok(swim.nearGlass >= 0 && swim.nearGlass <= 1);
      assert.ok(Object.values(swim).every(Number.isFinite));
      assert.ok(swim.effort >= 0 && swim.effort <= 1 && Math.abs(swim.bend) <= 1);
      assert.ok(swim.cycles >= 0 && swim.cycles < 2 && Math.abs(swim.tailHeading) <= 1);
      assert.ok(swim.phase >= 0 && swim.phase < tau);
      if (!before.swim) continue;
      if (before.activity.current !== fish.activity.current) changes++;
      const step = (swim.phase - before.swim.phase + tau) % tau;
      assert.ok(step > 0 && step < (swim.nearGlass > (before.swim.nearGlass ?? 0) ? 1.91 : 1.5));
      const pose = turnPose(fish);
      if (Math.abs(swim.tailHeading - pose.facing * pose.widthScale) > 0.15) delayed++;
    }
  }
  assert.ok(changes > 10 && delayed > 10);
  assert.ok(serializePersistentState(state).individuals.every((fish) => !("swim" in fish)));
  assert.ok(advanceOffline(state, 3600).individuals.every((fish) => !("swim" in fish)));
});

test("adults following a shoal can gather without merging into one prolonged silhouette", () => {
  let state = stocked(createAquariumState({ seed: 147, wallClockHours: 12 }), 395);
  // Start at the same point as the second, unforced 80-second recording.
  for (let frame = 0; frame < 1200; frame++) state = tick(state, 0.1);
  let following = 0;
  let stacked = 0;
  for (let frame = 0; frame < 800; frame++) {
    state = tick(state, 0.1);
    for (const fish of state.individuals) {
      if (fish.activity.current !== "school-follow") continue;
      following++;
      // A close centre-to-centre encounter is fine. Guard sustained crowding
      // without imposing a specific formation, order, path or target member.
      if (state.individuals.some((other) => other !== fish
        && ((fish.x - other.x) / 3) ** 2 + ((fish.y - other.y) / 1.325) ** 2 < 1)) stacked++;
    }
  }
  assert.ok(following > 1600, "the school should still draw a group of followers");
  assert.ok(stacked < following * 0.18, `${stacked} crowded samples out of ${following}`);
});
