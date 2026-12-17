// Repose the original glyphs and silhouette between authoritative motor
// ticks. No pixels are blended, and no sample is fed back to the simulation.
const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;

function location(a, b, t) {
  return {
    ...a,
    x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t),
    vx: lerp(a.vx, b.vx, t), vy: lerp(a.vy, b.vy, t),
  };
}

function swimmer(a, b, t) {
  if (!b || a.seed !== b.seed) return a;
  const fish = location(a, b, t);
  if (a.swim && b.swim) {
    const first = a.swim;
    const last = b.swim;
    const arc = (last.phase - first.phase + TAU) % TAU;
    fish.swim = {
      ...first,
      phase: (first.phase + t * arc) % TAU,
      effort: lerp(first.effort, last.effort, t),
      nearGlass: lerp(first.nearGlass ?? 0, last.nearGlass ?? 0, t),
      bend: lerp(first.bend, last.bend, t),
      tailHeading: lerp(first.tailHeading, last.tailHeading, t),
    };
  }
  // Express both endpoints in the direction of the new turn, including
  // the tick that starts, reverses or completes a pivot.
  const from = a.visual;
  const to = b.visual;
  const progress = from.targetFacing === to.targetFacing ? from.turnProgress : 1 - from.turnProgress;
  const turnProgress = lerp(progress, to.turnProgress, t);
  fish.visual = {
    ...to, turnProgress,
    facing: turnProgress < 1 ? -to.targetFacing : to.targetFacing,
    pitch: lerp(from.pitch, to.pitch, t),
  };
  return fish;
}

export function motionSample(a, b, t) {
  if (t >= 1) return b;
  if (t <= 0 || a === b) return a;
  return {
    ...a,
    elapsedRealSeconds: lerp(a.elapsedRealSeconds, b.elapsedRealSeconds, t),
    individuals: a.individuals.map((fish, i) => swimmer(fish, b.individuals[i], t)),
    school: a.school.map((fish, i) => b.school[i] ? location(fish, b.school[i], t) : fish),
  };
}
