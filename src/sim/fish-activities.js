import { livingWorldRecords } from './living-world.js';
import { TOUCH_FLOOR_ROWS, WATERLINE_ROWS } from "./config.js";
import { clamp, traitsFromSeed } from "./entities.js";
import { plantGroundY, plantDepthScale } from "./habitat-depth.js";
import { sceneTuning } from "./choreography-tuning.js";
import { chasePhase, choreographyFor } from "./fish-choreography.js";
import { fishSpriteWidth } from "./fish-growth.js";
import { fishShoals } from "./fish-roster.js";
import {
  HOLD_PHASES,
  ageAttention,
  attentionFocus,
  attentionInvestigates,
  attentionStandoff,
  holdPhase,
  shapeTargetForAttention,
} from "./attention.js";
import {
  CONSEQUENCE_VISIBLE_AMPLITUDE,
  dominantStimulus,
  environmentStimuli,
  perceivesStimulus,
  stimulusSalience,
  substrateSiltAmplitude,
  surfaceBreakAmplitude,
} from "./interaction-events.js";
import {
  MAX_FISH_PITCH_DEGREES,
  forageActivity,
  forageEligible,
  substrateGrazeY,
  substrateSafeY,
  swimmingFloor,
  surfaceSafeY,
} from "./fish-motion.js";
import {
  affinitiesFromSeed,
  familiarityFor,
  pairCompatibility,
} from "./fish-personality.js";
import {
  plantGrowthState,
  plantHeight,
  plantLifecycle,
  plantSpecies,
} from "./plants.js";
import { mix32, sample01, sampleRange, sampleSigned } from "./prng.js";

const TAU = Math.PI * 2;

// Plant weave is a short deterministic route, not a timer animation. The
// activity stores only a bounded cursor into this five-leg route plus the age
// at which the current leg began. Every waypoint is reconstructed from fish +
// plant identity, so no path history or per-frame route data can accumulate.
export const WEAVE_ROUTE_STAGE_COUNT = 5;
const WEAVE_ROUTE_LAST_STAGE = WEAVE_ROUTE_STAGE_COUNT - 1;
const WEAVE_ARRIVAL_RADIUS = 0.62;
const WEAVE_MIN_CLEARANCE_COLUMNS = 1.6;
const WEAVE_MAX_CLEARANCE_COLUMNS = 2.55;
const WEAVE_EMERGE_EXTRA_COLUMNS = 1.65;
// A valid weave is allowed to outlive its ordinary activity dwell while it
// physically finishes the route. This is only a pathological-stall escape:
// ordinary completion is still the final reached emergence waypoint.
const WEAVE_ROUTE_FAILURE_SECONDS = 120;
const WEAVE_LEG_DIAGNOSTIC_TIMEOUT_SECONDS_MIN = 11;
const WEAVE_LEG_DIAGNOSTIC_TIMEOUT_SECONDS_MAX = 14;
// The follower spends the tail of its own dwell visibly leaving its rear
// slot. Selection remains unchanged afterward, so social/chase frequency is
// not distorted merely to make the sentence legible.
const INDIVIDUAL_FOLLOW_PEEL_SECONDS = 3.2;

// Investigation and shelter share a tiny three-beat visit cursor. The cursor is
// bounded activity-local state, not a path: 0 is arrival, 1 is the local beat,
// and 2 is the deliberate departure. Plant weave owns its separate five-leg
// spatial route and is intentionally untouched by this Phase 7.5 vocabulary.
const PLANT_VISIT_LAST_STAGE = 2;
const PLANT_VISIT_ARRIVAL_RADIUS = 0.7;

// Reach of a single school member's company, and how many such neighbors add
// up to full engagement, so one passing stray is not a whole school.
const SCHOOL_CONTACT_RADIUS = 4.6;
const SCHOOL_CONTACT_SATURATION = 2;

export const BEHAVIORS = Object.freeze(["cruise", "explore", "social", "forage", "rest"]);

// What a shoaling species adds to joining the school, over following one
// companion or cruising beside a friend. It is applied inside the social
// behaviour rather than instead of it, so a ribbed-dart still forms individual
// relationships - it just answers a sociable mood by finding the school.
const SHOALING_FOLLOW_UTILITY = 0.45;

export const ACTIVITIES = Object.freeze({
  cruise: "cruise",
  wander: "open-water-wander",
  plantInvestigate: "plant-investigate",
  plantWeave: "plant-weave",
  bubbleInvestigate: "bubble-investigate",
  surfaceInvestigate: "surface-investigate",
  schoolFollow: "school-follow",
  individualFollow: "individual-follow",
  companionCruise: "companion-cruise",
  playfulChase: "playful-chase",
  substrateSearch: "substrate-search",
  openWaterRest: "open-water-rest",
  plantShelter: "plant-shelter",
  touchReact: "touch-react",
  // Appended last on purpose: activity salts are derived from position in this
  // list, so inserting anywhere else would reroll every existing fish's dwell
  // times. A new fish is never *chosen* into this activity - it is the transient
  // state a Phase 3 arrival is created in, and it exits into ordinary explore.
  arrivalEnter: "arrival-enter",
  driftingInspect: "drifting-inspect",
});

const ACTIVITY_LIST = Object.freeze(Object.values(ACTIVITIES));
const ACTIVITY_BEHAVIOR = Object.freeze({
  [ACTIVITIES.cruise]: "cruise",
  [ACTIVITIES.wander]: "explore",
  [ACTIVITIES.plantInvestigate]: "explore",
  [ACTIVITIES.plantWeave]: "explore",
  [ACTIVITIES.bubbleInvestigate]: "explore",
  [ACTIVITIES.surfaceInvestigate]: "explore",
  [ACTIVITIES.schoolFollow]: "social",
  [ACTIVITIES.individualFollow]: "social",
  [ACTIVITIES.companionCruise]: "social",
  [ACTIVITIES.playfulChase]: "social",
  [ACTIVITIES.substrateSearch]: "forage",
  [ACTIVITIES.openWaterRest]: "rest",
  [ACTIVITIES.plantShelter]: "rest",
  [ACTIVITIES.arrivalEnter]: "explore",
  [ACTIVITIES.driftingInspect]: "explore",
});

// How absorbed a fish is in each activity - how much it costs to interrupt it.
// A wandering fish has nothing to put down; a fish with its mouth in the sand,
// a sheltering fish or a fish halfway through a chase does. Attention scoring
// reads this so that a disturbance pulls the fish that were free to look, and
// leaves the ones that were in the middle of something to finish it first.
const ACTIVITY_COMMITMENT = Object.freeze({
  [ACTIVITIES.cruise]: 0.18,
  [ACTIVITIES.wander]: 0.2,
  [ACTIVITIES.plantInvestigate]: 0.46,
  [ACTIVITIES.plantWeave]: 0.5,
  [ACTIVITIES.bubbleInvestigate]: 0.54,
  [ACTIVITIES.surfaceInvestigate]: 0.48,
  [ACTIVITIES.schoolFollow]: 0.42,
  [ACTIVITIES.individualFollow]: 0.44,
  [ACTIVITIES.companionCruise]: 0.46,
  [ACTIVITIES.playfulChase]: 0.68,
  [ACTIVITIES.substrateSearch]: 0.72,
  [ACTIVITIES.openWaterRest]: 0.66,
  [ACTIVITIES.plantShelter]: 0.78,
  // Already answering, and an arrival swimming into the tank for the first time
  // is not available to be interrupted at all.
  [ACTIVITIES.touchReact]: 0,
  [ACTIVITIES.arrivalEnter]: 1,
  [ACTIVITIES.driftingInspect]: 0.5,
});

export function activityCommitment(activity) {
  return ACTIVITY_COMMITMENT[activity] ?? 0.3;
}

export const DWELL_SECONDS = Object.freeze({
  [ACTIVITIES.cruise]: [6, 18, 28],
  [ACTIVITIES.wander]: [7, 18, 30],
  // Long enough for approach -> stable inspection -> physically reached retreat.
  [ACTIVITIES.plantInvestigate]: [6, 24, 32],
  [ACTIVITIES.plantWeave]: [8, 55, 70],
  [ACTIVITIES.bubbleInvestigate]: [5, 12, 21],
  [ACTIVITIES.surfaceInvestigate]: [6, 12, 20],
  [ACTIVITIES.schoolFollow]: [7, 17, 28],
  [ACTIVITIES.individualFollow]: [7, 16, 26],
  [ACTIVITIES.companionCruise]: [8, 20, 34],
  // The dwell has to outlast CHASE_BREAK_SECONDS or the activity is reselected
  // before the chaser ever breaks off, and the close-then-separate arc - the
  // whole reason a chase reads as a chase - is never drawn. The floor sits
  // above the break with room for the glide that follows it.
  [ACTIVITIES.playfulChase]: [4.2, 7.4, 9.6],
  [ACTIVITIES.substrateSearch]: [7, 18, 30],
  [ACTIVITIES.openWaterRest]: [9, 24, 40],
  [ACTIVITIES.plantShelter]: [11, 30, 50],
  [ACTIVITIES.touchReact]: [0, 3.2, 3.2],
  [ACTIVITIES.arrivalEnter]: [4.5, 9, 14],
  [ACTIVITIES.driftingInspect]: [5, 10, 15],
});

function positiveModulo(value, modulus) {
  return ((value % modulus) + modulus) % modulus;
}

// How much of an authored strike rotation the pitch ceiling actually leaves.
// Nose-down rotation is bounded at MAX_FISH_PITCH_DEGREES for every fish, and
// the feeding lean has already spent most of it. Exported because anything that
// wants to pose a strike - the feeding measurement tool, the choreography lab's
// editor bounds - has to compose the pair the same way the tank does.
export function peckRotationHeadroom(grazeDegrees, peckDegrees) {
  const graze = Math.max(0, Number.isFinite(grazeDegrees) ? grazeDegrees : 0);
  const peck = Math.max(0, Number.isFinite(peckDegrees) ? peckDegrees : 0);
  return Math.min(peck, Math.max(0, MAX_FISH_PITCH_DEGREES - graze));
}

function safeNormalize(x, y, fallbackX = 1, fallbackY = 0) {
  const length = Math.hypot(x, y);
  if (length < 0.00001) return { x: fallbackX, y: fallbackY };
  return { x: x / length, y: y / length };
}

function spriteHalfWidth(fish) {
  return fishSpriteWidth(fish) / 2;
}

function activitySalt(activity) {
  return 8000 + Math.max(0, ACTIVITY_LIST.indexOf(activity)) * 29;
}

function activityDwell(fish, activity) {
  const [minimum, maximumLow, maximumHigh] = DWELL_SECONDS[activity] ?? [5, 14, 24];
  return {
    minimum: sampleRange(fish.seed, activitySalt(activity), minimum * 0.9, minimum * 1.1),
    maximum: sampleRange(fish.seed, activitySalt(activity) + 1, maximumLow, maximumHigh),
  };
}

export function defaultActivityForBehavior(behavior) {
  if (behavior === "explore") return ACTIVITIES.wander;
  if (behavior === "social") return ACTIVITIES.schoolFollow;
  if (behavior === "forage") return ACTIVITIES.substrateSearch;
  if (behavior === "rest") return ACTIVITIES.openWaterRest;
  return ACTIVITIES.cruise;
}

export function createActivityState(current = ACTIVITIES.cruise, previous = current) {
  return {
    current,
    previous,
    ageRealSeconds: 0,
    targetType: null,
    targetId: null,
    targetX: null,
    targetY: null,
    // Spatial route progress for plant weave. These two scalars are ignored by
    // every other activity and reset whenever a fresh activity is selected.
    weaveStage: 0,
    weaveStageStartedAt: 0,
    // Three bounded beats used only by plant investigation and shelter.
    plantVisitStage: 0,
    plantVisitStageStartedAt: 0,
    // Surface arrival is physical; only the short probe hold is timed.
    surfaceStage: 0,
    surfaceStageStartedAt: 0,
    // The two strikes that last put a mouth in the sand, by their own event
    // seeds. Silt is something a strike did, so the tail it leaves has to
    // belong to one - and a tail outlives the peck that raised it by half a
    // second, long enough for the fish to lift its nose. Deciding the tail from
    // the contact of the moment instead drew puffs for strikes that never
    // landed.
    //
    // Two rather than one because close peck pairs overlap: the previous
    // strike's silt is still rising when the next one lands, and the next one's
    // own tail does not begin until a third of the way through it. Remembering
    // only the newest would blank the older tail for those two frames. This is
    // contact history: two event seeds and their world-space release points.
    // The renderer reads the same ones the tick wrote.
    contactSeed: null,
    priorContactSeed: null,
    contactX: null,
    contactY: null,
    priorContactX: null,
    priorContactY: null,
  };
}

