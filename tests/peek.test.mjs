/**
 * The peek: one player, one room, right now.
 *
 * Everything that decides anything is pure, so the whole rule is testable without a canvas: what a
 * flag means, what a click does to it, which rooms actually open, and when it is over.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { peekOf, togglePeek, grantedAreas, peekEnded, readoutText } from "../scripts/peek.mjs";

const areas = {
  AB: { label: "AB", name: "Kitchen" },
  Y:  { label: "Y", name: "Parlor" },
  D:  { label: "D", blackout: true },
};

// ---- reading the flag ----

test("a peek is a room list and where they were standing", () => {
  assert.deepEqual(peekOf({ peek: { from: "AC", areas: ["AB"] } }), { from: "AC", areas: ["AB"] });
});

test("no peek, junk peek, empty peek: all nothing, and none of them throw", () => {
  for (const junk of [undefined, null, {}, { peek: null }, { peek: "AB" }, { peek: 7 },
    { peek: { areas: [] } }, { peek: { areas: "AB" } }, { peek: { areas: [1, null, ""] } }]) {
    assert.equal(peekOf(junk), null);
  }
});

test("a peek with no origin still reads, because a grant is a grant", () => {
  assert.deepEqual(peekOf({ peek: { areas: ["AB"] } }), { from: null, areas: ["AB"] });
});

// ---- the click ----

test("clicking a room grants it, and remembers where they stood", () => {
  assert.deepEqual(togglePeek(null, "AB", "AC"), { from: "AC", areas: ["AB"] });
});

test("⚠ clicking a granted room takes it BACK, so a misclick costs one click and not the peek", () => {
  const one = togglePeek(null, "AB", "AC");
  assert.deepEqual(togglePeek(one, "AB"), null, "the last one out ends the peek");
  const two = togglePeek(one, "Y");
  assert.deepEqual(two.areas, ["AB", "Y"]);
  assert.deepEqual(togglePeek(two, "AB").areas, ["Y"], "and the rest stays");
});

test("the origin is kept across later clicks, not re-read from wherever they are now", () => {
  const one = togglePeek(null, "AB", "AC");
  assert.equal(togglePeek(one, "Y", "SOMEWHERE-ELSE").from, "AC");
});

test("a click on nothing changes nothing", () => {
  const one = togglePeek(null, "AB", "AC");
  assert.equal(togglePeek(one, null), one);
  assert.equal(togglePeek(one, ""), one);
});

// ---- what actually opens ----

test("a granted room opens", () => {
  assert.deepEqual(grantedAreas({ from: "AC", areas: ["AB", "Y"] }, areas), ["AB", "Y"]);
});

test("⚠⚠ there is NO peeking into a blacked-out room", () => {
  // Blackout says the room is not on their map at all, and a peek that half-opened it would leave
  // the room both hidden and not. Lift the blackout first (user, 2026-09-24).
  assert.deepEqual(grantedAreas({ from: "AC", areas: ["D"] }, areas), []);
  assert.deepEqual(grantedAreas({ from: "AC", areas: ["AB", "D"] }, areas), ["AB"],
    "and the rest of the peek is unaffected");
});

test("a room that has since been deleted grants nothing rather than throwing", () => {
  assert.deepEqual(grantedAreas({ from: "AC", areas: ["GONE"] }, areas), []);
  assert.deepEqual(grantedAreas({ from: "AC", areas: ["AB"] }, {}), []);
  assert.deepEqual(grantedAreas(null, areas), []);
});

// ---- when it is over ----

test("⚠ a ROOM CHANGE ends it, a nudge inside the same room does not", () => {
  // "vision returns to normal on a room change as a safety feature for everyone" (user). Tidying a
  // token half a square must not silently end a live peek.
  const p = { from: "AC", areas: ["AB"] };
  assert.equal(peekEnded(p, "AC"), false, "still at the window");
  assert.equal(peekEnded(p, "AD"), true, "walked off");
});

test("standing nowhere in particular does not end it", () => {
  // A token in the gap between two hand-traced polygons is in no room at all; that is not a move
  // out of the doorway, and ending the peek on it would make peeks die at random.
  assert.equal(peekEnded({ from: "AC", areas: ["AB"] }, null), false);
});

test("nothing to end, and a peek that never knew where it started", () => {
  assert.equal(peekEnded(null, "AD"), false);
  assert.equal(peekEnded({ areas: ["AB"] }, "AD"), false, "no origin, so no room change to detect");
});

// ---- the readout ----

test("the readout always names WHO is looking, because the Keeper is talking to the table", () => {
  assert.match(readoutText("Cyrena", null, null), /Cyrena/);
  assert.match(readoutText("Cyrena", null, null), /click a room/);
  assert.match(readoutText("", null, null), /a token/, "even before the name arrives");
});

test("it says what THIS click would do, open or take back", () => {
  const p = { from: "AC", areas: ["AB"] };
  assert.match(readoutText("Cyrena", p, "Y"), /Y open/);
  assert.match(readoutText("Cyrena", p, "AB"), /AB back/);
});

test("and it shows what is already granted, so a peek cannot be left half-built unseen", () => {
  assert.match(readoutText("Cyrena", { from: "AC", areas: ["AB", "Y"] }, null), /AB Y/);
});
