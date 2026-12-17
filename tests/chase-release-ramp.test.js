import assert from "node:assert/strict";
import test from "node:test";

import { ACTIVITIES, createActivityState, resolveActivityTarget } from "../src/sim/fish-activities.js";
import { steerActivityVelocity } from "../src/sim/fish-choreography.js";
import { stockedAquarium } from "./support/aquarium.js";

function breakTarget(state, fish) {
  const partner = { ...state.individuals[1], seed: fish.activity.targetId, x: fish.x + 3, y: fish.y };
  return resolveActivityTarget(fish, 0, { ...state, individuals: [fish, partner] },
    { ...fish.activity, ageRealSeconds: fish.activity.ageRealSeconds + 0.1 });
}

function chaseFish(source, ageRealSeconds) {
  return {
    ...source,
    vx: 8,
    vy: 0,
    activity: {
      ...createActivityState(ACTIVITIES.playfulChase),
      ageRealSeconds,
      targetType: "fish",
      targetId: 12345,
    },
  };
}

test("first ending-break frame eases down from intercept speed instead of snapping to the break cap", () => {
  const state = stockedAquarium({ seed: 4242, wallClockHours: 12 });
  // Steering receives the pre-tick fish while the target has already been
  // resolved from the activity after this 0.1s frame. 6.15 -> 6.25 therefore
  // crosses the authored 6.2s break boundary in this call.
  const fish = chaseFish(state.individuals[0], 6.15);
  const steered = steerActivityVelocity(fish, breakTarget(state, fish), {
    realDelta: 0.1,
    motionScale: 1,
    behaviorBlend: 1,
  });
  const speed = Math.hypot(steered.vx, steered.vy);

  assert.ok(speed > 5.4, `first break frame collapsed to ${speed.toFixed(3)} rows/s`);
  assert.ok(speed < 8, `first break frame did not begin decelerating: ${speed.toFixed(3)} rows/s`);
});

test("opening chase hesitation still uses the quiet break profile", () => {
  const state = stockedAquarium({ seed: 4242, wallClockHours: 12 });
  // The initiator is the pursuer in open water. At the wall the guest
  // hesitates instead, which is covered in the mirrored wall cases.
  const fish = chaseFish({ ...state.individuals[0], x: state.cols / 2 }, 1);
  const steered = steerActivityVelocity(fish, breakTarget(state, fish), {
    realDelta: 0.1,
    motionScale: 1,
    behaviorBlend: 1,
  });
  const speed = Math.hypot(steered.vx, steered.vy);

  assert.ok(speed <= 0.421, `opening hesitation inherited ending release speed: ${speed.toFixed(3)} rows/s`);
});

test("ending ramp respects a behavior-lab break ceiling below the production default", () => {
  const state = stockedAquarium({ seed: 4242, wallClockHours: 12 });
  const fish = chaseFish(state.individuals[0], 7);
  const target = breakTarget(state, fish);
  target.choreography = { ...target.choreography, maximumSpeed: 0.1 };

  const steered = steerActivityVelocity(fish, target, {
    realDelta: 0.1,
    motionScale: 1,
    behaviorBlend: 1,
  });
  const speed = Math.hypot(steered.vx, steered.vy);

  assert.ok(speed <= 0.101, `release ramp overrode tuned 0.10 ceiling with ${speed.toFixed(3)} rows/s`);
});
