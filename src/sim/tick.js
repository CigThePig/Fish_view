import { passingBias, bodySpacing } from "./swim.js";
import { scatteredDepth } from "./depth.js";
import { schoolJourney } from './living-world.js';
import {
  DRIVE_MAXIMUM,
  DRIVE_MINIMUM,
  MAX_DRIVE_HOURS_PER_REAL_SECOND,
  MIN_BEHAVIOR_REAL_SECONDS,
  MIN_BEHAVIOR_SIM_SECONDS,
  SUBSTRATE_ROWS,
  WATERLINE_ROWS,
} from "./config.js";
import { advanceAquariumHistory } from "./aquarium-history.js";
import { clamp, createSchoolFish, traitsFromSeed } from "./entities.js";
import {
  chaseEvasionForFish,
  choreographyFor,
  steerActivityVelocity,
} from "./fish-choreography.js";
import { fishSpriteWidth, speciesCanBottomFeed } from "./fish-growth.js";
import { fishShoals, schoolCountFor } from "./fish-roster.js";
import { createBubbleWorldRecords, tickFishExhale } from "./bubbles.js";
import {
  ageInteractionEvents,
  chainEnvironmentStimuli,
  dominantStimulus,
  holdAttenuation,
  impulseFlowAt,
  stimulusSalience,
} from "./interaction-events.js";
import {
  BEHAVIORS,
  socialEngagement,
  tickFishActivity,
} from "./fish-activities.js";
import {
  prepareVoluntaryGlassVisits,
  tickVoluntaryGlassVisit,
  trackViewerRegions,
} from "./glass-visits.js";
import {
  MAX_FISH_PITCH_DEGREES,
  individualVisualDepth,
  forageEligible,
  fishMouthPosition,
  fishSubstrateY,
  substrateGrazeY,
  swimmingFloor,
  turnPose,
  surfaceSafeY,
} from "./fish-motion.js";
import { affinitiesFromSeed, updateSocialMemories } from "./fish-personality.js";
import { sampleRange } from "./prng.js";

// Hunger above this point is discomfort rather than appetite.
const HUNGER_COMFORT = 0.62;
// What being a shoaling species is worth against every other reason to be
// somewhere. It is large enough that company is a ribbed-dart's default and
// small enough that a tired one still rests and a hungry one still eats: a fish
// that could never leave the school would be an animation, not an animal.
const SHOALING_SOCIAL_UTILITY = 0.32;
// How far a fully starving fish suppresses the behaviours that compete with
// feeding for the same active time.
const STARVATION_DAMPING = 0.45;

// The school habituates to a held press far faster than any individual does,
// and keeps only a trace of interest in it. Schooling fish are skittish and
// they are not curious; a shoal that hung at a finger for a minute would be the
// summons this whole stage exists to end.
const SCHOOL_HOLD_PATIENCE_SECONDS = 1.8;
const SCHOOL_HOLD_FLOOR = 0.12;

// How hard moving water pushes the school along. Comparable to the pull a press
// exerts on a shoal beside it, so a swipe through a shoal reads as forcefully
// as a tap next to one - and, unlike that pull, it does not care whether the
// fish noticed. Vertical water moves them less than horizontal water does,
// because a schooling fish holds its depth against everything else too.
const SCHOOL_FLOW_RESPONSE = 2.2;
const VERTICAL_FLOW_SHARE = 0.6;

const FACING_THRESHOLD = 0.11;
const PITCH_DEADZONE = 0.035;
const PITCH_NORMAL_VY = 0.22;
const PITCH_HARD_VY = 0.44;
const PITCH_NORMAL_DEGREES = 26;
const PITCH_EASE_RATE = 3.6;

function smoothstep(edge0, edge1, value) {
  const amount = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return amount * amount * (3 - 2 * amount);
}

function positiveModulo(value, modulus) {
  return ((value % modulus) + modulus) % modulus;
}

function behaviorBout(fish, state, salt, minimumPeriod, maximumPeriod, windowFraction) {
  const period = sampleRange(fish.seed, salt, minimumPeriod, maximumPeriod);
  const offset = sampleRange(fish.seed, salt + 1, 0, period);
  const phase = positiveModulo(state.elapsedRealSeconds + offset, period) / period;
  if (phase >= windowFraction) return 0;
  const progress = phase / windowFraction;
  return Math.sin(progress * Math.PI);
}