function normalizedActivity(fish) {
  const source = fish.activity;
  const fallback = defaultActivityForBehavior(fish.behavior?.current);
  const current = ACTIVITY_LIST.includes(source?.current) || source?.current === ACTIVITIES.touchReact
    ? source.current
    : fallback;
  return {
    current,
    previous: typeof source?.previous === "string" ? source.previous : current,
    ageRealSeconds: Math.max(0, Number.isFinite(source?.ageRealSeconds) ? source.ageRealSeconds : 0),
    targetType: typeof source?.targetType === "string" ? source.targetType : null,
    targetId: typeof source?.targetId === "string" || Number.isSafeInteger(source?.targetId)
      ? source.targetId
      : null,
    targetX: Number.isFinite(source?.targetX) ? source.targetX : null,
    targetY: Number.isFinite(source?.targetY) ? source.targetY : null,
    weaveStage: Number.isInteger(source?.weaveStage)
      ? clamp(source.weaveStage, 0, WEAVE_ROUTE_LAST_STAGE)
      : 0,
    weaveStageStartedAt: Number.isFinite(source?.weaveStageStartedAt)
      ? Math.max(0, source.weaveStageStartedAt)
      : 0,
    plantVisitStage: Number.isInteger(source?.plantVisitStage)
      ? clamp(source.plantVisitStage, 0, PLANT_VISIT_LAST_STAGE)
      : 0,
    plantVisitStageStartedAt: Number.isFinite(source?.plantVisitStageStartedAt)
      ? Math.max(0, source.plantVisitStageStartedAt)
      : 0,
    surfaceStage: Number.isInteger(source?.surfaceStage) ? clamp(source.surfaceStage, 0, 2) : 0,
    surfaceStageStartedAt: Number.isFinite(source?.surfaceStageStartedAt)
      ? Math.max(0, source.surfaceStageStartedAt) : 0,
    contactSeed: Number.isSafeInteger(source?.contactSeed) ? source.contactSeed : null,
    priorContactSeed: Number.isSafeInteger(source?.priorContactSeed) ? source.priorContactSeed : null,
    contactX: Number.isFinite(source?.contactX) ? source.contactX : null,
    contactY: Number.isFinite(source?.contactY) ? source.contactY : null,
    priorContactX: Number.isFinite(source?.priorContactX) ? source.priorContactX : null,
    priorContactY: Number.isFinite(source?.priorContactY) ? source.priorContactY : null,
  };
}

function activityMatchesBehavior(activity, behavior) {
  return ACTIVITY_BEHAVIOR[activity] === behavior;
}

export function schoolSummary(school, state) {
  if (!school?.length) {
    return { x: state.cols / 2, y: state.rows / 2, vx: 0.2, vy: 0 };
  }
  const total = school.reduce((sum, fish) => ({
    x: sum.x + fish.x,
    y: sum.y + fish.y,
    vx: sum.vx + fish.vx,
    vy: sum.vy + fish.vy,
  }), { x: 0, y: 0, vx: 0, vy: 0 });
  return {
    x: total.x / school.length,
    y: total.y / school.length,
    vx: total.vx / school.length,
    vy: total.vy / school.length,
  };
}

// A curious fish notices what has recently changed. Phase 3 gives it two more
// things to notice: a shoot that was not there last week, and a rare plant that
// is doing its slow glowing thing again. Both raise utility; neither commands
// anybody. A plant-lover may cross the tank for a new seedling while a
// bubble-obsessed wanderer never looks at it, which is the whole point of
// Phase 2 deciding who cares.
export function plantGrowthNovelty(plant) {
  const species = plantSpecies(plant);
  const growth = plantGrowthState(plant, species);
  const lifecycle = plantLifecycle(plant, species, growth);
  const bloom = lifecycle.active ? 0.32 + lifecycle.intensity * 0.28 : 0;
  const ageDays = Math.max(0, Number.isFinite(plant.ageDays) ? plant.ageDays : 0);
  if (growth.currentStage <= 0) {
    // A brand new specimen has revealed no structural stage yet, so the old
    // stage-based window returned nothing for exactly the plants that are most
    // novel. A true seedling gets its own short window instead.
    const seedlingWindow = Math.max(1.5, species.growthStepDays * 0.9);
    return Math.max(bloom, clamp(1 - ageDays / seedlingWindow, 0, 1));
  }
  const revealDay = growth.currentStage * species.growthStepDays;
  const ageSinceReveal = Math.max(0, ageDays - revealDay);
  const windowDays = Math.max(0.75, species.growthStepDays * 0.42);
  return Math.max(bloom, clamp(1 - ageSinceReveal / windowDays, 0, 1));
}

export function favoritePlantScore(fishSeed, plant) {
  const seed = mix32((fishSeed >>> 0) ^ Math.imul(plant.seed >>> 0, 0x85ebca6b));
  const species = plantSpecies(plant);
  const layerBias = species.layer === "foreground" ? 0.08 : species.layer === "midground" ? 0.04 : 0;
  return clamp(sampleRange(seed, 8100, 0.08, 0.94) + layerBias, 0, 1);
}

function suitablePlant(plant, { shelter = false } = {}) {
  const height = plantHeight(plant);
  if (!Number.isFinite(plant.x) || !Number.isFinite(height)) return false;
  if (shelter) return plant.layer === "foreground" && height >= 2.4;
  return height >= 1.25;
}

function nearbyFishCount(state, worldX, worldY, radius, selfSeed) {
  let count = 0;
  for (const fish of state.individuals ?? []) {
    if (fish.seed === selfSeed) continue;
    if (Math.hypot(fish.x - worldX, fish.y - worldY) < radius) count += 1;
  }
  return count;
}

export function plantTargetPosition(fish, plant, state, {
  shelter = false,
  alternateSide = false,
} = {}) {
  const height = plantHeight(plant);
  const pairSeed = mix32((fish.seed >>> 0) ^ Math.imul(plant.seed >>> 0, 0xc2b2ae35));
  const side = (sample01(pairSeed, 8110) < 0.5 ? -1 : 1) * (alternateSide ? -1 : 1);
  const sideDistance = shelter
    ? sampleRange(pairSeed, 8111, 0.55, 1.05)
    : sampleRange(pairSeed, 8111, 0.72, 1.38);
  const fraction = shelter
    ? sampleRange(pairSeed, 8112, 0.22, 0.39)
    : sampleRange(pairSeed, 8112, 0.43, 0.72);
  const halfWidth = spriteHalfWidth(fish);
  const x = clamp(plant.x + side * sideDistance, halfWidth, state.cols - halfWidth);
  const top = surfaceSafeY(fish, state, x);
  const bottom = swimmingFloor(fish, state, x);
  const rawY = plantGroundY(state, plant) - height * plantDepthScale(plant) * fraction;
  return {
    x,
    y: clamp(rawY, Math.min(top, bottom), Math.max(top, bottom)),
  };
}

function selectPlantTarget(fish, state, traits, affinities, { shelter = false } = {}) {
  let best = null;
  for (const plant of state.plants ?? []) {
    if (!suitablePlant(plant, { shelter })) continue;
    const point = plantTargetPosition(fish, plant, state, { shelter });
    const distance = Math.hypot(point.x - fish.x, point.y - fish.y);
    const favorite = favoritePlantScore(fish.seed, plant);
    const novelty = shelter ? 0 : plantGrowthNovelty(plant) * traits.curiosity;
    const socialProof = (1 - traits.boldness)
      * Math.min(2, nearbyFishCount(state, point.x, point.y, 3.2, fish.seed)) * 0.07;
    const score = favorite * (shelter ? 0.58 : 0.42)
      + novelty * 0.3
      + affinities.plant * 0.16
      + socialProof
      - distance / Math.max(8, state.cols) * 0.42;
    if (!best || score > best.score || (score === best.score && plant.seed < best.plant.seed)) {
      best = { plant, point, score };
    }
  }
  return best;
}

function weaveClearanceColumns(fish) {
  return clamp(
    spriteHalfWidth(fish) * 0.48 + 0.65,
    WEAVE_MIN_CLEARANCE_COLUMNS,
    WEAVE_MAX_CLEARANCE_COLUMNS,
  );
}

function secondWeavePlant(fish, first, state) {
  // A second stem only helps the read if there is room for the fish centre to
  // clear one plant before it threads toward the next. Picking the nearest
  // specimen regardless of body size made two mathematically different sides
  // collapse into the same on-screen body footprint.
  const clearance = weaveClearanceColumns(fish);
  const halfWidth = spriteHalfWidth(fish);
  const outwardRoom = clearance + WEAVE_EMERGE_EXTRA_COLUMNS;
  const minimumDistance = clearance * 2 + 0.8;
  const maximumDistance = Math.max(8, state.cols * 0.2);
  const idealDistance = Math.min(maximumDistance, minimumDistance + 2.7);
  const candidates = (state.plants ?? [])
    .filter((plant) => plant.seed !== first.seed && suitablePlant(plant))
    .map((plant) => ({
      plant,
      distance: Math.abs(plant.x - first.x),
      preference: favoritePlantScore(fish.seed, plant),
    }))
    .filter((candidate) => {
      if (candidate.distance < minimumDistance || candidate.distance > maximumDistance) return false;
      const travelSide = Math.sign(candidate.plant.x - first.x) || 1;
      const emergeX = candidate.plant.x + travelSide * outwardRoom;
      return emergeX >= halfWidth && emergeX <= state.cols - halfWidth;
    })
    .sort((left, right) => (
      (Math.abs(left.distance - idealDistance) - left.preference * 1.6)
        - (Math.abs(right.distance - idealDistance) - right.preference * 1.6)
      || left.plant.seed - right.plant.seed
    ));
  return candidates[0]?.plant ?? null;
}

function sizeInterest(sizeClass) {
  if (sizeClass === "jumbo") return 1;
  if (sizeClass === "large") return 0.78;
  if (sizeClass === "normal") return 0.34;
  return 0.08;
}

// What a burst of air shaken out of the gravel is worth against the columns
// that have been rising all day. It is the freshest thing in the tank and the
// only one that was not there a moment ago, and without an edge of some kind
// the twenty ordinary bubbles always outvote it and the released burst is
// investigable in name only - which is the dead end section 11.2 names. It is
// an edge rather than a summons: the fish still has to be exploring, still has
// to be within reach, and a fish with no taste for bubbles still ignores it.
const RELEASED_BUBBLE_INTEREST = 0.62;

function selectBubbleTarget(fish, state, traits, affinities, bubbles) {
  const radius = Math.min(state.cols * 0.38, 18);
  let best = null;
  for (const bubble of bubbles ?? []) {
    if (bubble.phase !== "rise"
      || !["stream", "isolated", "touch"].includes(bubble.kind)) continue;
    const distance = Math.hypot(bubble.worldX - fish.x, bubble.worldY - fish.y);
    if (!Number.isFinite(distance) || distance > radius) continue;
    const crowding = (state.individuals ?? []).filter((other) => (
      other.seed !== fish.seed
      && other.activity?.current === ACTIVITIES.bubbleInvestigate
      && (other.activity.targetId === bubble.id
        || Math.abs((other.activity.targetX ?? other.x) - bubble.worldX) < 5)
    )).length;
    const socialProof = (1 - traits.boldness)
      * Math.min(2, nearbyFishCount(state, bubble.worldX, bubble.worldY, 2.8, fish.seed)) * 0.09;
    const score = sizeInterest(bubble.sizeClass) * 0.48
      + affinities.bubble * 0.24
      + socialProof
      + (bubble.kind === "touch" ? RELEASED_BUBBLE_INTEREST : 0)
      - distance / radius * 0.46
      // Another bubble in the same column occupies the same swimming space.
      - crowding * (0.72 + (1 - traits.sociability) * 0.64);
    if (!best || score > best.score || (score === best.score && bubble.id < best.bubble.id)) {
      best = { bubble, score };
    }
  }
  return best;
}

// What a patch of surface still breaking is worth to a fish that can see it.
// Enough that a surface-inclined fish goes, not so much that the whole upper
// half of the cast turns into an audience.
const SURFACE_BREAK_INTEREST = 0.5;

// How far a grazing fish's patch is pulled onto a fresh cloud of silt, at the
// moment the water is disturbed and before the cloud settles. Under one, so the
// route sweeps rather than parks.
const SILT_FORAGE_PULL = 0.85;

/** The nearest live consequence of the given kind, or null. */
function nearestConsequence(state, fish, source) {
  let best = null;
  for (const stimulus of environmentStimuli(state, source)) {
    if (!perceivesStimulus(fish, stimulus)) continue;
    const distance = Math.hypot(stimulus.x - fish.x, stimulus.y - fish.y);
    if (!best || distance < best.distance) best = { ...stimulus, distance };
  }
  return best;
}

/**
 * How strongly that consequence reaches this fish, 0..1: near, and still there
 * to be seen.
 *
 * "Still there" is the consequence's own visible envelope rather than its
 * stimulus life, and the difference is the whole point. A substrate release
 * lasts eighteen seconds because the air it freed is still rising; the sand it
 * lifted is down again in three and a half. Scoring the lean on the release
 * left a grazing fish creeping toward a cloud that had settled fourteen seconds
 * earlier - steering at nothing, which is exactly what an aquarium with no UI
 * cannot afford to have anything doing.
 */
