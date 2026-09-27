/**
 * The viewpoint dial. The whole feature is four pure decisions (who sees everything, which tokens
 * seed the fog, where the toggle lands next, what the indicator says) wrapped in a setter, so
 * nearly all of it is testable without Foundry.
 *
 * ⚠ `game` and `canvas` are UNDECLARED IDENTIFIERS in Node, and optional chaining does not save
 *   you from that: `game?.user` throws ReferenceError where `globalThis.game` is merely
 *   undefined. Any test that reaches the glue has to plant one first.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  seesAll, seedsView, nextView, viewLabel, canView,
  viewMode, viewPinned, previewing, setViewMode, resetView, forgetToken, onViewChange,
  toggleView, viewAs,
  GM_VIEW, PLAYER_VIEW
} from "../scripts/viewpoint.mjs";

const warnings = [];

/** A canvas token, near enough for the glue: an id, an actor, and Atlas's flags. */
const tok = (id, { marker = false, actor = true } = {}) => ({
  document: {
    id,
    actor: actor ? { id: "actor-" + id } : null,
    flags: marker ? { atlas: { areaMarker: { label: id } } } : {}
  }
});

const asGM = (isGM = true, controlled = [], placeables = null) => {
  globalThis.game = { user: { isGM } };
  globalThis.canvas = { tokens: { controlled, placeables: placeables ?? controlled } };
  globalThis.ui = { notifications: { warn: (m) => warnings.push(m), info: () => {} } };
};

// ---- seesAll ----

test("seesAll: a GM with the dial at rest sees everything, which is today's behaviour", () => {
  assert.equal(seesAll({ isGM: true, mode: GM_VIEW }), true);
  assert.equal(seesAll({ isGM: true }), true, "the default mode is the GM's own eyes");
});

test("seesAll: turning the dial is the whole point, so a GM in player view does NOT", () => {
  assert.equal(seesAll({ isGM: true, mode: PLAYER_VIEW }), false);
});

test("seesAll: ⚠ a player can never be handed the map, whatever the mode says", () => {
  assert.equal(seesAll({ isGM: false, mode: GM_VIEW }), false);
  assert.equal(seesAll({ isGM: false, mode: PLAYER_VIEW }), false);
  assert.equal(seesAll({}), false, "no viewer at all is not a GM");
});

// ---- seedsView ----

test("seedsView: at rest, a token seeds the view when the viewer owns it", () => {
  assert.equal(seedsView("t1", { mode: GM_VIEW, isOwn: true }), true);
  assert.equal(seedsView("t1", { mode: GM_VIEW, isOwn: false }), false);
});

test("seedsView: with tokens pinned, those are the only eyes", () => {
  const o = { mode: PLAYER_VIEW, pinned: ["t1", "t3"], isPlayerOwned: true };
  assert.equal(seedsView("t1", o), true);
  assert.equal(seedsView("t3", o), true, "a multi-select is a shared viewpoint, not a fight");
  assert.equal(seedsView("t2", o), false, "another player token does not widen the preview");
  assert.equal(seedsView(null, o), false, "a token with no id cannot be a pinned one");
});

test("seedsView: nothing pinned means the party view", () => {
  const o = { mode: PLAYER_VIEW, pinned: [] };
  assert.equal(seedsView("t1", { ...o, isPlayerOwned: true }), true);
  assert.equal(seedsView("t9", { ...o, isPlayerOwned: false }), false, "the ogre is not the party");
});

test("seedsView: ⚠ a GM owns every actor, so `isOwn` must not leak into player view", () => {
  // This is the bug the whole file exists to prevent: isOwnView is true of EVERY token for a GM,
  // so seeding from it would open the map through the eyes of the entire cast at once.
  assert.equal(seedsView("ogre", { mode: PLAYER_VIEW, pinned: ["t1"], isOwn: true }), false);
  assert.equal(seedsView("ogre", { mode: PLAYER_VIEW, pinned: [], isOwn: true }), false);
});

// ---- nextView ----

test("nextView: from rest, the toggle takes whatever is selected", () => {
  assert.deepEqual(nextView({ mode: GM_VIEW, controlled: ["t1"] }), { mode: PLAYER_VIEW, pinned: ["t1"] });
  assert.deepEqual(nextView({ mode: GM_VIEW, controlled: ["t1", "t2"] }),
    { mode: PLAYER_VIEW, pinned: ["t1", "t2"] },
    "⚠ a drag-select is a question about those tokens, not a misfire to be collapsed");
});