export function daylightFactor(hour) {
  const normalized = ((hour % 24) + 24) % 24;
  if (normalized < 5.75 || normalized >= 20.25) return 0;
  if (normalized < 7.25) return smoothstep(5.75, 7.25, normalized);
  if (normalized < 18.4) return 1;
  return 1 - smoothstep(18.4, 20.25, normalized);
}

function safeNormalize(x, y, fallbackX = 1, fallbackY = 0) {
  const length = Math.hypot(x, y);
  if (length < 0.00001) return { x: fallbackX, y: fallbackY };
  return { x: x / length, y: y / length };
}

function limitVelocity(vx, vy, minimum, maximum, fallbackDirection = 1) {
  const direction = safeNormalize(vx, vy, fallbackDirection, 0);
  const speed = clamp(Math.hypot(vx, vy), minimum, maximum);
  return { vx: direction.x * speed, vy: direction.y * speed };
}

// How many schooling glyphs the aquarium is showing right now. The setting is
// the size the school grows *to*; the aquarium opens at a quarter of it and
// fills in continuously as its age advances, so this is re-evaluated every tick
// rather than only when the setting changes. Members are appended by ordinal
// and never reshuffled, so the school that was there yesterday is the same
// school today with one more fish in it.
function reconcileSchool(state) {
  const full = Math.round(clamp(state.settings.schoolCount, 25, 40));
  const requested = schoolCountFor(full, state.totalDays);
  if (requested === state.school.length) return state.school;
  if (requested < state.school.length) return state.school.slice(0, requested);
  const school = state.school.map((fish) => ({ ...fish }));
  for (let index = school.length; index < requested; index += 1) {
    school.push(createSchoolFish(state.seed, index, state.cols, state.rows));
  }
  return school;
}