function consequenceReach(state, fish, source) {
  const stimulus = nearestConsequence(state, fish, source);
  if (!stimulus) return 0;
  return clamp(1 - stimulus.distance / Math.max(1, stimulus.radius), 0, 1)
    * consequenceAmplitude(stimulus);
}

/** What there is to see of this consequence, on the same envelope it is drawn on. */
function consequenceAmplitude(stimulus) {
  if (stimulus.source === "substrate-release") return substrateSiltAmplitude(stimulus);
  if (stimulus.source === "surface-break") return surfaceBreakAmplitude(stimulus);
  return clamp(stimulusSalience(stimulus) / Math.max(0.01, stimulus.intensity), 0, 1);
}

/** Whether a viewer could still see it, and therefore whether a fish may act on it. */
function consequenceIsVisible(stimulus) {
  return Boolean(stimulus) && consequenceAmplitude(stimulus) >= CONSEQUENCE_VISIBLE_AMPLITUDE;
}

export function preferredCompanion(fish, index, state, traits = traitsFromSeed(fish.seed, fish.history)) {
  let best = null;
  for (let otherIndex = 0; otherIndex < (state.individuals?.length ?? 0); otherIndex += 1) {
    const other = state.individuals[otherIndex];
    if (otherIndex === index || other.seed === fish.seed) continue;
    const familiarity = familiarityFor(fish, other.seed);
    const compatibility = pairCompatibility(fish.seed, other.seed);
    const distance = Math.hypot(other.x - fish.x, other.y - fish.y);
    const score = familiarity * 0.9
      + compatibility * 0.34
      + traits.sociability * 0.1
      - distance / Math.max(10, state.cols) * 0.16;
    if (!best || score > best.score || (score === best.score && other.seed < best.fish.seed)) {
      best = { fish: other, index: otherIndex, familiarity, compatibility, distance, score };
    }
  }
  return best;
}

function selectionNoise(fish, state, activity) {
  const period = sampleRange(fish.seed, activitySalt(activity) + 4, 11, 19);
  const offset = sampleRange(fish.seed, activitySalt(activity) + 5, 0, period);
  const epoch = Math.floor((state.elapsedRealSeconds + offset) / period);
  return sampleRange(fish.seed, activitySalt(activity) + 10 + positiveModulo(epoch, 97), -0.035, 0.035);
}

function waypointFor(fish, index, state, traits, affinities, purpose) {
  const salt = purpose === "rest" ? 8300 : purpose === "surface" ? 8340 : 8320;
  const bucketLength = sampleRange(fish.seed, salt, 14, 24);
  const epoch = Math.floor((state.elapsedRealSeconds + sampleRange(fish.seed, salt + 1, 0, bucketLength)) / bucketLength);
  const waypointSeed = mix32((fish.seed >>> 0) ^ Math.imul(epoch + 1, 0x9e3779b1));
  const halfWidth = spriteHalfWidth(fish);
  const x = sampleRange(waypointSeed, salt + 2, halfWidth, state.cols - halfWidth);
  const top = surfaceSafeY(fish, state, x);
  const bottom = swimmingFloor(fish, state, x, index);
  if (purpose === "surface") return { x, y: top };
  const randomDepth = sample01(waypointSeed, salt + 3);
  const range = 0.38 + affinities.wander * 0.62;
  const depth = purpose === "rest"
    ? clamp(traits.preferredDepth * 0.55 + 0.34, 0.42, 0.86)
    : clamp(traits.preferredDepth * (1 - range) + randomDepth * range, 0.06, 0.94);
  return { x, y: top + Math.max(0, bottom - top) * depth };
}

function choice(activity, utility, target = {}) {
  return {
    activity,
    utility,
    targetType: target.targetType ?? null,
    targetId: target.targetId ?? null,
    targetX: Number.isFinite(target.targetX) ? target.targetX : null,
    targetY: Number.isFinite(target.targetY) ? target.targetY : null,
  };
}

// `phase`, when given, names a short-lived variant of the activity whose
// steering profile is layered over the activity's own - see
// choreography-tuning.js. The state travels with it because every tunable
// number the lab can override rides on the state being ticked.
function choreographed(state, activity, target, phase = null) {
  return {
    ...target,
    choreography: choreographyFor(state, activity, phase),
  };
}

function activityChoices(fish, index, state, {
  traits = traitsFromSeed(fish.seed, fish.history),
  affinities = affinitiesFromSeed(fish.seed),
  bubbles = [],
} = {}) {
  const behavior = fish.behavior?.current;
  const continuity = (activity) => fish.activity?.current === activity ? 0.09 : 0;
  const jitter = (activity) => selectionNoise(fish, state, activity);

  if (behavior === "forage") {
    if (!forageEligible(index)) return [choice(ACTIVITIES.cruise, 1)];
    return [choice(ACTIVITIES.substrateSearch, 1 + affinities.substrate * 0.16)];
  }
  if (behavior === "rest") {
    const openPoint = waypointFor(fish, index, state, traits, affinities, "rest");
    const choices = [choice(
      ACTIVITIES.openWaterRest,
      0.43 + (1 - affinities.shelter) * 0.36 + continuity(ACTIVITIES.openWaterRest) + jitter(ACTIVITIES.openWaterRest),
      { targetType: "waypoint", targetX: openPoint.x, targetY: openPoint.y },
    )];
    // A completed shelter visit must visibly leave cover before another
    // shelter can win. One open-water rest route prevents an immediate U-turn.
    if (fish.activity?.current === ACTIVITIES.plantShelter) return choices;
    const plant = selectPlantTarget(fish, state, traits, affinities, { shelter: true });
    if (plant) {
      choices.push(choice(
        ACTIVITIES.plantShelter,
        0.2 + affinities.shelter * 0.76 + affinities.plant * 0.12 + plant.score * 0.2
          + continuity(ACTIVITIES.plantShelter) + jitter(ACTIVITIES.plantShelter),
        { targetType: "plant", targetId: plant.plant.seed },
      ));
    }
    return choices;
  }
  if (behavior === "social") {
    const companion = preferredCompanion(fish, index, state, traits);
    const followPeriod = sampleRange(fish.seed, 8390, 44, 72);
    const followPhase = positiveModulo(
      state.elapsedRealSeconds + sampleRange(fish.seed, 8391, 0, followPeriod),
      followPeriod,
    ) / followPeriod;
    const followOpportunity = followPhase < 0.34
      ? Math.sin((followPhase / 0.34) * Math.PI)
      : 0;
    const choices = [choice(
      ACTIVITIES.schoolFollow,
      0.21 + affinities.school * 0.72 + traits.sociability * 0.17
        + (fishShoals(fish.seed) ? SHOALING_FOLLOW_UTILITY : 0)
        + continuity(ACTIVITIES.schoolFollow) + jitter(ACTIVITIES.schoolFollow),
      { targetType: "school" },
    )];
    // One school-follow bout after companion cruise gives the pair a gentle
    // separation instead of immediately renewing the same formation.
    if (fish.activity?.current === ACTIVITIES.companionCruise) return choices;
    if (companion) {
      choices.push(choice(
        ACTIVITIES.individualFollow,
        0.23 + traits.sociability * 0.24 + companion.score * 0.58
          + followOpportunity * (0.1 + traits.sociability * 0.12 + companion.compatibility * 0.06)
          + continuity(ACTIVITIES.individualFollow) + jitter(ACTIVITIES.individualFollow),
        { targetType: "fish", targetId: companion.fish.seed },
      ));
      if (companion.familiarity >= 0.045) {
        choices.push(choice(
          ACTIVITIES.companionCruise,
          0.23 + traits.sociability * 0.22 + companion.familiarity * 1.08 + companion.compatibility * 0.16
            + continuity(ACTIVITIES.companionCruise) + jitter(ACTIVITIES.companionCruise),
          { targetType: "fish", targetId: companion.fish.seed },
        ));
      }
      const playPeriod = sampleRange(fish.seed, 8400, 37, 61);
      const playWindow = positiveModulo(
        state.elapsedRealSeconds + sampleRange(fish.seed, 8401, 0, playPeriod),
        playPeriod,
      ) / playPeriod;
      const daylight = state.timeOfDayHours >= 6 && state.timeOfDayHours < 20;
      // A compatible fish met at close range can invite a first game. Long-
      // term familiarity still chooses companions, but every chase begins with
      // a companion that is physically inside the authored recognition range.
      const chaseRecognitionRadius = sceneTuning(state, ACTIVITIES.playfulChase).recognitionRadiusRows;
      const firstMeeting = companion.distance < 4.5 && companion.compatibility > 0.65;
      // A compatible fish slipping across the nose can start a game
      // outside the normal play window. A quiet neighbour cannot.
      const other = companion.fish;
      const crossing = companion.distance < 4.8 && companion.compatibility > 0.52
        && (other.x - fish.x) * fish.vx > 0
        && Math.hypot(other.vx - fish.vx, other.vy - fish.vy) > 0.55;
      const availableForPlay = !companion.fish.attention
        && companion.fish.behavior?.current !== 'rest'
        && companion.fish.behavior?.current !== 'forage';
      if (fish.activity?.current !== ACTIVITIES.playfulChase
        && availableForPlay && companion.distance <= chaseRecognitionRadius
        && daylight && (crossing || playWindow < 0.22) && fish.drives.energy > 0.4
        && traits.activity > 0.38 && traits.sociability > 0.34
        && (companion.familiarity >= 0.018 || firstMeeting)) {
        choices.push(choice(
          ACTIVITIES.playfulChase,
          0.5 + (crossing ? 0.14 : 0) + traits.activity * 0.36 + traits.sociability * 0.2 + companion.familiarity * 0.24
            + continuity(ACTIVITIES.playfulChase) + jitter(ACTIVITIES.playfulChase),
          { targetType: "fish", targetId: companion.fish.seed },
        ));
      }
    }
    return choices;
  }
  if (behavior === "explore") {
    const waypoint = waypointFor(fish, index, state, traits, affinities, "wander");
    const choices = [choice(
      ACTIVITIES.wander,
      0.35 + affinities.wander * 0.62 + traits.curiosity * 0.17
        + continuity(ACTIVITIES.wander) + jitter(ACTIVITIES.wander),
      { targetType: "waypoint", targetX: waypoint.x, targetY: waypoint.y },
    )];

    // Completed/invalid vegetation visits deliberately exit into open water
    // for one readable route before the same favourite can win again.
    if (fish.activity?.current === ACTIVITIES.plantWeave
      || fish.activity?.current === ACTIVITIES.plantInvestigate
      || fish.activity?.current === ACTIVITIES.surfaceInvestigate) return choices;

    if (fish.activity?.current === ACTIVITIES.driftingInspect) return choices;
    const tuft = livingWorldRecords(state).filter((r) => r.kind === 'tuft'
      && r.visibility > 0.8 && Math.hypot(r.x - fish.x, r.y - fish.y) < 8 + traits.curiosity * 4
      && r.y >= surfaceSafeY(fish, state, r.x)
      && r.y <= swimmingFloor(fish, state, r.x, index))
      .sort((a, b) => Math.hypot(a.x - fish.x, a.y - fish.y) - Math.hypot(b.x - fish.x, b.y - fish.y))[0];
    // For a moving tuft, store only the signed horizontal approach side.
    if (tuft) choices.push(choice(ACTIVITIES.driftingInspect,
      0.86 + traits.curiosity * 0.38 + jitter(ACTIVITIES.driftingInspect),
      { targetType: 'tuft', targetId: tuft.id, targetX: Math.sign(fish.x - tuft.x) }));

    const plant = selectPlantTarget(fish, state, traits, affinities);
    if (plant) {
      choices.push(choice(
        ACTIVITIES.plantInvestigate,
        0.2 + affinities.plant * 0.7 + traits.curiosity * 0.18 + plant.score * 0.24
          + continuity(ACTIVITIES.plantInvestigate) + jitter(ACTIVITIES.plantInvestigate),
        { targetType: "plant", targetId: plant.plant.seed },
      ));
      // Slots 0-2 are the permanent mid-water cast and are physically
      // constrained to a shallower envelope by tickIndividual(). A plant
      // route authored against the full substrate envelope can therefore
      // contain unreachable waypoints for them, so they do not enter weave.
      if (index >= 3 && secondWeavePlant(fish, plant.plant, state)) {
        const weavePeriod = sampleRange(fish.seed, 8380, 38, 62);
        const weavePhase = positiveModulo(
          state.elapsedRealSeconds + sampleRange(fish.seed, 8381, 0, weavePeriod),
          weavePeriod,
        ) / weavePeriod;
        const weaveOpportunity = weavePhase < 0.36
          ? Math.sin((weavePhase / 0.36) * Math.PI)
          : 0;
        choices.push(choice(
          ACTIVITIES.plantWeave,
          0.2 + affinities.plant * 0.62 + traits.activity * 0.24 + plant.score * 0.18
            + weaveOpportunity * (0.08 + traits.activity * 0.14)
            + continuity(ACTIVITIES.plantWeave) + jitter(ACTIVITIES.plantWeave),
          { targetType: "plant", targetId: plant.plant.seed },
        ));
      }
    }

    const bubble = selectBubbleTarget(fish, state, traits, affinities, bubbles);
    if (bubble) {
      choices.push(choice(
        ACTIVITIES.bubbleInvestigate,
        0.22 + affinities.bubble * 0.82 + traits.curiosity * 0.18 + bubble.score * 0.3
          + continuity(ACTIVITIES.bubbleInvestigate) + jitter(ACTIVITIES.bubbleInvestigate),
        {
          targetType: "bubble", targetId: bubble.bubble.id,
          targetX: bubble.bubble.worldX, targetY: bubble.bubble.worldY,
        },
      ));
    }

    if (index >= 3) {
      const period = sampleRange(fish.seed, 2400, 72, 112);
      const offset = sampleRange(fish.seed, 2401, 0, period);
      const cycle = positiveModulo(state.elapsedRealSeconds + offset, period) / period;
      const window = 0.06 + traits.curiosity * 0.07 + affinities.surface * 0.06;
      // Water still breaking overhead opens the window that otherwise comes
      // round about once a minute and a half. A fish does not have to be due a
      // trip to the surface to notice one being disturbed - that is the whole
      // of the chain - and it still has to want to go.
      const nearestBreak = nearestConsequence(state, fish, "surface-break");
      // Seeing it is what opens the trip; how far into the patch the fish is
      // decides only how much it wants to go. A fish exactly on the edge of the
      // break can still see it - but a break the renderer has stopped drawing
      // is not something anybody can see, and a fish setting out on a long trip
      // toward water that is no longer broken is a fish answering nothing.
      const broken = consequenceIsVisible(nearestBreak) ? nearestBreak : null;
      const reach = broken ? consequenceReach(state, fish, "surface-break") : 0;
      // A surface-loving swimmer can notice the meniscus as it passes
      // underneath, even outside its usual excursion window.
      const overhead = clamp(1 - (fish.y - surfaceSafeY(fish, state, fish.x)) / 6, 0, 1);
      const passing = overhead * affinities.surface;
      if (cycle <= window || broken || passing > 0.19) {
        const suggested = broken
          ? { x: broken.x }
          : waypointFor(fish, index, state, traits, affinities, "surface");
        // A spontaneous surface trip should ascend, not spend its entire bout
        // crossing the tank toward a distant waypoint. Keep an actual broken
        // patch as its target; otherwise inspect the nearby meniscus.
        const x = broken ? suggested.x : clamp(suggested.x, fish.x - 3.2, fish.x + 3.2);
        const point = { x, y: surfaceSafeY(fish, state, x) };
        choices.push(choice(
          ACTIVITIES.surfaceInvestigate,
          0.24 + affinities.surface * 0.86 + traits.curiosity * 0.18
            + passing * 0.88 + reach * SURFACE_BREAK_INTEREST
            + continuity(ACTIVITIES.surfaceInvestigate) + jitter(ACTIVITIES.surfaceInvestigate),
          { targetType: "surface", targetX: point.x, targetY: point.y },
        ));
      }
    }
    return choices;
  }

  return [choice(ACTIVITIES.cruise, 1 + continuity(ACTIVITIES.cruise))];
}

