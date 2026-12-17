import {
  DEFAULT_STEERING_PROFILE,
  sceneTuning,
  steeringProfile,
} from "./choreography-tuning.js";
import {
  CHASE_ARC_PHASES,
  CHASE_DEFAULT_BREAK_SECONDS,
  CHASE_DEFAULT_RECOGNITION_RADIUS,
  chaseArcBoundaries,
  chaseArcPhase,
} from "./chase-arc.js";
import { advanceSwimmer, swimStroke } from "./swim.js";
import { outOfPlay, playIntent, PLAY_LIMIT } from "./play.js";
import { clamp, traitsFromSeed } from "./entities.js";
import { fishSpriteWidth } from "./fish-growth.js";
import { mix32, sampleRange } from "./prng.js";

// Activity selection says what a fish intends to do. How that intention should
// feel in motion is data, not another state machine: the steering profiles and
// the per-activity distances, speeds and rotations both live in
// choreography-tuning.js, where the behaviour choreography lab can reach them.
const DEFAULT_CHOREOGRAPHY = DEFAULT_STEERING_PROFILE;

// How opposed a requested heading may be before the turn is committed to a
// side: just under a straight reversal, so the fish still swings through a wide
// arc rather than pivoting, but never stalls on the axis.
const REVERSAL_LIMIT_RADIANS = Math.PI - 0.09;
const REVERSAL_DOT = Math.cos(REVERSAL_LIMIT_RADIANS);

// The authored values, kept as named exports because the activity dwell times
// are checked against them. The live numbers come from the "playful-chase"
// scene tuning, which starts at exactly these.
export const CHASE_RECOGNITION_RADIUS = CHASE_DEFAULT_RECOGNITION_RADIUS;
export const CHASE_BREAK_SECONDS = CHASE_DEFAULT_BREAK_SECONDS;

function safeNormalize(x, y, fallbackX = 1, fallbackY = 0) {
  const length = Math.hypot(x, y);
  if (length < 0.00001) return { x: fallbackX, y: fallbackY };
  return { x: x / length, y: y / length };
}

function smoothstep(edge0, edge1, value) {
  const amount = clamp((value - edge0) / Math.max(0.00001, edge1 - edge0), 0, 1);
  return amount * amount * (3 - 2 * amount);
}

// Current sprite width is enough to give growth a visible say in a chase
// without inventing a second body-size model. Small fish can answer a juke more
// sharply; large fish keep broader, slower corrections. The interval is narrow
// on purpose: size shapes the same chase signature instead of changing whether
// it is readable at all.
function chaseBodyAgility(fish) {
  const width = Math.max(1, fishSpriteWidth(fish));
  return clamp(1.17 - Math.max(0, width - 5) * 0.035, 0.8, 1.17);
}

// Pace is a fixed locomotion temperament reconstructed from identity. It costs
// no persistence and never rerolls with learned history. The range is wide
// enough for two fish doing the same ordinary activity to read differently,
// but narrow enough that authored behavior bands still say what the fish is
// doing. High-energy chase/escape motion receives only part of this variation
// so a naturally slow fish cannot make a frozen chase sentence unreadable.
export function locomotionPaceForFish(fish) {
  const seed = Number.isFinite(fish?.seed) ? fish.seed >>> 0 : 0;
  return sampleRange(seed, 9137, 0.79, 1.21);
}