function tickSchool(state, realDelta, motionScale, space) {
  const source = reconcileSchool(state);
  const top = WATERLINE_ROWS + 0.65;
  const bottom = state.rows - SUBSTRATE_ROWS - 0.65;
  const centerY = top + (bottom - top) * (0.5 + Math.sin(state.elapsedRealSeconds / 94) * 0.055);
  const maxSpeed = state.settings.schoolSpeed * motionScale;
  const minimumSpeed = Math.max(0.24, maxSpeed * 0.42);
  // The school is drawn to whatever the aquarium is currently attending to.
  // With one tap that is the tap, exactly as before; the difference is that the
  // school now asks what the most salient stimulus is rather than reading the
  // one global reaction there used to be.
  // The school drifts toward a disturbance near it and carries on past one at
  // the far end of the tank. Before Phase 2 every tap pulled the whole school
  // wherever it fell, which is most of what made one press look like a summons.
  const stimulus = dominantStimulus(state);
  // A school is the first thing in the tank to notice a disturbance and the
  // first to stop caring about one. It drifts at the arrival and then treats a
  // finger that stays as part of the furniture, which is why a held press
  // gathers a fish or two at the glass and not a cloud of thirty. The
  // habituation outlives the finger: see `holdAttenuation`.
  const reactionStrength = 1.35 * stimulusSalience(stimulus)
    * holdAttenuation(stimulus, SCHOOL_HOLD_PATIENCE_SECONDS, SCHOOL_HOLD_FLOOR);

  return source.map((fish, index) => {
    const journey = schoolJourney(state, index);
    let separationX = 0;
    let separationY = 0;
    let alignmentX = 0;
    let alignmentY = 0;
    let cohesionX = 0;
    let cohesionY = 0;
    let alignmentCount = 0;
    let cohesionCount = 0;

    for (let otherIndex = 0; otherIndex < source.length; otherIndex += 1) {
      if (otherIndex === index) continue;
      const other = source[otherIndex];
      const dx = other.x - fish.x;
      const dy = other.y - fish.y;
      const distanceSquared = dx * dx + dy * dy;
      if (distanceSquared < 0.0001) continue;

      if (distanceSquared < 8) {
        separationX -= dx / distanceSquared;
        separationY -= dy / distanceSquared;
      }
      const sameShoal = otherIndex % 2 === index % 2 || journey.split < 0.5;
      if (distanceSquared < 64 && sameShoal) {
        alignmentX += other.vx;
        alignmentY += other.vy;
        alignmentCount += 1;
      }
      if (distanceSquared < 110 && sameShoal) {
        cohesionX += other.x;
        cohesionY += other.y;
        cohesionCount += 1;
      }
    }

    let ax = separationX * state.settings.separation;
    let ay = separationY * state.settings.separation;
    if (alignmentCount) {
      ax += (alignmentX / alignmentCount - fish.vx) * state.settings.alignment;
      ay += (alignmentY / alignmentCount - fish.vy) * state.settings.alignment;
    }
    if (cohesionCount) {
      ax += (cohesionX / cohesionCount - fish.x) * state.settings.cohesion * 0.055;
      ay += (cohesionY / cohesionCount - fish.y) * state.settings.cohesion * 0.055;
    }

    // A moving gathering place gives the existing boids a shared excursion.
    // Forces ease velocity, so regrouping never teleports a school member.
    ax += clamp((journey.x - fish.x) * 0.075, -0.75, 0.75) + journey.vx * 0.22;
    ay += clamp((journey.y - fish.y) * 0.12, -0.55, 0.55) + journey.vy * 0.22;

    // A shoal parts around a larger neighbour in its own depth plane.
    // Offset the line of travel, so the two halves join again in its wake.
    const seed = state.seed ^ Math.imul(index + 1, 0x9e3779b1);
    const depth = scatteredDepth(seed, 1900, state.elapsedRealSeconds);
    for (const other of space) {
      const dx = fish.x + fish.vx * 0.85 - other.x;
      if (Math.abs(dx) > other.radius + 2 || other.radius < 1.5) continue;
      const dy = fish.y - other.y;
      const gap = (dx / (other.radius + 2)) ** 2 + (dy / 2.8) ** 2;
      const plane = Math.abs(depth - other.depth);
      if (gap < 1 && plane < 0.26) {
        ay += (Math.sign(dy) || (index % 2 ? -1 : 1)) * (1 - gap) * (1 - plane / 0.26) * 1.45;
      }
    }

    const edge = 3.2;
    if (fish.x < edge) ax += (edge - fish.x) * state.settings.boundary;
    if (fish.x > state.cols - edge) ax -= (fish.x - (state.cols - edge)) * state.settings.boundary;
    if (fish.y < top + 1.2) ay += (top + 1.2 - fish.y) * state.settings.boundary;
    if (fish.y > bottom - 1.2) ay -= (fish.y - (bottom - 1.2)) * state.settings.boundary;
    ay += (centerY - fish.y) * state.settings.depthPreference * 0.09;

    if (stimulus && reactionStrength > 0) {
      const reach = clamp(1 - Math.hypot(stimulus.x - fish.x, stimulus.y - fish.y) / stimulus.radius, 0, 1);
      if (reach > 0) {
        const toward = safeNormalize(stimulus.x - fish.x, stimulus.y - fish.y, index % 2 ? -1 : 1, 0);
        ax += toward.x * reactionStrength * reach;
        ay += toward.y * reactionStrength * reach;
      }
    }

    // Water that is moving carries the shoal with it. This is not attention -
    // there is nothing here about noticing or caring, and it applies to a fish
    // facing the other way with its eyes shut - it is the school being in the
    // water a swipe went through. It is why a swipe reads as a physical event
    // and a drag reads as a passing interest: the same term, at a quarter of
    // the strength, for a hand that is merely moving.
    const flow = impulseFlowAt(state, fish.x, fish.y);
    if (flow.x || flow.y) {
      ax += flow.x * SCHOOL_FLOW_RESPONSE;
      ay += flow.y * SCHOOL_FLOW_RESPONSE * VERTICAL_FLOW_SHARE;
    }

    const ceiling = maxSpeed * sampleRange(seed, 1803, 0.73, 1);
    const velocity = limitVelocity(
      fish.vx + ax * realDelta,
      fish.vy + ay * realDelta,
      Math.min(minimumSpeed, ceiling),
      ceiling,
      fish.vx < 0 ? -1 : 1,
    );
    let x = fish.x + velocity.vx * realDelta;
    let y = fish.y + velocity.vy * realDelta;
    let vx = velocity.vx;
    let vy = velocity.vy;

    if (x < 0.25) {
      x = 0.25;
      vx = Math.abs(vx);
    } else if (x > state.cols - 0.25) {
      x = state.cols - 0.25;
      vx = -Math.abs(vx);
    }
    if (y < top) {
      y = top;
      vy = Math.abs(vy);
    } else if (y > bottom) {
      y = bottom;
      vy = -Math.abs(vy);
    }

    return { x, y, vx, vy };
  });
}