export function activityUtilities(fish, index, state, context = {}) {
  return Object.fromEntries(activityChoices(fish, index, state, context)
    .map((candidate) => [candidate.activity, candidate.utility]));
}

export function selectActivity(fish, index, state, context = {}) {
  const choices = activityChoices(fish, index, state, context);
  const selected = choices.reduce((best, candidate) => (
    candidate.utility > best.utility ? candidate : best
  ), choices[0]);
  const previous = normalizedActivity(fish).current;
  return {
    current: selected.activity,
    previous,
    ageRealSeconds: 0,
    targetType: selected.targetType,
    targetId: selected.targetId,
    targetX: selected.targetX,
    targetY: selected.targetY,
    weaveStage: 0,
    weaveStageStartedAt: 0,
    plantVisitStage: 0,
    plantVisitStageStartedAt: 0,
    surfaceStage: 0,
    surfaceStageStartedAt: 0,
  };
}

function findPlant(state, seed) {
  return state.plants?.find((plant) => plant.seed === seed) ?? null;
}

function findFish(state, seed, selfSeed) {
  if (seed === selfSeed) return null;
  return state.individuals?.find((fish) => fish.seed === seed) ?? null;
}

function companionOffset(fish, companion, activity, state) {
  const tuning = sceneTuning(state, activity);
  const pairSeed = mix32(Math.min(fish.seed, companion.seed)
    ^ Math.imul(Math.max(fish.seed, companion.seed), 0x27d4eb2f));
  const velocity = safeNormalize(companion.vx, companion.vy, companion.vx < 0 ? -1 : 1, 0);
  // Stable pair slots put two mutual companions on opposite sides of the same
  // formation instead of making both chase one shared offset.
  const pairSide = sample01(pairSeed, 8500) < 0.5 ? -1 : 1;
  const seededSide = pairSide * (fish.seed < companion.seed ? -1 : 1);
  const basePerpendicular = { x: -velocity.y, y: velocity.x };
  const combinedWidth = fishSpriteWidth(fish) + fishSpriteWidth(companion);
  const trailing = clamp(
    combinedWidth * tuning.trailingScale,
    tuning.trailingMinRows,
    tuning.trailingMaxRows,
  );
  const mutualCompanion = activity === ACTIVITIES.companionCruise
    && companion.activity?.current === ACTIVITIES.companionCruise
    && companion.activity?.targetId === fish.seed;
  // Keep mutual spacing in the tank's vertical frame. Rotating each slot by
  // the other fish's correction heading creates a feedback orbit: neither
  // animal supplies an independent forward reference.
  if (mutualCompanion) {
    const side = Math.abs(fish.y - companion.y) > 0.18 ? Math.sign(fish.y - companion.y) : seededSide;
    return {
      x: companion.x,
      y: companion.y + side * sampleRange(pairSeed, 8501, tuning.besideMinRows, tuning.besideMaxRows),
    };
  }
  const side = seededSide;
  const perpendicular = {
    x: basePerpendicular.x * side,
    y: basePerpendicular.y * side,
  };
  // A unilateral cruiser keeps the same visible body spacing while a
  // follower stays in the smaller rear-offset slot.
  const beside = sampleRange(pairSeed, 8501, tuning.besideMinRows, tuning.besideMaxRows);
  return {
    x: companion.x - velocity.x * trailing + perpendicular.x * beside,
    y: companion.y - velocity.y * trailing
      + perpendicular.y * beside * (activity === ACTIVITIES.companionCruise ? 1 : 0.55),
  };
}

function boundedPlantPoint(fish, state, x, y) {
  const halfWidth = spriteHalfWidth(fish);
  const boundedX = clamp(x, halfWidth, state.cols - halfWidth);
  const top = surfaceSafeY(fish, state, boundedX);
  const bottom = swimmingFloor(fish, state, boundedX);
  return {
    x: boundedX,
    y: clamp(y, Math.min(top, bottom), Math.max(top, bottom)),
  };
}

function plantVisitStage(activity) {
  return clamp(
    Number.isInteger(activity.plantVisitStage) ? activity.plantVisitStage : 0,
    0,
    PLANT_VISIT_LAST_STAGE,
  );
}

function plantVisitStageAge(activity) {
  return Math.max(0, activity.ageRealSeconds - (activity.plantVisitStageStartedAt ?? 0));
}

function plantPairSeed(fish, plant) {
  return mix32((fish.seed >>> 0) ^ Math.imul(plant.seed >>> 0, 0xc2b2ae35));
}

function departureColumns(fish, authoredColumns) {
  // Departure has to move the body, not merely the centre point. Adult sprites
  // can be several columns wide, so a minimum authored distance grows modestly
  // with body width while remaining tightly bounded.
  return Math.max(authoredColumns, clamp(spriteHalfWidth(fish) * 0.7, authoredColumns, authoredColumns + 1.6));
}

function inspectionPoint(fish, plant, state, activity) {
  const tuning = sceneTuning(state, ACTIVITIES.plantInvestigate);
  const base = plantTargetPosition(fish, plant, state);
  const stage = plantVisitStage(activity);
  const stageAge = plantVisitStageAge(activity);
  const pairSeed = plantPairSeed(fish, plant);
  const holdSeconds = sampleRange(
    pairSeed,
    8157,
    tuning.inspectSecondsMin,
    tuning.inspectSecondsMax,
  );

  if (stage === 0) {
    return {
      ...base,
      stage,
      phase: "approach",
      arrivalRadius: PLANT_VISIT_ARRIVAL_RADIUS,
      holdSeconds,
      final: false,
    };
  }

  if (stage === 1) {
    // One feature, actually inspected. The old target hopped vertically every
    // few seconds; this keeps one seeded station and lets only the head/body
    // make a small living sweep around it.
    const height = Math.min(0.8, Math.max(0.34, plantHeight(plant) * 0.11));
    const verticalStation = sampleSigned(pairSeed, 8140) * height;
    const headSweep = Math.sin(stageAge * 1.7 + sampleRange(pairSeed, 8155, 0, TAU))
      * tuning.headSweepColumns;
    const hover = Math.sin(stageAge * 1.05 + sampleRange(pairSeed, 8156, 0, TAU))
      * tuning.hoverRows;
    return {
      ...boundedPlantPoint(fish, state, base.x + headSweep, base.y + verticalStation + hover),
      stage,
      phase: "inspect",
      arrivalRadius: PLANT_VISIT_ARRIVAL_RADIUS,
      holdSeconds,
      final: false,
    };
  }

  const side = Math.sign(base.x - plant.x) || (sample01(pairSeed, 8158) < 0.5 ? -1 : 1);
  const retreat = departureColumns(fish, tuning.retreatColumns);
  // A departure directly behind the fish asks the shared graceful-turn controller
  // for an almost exact reversal. That is correct for cruising, but here it can
  // turn a three-beat inspection into a giant loop around the plant. Give every
  // retreat a small deterministic vertical lane so the fish visibly peels away
  // on the same side instead of crossing the stems or circling the tank.
  const verticalSample = sampleSigned(pairSeed, 8159);
  const verticalSign = verticalSample < 0 ? -1 : 1;
  const vertical = verticalSign * (0.72 + Math.abs(verticalSample) * tuning.retreatRows);
  return {
    ...boundedPlantPoint(fish, state, base.x + side * retreat, base.y + vertical),
    stage,
    phase: "retreat",
    arrivalRadius: PLANT_VISIT_ARRIVAL_RADIUS,
    holdSeconds,
    final: true,
  };
}

function shelterPoint(fish, plant, state, activity) {
  const tuning = sceneTuning(state, ACTIVITIES.plantShelter);
  const base = plantTargetPosition(fish, plant, state, { shelter: true });
  const stage = plantVisitStage(activity);
  const stageAge = plantVisitStageAge(activity);
  const pairSeed = plantPairSeed(fish, plant);
  const holdSeconds = sampleRange(
    pairSeed,
    8181,
    tuning.quietSecondsMin,
    tuning.quietSecondsMax,
  );

  if (stage === 0) {
    return {
      ...base,
      stage,
      phase: "enter",
      arrivalRadius: PLANT_VISIT_ARRIVAL_RADIUS,
      holdSeconds,
      final: false,
    };
  }

  if (stage === 1) {
    const driftPhase = stageAge * 0.52 + sampleRange(pairSeed, 8180, 0, TAU);
    return {
      ...boundedPlantPoint(
        fish,
        state,
        base.x + Math.sin(driftPhase) * tuning.quietDriftColumns,
        base.y + Math.sin(driftPhase * 0.71) * tuning.quietDriftRows,
      ),
      stage,
      phase: "quiet",
      arrivalRadius: PLANT_VISIT_ARRIVAL_RADIUS,
      holdSeconds,
      final: false,
    };
  }

  const seededSide = Math.sign(base.x - plant.x) || (sample01(pairSeed, 8182) < 0.5 ? -1 : 1);
  const emerge = departureColumns(fish, tuning.emergeColumns);
  const halfWidth = spriteHalfWidth(fish);
  const hasEmergenceRoom = (side) => {
    const x = base.x + side * emerge;
    return x >= halfWidth && x <= state.cols - halfWidth;
  };
  const side = hasEmergenceRoom(seededSide) ? seededSide : -seededSide;
  return {
    ...boundedPlantPoint(fish, state, base.x + side * emerge, base.y - tuning.emergeRiseRows),
    stage,
    phase: "emerge",
    arrivalRadius: PLANT_VISIT_ARRIVAL_RADIUS,
    holdSeconds,
    final: true,
  };
}

