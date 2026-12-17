import assert from "node:assert/strict";
import test from "node:test";

import { createShowcaseState, showcaseSubjects, tickShowcase } from "../src/dev/behavior-showcase.js";
import { chaseEvasionForFish } from "../src/sim/fish-choreography.js";
import { resolveActivityTarget } from "../src/sim/fish-activities.js";
import { PLAY_LIMIT } from "../src/sim/play.js";

const cast = [2, 3, 5, 83, 98];

function observe(scenario, seed) {
  let state = createShowcaseState({ scenario, seed });
  return Array.from({ length: 100 }, () => {
    state = tickShowcase(state, 0.1, scenario);
    return showcaseSubjects(state, scenario).map(({ fish }) => fish);
  });
}

test("a head start, a sustained run, then the other fish leads a return sprint", () => {
  for (const seed of cast) {
    const frames = observe("playful-chase", seed);
    const first = (i, sign) => frames.findIndex(pair => sign * pair[i].vx > 3);
    const longest = (sign) => {
      let run = 0;
      return Math.max(...frames.map(([a, b]) => {
        // The two actors swap the lead without needing to pass through each other.
        const together = b.x > a.x && b.x - a.x < 14 && sign * a.vx > 4 && sign * b.vx > 4;
        run = together ? run + 1 : 0;
        return run;
      }));
    };
    assert.ok(first(1, 1) >= 0 && first(1, 1) + 2 < first(0, 1));
    assert.ok(first(0, -1) > first(0, 1) && first(0, -1) < first(1, -1));
    assert.ok(longest(1) >= 10 && longest(-1) >= 10, "each fish must lead for at least a second");
    for (const i of [0, 1]) {
      const positions = frames.map(pair => pair[i].x);
      const farthest = Math.max(...positions);
      assert.ok(farthest - positions[0] > 10 && farthest - positions.at(-1) > 10);
      assert.ok(frames.every(pair => Math.hypot(pair[i].vx, 2 * pair[i].vy) <= PLAY_LIMIT + 1e-6));
      assert.ok(frames[30][i].swim.nearGlass > 0.8 && frames.at(-1)[i].swim.nearGlass < 0.1);
    }
    assert.notEqual(frames.at(-1)[0].activity.current, "playful-chase");
    assert.equal(frames.at(-1)[0].activity.play, undefined);
  }
});

test("at either wall the fish with room invites the other to follow it out", () => {
  const scenario = "playful-chase";
  for (const away of [1, -1]) {
    let state = createShowcaseState({ scenario, seed: 83 });
    const [inner, outer] = showcaseSubjects(state, scenario);
    const edge = away === 1 ? 0 : state.cols;
    const individuals = state.individuals.slice();
    for (const { fish, index } of [inner, outer]) {
      const x = edge + away * (index === inner.index ? 15.2 : 10);
      individuals[index] = { ...fish, x, vx: -away * Math.abs(fish.vx) };
    }
    state = { ...state, individuals };
    const pairs = Array.from({ length: 60 }, () => {
      state = tickShowcase(state, 0.1, scenario);
      return showcaseSubjects(state, scenario).map(({ fish }) => fish);
    });
    const first = i => pairs.findIndex(pair => pair[i].vx * away > 3);
    assert.ok(first(0) >= 0 && first(0) + 2 < first(1));
    const [inviting, waiting] = pairs[10];
    assert.ok(inviting.vx * away > 3);
    assert.ok(Math.hypot(waiting.vx, 2 * waiting.vy) <= 0.421);
    assert.ok(pairs.every(([a, b]) => (a.x - b.x) * away > 0));
    for (const sign of [1, -1]) {
      assert.ok(pairs.filter(pair => pair.every(f => f.vx * sign > 4)).length >= 8);
    }
  }
});

test("intentional trailing and flank swimming have different silhouettes and no sprint", () => {
  for (const scenario of ["individual-follow", "companion-cruise"]) {
    for (const seed of cast) {
      const frames = observe(scenario, seed);
      const settled = frames.slice(30, 80);
      const together = settled.filter(([a, b]) => {
        const dx = Math.abs(a.x - b.x);
        const dy = 2 * Math.abs(a.y - b.y);
        return scenario === "individual-follow" ? b.x - a.x > 3 && dx > dy : dy > 3 && dy > dx;
      });
      assert.ok(together.length > 40, scenario + " seed " + seed);
      assert.ok(settled.every(pair => pair.every(f => Math.abs(f.vx) < 4 && !f.swim.nearGlass)));
    }
  }
});

test("the pair disengages if separated or a swimmer attends to the viewer", () => {
  const scenario = "playful-chase";
  const state = createShowcaseState({ scenario, seed: 83 });
  const [{ fish: actor }, { fish: partner }] = showcaseSubjects(state, scenario);
  const activity = { ...actor.activity, ageRealSeconds: 2 };
  const chaser = { ...actor, activity };
  const far = { ...partner, x: 7 };
  for (const other of [far, { ...partner, attention: { mode: "investigate" } }]) {
    const snapshot = { ...state, individuals: [chaser, other] };
    assert.equal(resolveActivityTarget(chaser, 0, snapshot, activity), null);
  }
  assert.equal(chaseEvasionForFish(far, { ...state, individuals: [chaser, far] }), null);
  const distracted = { ...chaser, attention: { mode: "investigate" } };
  assert.equal(chaseEvasionForFish(partner, { ...state, individuals: [distracted, partner] }), null);
});

test("a plant visitor backs up between two looks and keeps facing the stem", () => {
  for (const seed of cast) {
    const looking = observe("plant-investigate", seed).flat().filter(f =>
      f.activity.current === "plant-investigate" && f.activity.plantVisitStage === 1);
    const facing = looking[0].visual.targetFacing;
    assert.ok(looking.every(f => f.visual.targetFacing === facing));
    const depth = looking.map(f => facing * f.x);
    const middle = depth.indexOf(Math.min(...depth));
    assert.ok(Math.max(...depth.slice(0, middle)) - depth[middle] > 1);
    assert.ok(Math.max(...depth.slice(middle)) - depth[middle] > 1);
    assert.ok(looking.some(f => f.visual.pitch < -15) && looking.some(f => f.visual.pitch > 15));
  }
});