test("nextView: ⚠ nothing selected is a REFUSAL, because the party view looked like a no-op", () => {
  // A party spread across a map sees nearly all of it between them, so entering the preview with
  // nothing selected came out indistinguishable from the GM's own screen. The commonest way in
  // looked like the toggle was broken.
  assert.deepEqual(nextView({ mode: GM_VIEW, controlled: [] }),
    { mode: GM_VIEW, pinned: [], needsSelection: true });
});

test("nextView: pressing it again always comes home, whatever is selected", () => {
  assert.deepEqual(nextView({ mode: PLAYER_VIEW, controlled: ["t1"] }), { mode: GM_VIEW, pinned: [] });
  assert.deepEqual(nextView({ mode: PLAYER_VIEW, controlled: [] }), { mode: GM_VIEW, pinned: [] });
});

// ---- viewLabel ----

test("viewLabel: silent at rest, because there is nothing to warn about", () => {
  assert.equal(viewLabel({ mode: GM_VIEW }), "");
  assert.equal(viewLabel({ mode: GM_VIEW, pinned: ["t1"], names: ["Brann"] }), "");
});

test("viewLabel: never empty while the preview is live", () => {
  assert.match(viewLabel({ mode: PLAYER_VIEW, pinned: ["t1"], names: ["Brann"] }), /Brann/);
  assert.match(viewLabel({ mode: PLAYER_VIEW, pinned: [] }), /party/);
  assert.match(viewLabel({ mode: PLAYER_VIEW, pinned: ["t1", "t2"], names: ["Brann", "Sel"] }), /Brann and Sel/);
  assert.match(viewLabel({ mode: PLAYER_VIEW, pinned: ["a", "b", "c"], names: ["A", "B", "C"] }), /3 tokens/);
  assert.notEqual(viewLabel({ mode: PLAYER_VIEW, pinned: ["t1"], names: [] }), "",
    "⚠ a token whose name never arrived still gets a warning: the banner is a safety rail");
});

// ---- the dial ----

test("the dial rests on the GM's own eyes, so an untouched client behaves as it always did", () => {
  assert.equal(viewMode(), GM_VIEW);
  assert.deepEqual(viewPinned(), []);
  assert.equal(previewing(), false);
});

test("a GM can turn it, and resetView brings it back", () => {
  asGM();
  assert.equal(setViewMode(PLAYER_VIEW, ["t1"]), PLAYER_VIEW);
  assert.deepEqual(viewPinned(), ["t1"]);
  assert.equal(previewing(), true);
  assert.equal(resetView(), GM_VIEW);
  assert.deepEqual(viewPinned(), [], "leaving player view drops the pins with it");
});

test("a lone id is accepted where an array is expected, because callers will pass one", () => {
  asGM();
  setViewMode(PLAYER_VIEW, "t7");
  assert.deepEqual(viewPinned(), ["t7"]);
  resetView();
});

test("⚠ a player cannot turn it at all: the dial is a GM tool", () => {
  asGM(false);
  assert.equal(setViewMode(PLAYER_VIEW, ["t1"]), GM_VIEW);
  assert.equal(previewing(), false);
  resetView();
});

test("listeners fire on a real change and stay quiet on a no-op", () => {
  asGM();
  resetView();
  let calls = 0;
  let last = null;
  onViewChange((mode, pinned) => { calls += 1; last = [mode, pinned]; });

  setViewMode(PLAYER_VIEW, ["t1"]);
  assert.equal(calls, 1);
  assert.deepEqual(last, [PLAYER_VIEW, ["t1"]]);

  setViewMode(PLAYER_VIEW, ["t1"]);
  assert.equal(calls, 1, "⚠ re-selecting the same token must not stampede every consumer's redraw");

  setViewMode(PLAYER_VIEW, ["t2"]);
  assert.equal(calls, 2, "but swapping which token is a real change");

  resetView();
  assert.equal(calls, 3);
});

test("forgetToken narrows a multi-pin and only hands the map back on the last one", () => {
  asGM();
  setViewMode(PLAYER_VIEW, ["t1", "t2"]);
  forgetToken("t9");
  assert.deepEqual(viewPinned(), ["t1", "t2"], "someone else's deletion is not our problem");
  forgetToken("t1");
  assert.deepEqual(viewPinned(), ["t2"], "the rest of the selection is still a valid viewpoint");
  forgetToken("t2");
  assert.equal(previewing(), false, "⚠ never strand the client looking through eyes that are gone");
  resetView();
});