function weavePlantPoint(fish, plant, state, side, lift, distance) {
  const base = plantTargetPosition(fish, plant, state);
  return {
    ...boundedPlantPoint(fish, state, plant.x + side * distance, base.y + lift),
    plant,
    side,
  };
}

function weaveRoute(fish, primary, state) {
  const tuning = sceneTuning(state, ACTIVITIES.plantWeave);
  const secondary = secondWeavePlant(fish, primary, state);
  const pairSeed = mix32((fish.seed >>> 0) ^ Math.imul(primary.seed >>> 0, 0x85ebca6b));
  const clearance = weaveClearanceColumns(fish);
  const verticalSign = sample01(pairSeed, 8161) < 0.5 ? -1 : 1;
  const seededTravel = sample01(pairSeed, 8162) < 0.5 ? -1 : 1;
  const halfWidth = spriteHalfWidth(fish);
  const emergeDistance = clearance + WEAVE_EMERGE_EXTRA_COLUMNS;
  const hasEmergenceRoom = (plant, side) => {
    const x = plant.x + side * emergeDistance;
    return x >= halfWidth && x <= state.cols - halfWidth;
  };
  const fallbackTravel = hasEmergenceRoom(primary, seededTravel)
    ? seededTravel
    : -seededTravel;
  const travelSide = secondary
    ? (Math.sign(secondary.x - primary.x) || fallbackTravel)
    : fallbackTravel;
  const entrySide = -travelSide;
  const asymmetry = (stage) => sampleSigned(pairSeed, 8170 + stage) * tuning.asymmetryRows;
  const point = (plant, side, lift, distance = clearance, leg) => ({
    ...weavePlantPoint(
      fish,
      plant,
      state,
      side,
      lift + asymmetry(leg.stage),
      distance,
    ),
    leg: leg.name,
  });

  if (secondary) {
    return [
      point(primary, entrySide, verticalSign > 0 ? -0.35 : -1.35, clearance, { stage: 0, name: "entry-primary" }),
      point(primary, travelSide, verticalSign > 0 ? -1.45 : -0.25, clearance, { stage: 1, name: "cross-primary" }),
      point(secondary, -travelSide, verticalSign > 0 ? -0.62 : -1.08, clearance, { stage: 2, name: "thread-gap" }),
      point(secondary, travelSide, verticalSign > 0 ? -1.58 : -0.32, clearance, { stage: 3, name: "cross-secondary" }),
      point(
        secondary,
        travelSide,
        -0.82,
        clearance + WEAVE_EMERGE_EXTRA_COLUMNS,
        { stage: 4, name: "emerge" },
      ),
    ];
  }

  // A stale save can outlive the secondary plant it originally chose. Keep a
  // coherent one-plant fallback instead of invalidating the activity mid-swim:
  // two alternating crossings followed by a clear exit on the travel side.
  return [
    point(primary, entrySide, verticalSign > 0 ? -0.35 : -1.35, clearance, { stage: 0, name: "entry-primary" }),
    point(primary, travelSide, verticalSign > 0 ? -1.45 : -0.25, clearance, { stage: 1, name: "cross-primary" }),
    point(primary, entrySide, verticalSign > 0 ? -0.62 : -1.08, clearance, { stage: 2, name: "cross-back" }),
    point(primary, travelSide, verticalSign > 0 ? -1.58 : -0.32, clearance, { stage: 3, name: "cross-again" }),
    point(
      primary,
      travelSide,
      verticalSign * 0.08,
      clearance + WEAVE_EMERGE_EXTRA_COLUMNS,
      { stage: 4, name: "emerge" },
    ),
  ];
}

function weavePoint(fish, primary, state, activity) {
  const route = weaveRoute(fish, primary, state);
  const stage = clamp(
    Number.isInteger(activity.weaveStage) ? activity.weaveStage : 0,
    0,
    WEAVE_ROUTE_LAST_STAGE,
  );
  const waypoint = route[stage];
  const pairSeed = mix32((fish.seed >>> 0) ^ Math.imul(primary.seed >>> 0, 0x85ebca6b));
  const timeoutSeconds = sampleRange(
    pairSeed,
    8190 + stage,
    WEAVE_LEG_DIAGNOSTIC_TIMEOUT_SECONDS_MIN,
    WEAVE_LEG_DIAGNOSTIC_TIMEOUT_SECONDS_MAX,
  );
  return {
    ...waypoint,
    stage,
    timeoutSeconds,
    arrivalRadius: WEAVE_ARRIVAL_RADIUS,
    final: stage === WEAVE_ROUTE_LAST_STAGE,
  };
}

function advanceWeaveProgress(fish, state, activity) {
  if (activity.current !== ACTIVITIES.plantWeave) return activity;
  const primary = findPlant(state, activity.targetId);
  if (!primary || !suitablePlant(primary)) return activity;
  const point = weavePoint(fish, primary, state, activity);
  const distance = Math.hypot(point.x - fish.x, point.y - fish.y);
  const arrived = distance <= point.arrivalRadius;
  // A route cursor moves only when the body reaches the authored waypoint.
  // The per-leg timeout remains telemetry for diagnosing slow geometry, but
  // it must never erase a physical crossing by silently selecting the next
  // target. A separate whole-route deadline below handles pathological stalls.
  if (arrived && point.stage < WEAVE_ROUTE_LAST_STAGE) {
    return {
      ...activity,
      weaveStage: point.stage + 1,
      weaveStageStartedAt: activity.ageRealSeconds,
    };
  }
  return activity;
}

/*
 * A point a fish may be sent to, brought inside the water.
 *
 * The bands are the ones a press is clamped into, for the same reason: a fish
 * chasing where the finger will be must not be aimed into the gravel or through
 * the waterline, and an intercepting fish aims ahead of a finger that may be
 * heading for either.
 */
function advancePlantVisitProgress(fish, state, activity) {
  if (![ACTIVITIES.plantInvestigate, ACTIVITIES.plantShelter].includes(activity.current)) return activity;
  const primary = findPlant(state, activity.targetId);
  const shelter = activity.current === ACTIVITIES.plantShelter;
  if (!primary || !suitablePlant(primary, { shelter })) return activity;
  const point = shelter
    ? shelterPoint(fish, primary, state, activity)
    : inspectionPoint(fish, primary, state, activity);
  const stageAge = plantVisitStageAge(activity);
  const arrived = Math.hypot(point.x - fish.x, point.y - fish.y) <= point.arrivalRadius;
  const completedBeat = point.stage === 0
    ? arrived
    : point.stage === 1 && stageAge >= point.holdSeconds;
  if (!completedBeat || point.stage >= PLANT_VISIT_LAST_STAGE) return activity;
  return {
    ...activity,
    plantVisitStage: point.stage + 1,
    plantVisitStageStartedAt: activity.ageRealSeconds,
  };
}

function clampToWater(state, point) {
  if (!point) return null;
  return {
    x: clamp(point.x, 0, state.cols - 1),
    y: clamp(point.y, WATERLINE_ROWS, state.rows - TOUCH_FLOOR_ROWS),
  };
}