// A componentwise blend cannot cross an exact reversal. With a turn ease below
// 0.5 the interpolated vector stays on the current side of zero and
// normalization restores the old heading every frame, so a fish swimming right
// at a same-height waypoint on its left would hold that heading until a wall
// flipped it. Capping how opposed the requested heading may be gives the blend
// a side to fall to: the side the request already leans to, or, for a heading
// exactly reversed, one picked from the fish so the tank does not pivot in
// unison. Ordinary corrections are left exactly as they were tuned.
function turnableDirection(current, desired, seed) {
  const dot = current.x * desired.x + current.y * desired.y;
  if (dot > REVERSAL_DOT) return desired;
  const cross = current.x * desired.y - current.y * desired.x;
  const side = Math.abs(cross) > 0.00001
    ? Math.sign(cross)
    : ((mix32((seed ?? 0) >>> 0) & 1) === 0 ? -1 : 1);
  const angle = Math.atan2(current.y, current.x) + side * REVERSAL_LIMIT_RADIANS;
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

// `phase` names a short-lived variant of the activity - "playful-chase:break",
// "substrate-search:graze" - whose profile is layered over the activity's own.
export function choreographyFor(state, activity, phase = null) {
  return {
    ...DEFAULT_CHOREOGRAPHY,
    ...steeringProfile(state, activity),
    ...(phase ? steeringProfile(state, phase) : null),
  };
}

// The low-level phase helper deliberately lets a hand-posed chase outside
// recognition remain in engage. A real playful-chase activity, however, is only
// selected from a recognised companion. Once that production activity has
// reached its opening escape window, a widening gap means the escape worked;
// it must not rewind the sentence to engage and then fire a second opening.
export function chaseSemanticPhase(ageRealSeconds, distance, tuning = null) {
  const age = Math.max(0, Number.isFinite(ageRealSeconds) ? ageRealSeconds : 0);
  const bounds = chaseArcBoundaries(tuning);
  const phase = chaseArcPhase(age, distance, tuning);
  if (phase === CHASE_ARC_PHASES.engage
    && age >= bounds.engageEnd
    && age < bounds.escapeEnd) return CHASE_ARC_PHASES.escape;
  return phase;
}

// fish-activities.js still needs its broad approach / pursuit / break branches,
// but Phase 7.3 inserts escape and intercept inside the middle act. Those finer
// semantic phases are collapsed here only for the existing target branches.
export function chasePhase(ageRealSeconds, distance, tuning = null) {
  const phase = chaseSemanticPhase(ageRealSeconds, distance, tuning);
  if (phase === CHASE_ARC_PHASES.engage) return "approach";
  if (phase === CHASE_ARC_PHASES.escape
    || phase === CHASE_ARC_PHASES.break
    || phase === CHASE_ARC_PHASES.recover) return "break";
  return phase;
}

// The chased fish keeps its own biological behavior and activity. This derived
// steering influence lasts only while a nearby companion is visibly chasing
// it, so saves never need an evade flag and a broken target cannot strand it.
export function chaseEvasionForFish(fish, state) {
  const tuning = sceneTuning(state, "playful-chase");
  const bounds = chaseArcBoundaries(tuning);
  let best = null;
  for (const chaser of state.individuals ?? []) {
    const activity = chaser.activity;
    if (chaser.seed === fish.seed || chaser.attention
      || activity?.current !== "playful-chase" || activity.targetType !== "fish"
      || activity.targetId !== fish.seed) continue;
    const age = activity.ageRealSeconds;
    const distance = Math.hypot(fish.x - chaser.x, fish.y - chaser.y);
    if (age < bounds.engageEnd || age >= bounds.recoverStart
      || outOfPlay(distance, tuning)) continue;
    const priority = age < bounds.breakSeconds ? 1 : 0;
    if (best && (best.priority > priority
      || (priority === best.priority && best.distance <= distance))) continue;
    const play = playIntent(chaser, fish, activity, state, tuning, true);
    best = { ...play, priority, distance, sourceSeed: chaser.seed, strength: priority ? 1 : 0.32 };
  }
  return best;
}

export function steerActivityVelocity(fish, target, {
  realDelta,
  motionScale = 1,
  behaviorBlend = 1,
  evasion = null,
  traits = traitsFromSeed(fish.seed, fish.history),
  activity = fish.activity?.current,
  passing = 0,
  spacing = null,
} = {}) {
  const delta = clamp(Number.isFinite(realDelta) ? realDelta : 0, 0, 0.25);
  const profile = target?.choreography ?? DEFAULT_CHOREOGRAPHY;
  const fallbackX = fish.vx < 0 ? -1 : 1;
  const dx = (Number.isFinite(target?.x) ? target.x : fish.x) - fish.x;
  const dy = (Number.isFinite(target?.y) ? target.y : fish.y) - fish.y;
  const distance = Math.hypot(dx, dy);
  const direction = safeNormalize(dx, dy, fallbackX, 0);
  const locomotionPace = locomotionPaceForFish(fish);
  const paceInfluence = target?.playfulChase || evasion ? 0.45 : target?.plantTarget ? 0.7 : 1;
  const effectivePace = 1 + (locomotionPace - 1) * paceInfluence;
  const requestedSpeed = Math.max(0, Number.isFinite(target?.speed) ? target.speed : 0.3)
    * motionScale
    * effectivePace;
  const radius = Math.max(0, Number.isFinite(profile.approachRadius) ? profile.approachRadius : 0);
  const arrival = clamp(Number.isFinite(profile.arrivalSpeedScale) ? profile.arrivalSpeedScale : 1, 0, 1);
  const approach = radius > 0 ? smoothstep(0, radius, distance) : 1;
  const gain = Math.max(0, Number.isFinite(profile.positionGain) ? profile.positionGain : 1);
  let correctionSpeed = requestedSpeed * (arrival + (1 - arrival) * approach);
  correctionSpeed = Math.min(correctionSpeed, distance * gain + requestedSpeed * arrival);

  let desiredVx = direction.x * correctionSpeed;
  let desiredVy = direction.y * correctionSpeed
    * Math.max(0, Number.isFinite(profile.verticalSpeedScale) ? profile.verticalSpeedScale : 0.72);
  const velocityMatch = clamp(Number.isFinite(profile.velocityMatch) ? profile.velocityMatch : 0, 0, 1);
  if (velocityMatch > 0 && Number.isFinite(target?.velocityX) && Number.isFinite(target?.velocityY)) {
    desiredVx += target.velocityX * velocityMatch;
    desiredVy += target.velocityY * velocityMatch;
  }

  const travel = !evasion && !target?.glassVisit && !target?.playfulChase
    && (activity === "cruise" || activity === "open-water-wander" || (target?.schoolTarget && distance > 5));
  if (spacing) {
    const weight = target.schoolTarget ? requestedSpeed : (travel ? 0.8 : 0.46) * motionScale;
    desiredVx += spacing.x * weight;
    desiredVy += spacing.y * weight * (target.schoolTarget ? 1 : 0.77);
  }
  if (travel || (!evasion && target?.bubbleTarget && target.choreographyPhase === "pursue")) {
    desiredVy += passing * correctionSpeed;
    desiredVx *= 1 - Math.abs(passing) * 0.44;
  }

  const play = target?.play ?? evasion;
  if (play) {
    const vx = play.x * play.speed * motionScale;
    const vy = play.y * play.speed * motionScale;
    const sprint = play.maximumSpeed > 3 && play.release === undefined;
    const rate = (sprint ? 6.2 : play.release > 0 ? 2.9 : 4.5) * chaseBodyAgility(fish);
    const response = 1 - Math.exp(-delta * rate);
    const stroke = swimStroke(fish, traits, {
      travel: false, speed: Math.hypot(fish.vx, 2 * fish.vy), demand: play.speed * motionScale,
      headingChange: 0, lift: vy - fish.vy, delta, motionScale, sprint,
    });
    const power = 1 + 0.13 * Math.cos(2 * (stroke.swim.phase - 3.2));
    const impulse = sprint ? power : 1;
    const nextX = fish.vx + (vx * impulse - fish.vx) * response;
    const nextY = fish.vy + (vy * impulse - fish.vy) * response;
    const limit = play.release !== undefined && !evasion
      ? Math.min(PLAY_LIMIT, profile.maximumSpeed + PLAY_LIMIT * play.release)
      : play.maximumSpeed;
    const cap = Math.max(1, Math.hypot(nextX, nextY * 2) / limit);
    return { vx: nextX / cap, vy: nextY / cap, desiredVx: vx, desiredVy: vy,
      desiredSpeed: play.speed * motionScale, swim: stroke.swim, choreography: profile,
      distance, locomotionPace, evading: Boolean(evasion) };
  }

  const accelerationResponse = Math.max(0.01, profile.accelerationResponse ?? 1.45);
  const turningResponse = Math.max(0.01, profile.turningResponse ?? 1.5);
  const maximumSpeed = Math.max(0.02, profile.maximumSpeed ?? 0.82) * motionScale;

  if (target?.backFin) {
    // At a stem a fish can paddle backwards without changing its gaze.
    const gain = 2.4 + requestedSpeed * 6;
    const scale = gain / Math.max(1, gain * distance / maximumSpeed);
    desiredVx = dx * scale;
    desiredVy = dy * scale;
  }
  const desiredSpeed = Math.min(maximumSpeed, Math.hypot(desiredVx, desiredVy));
  const desiredDirection = safeNormalize(desiredVx, desiredVy, direction.x, direction.y);
  const currentSpeed = Math.hypot(fish.vx, fish.vy);
  const currentDirection = safeNormalize(fish.vx, fish.vy, desiredDirection.x, desiredDirection.y);
  const blendResponse = accelerationResponse * (0.72 + clamp(behaviorBlend, 0, 1) * 0.28);
  const stroke = swimStroke(fish, traits, {
    travel,
    demand: desiredSpeed,
    speed: travel ? Math.hypot(fish.vx, 2 * fish.vy) : currentSpeed,
    headingChange: 1 - currentDirection.x * desiredDirection.x - currentDirection.y * desiredDirection.y,
    lift: desiredVy - fish.vy,
    delta,
    motionScale,
  });
  if (travel) {
    const velocity = advanceSwimmer(fish, traits,
      { ...desiredDirection, speed: desiredSpeed }, stroke, delta, blendResponse, turningResponse, maximumSpeed);
    return {
      ...velocity, swim: stroke.swim, desiredVx, desiredVy, desiredSpeed,
      distance, choreography: profile, locomotionPace, evading: false,
    };
  }
  if (target?.backFin) {
    const response = 1 - Math.exp(-delta * blendResponse);
    const vx = fish.vx + (desiredVx - fish.vx) * response;
    const vy = fish.vy + (desiredVy - fish.vy) * response;
    const cap = Math.max(1, Math.hypot(vx, vy) / maximumSpeed);
    return { swim: stroke.swim, vx: vx / cap, vy: vy / cap, desiredVx, desiredVy, desiredSpeed,
      distance, choreography: profile, locomotionPace, evading: false };
  }
  const turnEase = 1 - Math.exp(-delta * turningResponse);
  // A staged plant visit is a short authored sentence: arrive, inspect/settle,
  // then leave. Near the substrate, a graceful 180-degree steering arc can lose
  // its vertical component to body/terrain clearance every frame, so an entry
  // or exit target directly behind the fish can otherwise turn into a tank-wide
  // loop. Commit the simulation heading for the bounded transition beats while
  // the existing acceleration and visual turn pose still soften what is drawn.
  // The local inspect/quiet beats keep ordinary steering, as does plant weave.
  const deliberatePlantVisitTurn = target?.plantTarget === true
    && Number.isInteger(target?.plantVisitStage)
    && ["approach", "enter", "retreat", "emerge"].includes(target?.choreographyPhase);
  const turnTarget = turnableDirection(currentDirection, desiredDirection, fish.seed);
  const steeredDirection = deliberatePlantVisitTurn
    ? desiredDirection
    : safeNormalize(
      currentDirection.x + (turnTarget.x - currentDirection.x) * turnEase,
      currentDirection.y + (turnTarget.y - currentDirection.y) * turnEase,
      turnTarget.x,
      turnTarget.y,
    );
  const accelerationEase = 1 - Math.exp(-delta * blendResponse);
  let speed = currentSpeed + (desiredSpeed - currentSpeed) * accelerationEase;
  const minimumSpeed = Math.min(
    maximumSpeed,
    Math.max(0, Number.isFinite(profile.minimumSpeed) ? profile.minimumSpeed : 0.055),
  );
  speed = clamp(speed, minimumSpeed, maximumSpeed);

  return {
    swim: stroke.swim,
    vx: steeredDirection.x * speed,
    vy: steeredDirection.y * speed,
    desiredVx,
    desiredVy,
    desiredSpeed,
    distance,
    choreography: profile,
    locomotionPace,
    evading: Boolean(evasion),
  };
}
