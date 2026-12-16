import { clamp } from "./entities.js";
import { fishSpriteWidth } from "./fish-growth.js";
import { sampleRange } from "./prng.js";

const TAU = 2 * Math.PI;

// A bout starts when momentum falls below an individual's comfortable pace.
// Count *cycles* rather than frames. A change of intent can end a bout early
// but never resets the travelling wave. All motor values are transient.
export function swimStroke(fish, traits, {
  travel, speed, demand, headingChange, lift, delta, motionScale,
}) {
  const previous = fish.swim;
  const small = clamp((7 - fishSpriteWidth(fish)) / 5, 0, 1);
  const energy = fish.drives?.energy ?? 0.5;
  const oldPhase = previous?.phase ?? sampleRange(fish.seed, 101, 0, TAU);
  const oldEffort = previous?.effort ?? 0.18;
  const glide = travel && demand > 0.12 * motionScale && headingChange < 0.65;
  let cycles = glide ? (previous?.cycles ?? 0) : 0;
  const deficit = demand - speed;
  if (glide && cycles <= 0 && speed < demand * (0.42 + traits.activity * 0.36 + energy * 0.12)) {
    cycles = 0.52 + traits.boldness * 0.68 + energy * 0.34 + Math.sin(oldPhase) * 0.21;
  }
  const kicking = cycles > 0;
  const load = glide
    ? kicking ? 0.59 + traits.boldness * 0.29 + small * 0.1 : 0.095
    : 0.09 + demand * 0.65 + Math.max(0, deficit) * 1.25 + headingChange * 0.48;
  const response = load > oldEffort ? 8 : 4.6;
  const effort = oldEffort + (clamp(load, 0.08, 1) - oldEffort) * (1 - Math.exp(-response * delta));
  const frequency = (0.21 + effort * (0.87 + small * 0.56 + traits.activity * 0.55))
    * (0.68 + 0.32 * motionScale);
  const phase = (oldPhase + TAU * frequency * delta) % TAU;
  const oldBend = previous?.bend ?? 0;
  const bend = oldBend + (clamp(lift * 1.9, -1, 1) - oldBend) * (1 - Math.exp(-5 * delta));
  const swim = { phase, effort, bend, cycles: Math.max(0, cycles - delta * frequency) };

  // A tail generates most thrust as it crosses the midline. While coasting,
  // water drag bleeds off speed. Precision approaches keep their own braking.
  const sweep = Math.sin(phase - 3.2);
  const thrust = effort * (2.15 - 0.92 * sweep * sweep);
  return {
    swim,
    command: glide ? (kicking ? demand * (0.55 + thrust) : 0) : demand,
    response: glide ? (kicking ? 3.7 : 0.5 + small * 0.32) : null,
  };
}

// Pass on the side already open. A seed tie-break gives two fish at exactly
// the same height opposite answers. Only the strongest projected encounter
// acts on the swimmer; a whole crowd cannot sum to an explosive repulsion.
export function passingBias(fish, index, space, traits) {
  const self = space[index];
  const horizon = 1.9 - traits.boldness;
  let bias = 0;
  for (let i = 0; i < space.length; i += 1) {
    if (i === index) continue;
    const other = space[i];
    const plane = Math.abs(other.depth - self.depth);
    if (plane >= 0.38) continue;
    const dx = fish.x - other.x;
    const closing = dx * (fish.vx - other.vx) < 0;
    const offset = closing ? dx + (fish.vx - other.vx) * horizon : dx;
    const reach = self.radius + other.radius + 2.2 - traits.sociability;
    const dy = fish.y - other.y;
    const gap = (offset / reach) ** 2 + (dy / 3.1) ** 2;
    if (gap >= 1) continue;
    const side = Math.sign(dy) || (fish.seed < other.seed ? -1 : 1);
    const pressure = (1 - gap) * (1 - plane / 0.38) * (closing ? 1 : 0.58);
    if (pressure > Math.abs(bias)) bias = side * pressure;
  }
  return bias * (1.04 - traits.boldness * 0.45);
}

// Followers can aim at the same shoal member for many seconds. Make room
// around the swimmer's own body, independent of which small fish it follows.
// Scale the two axes separately for long bodies in the 12 × 24 character grid.
export function schoolSpacing(fish, index, space, traits) {
  const self = space[index];
  let x = 0;
  let y = 0;
  for (let i = 0; i < space.length; i += 1) {
    if (i === index) continue;
    const other = space[i];
    const dx = (fish.x - other.x) / (self.radius + other.radius + 2.6);
    const dy = (fish.y - other.y) / 4.2;
    const gap = dx * dx + dy * dy;
    if (gap >= 1) continue;
    // Allow passing silhouettes at different depths, but avoid resting
    // right on top of another adult even when the two planes are distinct.
    const weight = (1 - gap) * (1 - 0.48 * Math.abs(other.depth - self.depth));
    const scale = weight / Math.sqrt(Math.max(0.01, gap));
    x += dx * scale;
    y += (gap < 0.001 ? (fish.seed < other.seed ? -0.1 : 0.1) : dy) * scale;
  }
  const gain = (1.9 - 0.44 * traits.sociability) / Math.max(1, Math.sqrt(x * x + y * y));
  return { x: x * gain, y: y * gain };
}