export function resolveActivityTarget(fish, index, state, activity, {
  traits = traitsFromSeed(fish.seed, fish.history),
  affinities = affinitiesFromSeed(fish.seed),
  bubbles = [],
  school = state.school,
  attention = fish.attention ?? null,
} = {}) {
  if (activity.current === ACTIVITIES.driftingInspect) {
    const tuft = livingWorldRecords(state).find((r) => r.id === activity.targetId);
    if (!tuft || tuft.visibility < 0.35) return null;
    // Approach from the near side. A timid fish leaves more room for the
    // drifting tuft and takes a little longer to close the last body length.
    const side = Math.sign(activity.targetX ?? (fish.x - tuft.x))
      || (fish.seed % 2 ? -1 : 1);
    const standoff = fishSpriteWidth(fish) / 2 + 0.85 - traits.boldness * 0.64;
    const inspecting = Math.hypot(tuft.x - fish.x, tuft.y - fish.y) < standoff + 1.1;
    const top = surfaceSafeY(fish, state, tuft.x);
    const bottom = swimmingFloor(fish, state, tuft.x, index);
    if (tuft.y < top || tuft.y > bottom) return null;
    return choreographed(state, activity.current, {
      x: clamp(tuft.x + side * standoff, spriteHalfWidth(fish), state.cols - spriteHalfWidth(fish)),
      y: tuft.y + (inspecting ? Math.sin(activity.ageRealSeconds * 1.8) * 0.16 : 0),
      speed: inspecting ? 0.21 : 0.73 + traits.curiosity * 0.38,
      lookX: inspecting ? tuft.x : null,
      postureBias: inspecting ? clamp((tuft.y - fish.y) * 8, -10, 10) : 0,
      choreographyPhase: inspecting ? 'inspect' : 'approach',
    });
  }
  if (activity.current === ACTIVITIES.touchReact) {
    // Where the fish is going is remembered by its own response, not read from
    // the event: a responder can still be finishing its look after the
    // disturbance itself has faded. The stimulus is the fallback for
    // hand-posed lab states that have no attention record.
    //
    // A contact that is *moving* is the one case where the fish and the finger
    // want different points: this fish is cutting the corner, following the
    // water the finger went through, or has picked a piece of the trail and is
    // going to look at that instead (see `stimulusFocus`). For everything else
    // the focus is the remembered point and this reads exactly as it did before
    // there was such a thing as a drag.
    const point = attention
      ? clampToWater(state, attentionFocus(state, { ...fish, attention }))
      : dominantStimulus(state);
    if (!point) return null;
    const away = safeNormalize(fish.x - point.x, fish.y - point.y, fish.vx < 0 ? -1 : 1, 0);
    // A secondary or delayed responder stops further out. That gap is the
    // difference between "came to look" and "came partway", and it is the most
    // legible thing separating two fish answering the same press.
    const standoff = 0.2 + (1 - affinities.glass) * 0.82 + attentionStandoff(attention);
    const hold = holdPhase(attention, fish, point);
    // Coming to look and staying to look are different swims, and the whole
    // point of a held press is that a viewer can see the second one. A fish
    // arriving still travels; a fish that has arrived slows almost to nothing,
    // lifts its nose to the presence and hangs there on a seeded bob, so it
    // reads as hovering at the glass rather than as parked against it.
    const arrived = hold === HOLD_PHASES.inspect || hold === HOLD_PHASES.linger;
    const bob = arrived
      ? Math.sin(state.elapsedRealSeconds * (1.1 + traits.activity) + sampleRange(fish.seed, 8815, 0, TAU)) * 0.22
      : 0;
    // A curious fish comes in for a closer look, then gives a little ground.
    // The measured distance still owns arrival and release.
    const peek = hold === HOLD_PHASES.inspect
      ? Math.sin(Math.min(1, (attention.nearSeconds ?? 0) / 2.4) * Math.PI) * traits.curiosity
      : 0;
    const lingering = hold === HOLD_PHASES.linger;
    return choreographed(state, activity.current, {
      x: point.x + away.x * (standoff + (lingering ? 0.55 : 0) - peek * 0.36),
      y: point.y + away.y * standoff + bob,
      // Approaching a presence that is not going anywhere is unhurried; a tap
      // has to be caught before it fades, a finger does not.
      speed: arrived
        ? 0.16 + affinities.glass * 0.1
        : (0.56 + affinities.glass * 0.25) * (attention?.held ? 0.86 : 1),
      // Nose toward the glass while inspecting. It is the only posture a
      // hovering fish has left to answer with.
      postureBias: arrived ? clamp((point.y - fish.y) * 2.6 - peek * 6, -9, 6) : 0,
      touchReact: true,
      holdPhase: hold,
      lookX: arrived ? point.x : null,
      choreographyPhase: arrived
        ? "inspect"
        : attentionStandoff(attention) > 0 ? "standoff" : "approach",
    });
  }
  if (activity.current === ACTIVITIES.wander) {
    if (!Number.isFinite(activity.targetX) || !Number.isFinite(activity.targetY)) return null;
    const wanderTuning = sceneTuning(state, ACTIVITIES.wander);
    return choreographed(state, activity.current, {
      x: activity.targetX,
      y: activity.targetY,
      speed: wanderTuning.speedBase
        + traits.curiosity * wanderTuning.speedCuriosity
        + affinities.wander * wanderTuning.speedAffinity,
      postureBias: 0,
      choreographyPhase: "travel",
    });
  }
  // Joining the aquarium is just swimming: ordinary pitch, turn, and body
  // deformation carry it. No text, no marker, no cinematic.
  if (activity.current === ACTIVITIES.arrivalEnter) {
    if (!Number.isFinite(activity.targetX) || !Number.isFinite(activity.targetY)) return null;
    return choreographed(state, activity.current, {
      x: activity.targetX,
      y: activity.targetY,
      speed: 0.3 + traits.activity * 0.16,
      postureBias: 0,
      arrivalEntry: true,
      choreographyPhase: "enter",
    });
  }
  if (activity.current === ACTIVITIES.plantInvestigate
    || activity.current === ACTIVITIES.plantShelter
    || activity.current === ACTIVITIES.plantWeave) {
    const primary = findPlant(state, activity.targetId);
    const shelter = activity.current === ACTIVITIES.plantShelter;
    if (!primary || !suitablePlant(primary, { shelter })) return null;
    const cautious = 0.7 + traits.boldness * 0.3;
    if (activity.current === ACTIVITIES.plantInvestigate) {
      const tuning = sceneTuning(state, ACTIVITIES.plantInvestigate);
      const point = inspectionPoint(fish, primary, state, activity);
      const inspecting = point.phase === "inspect";
      const retreating = point.phase === "retreat";
      return choreographed(state, activity.current, {
        x: point.x,
        y: point.y,
        speed: inspecting
          ? (tuning.inspectSpeed + traits.curiosity * tuning.inspectCuriosity
            + affinities.plant * tuning.inspectAffinity) * cautious
          : retreating
            ? (tuning.retreatSpeed + traits.activity * tuning.retreatActivity) * cautious
            : (tuning.approachSpeed + traits.curiosity * tuning.approachCuriosity) * cautious,
        postureBias: inspecting ? tuning.inspectPitchDegrees : 0,
        plantTarget: true,
        plantVisitStage: point.stage,
        plantVisitArrivalRadius: point.arrivalRadius,
        plantVisitHoldSeconds: point.holdSeconds,
        plantVisitFinal: point.final,
        choreographyPhase: point.phase,
      }, inspecting
        ? "plant-investigate:inspect"
        : retreating ? "plant-investigate:retreat" : null);
    }

    if (activity.current === ACTIVITIES.plantWeave) {
      // Repair stale/dev states too: the permanent mid-water cast cannot
      // physically reach every route generated in the full plant envelope.
      if (index < 3) return null;
      const tuning = sceneTuning(state, ACTIVITIES.plantWeave);
      const point = weavePoint(fish, primary, state, activity);
      return choreographed(state, activity.current, {
        x: point.x,
        y: point.y,
        speed: (tuning.speedBase + traits.activity * tuning.speedActivity
          + affinities.plant * tuning.speedAffinity) * cautious,
        postureBias: 0,
        plantTarget: true,
        weaveStage: point.stage,
        weaveLeg: point.leg,
        weavePlantSeed: point.plant.seed,
        weavePlantX: point.plant.x,
        weaveSide: point.side,
        weaveArrivalRadius: point.arrivalRadius,
        weaveLegTimeoutSeconds: point.timeoutSeconds,
        weaveFinal: point.final,
        choreographyPhase: `weave-${point.stage + 1}`,
      });
    }

    const tuning = sceneTuning(state, ACTIVITIES.plantShelter);
    const point = shelterPoint(fish, primary, state, activity);
    const quiet = point.phase === "quiet";
    const emerging = point.phase === "emerge";
    return choreographed(state, activity.current, {
      x: point.x,
      y: point.y,
      speed: quiet
        ? tuning.quietSpeed + traits.activity * tuning.quietActivity
        : emerging
          ? (tuning.emergeSpeed + traits.activity * tuning.emergeActivity) * cautious
          : (tuning.enterSpeed + traits.activity * tuning.enterActivity) * cautious,
      postureBias: quiet ? tuning.quietPitchDegrees : 0,
      plantTarget: true,
      plantVisitStage: point.stage,
      plantVisitArrivalRadius: point.arrivalRadius,
      plantVisitHoldSeconds: point.holdSeconds,
      plantVisitFinal: point.final,
      choreographyPhase: point.phase,
    }, quiet ? null : emerging ? "plant-shelter:emerge" : "plant-shelter:settle");
  }
  if (activity.current === ACTIVITIES.bubbleInvestigate) {
    const tuning = sceneTuning(state, ACTIVITIES.bubbleInvestigate);
    const bubble = bubbles.find((record) => record.id === activity.targetId
      && (record.phase === "rise" || record.phase === "pop"));
    if (!bubble || !["stream", "isolated", "touch"].includes(bubble.kind)) return null;
    const pairSeed = mix32((fish.seed >>> 0) ^ Math.imul(bubble.seed >>> 0, 0x9e3779b1));
    if (bubble.phase === "pop") {
      const overshoot = (fish.visual?.targetFacing === -1 ? -1 : 1)
        * (0.28 + traits.curiosity * 0.22) * (1 - bubble.progress);
      return choreographed(state, activity.current, {
        x: bubble.worldX + overshoot,
        y: bubble.worldY + 0.28 + bubble.progress * 0.16,
        speed: 0.07 + traits.curiosity * 0.045,
        postureBias: -3 * (1 - bubble.progress),
        bubbleTarget: true,
        bubblePop: true,
        choreographyPhase: "pop-search",
      }, "bubble-investigate:pop");
    }

    // Bring the nose to the stream instead of centring the whole fish on
    // it. Keep the chosen bank when a bubble wobbles past the fish.
    const side = Math.sign(fish.x - (activity.targetX ?? bubble.worldX))
      || (sample01(pairSeed, 8190) < 0.5 ? -1 : 1);
    const stableSide = side * fishSpriteWidth(fish) * (0.55 - traits.boldness * 0.14);
    const distance = Math.hypot(bubble.worldX + stableSide - fish.x, bubble.worldY - fish.y);
    const acquiring = activity.ageRealSeconds < 0.78;
    const inspecting = !acquiring && distance < 1.65;
    const phase = acquiring ? "acquire" : inspecting ? "inspect" : "pursue";
    const lookAhead = acquiring
      ? 0.34
      : inspecting ? 0.18 : tuning.lookAheadSeconds + affinities.bubble * 0.42;
    const inspectClock = activity.ageRealSeconds * sampleRange(pairSeed, 8192, 1.65, 2.2)
      + sampleRange(pairSeed, 8193, 0, TAU);
    const curiousLunge = inspecting
      ? Math.max(0, Math.sin(inspectClock * 0.56)) ** 5
      : 0;
    const below = inspecting
      ? tuning.inspectStandoffRows - curiousLunge * 0.34 + Math.sin(inspectClock) * 0.22
      : tuning.standoffRows + (1 - traits.boldness) * 0.36;
    const socialProof = nearbyFishCount(state, bubble.worldX, bubble.worldY, 2.8, fish.seed) > 0;
    const enthusiasm = 0.78 + traits.boldness * 0.18
      + affinities.bubble * 0.16
      + (socialProof ? (1 - traits.boldness) * 0.1 : 0);
    const predictedX = bubble.worldX + stableSide
      + (inspecting ? Math.sin(inspectClock * 1.37) * 0.18 : 0);
    const predictedY = bubble.worldY - (bubble.speed ?? 0.4) * lookAhead + below;
    return choreographed(state, activity.current, {
      ...boundedPlantPoint(fish, state, predictedX, predictedY),
      speed: inspecting
        ? (tuning.inspectSpeed + traits.curiosity * 0.08 + curiousLunge * 0.22) * enthusiasm
        : (acquiring ? tuning.acquireSpeed : tuning.pursueSpeed)
          + traits.curiosity * 0.14 + affinities.bubble * 0.12,
      postureBias: acquiring
        ? tuning.acquirePitchDegrees
        : inspecting ? tuning.inspectPitchDegrees : tuning.pursuePitchDegrees,
      bubbleTarget: true,
      predictedBubble: true,
      lookX: inspecting ? bubble.worldX : null,
      choreographyPhase: phase,
    }, inspecting ? "bubble-investigate:inspect" : null);
  }
  if (activity.current === ACTIVITIES.surfaceInvestigate) {
    if (index < 3 || !Number.isFinite(activity.targetX)) return null;
    const tuning = sceneTuning(state, ACTIVITIES.surfaceInvestigate);
    const stage = activity.surfaceStage ?? 0;
    const lateralPhase = activity.ageRealSeconds * (0.5 + traits.curiosity * 0.18)
      + sampleRange(fish.seed, 8200, 0, TAU);
    const halfWidth = spriteHalfWidth(fish);
    const x = clamp(
      activity.targetX + (stage === 1 ? Math.sin(lateralPhase) * (tuning.sweepColumns + affinities.surface * 0.72) : 0),
      halfWidth,
      state.cols - halfWidth,
    );
    const safeY = surfaceSafeY(fish, state, x);
    if (stage === 2) {
      return choreographed(state, activity.current, {
        x,
        y: Math.min(substrateSafeY(fish, state, x), safeY + 3.2),
        speed: tuning.ascendSpeed,
        postureBias: 8,
        surfaceInspect: true,
        choreographyPhase: "descend",
      });
    }
    const near = stage === 1;
    const probe = near ? Math.max(0, Math.sin(activity.ageRealSeconds * 2.35
      + sampleRange(fish.seed, 8201, 0, TAU))) : 0;
    return choreographed(state, activity.current, {
      x,
      // The steering intent reaches slightly through the meniscus, but the
      // conservative simulation clamp keeps the body below it. This produces
      // a visible upward probe without ever allowing surface clipping.
      y: safeY - probe * (tuning.probeReachRows + affinities.surface * 0.12),
      speed: near
        ? tuning.probeSpeed + traits.activity * 0.055 + probe * 0.04
        : tuning.ascendSpeed + traits.curiosity * 0.17,
      postureBias: near
        ? tuning.pitchBiasDegrees + tuning.probePitchDegrees + probe * tuning.probePitchGain
        : tuning.pitchBiasDegrees,
      surfaceInspect: true,
      surfaceProbe: probe,
      choreographyPhase: near ? "probe" : "ascend",
    }, near ? "surface-investigate:probe" : null);
  }
  if (activity.current === ACTIVITIES.schoolFollow) {
    const members = school ?? [];
    if (!members.length) return null;
    const tuning = sceneTuning(state, ACTIVITIES.schoolFollow);
    const memberIndex = Math.floor(sample01(fish.seed, 8510) * members.length) % members.length;
    const member = members[memberIndex];
    const direction = safeNormalize(member.vx, member.vy, sample01(fish.seed, 8513) < 0.5 ? -1 : 1, 0);
    const side = sampleSigned(fish.seed, 8512) * tuning.sideSpreadRows;
    const perpendicular = { x: -direction.y, y: direction.x };
    const trailing = sampleRange(fish.seed, 8511, tuning.trailingMinRows, tuning.trailingMaxRows);
    return choreographed(state, activity.current, {
      x: member.x - direction.x * trailing + perpendicular.x * side,
      y: member.y - direction.y * trailing + perpendicular.y * side * 0.55,
      speed: tuning.speedBase + traits.sociability * tuning.speedSociability
        + affinities.school * 0.07,
      velocityX: member.vx * tuning.velocityMatchScale,
      velocityY: member.vy * tuning.velocityMatchScale,
      postureBias: 0,
      schoolTarget: true,
      schoolMemberIndex: memberIndex,
      choreographyPhase: "join",
    });
  }
  if (activity.current === ACTIVITIES.individualFollow
    || activity.current === ACTIVITIES.companionCruise
    || activity.current === ACTIVITIES.playfulChase) {
    const companion = findFish(state, activity.targetId, fish.seed);
    if (!companion) return null;
    if (activity.current === ACTIVITIES.playfulChase) {
      // A partner who has turned to look at the glass has left the game.
      if (companion.attention) return null;
      // One table for both halves of the chase: the chaser's closing speed here
      // and the evader's burst in chaseEvasionForFish() read the same entries.
      const tuning = sceneTuning(state, ACTIVITIES.playfulChase);
      const distance = Math.hypot(companion.x - fish.x, companion.y - fish.y);
      const phase = chasePhase(activity.ageRealSeconds, distance, tuning);
      if (phase === "break") {
        const glide = safeNormalize(fish.vx, fish.vy, fish.x < state.cols / 2 ? -1 : 1, 0);
        return choreographed(state, activity.current, {
          x: fish.x + glide.x * 2.4,
          y: fish.y + glide.y * 1.3,
          speed: tuning.breakGlideSpeed + traits.activity * 0.08,
          postureBias: 0,
          companionTarget: true,
          playfulChase: true,
          chaseTuning: tuning,
          choreographyPhase: "break",
        }, "playful-chase:break");
      }

      const toward = safeNormalize(companion.x - fish.x, companion.y - fish.y, fish.vx < 0 ? -1 : 1, 0);
      const lead = phase === "approach" ? tuning.approachLeadSeconds : tuning.pursuitLeadSeconds;
      // A chase is read from the distance between two fish, not from their
      // speed: two fish holding a fixed gap are a formation however fast they
      // travel. The pursuit therefore lunges - the chaser asks to be right on
      // the companion, eases off, and comes again - and the evader answers with
      // a burst of its own, so the gap closes and opens while they run.
      const lunge = Math.sin(activity.ageRealSeconds * 2.35
        + sampleRange(fish.seed, 8521, 0, TAU)) * 0.5 + 0.5;
      const standoff = phase === "approach"
        ? tuning.approachStandoffRows
        : tuning.pursuitStandoffRows - lunge * 1.05;
      const curve = Math.sin(activity.ageRealSeconds * 1.72
        + sampleRange(fish.seed, 8520, 0, TAU)) * (phase === "approach" ? 0.2 : 0.42);
      return choreographed(state, activity.current, {
        x: companion.x + companion.vx * lead - toward.x * standoff,
        y: companion.y + companion.vy * lead - toward.y * standoff + curve,
        speed: phase === "approach"
          ? tuning.approachSpeed + traits.activity * 0.2
          : tuning.pursuitSpeed + traits.activity * 0.18 + lunge * tuning.lungeSpeedGain,
        postureBias: 0,
        companionTarget: true,
        playfulChase: true,
        chaseTuning: tuning,
        choreographyPhase: phase,
      });
    }
    const tuning = sceneTuning(state, activity.current);
    if (activity.current === ACTIVITIES.individualFollow
      && activity.ageRealSeconds >= activityDwell(fish, activity.current).maximum
        - INDIVIDUAL_FOLLOW_PEEL_SECONDS) {
      // Finish the sentence before the dwell boundary. Generate several
      // short bounded exits and choose the one that actually opens the most
      // space from the leader. This stays readable even when the obvious
      // away vector points into a wall or the protected depth envelope.
      const away = safeNormalize(
        fish.x - companion.x,
        fish.y - companion.y,
        fish.seed < companion.seed ? -1 : 1,
        0,
      );
      const tangent = { x: -away.y, y: away.x };
      const candidates = [
        boundedPlantPoint(fish, state, fish.x + away.x * 3.6, fish.y + away.y * 2.8),
        boundedPlantPoint(
          fish, state,
          fish.x + away.x * 1.5 + tangent.x * 3.2,
          fish.y + away.y * 1.2 + tangent.y * 2.5,
        ),
        boundedPlantPoint(
          fish, state,
          fish.x + away.x * 1.5 - tangent.x * 3.2,
          fish.y + away.y * 1.2 - tangent.y * 2.5,
        ),
      ];
      const currentGap = Math.hypot(fish.x - companion.x, fish.y - companion.y);
      const departure = candidates.reduce((best, candidate) => {
        const gap = Math.hypot(candidate.x - companion.x, candidate.y - companion.y);
        return gap > best.gap ? { point: candidate, gap } : best;
      }, { point: { x: fish.x, y: fish.y }, gap: currentGap }).point;
      return choreographed(state, activity.current, {
        ...departure,
        speed: tuning.speedBase + traits.sociability * tuning.speedSociability * 0.55,
        postureBias: 0,
        companionTarget: true,
        choreographyPhase: "peel-away",
      });
    }
    const point = companionOffset(fish, companion, activity.current, state);
    const mutualCompanion = activity.current === ACTIVITIES.companionCruise
      && companion.activity?.current === ACTIVITIES.companionCruise
      && companion.activity?.targetId === fish.seed;
    const ownSeparationReady = activity.current === ACTIVITIES.companionCruise
      && activity.ageRealSeconds >= activityDwell(fish, activity.current).maximum - 4;
    const companionSeparationReady = mutualCompanion
      && Math.max(0, companion.activity?.ageRealSeconds ?? 0)
        >= activityDwell(companion, ACTIVITIES.companionCruise).maximum - 4;
    if (activity.current === ACTIVITIES.companionCruise
      && (ownSeparationReady || companionSeparationReady)) {
      const forward = fish.vx < 0 ? -1 : 1;
      const side = fish.y < companion.y ? -1 : 1;
      const departure = boundedPlantPoint(fish, state, fish.x + forward * 4, fish.y + side * 2);
      return choreographed(state, activity.current, {
        ...departure, speed: tuning.speedBase, postureBias: 0,
        choreographyPhase: "separate",
      });
    }
    // A mutual pair needs a shared travel velocity as well as spacing. Pure
    // reciprocal matching decays into two stationary fish keeping each other
    // company. Their mean heading supplies travel; neither copies the other's pose.
    const guide = fish.seed < companion.seed ? fish : companion;
    const forward = mutualCompanion ? {
      x: fish.vx + companion.vx < 0 ? -1 : 1,
      y: Math.sin(state.elapsedRealSeconds / 11 + sampleRange(guide.seed, 8502, 0, TAU)) * 0.08,
    } : null;
    return choreographed(state, activity.current, {
      x: point.x,
      y: point.y,
      speed: tuning.speedBase + traits.sociability * tuning.speedSociability,
      velocityX: mutualCompanion ? forward.x * tuning.speedBase : companion.vx,
      velocityY: mutualCompanion ? forward.y * tuning.speedBase : companion.vy,
      postureBias: 0,
      companionTarget: true,
      mutualCompanion,
      choreographyPhase: activity.current === ACTIVITIES.companionCruise ? "beside" : "trail",
    }, mutualCompanion ? "companion-cruise:mutual" : null);
  }
  if (activity.current === ACTIVITIES.substrateSearch) {
    if (!forageEligible(index)) return null;
    const tuning = sceneTuning(state, ACTIVITIES.substrateSearch);
    const forage = forageActivity(fish, index, state, activity);
    const halfWidth = spriteHalfWidth(fish);
    const searchSpan = Math.min(
      tuning.searchSpanColumns,
      state.cols * (0.065 + affinities.substrate * 0.055),
    );
    const searchPhase = (activity.ageRealSeconds ?? 0) * (0.13 + traits.activity * 0.065)
      + sampleRange(fish.seed, 25, 0, TAU);
    const sweptCenter = state.cols * (
      0.5 + 0.34 * Math.sin(state.elapsedRealSeconds / 97 + sampleRange(fish.seed, 26, 0, TAU))
    );
    const routeX = clamp(sweptCenter + Math.sin(searchPhase) * searchSpan, halfWidth, state.cols - halfWidth);
    const descentX = clamp(routeX, fish.x - 2.35, fish.x + 2.35);
    const recoveryScoot = forage.recovery * forage.scootDirection
      * (0.52 + affinities.substrate * 0.34);
    // A grazing fish creeps at about a tenth of a row per second while the
    // route point sweeps the tank; asking it to steer at a point ten columns
    // away spends the entire steering direction on the horizontal and leaves
    // nothing for the descent. The patch still leads the fish, only never by
    // further than it can answer.
    // A cloud of silt is a promise of something to eat, and a fish already
    // working the bottom is the one the promise is for.
    //
    // The lean is applied to the graze line itself rather than to the patch the
    // route sweeps, and that is the whole of why it is visible. The route point
    // swings up to searchSpanColumns either side of its centre and is then
    // clamped into the routeLeadColumns the fish can actually creep to this
    // frame, so it spends nearly every frame pinned against one edge of that
    // window: moving the centre of the sweep changes which edge only rarely,
    // and the measured pull toward a fresh cloud was seventeen thousandths of a
    // cell. Leaning the clamped point instead changes the direction the fish
    // creeps, which is what "its patch leans toward the disturbance" means.
    //
    // It stays a lean and not a summons. It is bounded by the same lead the
    // route is - the fish creeps, it never darts - and it fades with the
    // cloud's own salience, so the fish drifts back onto its sweep as the sand
    // settles rather than parking where the finger was.
    const graze = clamp(
      routeX + recoveryScoot,
      fish.x - tuning.routeLeadColumns,
      fish.x + tuning.routeLeadColumns,
    );
    const cloud = nearestConsequence(state, fish, "substrate-release");
    const lean = consequenceIsVisible(cloud)
      ? Math.sign(cloud.x - fish.x) * consequenceReach(state, fish, "substrate-release")
        * SILT_FORAGE_PULL * tuning.routeLeadColumns
      : 0;
    const grazeX = clamp(
      clamp(graze + lean, fish.x - tuning.routeLeadColumns, fish.x + tuning.routeLeadColumns),
      halfWidth,
      state.cols - halfWidth,
    );
    const x = forage.searching ? grazeX : descentX;
    return choreographed(state, activity.current, {
      x,
      // The graze line is the target for the descent as well as for the meal.
      // Stopping the descent at the swimming envelope would leave the fish too
      // far off the substrate to ever count as searching, and it would wait
      // there for a contact that can only begin once it is closer.
      //
      // The strike is not part of this target. Steering towards a dipped point
      // spreads a quarter-second lunge over the several seconds the fish needs
      // to answer a position request, which is how a peck ended up moving the
      // fish by a single pixel. tickIndividual() drives the plunge directly.
      y: substrateGrazeY(fish, state, x, index),
      speed: forage.searching
        ? tuning.searchSpeed + traits.activity * 0.075 + affinities.substrate * 0.035
        : tuning.descendSpeed + traits.activity * 0.18,
      // The strike snaps the nose down as well as the body: posture is the cue
      // that survives when the fish is small on the panel.
      //
      // The two rotations share one ceiling, and the sum is bounded here rather
      // than left to the clamp in tickVisualPose(). Silently clipping it makes
      // the authored peck rotation a lie - with a graze lean four degrees short
      // of the ceiling, every setting from four degrees upwards drew the same
      // strike - and a knob whose top three quarters do nothing is worse than
      // one with a smaller range. The authored pair is graded against this
      // ceiling in tests/choreography-tuning.test.js.
      postureBias: forage.searching
        ? tuning.grazePitchDegrees
          + forage.peck * peckRotationHeadroom(tuning.grazePitchDegrees, tuning.peckPitchDegrees)
        : 0,
      forageGrazing: true,
      forageSearching: forage.searching,
      peck: forage.peck,
      peckDisplacement: forage.peckDisplacement,
      forageEventSeed: forage.eventSeed,
      choreographyPhase: forage.searching ? (forage.peck > 0 ? "peck" : "search") : "descend",
    }, forage.searching ? "substrate-search:graze" : null);
  }
  if (activity.current === ACTIVITIES.openWaterRest) {
    if (!Number.isFinite(activity.targetX) || !Number.isFinite(activity.targetY)) return null;
    const tuning = sceneTuning(state, ACTIVITIES.openWaterRest);
    const distance = Math.hypot(activity.targetX - fish.x, activity.targetY - fish.y);
    const settled = distance < tuning.settleRadiusRows;
    const driftPhase = activity.ageRealSeconds * 0.34 + sampleRange(fish.seed, 8530, 0, TAU);
    const point = settled
      ? boundedPlantPoint(
        fish,
        state,
        activity.targetX + Math.sin(driftPhase) * tuning.driftAmplitudeRows,
        activity.targetY + Math.sin(driftPhase * 0.63) * tuning.driftVerticalRows,
      )
      : { x: activity.targetX, y: activity.targetY };
    return choreographed(state, activity.current, {
      x: point.x,
      y: point.y,
      speed: settled
        ? tuning.driftSpeed + traits.activity * 0.026
        : tuning.settleSpeed + traits.activity * 0.09,
      postureBias: 0,
      choreographyPhase: settled ? "drift" : "settle",
    }, settled ? null : "open-water-rest:settle");
  }

  // Cruise stays a moving broad behavior, not a waypoint activity.
  const cruiseTuning = sceneTuning(state, ACTIVITIES.cruise);
  const top = surfaceSafeY(fish, state, fish.x);
  const bottom = swimmingFloor(fish, state, fish.x, index);
  const preferredY = top + Math.max(0, bottom - top) * traits.preferredDepth;
  // Look a few body lengths ahead. Commit to an inward arc before the
  // glass, with a little more room for a cautious animal to come around.
  const margin = fishSpriteWidth(fish) / 2 + 2.4 + (1 - traits.boldness) * 2;
  const heading = fish.x < margin ? 1 : fish.x > state.cols - margin ? -1 : Math.sign(fish.vx) || 1;
  const time = state.elapsedRealSeconds;
  const meander = Math.sin(time * (0.19 + traits.curiosity * 0.17) + sampleRange(fish.seed, 23, 0, TAU));
  const rise = Math.sin(time * 0.61 + sampleRange(fish.seed, 24, 0, TAU));
  return choreographed(state, ACTIVITIES.cruise, {
    x: fish.x + heading * (6 + traits.boldness * 5),
    y: clamp(preferredY + (meander + rise * 0.48) * cruiseTuning.depthWaveRows, top, bottom),
    speed: cruiseTuning.speedBase + traits.activity * cruiseTuning.speedActivity,
    postureBias: 0,
    choreographyPhase: "cruise",
  });
}

