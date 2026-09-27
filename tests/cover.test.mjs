/**
 * Covers: what a room shows to someone standing where they are.
 *
 * The rule and the fade are both pure, so the whole of the decision is testable without a canvas;
 * only the PIXI object that carries it is not. The area writers live in data.mjs with the rest but
 * are tested here, because "how does an indoor room work" is one question and splitting its answer
 * across two files is how half of it gets missed.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { paintPlan, shutAreas, stepAlpha } from "../scripts/cover.mjs";
import { setIndoor, isIndoor, anyIndoor, setIndoorMap, indoorMapOf } from "../scripts/data.mjs";

const box = [0, 0, 100, 0, 100, 100, 0, 100];
const areas = {
  A: { label: "A", shape: box, indoor: true },
  B: { label: "B", shape: box, indoor: true },
  C: { label: "C", shape: box },                                  // outdoors: the yard
  D: { label: "D", shape: box, indoor: true, blackout: true },    // hidden AND indoors
  E: { label: "E", indoor: true },                                // indoors, never traced
  F: { label: "F", shape: [1, 2, 3, 4], indoor: true },           // two points is a line
};
const seen = (...l) => new Set(l);
const byLabel = (plan) => Object.fromEntries(plan.map((p) => [p.label, p.paint]));

// ---- with an indoor map: the background is the exterior, sight takes the roof off ----

const withMap = (o) => paintPlan(areas, { hasIndoorMap: true, ...o });

test("a room you can see into shows the floor; one you cannot keeps the roof", () => {
  const plan = withMap({ visible: seen("A") });
  assert.equal(byLabel(plan).A, "indoor", "the roof comes off the room you can see");
  assert.equal(byLabel(plan).B, null, "⚠ nothing is drawn: the background IS the roof");
});

test("⚠ a roofed room still loses its name plate, even though nothing is painted over it", () => {
  // `shut` and `paint` are different questions, and this is the case that separates them.
  const plan = withMap({ visible: seen("A") });
  assert.equal(plan.find((p) => p.label === "B").shut, true);
  assert.equal(plan.find((p) => p.label === "A").shut, false, "a room you are in reads its own name");
});

test("an outdoor area is never touched: the yard is the same in both pictures", () => {
  assert.equal("C" in byLabel(withMap({ visible: seen() })), false);
});

test("⚠ the Keeper gets the floor, because that is what you run the game from", () => {
  const plan = withMap({ visible: seen(), seesAll: true });
  assert.equal(byLabel(plan).A, "indoor");
  assert.equal(byLabel(plan).B, "indoor");
});

// ---- with no indoor map: the background is the floorplan, so hide instead ----

const noMap = (o) => paintPlan(areas, { hasIndoorMap: false, ...o });

test("with no indoor map the rule inverts: a room you cannot see into is shut instead", () => {
  const plan = noMap({ visible: seen("A") });
  assert.equal(byLabel(plan).B, "shut");
  assert.equal("A" in byLabel(plan), false, "the background is already the floor, so nothing to draw");
});

test("⚠ and the Keeper is painted nothing at all, for the same reason", () => {
  assert.deepEqual(noMap({ visible: seen(), seesAll: true }).map((p) => p.label), []);
});

// ---- blackout beats both ----

test("⚠⚠ a blacked-out room is PAINTED OUT, not left undrawn", () => {
  // Hiding Atlas's own outline was enough on a blank grid and hides nothing on a real battlemap,
  // where the room is drawn into the background art. The user, 2026-09-24: "its covering an actual
  // drawing of a room ... unless we want to show a bare canvas which i do not".
  assert.equal(byLabel(withMap({ visible: seen() })).D, "blackout");
  assert.equal(byLabel(noMap({ visible: seen() })).D, "blackout");
});

test("⚠ a blackout ignores sight entirely: it is the Keeper saying the room is not there", () => {
  assert.equal(byLabel(withMap({ visible: seen("A", "B", "C", "D") })).D, "blackout",
    "seeing it changes nothing");
});

test("⚠ but the Keeper's own blackout gets no paint: blackout.mjs already draws it hatched", () => {
  assert.equal(byLabel(withMap({ visible: seen(), seesAll: true })).D, undefined);
});

// ---- degenerate rooms ----

test("a room with no usable polygon draws nothing rather than throwing", () => {
  const plan = byLabel(withMap({ visible: seen() }));
  assert.equal("E" in plan, false, "never traced");
  assert.equal("F" in plan, false, "two points is a line, not a room");
});

test("no map, no visible set, no crash", () => {
  assert.deepEqual(paintPlan(), []);
  assert.deepEqual(paintPlan({}, {}), []);
  assert.deepEqual(shutAreas(areas, {}).sort(), ["A", "B", "D"],
    "a null visible set means you see nothing, so every indoor room is shut");
});

test("⚠ SENSED does not reveal: the roof stays on and the silhouette rides above it", () => {
  // A sense reaching through the ground says something is moving in there, not what the room
  // looks like. Only `visible` takes a roof off.
  assert.deepEqual(shutAreas(areas, { visible: seen(), sensed: seen("A"), hasIndoorMap: true }).sort(),
    ["A", "B", "D"]);
});

// ---- the fade ----

test("stepAlpha walks toward the target and stops exactly on it", () => {
  assert.equal(stepAlpha(0, 1, 110, 220), 0.5);
  assert.equal(stepAlpha(0.5, 1, 110, 220), 1);
  assert.equal(stepAlpha(1, 0, 110, 220), 0.5);
  assert.equal(stepAlpha(0.5, 0, 110, 220), 0);
});

test("stepAlpha never overshoots, however long the frame took", () => {
  assert.equal(stepAlpha(0, 1, 100000, 220), 1, "a stalled tab must not send alpha past 1");
  assert.equal(stepAlpha(1, 0, 100000, 220), 0);
  assert.equal(stepAlpha(0.4, 0.4, 16, 220), 0.4, "already there is a no-op");
});

test("⚠ a zero or nonsense fade snaps, rather than dividing by zero and going NaN", () => {
  assert.equal(stepAlpha(0, 1, 16, 0), 1);
  assert.equal(stepAlpha(0.3, 0, 16, -5), 0);
  assert.equal(stepAlpha(0, 1, -16, 220), 0, "a negative frame advances nothing");
});

// ---- the flags ----

test("setIndoor writes and clears, and leaves the rest of the room alone", () => {
  const data = { areas: { A: { label: "A", name: "Hall", losIn: false, shape: box } } };
  const on = setIndoor(data, "A", true);
  assert.equal(isIndoor(on, "A"), true);
  assert.equal(on.areas.A.name, "Hall", "a roof is a costume, not a rewrite");
  assert.equal(on.areas.A.losIn, false);
  assert.equal(isIndoor(setIndoor(on, "A", false), "A"), false);
});

test("setIndoor on a room that is not there changes nothing", () => {
  const data = { areas: { A: { label: "A", shape: box } } };
  assert.equal(setIndoor(data, "Z", true), data);
});

test("anyIndoor lets the paint path stay out of the way on a map that uses none", () => {
  assert.equal(anyIndoor({ areas: { A: { label: "A" } } }), false);
  assert.equal(anyIndoor({ areas }), true, "anyIndoor takes the data wrapper, not the bare map");
  assert.equal(anyIndoor(), false);
  assert.equal(anyIndoor({}), false);
});

test("the indoor map is one path for the scene, set and cleared", () => {
  const data = { areas: {} };
  const set = setIndoorMap(data, "worlds/x/inside.webp");
  assert.equal(indoorMapOf(set), "worlds/x/inside.webp");
  assert.equal(indoorMapOf(setIndoorMap(set, null)), null);
  // ⚠⚠ NULLED, NOT DELETED, and this is load-bearing. The write goes through setFlag, which MERGES,
  //    so a key removed from the object is never mentioned in the update and the OLD path survives
  //    in the scene: clearing the interior looked like it worked while every indoor room went on
  //    reading a picture that had been dropped. Found live, 2026-09-24.
  assert.equal("indoorMap" in setIndoorMap(set, null), true, "the key must be WRITTEN as null");
  assert.equal(setIndoorMap(set, null).indoorMap, null);
});

test("⚠ a blank or junk path is no map, because an empty string would select the wrong mode", () => {
  const data = { areas: {} };
  assert.equal(indoorMapOf(setIndoorMap(data, "")), null);
  assert.equal(indoorMapOf(setIndoorMap(data, "   ")), null);
  assert.equal(indoorMapOf(setIndoorMap(data, 7)), null);
  assert.equal(indoorMapOf(setIndoorMap(data, "  a/b.webp  ")), "a/b.webp", "and it is trimmed");
});

test("setIndoorMap leaves the rooms alone", () => {
  const data = { areas: { A: { label: "A", indoor: true } }, connections: [["A", "B"]] };
  const out = setIndoorMap(data, "x.webp");
  assert.deepEqual(out.areas, data.areas);
  assert.deepEqual(out.connections, data.connections);
});