// Hunger stops climbing once it reaches DRIVE_MAXIMUM, so a fish that keeps
// missing the substrate cannot express getting any hungrier: its forage utility
// plateaus while an equally saturated social drive outbids it indefinitely and
// the fish never eats again. Starvation therefore damps the behaviours that
// compete with feeding for the same active time rather than inflating forage
// past everything, which would also outrank rest and leave the fish exhausted.
function starvationPressure(hunger) {
  return clamp((hunger - HUNGER_COMFORT) / (DRIVE_MAXIMUM - HUNGER_COMFORT), 0, 1);
}

export function behaviorUtilities(
  fish,
  state,
  traits = traitsFromSeed(fish.seed, fish.history),
  allowForage = true,
) {
  const affinities = affinitiesFromSeed(fish.seed);
  const daylight = daylightFactor(state.timeOfDayHours);
  const utilities = {
    cruise: 0.3 + traits.activity * 0.18 + fish.drives.energy * 0.08,
    explore: traits.curiosity * 0.6 + fish.drives.energy * 0.28 - fish.drives.hunger * 0.08,
    social: fish.drives.social * (0.65 + traits.sociability * 0.62),
    forage: fish.drives.hunger * (0.68 + traits.activity * 0.28 + affinities.substrate * 0.13),
    rest: (1 - fish.drives.energy) * (0.72 + (1 - traits.activity) * 0.38) + (1 - daylight) * 0.16,
  };
  // Drives remain the reason a behavior can happen. Small real-time bout
  // windows let a meaningful need become visible within a watching session
  // instead of waiting hours for a hundredth-place drive change. The pulses
  // are seed-derived, bounded, and unable to manufacture hunger, fatigue, or
  // social need when those drives are low.
  if (allowForage) {
    const forageReadiness = clamp((fish.drives.hunger - 0.42) / 0.2, 0, 1);
    utilities.forage += behaviorBout(fish, state, 8700, 142, 218, 0.24)
      * forageReadiness * (0.48 + affinities.substrate * 0.18);
  }
  const socialReadiness = clamp((fish.drives.social - 0.38) / 0.3, 0, 1);
  utilities.social += behaviorBout(fish, state, 8710, 118, 188, 0.22)
    * socialReadiness * (0.07 + traits.sociability * 0.1);
  // A shoaling species is drawn to company by what it is rather than by how
  // much company it has lately had, so this is a standing term and not a drive.
  if (fishShoals(fish.seed)) utilities.social += SHOALING_SOCIAL_UTILITY;
  const restReadiness = clamp((0.58 - fish.drives.energy) / 0.28, 0, 1);
  utilities.rest += behaviorBout(fish, state, 8720, 176, 264, 0.2)
    * restReadiness * (0.34 + (1 - traits.activity) * 0.22);
  // Only a fish that can actually reach the substrate is steered by hunger. The
  // mid-water cast never forages, so damping its alternatives would buy nothing
  // and simply park it in a permanent rest.
  if (allowForage) {
    const damping = 1 - starvationPressure(fish.drives.hunger) * STARVATION_DAMPING;
    utilities.cruise *= damping;
    utilities.explore *= damping;
    utilities.social *= damping;
  }
  utilities[fish.behavior.current] = (utilities[fish.behavior.current] ?? 0) + 0.07;
  return utilities;
}

function selectBehavior(fish, state, traits, allowForage) {
  const utilities = behaviorUtilities(fish, state, traits, allowForage);
  if (!allowForage) utilities.forage = Number.NEGATIVE_INFINITY;
  return BEHAVIORS.reduce(
    (best, behavior) => (utilities[behavior] > utilities[best] ? behavior : best),
    BEHAVIORS[0],
  );
}