test("a listener that throws does not take the view change down with it", () => {
  asGM();
  resetView();
  let reached = false;
  onViewChange(() => { throw new Error("consumer blew up"); });
  onViewChange(() => { reached = true; });
  assert.doesNotThrow(() => setViewMode(PLAYER_VIEW, ["t1"]));
  assert.equal(reached, true, "the listeners after the bad one still run");
  resetView();
});

// ---- the macro's entry point ----

test("toggleView reads the live selection, and comes back on the second press", () => {
  asGM(true, [tok("t4"), tok("t5")]);
  assert.equal(toggleView(), PLAYER_VIEW);
  assert.deepEqual(viewPinned(), ["t4", "t5"]);
  assert.equal(toggleView(), GM_VIEW);
  assert.deepEqual(viewPinned(), []);
});

test("toggleView with nothing selected asks for a token instead of guessing", () => {
  asGM(true, []);
  warnings.length = 0;
  assert.equal(toggleView(), GM_VIEW);
  assert.equal(previewing(), false);
  assert.equal(warnings.length, 1, "silence would read as the macro being broken");
});

test("the party view is still reachable, but only by asking for it out loud", () => {
  asGM();
  viewAs();
  assert.equal(previewing(), true);
  assert.deepEqual(viewPinned(), []);
  resetView();
});

test("⚠ a player pressing a shared macro is told, not silently ignored", () => {
  asGM(false, ["t1"]);
  warnings.length = 0;
  assert.equal(toggleView(), GM_VIEW);
  assert.equal(previewing(), false);
  assert.equal(warnings.length, 1, "a macro that does nothing looks broken");
});

test("viewAs takes documents, placeables or bare ids, and ignores the junk", () => {
  const all = [tok("t1"), tok("t2"), tok("t3")];
  asGM(true, [], all);
  viewAs(all[0], { id: "t2" }, "t3", null, undefined);
  assert.deepEqual(viewPinned(), ["t1", "t2", "t3"]);
  viewAs();
  assert.deepEqual(viewPinned(), [], "no arguments is the party view, not a crash");
  resetView();
});

// ---- furniture is not a viewpoint ----

test("canView: ⚠⚠ a room label is a token, and clicking one selects it", () => {
  assert.equal(canView({ hasActor: true, isMarker: true }), false);
  assert.equal(canView({ hasActor: true, isMarker: false }), true);
});

test("canView: a token with no actor, and one the host calls a prop, are both furniture", () => {
  assert.equal(canView({ hasActor: false }), false);
  assert.equal(canView({ hasActor: true, passesFilter: false }), false, "ward lamps, party pins, thrown axes");
  assert.equal(canView({}), false, "nothing at all is not a creature");
});

test("⚠ a marker's ACTOR TYPE is not the test: the flag is", () => {
  // A marker actor wears whatever type the host yielded, which in at least one host is the very
  // type its player characters use. A type test would admit the labels and refuse the enemies.
  // canView never sees a type, and that is the point.
  assert.equal(canView({ hasActor: true, isMarker: true, passesFilter: true }), false);
});

test("toggleView refuses a room label, and says which mistake you made", () => {
  asGM(true, [tok("D", { marker: true })]);
  warnings.length = 0;
  assert.equal(toggleView(), GM_VIEW);
  assert.equal(previewing(), false);
  assert.match(warnings[0] ?? "", /room label/, "telling them to select a token is useless: they did");
});

test("a label caught in a drag-select is dropped, the creature beside it still works", () => {
  asGM(true, [tok("D", { marker: true }), tok("bunk")]);
  assert.equal(toggleView(), PLAYER_VIEW);
  assert.deepEqual(viewPinned(), ["bunk"], "the furniture is filtered, not the whole press refused");
  resetView();
});

test("viewAs refuses furniture too, so the rule cannot be walked around", () => {
  const all = [tok("D", { marker: true }), tok("bunk")];
  asGM(true, [], all);
  viewAs(all[0]);
  assert.deepEqual(viewPinned(), [], "a label alone leaves nothing to look through");
  viewAs(all[0], all[1]);
  assert.deepEqual(viewPinned(), ["bunk"]);
  resetView();
});
