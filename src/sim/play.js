import { clamp, traitsFromSeed } from "./entities.js";
import { fishSpriteWidth } from "./fish-growth.js";
import { surfaceSafeY, swimmingFloor } from "./fish-motion.js";
import { chaseArcBoundaries } from "./chase-arc.js";
import { sampleRange } from "./prng.js";
import { STEERING_PROFILES, steeringProfile } from "./choreography-tuning.js";

export const PLAY_LIMIT = STEERING_PROFILES["playful-chase"].maximumSpeed;

export function outOfPlay(distance, tuning) {
  return distance > tuning.recognitionRadiusRows + 13;
}

function ramp(t, start, end) {
  const u = clamp((t - start) / (end - start), 0, 1);
  return u * u * (3 - 2 * u);
}

// Both swimmers read the same opening from the initiator. One record per
// active game. No trail buffer, partner flags or saved waypoints.
export function opening(chaser, runner, state) {
  const dx = runner.x - chaser.x;
  const heading = Math.sign(dx) || Math.sign(runner.vx) || 1;
  const room = heading > 0 ? state.cols - runner.x : runner.x;
  const dir = room > 22 ? heading : -heading;
  const runway = dir === heading ? room : state.cols - room;
  const middle = (surfaceSafeY(runner, state, runner.x) + swimmingFloor(runner, state, runner.x)) / 2;
  const side = Math.abs(runner.y - middle) > 1
    ? Math.sign(middle - runner.y) : (runner.seed < chaser.seed ? -1 : 1);
  // The same two fish can trade places sooner near a wall and open
  // out into a broader sweep when they meet on crossing courses.
  const bend = sampleRange(runner.seed ^ chaser.seed, 9102, 1.05, 1.52)
    + clamp((runway - 29) / 26, -0.22, 0.19);
  const sweep = 0.84 + clamp(Math.abs(chaser.y - runner.y) * 0.15, 0, 0.28);
  return { dir, side, invite: dir !== heading, y: clamp(runner.y, 6.6, 10.9), bend, sweep };
}

// Work in square units until the velocity leaves this function. A row
// is twice as tall as a column. Keep enough water for a braking stroke.
function aim(fish, state, vx, vy, limit) {
  const edge = fishSpriteWidth(fish) / 2;
  const x = clamp(fish.x + vx * 0.36, edge, state.cols - edge);
  const top = surfaceSafeY(fish, state, x);
  const floor = swimmingFloor(fish, state, x);
  vx = clamp(vx, Math.min(0, edge - fish.x) * 3, Math.max(0, state.cols - edge - fish.x) * 3);
  vy = clamp(vy, Math.min(0, top - fish.y) * 5, Math.max(0, floor - fish.y) * 5);
  const length = Math.max(0.001, Math.hypot(vx, vy));
  return { x: vx / length, y: vy / (2 * length), speed: Math.min(limit, length), maximumSpeed: limit };
}