export function trajectoryPitchDegrees(vx, vy) {
  if (!Number.isFinite(vx) || !Number.isFinite(vy)) return 0;
  if (Math.hypot(vx, vy) < 0.06) return 0;
  const vertical = Math.abs(vy);
  if (vertical <= PITCH_DEADZONE) return 0;
  const normal = smoothstep(PITCH_DEADZONE, PITCH_NORMAL_VY, vertical) * PITCH_NORMAL_DEGREES;
  const extra = smoothstep(PITCH_NORMAL_VY, PITCH_HARD_VY, vertical)
    * (MAX_FISH_PITCH_DEGREES - PITCH_NORMAL_DEGREES);
  return Math.sign(vy) * clamp(normal + extra, 0, MAX_FISH_PITCH_DEGREES);
}

function tickVisualPose(fish, nextVx, nextVy, realDelta, target, traits) {
  const { postureBias = 0, choreography = null, lookX } = target;
  const initialFacing = fish.vx < 0 ? -1 : 1;
  const source = fish.visual ?? {};
  let facing = source.facing === -1 ? -1 : source.facing === 1 ? 1 : initialFacing;
  let targetFacing = source.targetFacing === -1 ? -1 : source.targetFacing === 1 ? 1 : facing;
  let turnProgress = clamp(Number.isFinite(source.turnProgress) ? source.turnProgress : 1, 0, 1);
  // A fish sculling a little backwards to hold station can keep
  // watching the object of interest even while its velocity reverses.
  const looking = Number.isFinite(lookX) && (target.backFin || Math.abs(nextVx) < 0.38);
  const heading = looking ? lookX - fish.x : nextVx;
  const desired = Math.abs(heading) > (looking ? 0.42 : FACING_THRESHOLD)
    ? Math.sign(heading) : targetFacing;

  if (desired !== targetFacing) {
    if (turnProgress >= 1) {
      targetFacing = desired;
      turnProgress = 0;
    } else if (desired === facing) {
      // Reverse the same turn. The old destination becomes the departure
      // facing; otherwise both ends name the original side and the artwork
      // flips immediately even when the fish was already past edge-on.
      facing = targetFacing;
      targetFacing = desired;
      turnProgress = 1 - turnProgress;
    }
  }

  const style = 1.2 - 0.27 * traits.boldness - 0.13 * traits.activity;
  const turnDuration = clamp(
    (Number.isFinite(choreography?.turnDuration) ? choreography.turnDuration : 0.68) * style,
    0.2,
    1.5,
  );
  turnProgress = clamp(turnProgress + realDelta / turnDuration, 0, 1);
  if (turnProgress >= 1) facing = targetFacing;

  const trajectory = trajectoryPitchDegrees(nextVx, nextVy);
  const pitchScale = clamp(
    Number.isFinite(choreography?.pitchScale) ? choreography.pitchScale : 1,
    0,
    1.5,
  );
  const targetPitch = clamp(
    trajectory * pitchScale + (Number.isFinite(postureBias) ? postureBias : 0),
    -MAX_FISH_PITCH_DEGREES,
    MAX_FISH_PITCH_DEGREES,
  );
  const previousPitch = clamp(
    Number.isFinite(source.pitch) ? source.pitch : 0,
    -MAX_FISH_PITCH_DEGREES,
    MAX_FISH_PITCH_DEGREES,
  );
  const pitchResponse = clamp(
    Number.isFinite(choreography?.pitchResponse) ? choreography.pitchResponse : PITCH_EASE_RATE,
    1,
    7,
  );
  const response = 1 - Math.exp(-realDelta * pitchResponse);
  const pitch = clamp(
    previousPitch + (targetPitch - previousPitch) * response,
    -MAX_FISH_PITCH_DEGREES,
    MAX_FISH_PITCH_DEGREES,
  );

  return { facing, targetFacing, turnProgress, pitch, targetPitch };
}

