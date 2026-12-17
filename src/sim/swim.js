import { clamp } from "./entities.js";
import { fishSpriteWidth } from "./fish-growth.js";
import { sampleRange } from "./prng.js";

const TAU = 2 * Math.PI;

// A bout starts when momentum falls below an individual's comfortable pace.
// Count *cycles* rather than frames. A change of intent can end a bout early
// but never resets the travelling wave. All motor values are transient.
export function swimStroke(fish, traits, {
  travel, speed, demand, headingChange, lift, delta, motionScale, sprint = false,
}) {
  const previous = fish.swim;
  const small = clamp((7 - fishSpriteWidth(fish)) / 5, 0, 1);
  const energy = fish.drives?.energy ?? 0.5;
  const oldPhase = previous?.phase ?? sampleRange(fish.seed, 101, 0, TAU);
  const oldEffort = previous?.effort ?? 0.18;
  const glide = travel && demand > 0.17 * motionScale && headingChange < 0.62;
  let cycles = glide ? (previous?.cycles ?? 0) : 0;
  const deficit = demand - speed;
  const drive = traits.activity * 0.55 + energy * 0.45;
  if (glide && cycles <= 0) {
    // Vary the duration of a bout without resetting the travelling wave.
    const breath = Math.sin((fish.activity?.ageRealSeconds ?? 0) * (0.68 + drive * 0.6)
      + sampleRange(fish.seed, 102, 0, TAU));
    const trigger = demand * (0.24 + drive * 0.62 + breath * 0.19);
    if (speed < trigger) cycles = 0.56 + traits.boldness * 0.59 + drive * 0.42 + breath * 0.28;
  }
  const kicking = cycles > 0;
  const load = glide
    ? kicking ? 0.7 + traits.boldness * 0.22 + small * 0.08 : 0.07
    : 0.12 + demand * 0.54 + Math.max(0, deficit) * 1.25 + headingChange * 0.38;
  const response = load > oldEffort ? 10 : 4.9;
  const effort = oldEffort + (clamp(load, 0.08, 1) - oldEffort) * (1 - Math.exp(-response * delta));
  const frequency = (0.22 + effort * (1.04 + small * 0.48 + traits.activity * 0.56 + (sprint ? 0.68 : 0)))
    * (0.68 + 0.32 * motionScale);
  const phase = (oldPhase + TAU * frequency * delta) % TAU;
  const oldBend = previous?.bend ?? 0;
  const bend = oldBend + (clamp(lift * 1.9, -1, 1) - oldBend) * (1 - Math.exp(-5 * delta));
  // A game draws the pair into the same foreground water. Keep the
  // return to each fish's usual stratum slower than the approach.
  const near = previous?.nearGlass ?? 0;
  const nearGlass = near + ((sprint ? 1 : 0) - near) * (1 - Math.exp(-delta * (sprint ? 2.2 : 0.85)));
  const swim = { phase, effort, bend, nearGlass, cycles: Math.max(0, cycles - delta * frequency) };

  // Sample the pushes at mid-step so the force peaks on the centre crossing.
  const sweep = Math.sin(phase - Math.PI * frequency * delta - 3.2);
  const impulse = kicking ? demand * effort * (6.8 - 5.3 * sweep * sweep) : 0;
  return { swim, impulse, scull: !glide };
}

// Work in square units (one row is two columns). Thrust goes towards
// the aim while momentum continues along the old course. A fish can
// scull sideways and brake before it has turned far enough to kick again.
export function advanceSwimmer(fish, traits, aim, stroke, delta, response, turn, ceiling) {
  const vx = fish.vx;
  const vy = 2 * fish.vy;
  const speed = Math.hypot(vx, vy);
  const length = Math.max(1e-6, Math.hypot(aim.x, 2 * aim.y));
  const x = aim.x / length;
  const y = 2 * aim.y / length;
  const along = vx * x + vy * y;
  const steering = 1 - Math.exp(-turn * delta * (0.8 + traits.activity));
  const brake = along < 0 || aim.speed < 0.16;
  // A single sculling correction is enough to escape a perpendicular
  // stall. Let the head clear the turn before loading the first push.
  const scull = stroke.scull || (along < speed * 0.42 && !stroke.impulse);
  const progress = fish.visual?.turnProgress ?? 1;
  const purchase = clamp((progress - 0.19) * 2, 0.12, 1);
  const drag = 0.39 + 0.17 * speed + (brake ? 2.4 + traits.boldness * 2.1 : 0);
  const push = stroke.impulse * purchase * delta * response / 1.2;
  const forward = push + (scull ? aim.speed * delta * 1.45 : 0);
  const residual = steering * Math.max(0, along);
  const nextX = vx * (1 - steering) + x * (forward + residual);
  const nextY = vy * (1 - steering) + y * (forward + residual);
  const scale = 1 / Math.max(1 + drag * delta, Math.hypot(nextX, nextY) / ceiling);
  return { vx: nextX * scale, vy: nextY * scale / 2 };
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

// Two swimmers can attend to the same bubble, tuft or shoal for seconds.
// Reserve room around the body even when their depth lanes differ.
// Scale the two axes separately for long bodies in the 12 × 24 character grid.
export function bodySpacing(fish, index, space, traits) {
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