function naturalCompletion(fish, activity, target, dwell) {
  if (!target) return false;
  const distance = Math.hypot(target.x - fish.x, target.y - fish.y);
  if ([ACTIVITIES.plantInvestigate, ACTIVITIES.plantShelter].includes(activity.current)) {
    return activity.plantVisitStage >= PLANT_VISIT_LAST_STAGE
      && distance <= (target.plantVisitArrivalRadius ?? PLANT_VISIT_ARRIVAL_RADIUS);
  }
  if (activity.ageRealSeconds < dwell.minimum) return false;
  if (activity.current === ACTIVITIES.wander || activity.current === ACTIVITIES.openWaterRest) return distance < 0.7;
  if (activity.current === ACTIVITIES.plantWeave) {
    return activity.weaveStage >= WEAVE_ROUTE_LAST_STAGE
      && distance <= WEAVE_ARRIVAL_RADIUS;
  }
  if (activity.current === ACTIVITIES.surfaceInvestigate) return activity.surfaceStage === 2 && distance < 0.72;
  if (activity.current === ACTIVITIES.arrivalEnter) return distance < 0.9;
  return false;
}/**
 * What the press this fish just answered left in the water, if the fish would
 * rather look at that than go back to what it was doing.
 *
 * The chain the plan asks for, and the only place in the simulation where an
 * environmental event competes with an activity. Three things keep it from
 * becoming a second summons:
 *
 * - it is asked once, at the end of a response, rather than every frame;
 * - the fish has to be inside the consequence's own, much smaller radius; and
 * - the answer comes from `selectActivity`, so the fish's ordinary utilities
 *   decide it. A fish with no taste for bubbles resumes its thread, which is
 *   the plan's "do not force a fish to investigate every touch bubble".
 *
 * Returns the activity only when the fish chose to go to the consequence, so
 * the caller can fall through to ordinary recovery otherwise.
 */