function tickIndividual(fish, index, state, school, bubbles, space, realDelta, simDelta, motionScale) {
  const traits = traitsFromSeed(fish.seed, fish.history);
  const affinities = affinitiesFromSeed(fish.seed);
  // See MAX_DRIVE_HOURS_PER_REAL_SECOND: appetite may not outrun the swimming
  // the fish has to do about it.
  const deltaHours = Math.min(simDelta / 3600, realDelta * MAX_DRIVE_HOURS_PER_REAL_SECOND);
  const daylight = daylightFactor(state.timeOfDayHours);
  const current = fish.behavior.current;
  const energyChange = current === "rest"
    ? deltaHours * 0.03
    : -deltaHours * (0.004 + traits.activity * 0.005);
  const engagement = socialEngagement(fish, state, school);
  const socialRelief = deltaHours * 0.024 * engagement;
  // Hunger relief waits for the activity tick below: the peck the fish performs
  // this frame is resolved there, and crediting a meal against the previous
  // frame's phase would feed the fish from contact the renderer has moved past.
  const drives = {
    hunger: clamp(fish.drives.hunger + deltaHours * 0.003, DRIVE_MINIMUM, DRIVE_MAXIMUM),
    energy: clamp(
      fish.drives.energy + energyChange + (1 - daylight) * deltaHours * 0.002,
      DRIVE_MINIMUM,
      DRIVE_MAXIMUM,
    ),
    social: clamp(fish.drives.social + deltaHours * 0.0025 - socialRelief, DRIVE_MINIMUM, DRIVE_MAXIMUM),
  };

  let behavior = {
    ...fish.behavior,
    ageSeconds: fish.behavior.ageSeconds + simDelta,
    ageRealSeconds: (fish.behavior.ageRealSeconds ?? 0) + realDelta,
    blend: clamp(fish.behavior.blend + realDelta / 1.8, 0, 1),
  };
  const allowForage = forageEligible(index) && speciesCanBottomFeed(fish.seed);
  if (!allowForage && behavior.current === "forage") {
    behavior = { current: "cruise", previous: "forage", blend: 0, ageSeconds: 0, ageRealSeconds: 0 };
  }
  const candidate = selectBehavior({ ...fish, drives, behavior }, state, traits, allowForage);
  // Arrivals after a long absence share a zero clock. Give each its
  // own persistence. Preserve the real-time minimum under fast biology.
  const patience = 0.62 + (1 - traits.activity) * 0.55 + sampleRange(fish.seed, 8724, 0, 0.27);
  const settled = behavior.ageSeconds >= MIN_BEHAVIOR_SIM_SECONDS * patience
    && behavior.ageRealSeconds >= MIN_BEHAVIOR_REAL_SECONDS
    && behavior.blend >= 1;
  if (candidate !== behavior.current && settled) {
    behavior = {
      current: candidate,
      previous: behavior.current,
      blend: 0,
      ageSeconds: 0,
      ageRealSeconds: 0,
    };
  }

  const fishWithBehavior = { ...fish, drives, behavior };
  const activityFrame = tickFishActivity(fishWithBehavior, index, state, realDelta, {
    traits,
    affinities,
    bubbles,
    school,
  });
  const glassFrame = tickVoluntaryGlassVisit(
    { ...fishWithBehavior, activity: activityFrame.activity, attention: activityFrame.attention },
    index,
    state,
    activityFrame.target,
    realDelta,
  );
  const target = glassFrame.target;
  const attention = activityFrame.attention;
  const relationshipFish = glassFrame.fish;
  const hungerRelief = target?.forageSearching
    ? deltaHours * 0.018 * (1 + (target.peck ?? 0) * 0.35)
    : 0;
  const fedDrives = hungerRelief > 0
    ? { ...drives, hunger: clamp(drives.hunger - hungerRelief, DRIVE_MINIMUM, DRIVE_MAXIMUM) }
    : drives;

  // In this tick a chaser still sees the old snapshot. Stop responding
  // to its sprint as soon as the glass catches this swimmer's attention.
  const evasion = attention || target.touchReact ? null : chaseEvasionForFish(fishWithBehavior, state);
  // Position stores the visible strike, but locomotion owns the undipped
  // trajectory. Carry the applied offset explicitly: re-deriving it from a new
  // phase/contact gate can erase it or apply the same plunge twice.
  const priorDip = Math.max(0, fish.forageDip ?? 0);
  const swimmingFish = priorDip > 0 ? { ...fish, y: fish.y - priorDip } : fish;
  const steered = steerActivityVelocity(swimmingFish, target, {
    realDelta,
    motionScale,
    behaviorBlend: behavior.blend,
    evasion,
    traits,
    activity: activityFrame.activity.current,
    passing: target.schoolTarget ? 0 : passingBias(fish, index, space, traits),
    spacing: !evasion && !target.glassVisit && !target.playfulChase && (target.bubbleTarget || target.schoolTarget
      || ["drifting-inspect", "open-water-wander", "cruise"].includes(activityFrame.activity.current))
      ? bodySpacing(fish, index, space, traits) : null,
  });
  const { swim } = steered;
  let { vx, vy } = steered;

  const halfWidth = fishSpriteWidth(fish) / 2;
  let x = fish.x + vx * realDelta;
  let y = swimmingFish.y + vy * realDelta;

  const inset = clamp(fish.x, halfWidth, state.cols - halfWidth);
  if (inset !== fish.x) {
    // A fry resting near the glass can grow several sizes offline. Ease
    // the larger body back into view without teleporting or reversing it.
    const side = Math.sign(inset - fish.x);
    const speed = Math.max(0.7, side * vx);
    vx = side * Math.min(speed, Math.abs(inset - fish.x) / realDelta);
    x = fish.x + vx * realDelta;
  } else if (x < halfWidth || x > state.cols - halfWidth) {
    x = clamp(x, halfWidth, state.cols - halfWidth);
    vx = (x - fish.x) / realDelta;
  }

  const poseTarget = evasion ? { choreography: choreographyFor(state, "playful-chase") } : target;
  const visual = tickVisualPose(fish, vx, vy, realDelta, poseTarget, traits);
  const posedVy = vy;
  const posedFish = { ...fish, visual };
  const minimumY = surfaceSafeY(posedFish, state, x);
  // A grazing fish works against the substrate itself, not against the swimming
  // envelope: the envelope keeps a fish crossing open water clear of terrain,
  // and applying it to feeding is what held one a row above its own debris.
  const grazing = Boolean(target.forageGrazing);
  const maximumY = grazing
    ? substrateGrazeY(posedFish, state, x, index)
    : swimmingFloor(posedFish, state, x, index);

  if (swimmingFish.y < minimumY || swimmingFish.y > maximumY) {
    // Bounds can move over a fish when it grows, turns near the sand, or stops
    // feeding. Swim back into the new envelope; a hard clamp used to lift a
    // departing grazer by almost three rows in one frame.
    const destination = clamp(swimmingFish.y, minimumY, maximumY);
    const direction = Math.sign(destination - swimmingFish.y);
    const returnSpeed = Math.min(0.65, Math.abs(destination - swimmingFish.y) * 4);
    vy += (direction * returnSpeed - vy) * (1 - Math.exp(-realDelta * 4));
    vy = direction * Math.max(0, direction * vy);
    const distance = Math.abs(destination - swimmingFish.y);
    // Follow sub-pixel terrain changes exactly. Larger envelope changes still
    // take a bounded swim, including growth and leaving the feeding posture.
    y = distance <= 0.65 * realDelta ? destination
      : swimmingFish.y + direction * Math.min(distance, Math.abs(vy) * realDelta);
    vy = (y - swimmingFish.y) / realDelta;
  } else if (y < minimumY || y > maximumY) {
    // Slide along a boundary. Reversing the full vertical velocity on
    // contact made a chasing fish bounce and pitch away before it moved.
    y = clamp(y, minimumY, maximumY);
    vy = (y - swimmingFish.y) / realDelta;
  }

  // A strike remains a fast, authored displacement. An interrupted strike
  // settles back without adding another plunge or snapping its offset away.
  const forageDip = target.forageSearching
    ? Math.max(0, target.peckDisplacement ?? 0)
    : Math.max(0, priorDip - realDelta * 1.5);
  y += forageDip;

  const finalVisual = posedVy === vy ? visual
    : tickVisualPose(fish, vx, vy, realDelta, poseTarget, traits);
  let activity = activityFrame.activity;
  if (target.peck > 0 && !Number.isFinite(activity.contactX)) {
    const mouth = fishMouthPosition({ ...fish, x, y, visual: finalVisual }, state, index);
    activity = { ...activity, contactX: mouth.x, contactY: fishSubstrateY(fish, state, mouth.x, index) };
  }

  // A first-order lag on the signed projection lets the tail swing through
  // a reversal even when the fish changes its mind partway through a turn.
  const pose = turnPose({ visual: finalVisual });
  const projected = pose.facing * pose.widthScale;
  const previous = fish.swim?.tailHeading ?? fish.visual?.facing ?? pose.facing;
  swim.tailHeading = previous + (projected - previous) * (1 - Math.exp(-realDelta * (5 + traits.activity * 3)));

  const history = {
    ...fish.history,
    socialMemory: (fish.history.socialMemory ?? []).map((entry) => ({ ...entry })),
    sociabilityDrift: clamp(
      fish.history.sociabilityDrift + realDelta * (engagement > 0 ? engagement * 0.0000012 : -0.00000002),
      0,
      0.12,
    ),
  };

  return {
    ...relationshipFish,
    x,
    y,
    vx,
    vy,
    forageDip,
    drives: fedDrives,
    history,
    behavior,
    activity,
    // The response this fish is giving to the last disturbance it noticed.
    // Transient, one per fish, never serialised.
    attention,
    visual: finalVisual,
    swim,
  };
}

