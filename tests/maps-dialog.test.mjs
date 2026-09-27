/**
 * The scene's map palette, and the dialog that lays them in.
 *
 * ⚠ THE PALETTE AND THE LIVE ONE ARE DIFFERENT FACTS, and most of these tests exist to keep them
 *   from collapsing into each other: `maps` is what the scene has, `indoorMap` is which of them an
 *   indoor room is showing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mapsDialogHTML, mapName } from "../scripts/maps-dialog.mjs";
import { mapsOf, addMap, removeMap, setIndoorMap, indoorMapOf } from "../scripts/data.mjs";

const A = "worlds/w/roofed.webp";
const I = "worlds/w/inside.webp";

// ---- the palette ----

test("maps start empty and add in the order they were laid in", () => {
  let d = { areas: {} };
  assert.deepEqual(mapsOf(d), []);
  d = addMap(d, A);
  d = addMap(d, I);
  assert.deepEqual(mapsOf(d), [A, I]);
});

test("laying the same picture twice is a no-op, not a duplicate row", () => {
  const d = addMap({ areas: {} }, A);
  assert.equal(addMap(d, A), d);
  assert.equal(addMap(d, "  " + A + "  "), d, "and it is trimmed before the comparison");
});

test("junk is not a map", () => {
  const d = { areas: {} };
  for (const junk of ["", "   ", null, undefined, 7, {}]) assert.equal(addMap(d, junk), d);
  assert.deepEqual(mapsOf({ maps: ["ok", "", null, 3] }), ["ok"], "and a junk row never reads back");
  assert.deepEqual(mapsOf(), []);
});

test("⚠⚠ dropping the LIVE map clears indoorMap with it", () => {
  // Otherwise the scene points at a picture it no longer has, and every indoor room quietly goes
  // back to darkening with nothing on screen to say why.
  let d = addMap(addMap({ areas: {} }, A), I);
  d = setIndoorMap(d, I);
  assert.equal(indoorMapOf(d), I);
  d = removeMap(d, I);
  assert.deepEqual(mapsOf(d), [A]);
  assert.equal(indoorMapOf(d), null);
});

test("dropping a spare leaves the live one alone", () => {
  let d = setIndoorMap(addMap(addMap({ areas: {} }, A), I), I);
  d = removeMap(d, A);
  assert.deepEqual(mapsOf(d), [I]);
  assert.equal(indoorMapOf(d), I, "the interior is untouched");
});

test("dropping a map the scene never had changes nothing", () => {
  const d = addMap({ areas: {} }, A);
  assert.equal(removeMap(d, "nope.webp"), d);
});

test("the palette never touches the rooms", () => {
  const d = { areas: { A: { label: "A", indoor: true } }, connections: [["A", "B"]] };
  const out = removeMap(addMap(d, A), A);
  assert.deepEqual(out.areas, d.areas);
  assert.deepEqual(out.connections, d.connections);
});

// ---- the markup ----

test("mapName shows the file, not the path a person cannot read", () => {
  assert.equal(mapName("worlds/w/art/lighthouse-interior.webp"), "lighthouse-interior.webp");
  assert.equal(mapName("flat.png"), "flat.png");
  assert.equal(mapName("a/b/c%20d.webp"), "c d.webp", "and it un-escapes the URL");
  assert.equal(mapName(null), "");
});

test("slot 1 is always the scene background, and is not editable here", () => {
  const html = mapsDialogHTML({ base: A, maps: [], live: null });
  assert.match(html, /scene background/);
  assert.match(html, />Base</);
  assert.doesNotMatch(html, /data-atlas-map-drop/, "⚠ the base can never be dropped from here");
  assert.doesNotMatch(html, /data-atlas-map-use/);
});

test("an added map can be made the interior, or dropped", () => {
  const html = mapsDialogHTML({ base: A, maps: [I], live: null });
  assert.match(html, new RegExp(`data-atlas-map-use="${I}"`));
  assert.match(html, new RegExp(`data-atlas-map-drop="${I}"`));
  assert.match(html, />Spare</, "laid in but not showing");
});

test("the live one reads as the interior and wears the open eye", () => {
  const html = mapsDialogHTML({ base: A, maps: [I], live: I });
  assert.match(html, />Interior</);
  assert.match(html, /atlas-map-slot live/);
  assert.match(html, /fa-eye"/);
});

test("⚠ the warnings say which of the three ways it can be half-set you are in", () => {
  assert.match(mapsDialogHTML({ base: null, maps: [], live: null }), /no background image/);
  assert.match(mapsDialogHTML({ base: A, maps: [], live: null }), /roofs off/);
  assert.match(mapsDialogHTML({ base: A, maps: [I], live: null }), /No interior is live/);
  assert.doesNotMatch(mapsDialogHTML({ base: A, maps: [I], live: I }), /atlas-map-warn/,
    "fully set is quiet");
});

test("there is always a way to add one", () => {
  for (const o of [{}, { base: A }, { base: A, maps: [I], live: I }]) {
    assert.match(mapsDialogHTML(o), /data-atlas-map-add/);
  }
});

test("a path with a quote in it cannot break out of the attribute", () => {
  const nasty = 'a/b".webp';
  const html = mapsDialogHTML({ base: null, maps: [nasty], live: null });
  assert.doesNotMatch(html, /data-atlas-map-use="a\/b"\.webp"/, "the quote is escaped");
  assert.match(html, /&quot;/);
});