function noticedConsequence(fish, index, state, context) {
  const consequences = environmentStimuli(state);
  if (!consequences.length) return null;
  if (!consequences.some((stimulus) => perceivesStimulus(fish, stimulus))) return null;
  const chosen = selectActivity(fish, index, state, context);
  if (chosen.current === ACTIVITIES.bubbleInvestigate
    && typeof chosen.targetId === "string"
    && consequences.some((stimulus) => chosen.targetId.includes(stimulus.id))) return chosen;
  if (chosen.current === ACTIVITIES.surfaceInvestigate
    && consequences.some((stimulus) => stimulus.source === "surface-break"
      && Math.abs(stimulus.x - chosen.targetX) <= stimulus.radius)) return chosen;
  return null;
}

// A faster neighbour overtaking a follower is a brief invitation to play.
// The passing fish needn't be its favourite companion. Only the trailing
// fish can take up the invitation, so the pair cannot chase one another.
function passingPlaymate(fish, state, traits) {
  if (traits.activity < 0.38 || traits.sociability < 0.34 || fish.drives.energy < 0.43
    || state.timeOfDayHours < 6 || state.timeOfDayHours >= 20) return null;
  const reach = sceneTuning(state, ACTIVITIES.playfulChase).recognitionRadiusRows;
  const facing = fish.visual?.targetFacing ?? Math.sign(fish.vx);
  let best = null;
  let bestScore = 0;
  for (const other of state.individuals) {
    const ahead = facing * (other.x - fish.x);
    if (ahead <= 0 || ahead > reach || facing * (other.vx - fish.vx) < 0.42
      || facing * other.vx < 0.62 || other.behavior.current === "rest" || other.behavior.current === "forage"
      || other.attention || other.activity.current === ACTIVITIES.playfulChase) continue;
    const distance = Math.hypot(ahead, (other.y - fish.y) * 1.8);
    if (distance > reach || distance < 1.65) continue;
    const affinity = pairCompatibility(fish.seed, other.seed);
    if (affinity < 0.66 - 0.13 * traits.boldness) continue;
    const score = affinity + familiarityFor(fish, other.seed) - distance * 0.045;
    if (score > bestScore) {
      best = other;
      bestScore = score;
    }
  }
  return best;
}

export function tickFishActivity(fish, index, state, realDelta, context = {}) {
  const traits = context.traits ?? traitsFromSeed(fish.seed, fish.history);
  const affinities = context.affinities ?? affinitiesFromSeed(fish.seed);
  const resolve = (activity, attention) => resolveActivityTarget(fish, index, state, activity, {
    ...context,
    traits,
    affinities,
    attention,
  });

  // The response this fish is giving to the last disturbance it noticed, one
  // frame older. Roles are assigned once, when the press lands (see
  // src/sim/attention.js); this is where they play out and expire.
  const previousAttention = fish.attention ?? null;
  // The event this fish is answering, as the aquarium currently holds it. It is
  // how a responder finds out that a held finger has lifted - `ageAttention`
  // turns the answer into an aftermath the moment it is no longer held, so a
  // release the browser never delivered cannot leave a fish attending forever.
  const answered = previousAttention
    ? (state.stimuli ?? []).find((entry) => entry.id === previousAttention.stimulusId) ?? null
    : null;
  let attention = ageAttention(previousAttention, realDelta, { fish, stimulus: answered });
  const previous = normalizedActivity(fish);

  if (attentionInvestigates(attention)) {
    const entering = previous.current !== ACTIVITIES.touchReact;
    // What the fish was doing when it turned, so it has something to go back
    // to. A delayed investigator captures this at the moment it converts, which
    // is the activity it was actually finishing.
    if (entering && !attention.resume) attention = { ...attention, resume: previous };
    const activity = entering
      ? {
        ...createActivityState(ACTIVITIES.touchReact, previous.current),
        targetType: "touch",
        targetId: attention.stimulusId,
        targetX: attention.x,
        targetY: attention.y,
      }
      : { ...previous, ageRealSeconds: previous.ageRealSeconds + realDelta };
    return { activity, attention, target: resolve(activity, attention) };
  }

  let activity = previous;
  // Recovery. A response that ends must not be a hard cancellation into a fresh
  // utility choice - that is what made the old global reaction feel like a
  // switch being flipped. A fish that has finished looking goes back to what it
  // was doing, if that is still something it could be doing.
  if (previous.current === ACTIVITIES.touchReact) {
    // One look around first. A fish that has just finished answering a press is
    // standing in whatever the press left behind - the air it knocked out of
    // the gravel, a patch of surface still breaking - and that is the one
    // moment in the aquarium where a consequence is plainly in front of
    // somebody. It is still a choice and not a summons: the ordinary utilities
    // decide it, so a fish with no taste for bubbles picks its thread back up
    // and only the fish that would have gone looking goes.
    const noticed = noticedConsequence(fish, index, state, { ...context, traits, affinities });
    if (noticed && resolve(noticed, null)) {
      activity = noticed;
    } else {
      const resume = previousAttention?.resume ?? null;
      const resumable = resume
        && resume.current !== ACTIVITIES.touchReact
        && activityMatchesBehavior(resume.current, fish.behavior?.current);
      const resumed = resumable
        ? { ...resume, ageRealSeconds: 0, weaveStageStartedAt: 0, plantVisitStageStartedAt: 0, surfaceStageStartedAt: 0 }
        : null;
      if (resumed && resolve(resumed, null)) activity = resumed;
    }
  }

  const compatible = activityMatchesBehavior(activity.current, fish.behavior?.current);
  const committedPlantVisit = [
    ACTIVITIES.plantInvestigate,
    ACTIVITIES.plantShelter,
    ACTIVITIES.plantWeave,
  ].includes(activity.current);
  const committedSurfaceVisit = activity.current === ACTIVITIES.surfaceInvestigate;
  if (!compatible && !committedPlantVisit && !committedSurfaceVisit) {
    activity = selectActivity(fish, index, state, { ...context, traits, affinities });
  } else if (activity !== previous) activity = { ...activity };
  else activity = { ...activity, ageRealSeconds: activity.ageRealSeconds + realDelta };

  // Route progression is evaluated from the fish's current physical position
  // before the next target is resolved. Elapsed time can rescue a stuck middle
  // leg, but it cannot normally move the route cursor.
  activity = advanceWeaveProgress(fish, state, activity);
  activity = advancePlantVisitProgress(fish, state, activity);

  if (activity.current === ACTIVITIES.surfaceInvestigate) {
    const stage = activity.surfaceStage ?? 0;
    const halfWidth = spriteHalfWidth(fish);
    const targetX = clamp(activity.targetX ?? fish.x, halfWidth, state.cols - halfWidth);
    const surfaceY = surfaceSafeY(fish, state, targetX);
    const arrived = Math.abs(fish.y - surfaceY) < 1.12
      && Math.abs(fish.x - targetX) < 2;
    const held = activity.ageRealSeconds - (activity.surfaceStageStartedAt ?? 0);
    if ((stage === 0 && arrived) || (stage === 1 && held >= 2.8)) {
      activity = { ...activity, surfaceStage: stage + 1, surfaceStageStartedAt: activity.ageRealSeconds };
    }
  }
  if (!attention && activity.previous !== ACTIVITIES.playfulChase
    && (activity.current === ACTIVITIES.schoolFollow || activity.current === ACTIVITIES.individualFollow)
    && activity.ageRealSeconds > activityDwell(fish, activity.current).minimum) {
    const playmate = passingPlaymate(fish, state, traits);
    if (playmate) {
      activity = { ...createActivityState(ACTIVITIES.playfulChase, activity.current),
        targetType: "fish", targetId: playmate.seed };
    }
  }
  let target = resolve(activity, attention);
  const dwell = activityDwell(fish, activity.current);
  const activitySafetyMaximum = activity.current === ACTIVITIES.plantInvestigate
    ? Math.max(dwell.maximum, 42)
    : activity.current === ACTIVITIES.plantShelter
      ? Math.max(dwell.maximum, 52)
      : activity.current === ACTIVITIES.plantWeave
        ? WEAVE_ROUTE_FAILURE_SECONDS
        : activity.current === ACTIVITIES.surfaceInvestigate ? 35 : dwell.maximum;
  if (!target
    || activity.ageRealSeconds >= activitySafetyMaximum
    || naturalCompletion(fish, activity, target, dwell)) {
    activity = selectActivity({ ...fish, activity }, index, state, { ...context, traits, affinities });
    target = resolve(activity, attention);
  }

  if (!target) {
    activity = createActivityState(defaultActivityForBehavior(fish.behavior?.current), activity.current);
    target = resolve(activity, attention);
  }
  return {
    activity: latchForageContact(activity, {
      searching: target?.forageSearching,
      peck: target?.peck,
      eventSeed: target?.forageEventSeed,
    }),
    attention,
    // A fish that is not going anywhere still shows that it noticed: the
    // response is shaped into the motion it was already making.
    target: shapeTargetForAttention(target, fish, attention),
  };
}

// Latch the strike that landed. `resolveActivityTarget()` has already decided
// whether this frame's peck reached the sand, from the pose the fish is drawn
// in; the silt it lifts outlives that pose by half a second, so the tail is
// keyed to the event rather than re-asking whether the nose is still down.
// Cleared as soon as the fish is no longer working the substrate, so a puff
// cannot outlive the bout that raised it.
export function latchForageContact(activity, forage) {
  if (!forage?.searching) {
    return activity.contactSeed === null && activity.priorContactSeed === null
      ? activity
      : { ...activity, contactSeed: null, priorContactSeed: null,
        contactX: null, contactY: null, priorContactX: null, priorContactY: null };
  }
  if (!(forage.peck > 0)) return activity;
  const seed = Number.isSafeInteger(forage.eventSeed) ? forage.eventSeed : null;
  if (activity.contactSeed === seed) return activity;
  return { ...activity, contactSeed: seed, priorContactSeed: activity.contactSeed,
    contactX: null, contactY: null,
    priorContactX: activity.contactX ?? null, priorContactY: activity.contactY ?? null };
}

// Company is only company when there are fish within reach of it. A school
// spread around an empty centroid must not relieve the social drive, so
// engagement counts the members actually close by rather than the aggregate
// center the follower happens to be steering toward.
export function schoolContact(fish, school) {
  if (!school?.length) return 0;
  let contact = 0;
  for (const member of school) {
    const distance = Math.hypot(fish.x - member.x, fish.y - member.y);
    if (distance >= SCHOOL_CONTACT_RADIUS) continue;
    contact += 1 - distance / SCHOOL_CONTACT_RADIUS;
  }
  return clamp(contact / SCHOOL_CONTACT_SATURATION, 0, 1);
}

export function socialEngagement(fish, state, school = state.school) {
  if (fish.behavior?.current !== "social") return 0;
  const activity = normalizedActivity(fish);
  if (activity.current === ACTIVITIES.schoolFollow) {
    return schoolContact(fish, school);
  }
  if ([ACTIVITIES.individualFollow, ACTIVITIES.companionCruise, ACTIVITIES.playfulChase].includes(activity.current)) {
    const companion = findFish(state, activity.targetId, fish.seed);
    if (!companion) return 0;
    const radius = activity.current === ACTIVITIES.companionCruise ? 5.4 : 4.3;
    return clamp(1 - Math.hypot(fish.x - companion.x, fish.y - companion.y) / radius, 0, 1);
  }
  return 0;
}