export function tick(state, dt) {
  const realDelta = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.25);
  if (realDelta <= 0) return state;
  const timeScale = clamp(state.settings.timeScale, 1, 604800);
  const simDelta = realDelta * timeScale;
  const timeOfDayHours = (state.timeOfDayHours + simDelta / 3600) % 24;
  const daylight = daylightFactor(timeOfDayHours);
  const motionScale = 0.43 + daylight * 0.57;
  // Capture where an actual responder last met the viewer before the short-lived
  // stimulus list ages. This remains transient relationship context and never
  // becomes a persistent event log.
  const tracked = trackViewerRegions(state);
  // Interaction events age on the real-time clock and are dropped the instant
  // they are spent, so the transient lists never outlive the gesture. What the
  // water that is still moving has left behind it - sand lifted off the bottom,
  // a patch of surface still breaking - is derived from the same lists
  // immediately afterwards, so a consequence is exactly one frame behind the
  // disturbance that caused it and can never outlive its own duration.
  const aged = ageInteractionEvents(tracked, realDelta);
  const events = { ...aged, stimuli: chainEnvironmentStimuli(tracked, aged) };
  // Long-horizon world state - aquarium age, plant growth, and every discrete
  // historical event - is owned by one shared resolver so live accelerated
  // simulation and offline catch-up cannot drift apart. It runs on the full
  // simulated span, deliberately unlike the drive/behaviour clocks below.
  const advanced = advanceAquariumHistory(tracked, simDelta / 86400);
  const context = {
    ...advanced,
    elapsedRealSeconds: state.elapsedRealSeconds + realDelta,
    elapsedSimSeconds: state.elapsedSimSeconds + simDelta,
    timeOfDayHours,
    ...events,
  };
  // Read a single snapshot, never the already-moved half of the cast.
  const space = context.individuals.map((fish, index) => ({
    x: fish.x, y: fish.y, vx: fish.vx,
    radius: fishSpriteWidth(fish) / 2,
    depth: individualVisualDepth(fish, index, context),
  }));
  const school = tickSchool(context, realDelta, motionScale, space);
  // One tank-wide relationship opportunity decides whether a familiar fish
  // initiates a quiet glass visit. The visit then rides as a steering overlay;
  // normal biological activity and direct touch attention remain authoritative.
  const activityContext = prepareVoluntaryGlassVisits({ ...context, school });
  const bubbles = createBubbleWorldRecords(activityContext);
  const movedIndividuals = activityContext.individuals.map((fish, index) =>
    tickIndividual(fish, index, activityContext, school, bubbles, space, realDelta, simDelta, motionScale),
  );
  const individuals = updateSocialMemories(movedIndividuals, realDelta)
    .map((fish, index) => tickFishExhale(fish, index, context, realDelta));

  return {
    ...context,
    school,
    individuals,
  };
}