// The pursuer swims toward the live tail. Even a sudden change of course
// takes time to propagate.
export function playIntent(initiator, partner, activity, state, tuning, guest) {
  const { dir, side, y, bend, sweep, invite } = activity.play ?? opening(initiator, partner, state);
  const profile = steeringProfile(state, "playful-chase");
  const limit = Math.min(PLAY_LIMIT, profile.maximumSpeed);
  const bounds = chaseArcBoundaries(tuning);
  const age = activity.ageRealSeconds;
  // With its partner against the wall the initiator invites a chase by
  // darting away first. Keep the opening approach and the exit independent
  // of who got the head start. Both fish switch on the same tick.
  const swap = invite && age >= bounds.engageEnd && age < bounds.breakSeconds;
  const chaser = swap ? partner : initiator;
  const runner = swap ? initiator : partner;
  const escaping = swap ? !guest : guest;
  const fish = guest ? partner : initiator;
  const traits = traitsFromSeed(fish.seed, fish.history);
  const rate = 0.9 + traits.activity * 0.17 + traits.boldness * 0.07;
  const dx = runner.x - chaser.x;
  const dy = (runner.y - chaser.y) * 2;
  const gap = Math.hypot(dx, dy);
  const t = (age - bounds.engageEnd) / (bounds.breakSeconds - bounds.engageEnd);
  const length = (fishSpriteWidth(chaser) + fishSpriteWidth(runner)) / 2;
  const clearance = length + 1.45;
  const clock = t * 5.42; // seconds on the default sprint clock, rescaled for the lab
  const reach = side * tuning.evasionSideRows * 2 * sweep;
  const surge = (tuning.evasionSpeed + tuning.evasionBurstGain) * rate;
  if (t >= 1) {
    const drift = Math.sign(fish.vx) || -dir;
    // Peel apart while carrying speed out of the game. The fish who
    // initiated it coasts to a stop, the guest goes on swimming.
    const fade = 1 - ramp(age, bounds.breakSeconds, bounds.recoverStart);
    const speed = tuning.breakGlideSpeed + fade * (escaping ? 0.45 : 4.2);
    const release = aim(fish, state, drift * speed, (escaping ? side : -side) * fade * 4.8, limit);
    return { ...release, release: fade };
  }
  // The pursuer ducks out of line first. The fish it was following
  // swings wide and comes after it on the return trip.
  const pivot = bend + 1.18;
  const returning = clock >= pivot;
  if (returning && clock < pivot + (escaping ? 0.68 : 0.58)) {
    const turn = ramp(clock, pivot + (escaping ? 0.27 : 0), pivot + (escaping ? 0.68 : 0.58));
    const goal = y + reach * (escaping ? 0.18 : 1.22);
    return aim(fish, state, dir * surge * (0.78 - 1.78 * turn), (goal - fish.y) * 5, limit);
  }
  const leading = returning !== escaping;
  if (leading) {
    const dodge = ramp(clock, bend - 0.38, bend + 0.36);
    const goal = returning
      ? y + reach * (1.05 - 1.45 * ramp(clock, pivot + 1.12, pivot + 2.03))
      : y + reach * (0.86 - 1.42 * dodge);
    const pressure = 1 - ramp(gap - length, tuning.panicNearRows, tuning.panicFarRows);
    const kick = returning ? 1 - ramp(clock, pivot + 0.93, pivot + 1.9)
      : 1 - ramp(clock, 0.45, 1.25);
    const speed = (tuning.evasionSpeed + kick * tuning.evasionBurstGain
      + pressure * tuning.evasionProximityGain) * rate;
    return aim(fish, state, (returning ? -dir : dir) * speed, (goal - fish.y) * 5, Math.max(0.05, limit - 1));
  }
  const sign = returning ? -1 : 1;
  const leader = returning ? chaser : runner;
  const toward = Math.sign(dx) || dir;
  const lead = t < 0 ? tuning.approachLeadSeconds : tuning.pursuitLeadSeconds;
  const ahead = sign * dx + leader.vx * lead;
  const cross = sign * dy + leader.vy * lead * 2;
  if (t < 0) {
    const close = Math.max(0, gap - length * 0.62 - tuning.approachStandoffRows);
    const speed = Math.min(close * 2, tuning.approachSpeed);
    return aim(fish, state, toward * speed, cross * 0.94, 3);
  }
  if (age < bounds.escapeEnd) return aim(fish, state, toward * 0.2, 0, 0.42);
  const stride = tuning.pursuitSpeed + tuning.lungeSpeedGain * ramp(gap, clearance, clearance + 4);
  const target = length * 0.84 + tuning.pursuitStandoffRows * 0.82;
  const close = clamp((gap - target) * 2.65, -4, 6);
  const follow = leader.vx * Math.sign(ahead);
  const speed = clamp(follow + close, 0.7, stride * rate);
  return aim(fish, state, Math.sign(ahead) * speed, cross * profile.pursuitVerticalGain, limit);
}
