export const DISPLAY = Object.freeze({
  cols: 66, rows: 20, pixelWidth: 800, pixelHeight: 480,
});

// Authoring metrics for the bundled bitmap glyphs. Physical scene dimensions
// are mapped continuously and are not constrained to multiples of these values.
export const CELL_WIDTH = 12;
export const CELL_HEIGHT = 24;
// This remains the simulation's safe swimming clearance. The visible surface
// is a separate sub-row boundary owned by sim/environment.js.
export const WATERLINE_ROWS = 2;
// A shallow floor occupies 15% of landscape, enough for rooted colonies at
// different distances. Terrain relief is applied around its rear edge.
export const SUBSTRATE_ROWS = 3;
// The lowest row a press can reach. A viewer cannot touch inside the gravel, so
// a press here is a press *on* the sand: it is where the substrate bubble burst
// comes from and what makes a tap read as one at the bottom. `applyTouch`
// clamps to it, the impulse's contact test uses it, and the stimulus classifier
// calls it the substrate.
export const TOUCH_FLOOR_ROWS = 5;
// Continuous visual depth can enlarge an individual beyond its authored logical
// footprint. The simulation uses the same hard ceiling for conservative water
// and substrate clearance without importing the renderer's depth module.
export const INDIVIDUAL_VISUAL_SCALE_MAX = 1.26;
// How much of a true rotation the drawn pitch is. One, because the renderer
// now performs one: the glyph bitmaps are rotated rasters rather than sheared
// upright characters, so a thirty degree pitch is drawn at thirty degrees and
// nothing has to be exaggerated to make it read.
//
// It was eight tenths, deliberately over-stated to about thirty-eight drawn
// degrees at a thirty degree pitch, because a body assembled from upright
// letters reads far flatter than its own axis and the positions were the only
// thing that could lean. That compensation is gone with the shear it
// compensated for. The constant stays because the substrate clearance has to
// reserve room for exactly the lean that gets drawn.
export const PITCH_ROTATION_FRACTION = 1;
// What the substrate clearance reserves for that lean. It is no longer a
// separate model of the drawing: the renderer rotates the fish by the full
// angle, so the reservation is the full angle too. The remaining disagreement -
// the renderer builds its opaque body from a box of its own, tail columns
// excluded, a swell added, a per-sprite scale, which this side deliberately
// cannot see - is carried by the measured margin in sim/fish-motion.js. The
// seed sweep in tests/review-regressions.test.js grades where feeding fish
// actually land, and `npm run measure:screen` reports the lean the panel
// receives.
export const PITCH_CLEARANCE_FRACTION = 1;
export const DEFAULT_SEED = 0xa51c0a7e;
// A new aquarium is one hatchling, not a stocked tank. Everything else arrives
// on the fortnightly calendar in sim/fish-roster.js, which owns the whole
// schedule; these two are the counts the rest of the simulation and persistence
// bound themselves by. They are literals rather than imports because the roster
// module reaches the artwork, and the artwork reaches this file for its cell
// metrics - `MAX_INDIVIDUALS === ROSTER_SIZE` is asserted in the tests instead.
export const INITIAL_INDIVIDUAL_COUNT = 1;
export const MAX_INDIVIDUALS = 15;

// Drives never reach 0 or 1: a fish is never perfectly satisfied and never
// starves to death. Behaviour selection has to account for the ceiling, because
// a drive resting against it can no longer express that its need is still
// growing.
export const DRIVE_MINIMUM = 0.15;
export const DRIVE_MAXIMUM = 0.85;

// Biology only counts while a fish can still act on it. Hunger accrues on
// simulated time, but answering it costs real time: reaching the substrate is a
// swim, not a calculation. Left uncapped, an hour of appetite per rendered
// frame outruns any amount of foraging and the whole cast starves at the fast
// time scales. Drives therefore track simulated time up to this rate and no
// faster, the same concession relationship learning already makes.
export const MAX_DRIVE_HOURS_PER_REAL_SECOND = 1;

// A behavior has to be held long enough for the fish to actually carry it out.
// The simulated-seconds floor is the original commitment and still governs at
// real time; the real-seconds floor keeps that commitment meaningful once
// simulated time runs faster, where 38 simulated seconds elapse inside a single
// frame and a fish would abandon foraging long before it finished descending.
// Together they keep the pace of behavior change readable at every time scale.
// Reference duration, scaled by each swimmer's patience before the real-time floor.
export const MIN_BEHAVIOR_SIM_SECONDS = 38;
export const MIN_BEHAVIOR_REAL_SECONDS = 12;

// `schoolCount` is the size the school grows *to*. A new aquarium shows a
// quarter of it and fills in continuously over the following months; see
// schoolCountFor() in sim/fish-roster.js.
export const DEFAULT_SETTINGS = Object.freeze({
  timeScale: 1,
  schoolCount: 32,
  separation: 1.25,
  alignment: 0.72,
  cohesion: 0.48,
  boundary: 1.1,
  depthPreference: 0.24,
  schoolSpeed: 1.45,
});

// The supported controls, shared by initialization, tuning and save restore.
// Validate before allocating the school or handing values to the simulation.
export const SETTING_LIMITS = Object.freeze({
  timeScale: Object.freeze([1, 604800]),
  schoolCount: Object.freeze([25, 40]),
  separation: Object.freeze([0, 2.5]),
  alignment: Object.freeze([0, 1.5]),
  cohesion: Object.freeze([0, 1.2]),
  boundary: Object.freeze([0.2, 2.2]),
  depthPreference: Object.freeze([0, 0.8]),
  schoolSpeed: Object.freeze([0.5, 2.4]),
});

export function sanitizeSettings(settings, fallback = DEFAULT_SETTINGS) {
  return Object.fromEntries(Object.entries(SETTING_LIMITS).map(([key, [minimum, maximum]]) => {
    const value = Number.isFinite(settings?.[key]) ? settings[key]
      : Number.isFinite(fallback?.[key]) ? fallback[key] : DEFAULT_SETTINGS[key];
    const bounded = Math.max(minimum, Math.min(maximum, value));
    return [key, key === "schoolCount" ? Math.round(bounded) : bounded];
  }));
}

export function waterBounds(state) {
  return {
    top: WATERLINE_ROWS,
    bottom: state.rows - SUBSTRATE_ROWS,
    height: state.rows - WATERLINE_ROWS - SUBSTRATE_ROWS,
  };
}
