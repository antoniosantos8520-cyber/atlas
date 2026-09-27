// Atlas: COVERS. What a room shows to someone standing where they are.
//
// The scene's own background is the map everybody starts from: for a building, the ROOFED view. An
// area marked INDOOR is a room under that roof, and when your sight reaches into it, the indoor map
// is drawn through its outline and you see the floor. Walk out and the roof closes over it again.
//
//   set the base map  ->  draw the areas  ->  set the indoor map  ->  mark which areas are indoor
//
// ⚠ THE INDOOR MAP SELECTS THE MODE, so there is nothing extra to toggle:
//     indoor map set    the background is the EXTERIOR; an indoor room reveals the floor when seen
//     no indoor map     the background is the FLOORPLAN; an indoor room darkens when it is not
//   The second is what a map that only ships one image can do, and it is still worth having.
//
// ⚠ ONE IMAGE, MANY ROOMS, NOTHING SLICED. The indoor map is a whole-scene alternate in the same
//   frame as the background, and every room clips its own window into it. Six rooms of one building
//   line up because they are all reading the same picture in the same place.
//
// ⚠ IT RIDES THE EXISTING ANSWER. There is no new sight rule and no new state: a room asks the same
//   question the tokens already ask, `visible`, on the same signal. Presence falls out of it for
//   free, because you can always see the room you are standing in.
//
// ⚠ PER CLIENT. Nothing is written to the scene and nothing crosses a socket. Two players standing
//   in different rooms see two different maps, which is what Atlas already does with creatures,
//   applied to the floor they are standing on.
import { CONFIG } from "./config.mjs";
import { seesEverything, onViewChange } from "./viewpoint.mjs";
import { labelsCovered } from "./labels.mjs";
import { visibleAreas, onVisibilityChange } from "./runtime.mjs";

// ⚠⚠ BETWEEN FOUNDRY'S OWN TIERS, and this is the whole of the layering problem. The primary group
//    orders its children by elevation, then by `sortLayer`, and only then by `sort`. Foundry puts
//    the scene background at 0, every Drawing at 600 and every token at 700. A fresh PrimaryGraphics
//    defaults to sortLayer 0, so one added without this sinks under the map and is never seen at
//    all. 650 puts a paint over the room's outline, its connection lines and its door icons, and
//    still under every token.
const SORT_LAYER = 650;
const FADE_MS = 220;          // long enough to read as a lid, short enough not to lag a step

// ⚠ SHUT AND BLACKOUT ARE NOT THE SAME PAINT. "Shut" says you cannot see into this room, and a hair
//   of translucency keeps it reading as a lid over something. "Blackout" says the room is not on
//   your map at all, and must be flatly opaque: any translucency lets the battlemap show the room
//   through it, which is the whole thing it is hiding.
const PAINT = {
  shut:     { fill: 0x0b0c10, alpha: 0.96 },
  blackout: { fill: 0x000000, alpha: 1 }
};

const _covers = new Map();    // label -> { g, want, alpha, paint, src }
let _ticking = false;
let _tex = { src: null, texture: null };

// ---- the pure core ----

const usable = (shape) => Array.isArray(shape) && shape.length >= 6;

/**
 * What goes over which room, and does its name plate go with it. PURE, and the whole rule.
 *
 * Each entry is `{ label, paint, shut }`. `paint` is what to draw ("indoor", "shut", "blackout") or
 * null for "draw nothing, the background is already right". `shut` is whether the room's label is
 * taken away, which is NOT the same question: with an indoor map, a room you cannot see into needs
 * no paint at all (the background is the roof) and still must not sit under a plate naming it.
 *
 * ⚠⚠ A BLACKED-OUT ROOM IS PAINTED OUT, NOT LEFT UNDRAWN (user, 2026-09-24: "the blackout room is
 *    going to have to be black for players its covering an actual drawing of a room ... unless we
 *    want to show a bare canvas which i do not"). Hiding Atlas's own outline hides NOTHING on a
 *    real battlemap, where the room is drawn into the background art.
 *
 * ⚠ A BLACKOUT IGNORES SIGHT ENTIRELY. A room asks "can you see in"; a blackout is the Keeper
 *   saying the room is not there, so it is painted whether or not sight would have reached it.
 *
 * ⚠ THE KEEPER GETS THE FLOOR. With an indoor map they see every indoor room revealed, because the
 *   floorplan is what you run the game from. Their blacked-out rooms stay as blackout.mjs draws
 *   them, black and hatched, so no paint goes over those.
 *
 * ⚠ SENSED DOES NOT REVEAL. A sense reaching through the ground says something is moving in there,
 *   not what the room looks like, so the roof stays on and the silhouette rides above it.
 */
export function paintPlan(areas = {}, { visible = null, seesAll = false, hasIndoorMap = false } = {}) {
  const plan = [];
  for (const label of Object.keys(areas)) {
    const area = areas[label];
    if (!usable(area?.shape)) continue;
    // ⚠ BLACKOUT SHORT-CIRCUITS, for the Keeper too. Painting the floor over their blacked-out room
    //   would bury the black hatching that is the only thing telling them the room is hidden, and
    //   that marker matters more to the person running the game than seeing the furniture.
    if (area.blackout) {
      if (!seesAll) plan.push({ label, paint: "blackout", shut: true });
      continue;
    }
    if (!area.indoor) continue;
    const seen = seesAll || !!visible?.has?.(label);
    if (seen) {
      if (hasIndoorMap) plan.push({ label, paint: "indoor", shut: false });
      continue;                                    // no indoor map: the background already IS the floor
    }
    plan.push({ label, paint: hasIndoorMap ? null : "shut", shut: true });
  }
  return plan;
}

/** Just the rooms a viewer cannot see into, for anything that only needs that. */
export function shutAreas(areas, opts) {
  return paintPlan(areas, opts).filter((p) => p.shut).map((p) => p.label);
}

/**
 * One frame of a fade. PURE, so the easing is pinned by tests rather than by watching it.
 *
 * ⚠ FADE, NEVER SNAP. A token standing half in a doorway crosses the boundary repeatedly, and a
 *   paint that pops on and off reads as a fault. The same movement under a fade reads as a lid.
 */
export function stepAlpha(alpha, want, dtMs, fadeMs = FADE_MS) {
  if (!(fadeMs > 0)) return want;
  const step = Math.max(0, dtMs) / fadeMs;
  return want > alpha ? Math.min(want, alpha + step) : Math.max(want, alpha - step);
}

// ---- the canvas glue ----

function areaData() {
  const raw = canvas?.scene?.flags?.[CONFIG.flagScope]?.areaData;
  return (raw?.areas && Object.keys(raw.areas).length) ? raw : null;
}

/**
 * The indoor map's texture, or null while it is still loading or if there is none.
 *
 * ⚠ ASYNC, AND THE FIRST ANSWER IS ALWAYS NULL. Nothing waits on it: the load repaints when it
 *   lands, so the worst case is one frame of the base map before the floor appears.
 */
function indoorTexture(src) {
  if (!src) { _tex = { src: null, texture: null }; return null; }
  if (_tex.src === src) return _tex.texture;
  _tex = { src, texture: null };
  const load = foundry.canvas?.loadTexture ?? globalThis.loadTexture;
  Promise.resolve(load?.(src))
    .then((t) => { if (_tex.src === src && t) { _tex.texture = t; repaintCovers(); } })
    .catch((e) => console.warn("Atlas | the indoor map would not load:", src, e));
  return null;
}

/**
 * Map the indoor image onto the scene, so every room shows the RIGHT part of it.
 *
 * ⚠⚠ ANCHORED TO SCENE COORDINATES, NEVER TO THE POLYGON. A texture fill without a matrix starts at
 *    the shape's own origin, so each room would show the whole map squashed into itself and the six
 *    rooms of one building would disagree with each other. The Graphics is a child of the primary
 *    group, whose local space is the canvas, so the polygon points and this matrix are in the same
 *    space by construction.
 * ⚠ The image is stretched to the scene rect rather than assumed to match it pixel for pixel: the
 *   two maps get cropped out of a book by hand, and a few pixels of difference should not slide the
 *   floor sideways. The framing still has to match; nothing can detect a differently CROPPED image.
 */
function sceneMatrix(texture) {
  const d = canvas?.scene?.dimensions;
  if (!d || !texture?.width || !texture?.height) return null;
  return new PIXI.Matrix()
    .scale(d.sceneWidth / texture.width, d.sceneHeight / texture.height)
    .translate(d.sceneX, d.sceneY);
}

function draw(g, points, paint) {
  if (paint === "indoor") {
    const texture = _tex.texture;
    const matrix = sceneMatrix(texture);
    if (!texture || !matrix) return false;
    g.beginTextureFill({ texture, matrix }).drawPolygon(points).endFill();
    return true;
  }
  const look = PAINT[paint];
  if (!look) return false;
  g.beginFill(look.fill, look.alpha).drawPolygon(points).endFill();
  return true;
}

function ensure(label, points, paint) {
  const src = paint === "indoor" ? _tex.src : null;
  const held = _covers.get(label);
  // ⚠ A ROOM THAT CHANGES PAINT IS A NEW GRAPHIC. The fill is baked in at draw time, so a room
  //   blacked out while it was merely shut would keep the translucent fill and go on showing the
  //   battlemap through it. The same goes for an indoor map that has only just finished loading.
  if (held && !held.g.destroyed && held.paint === paint && held.src === src) return held;
  if (held) { try { held.g.destroy(); } catch (_) { /* already gone */ } _covers.delete(label); }
  const host = canvas?.primary;
  const G = foundry.canvas?.primary?.PrimaryGraphics;
  if (!host || !G) return null;
  const g = new G({ object: null });
  g.elevation = 0;
  g.sortLayer = SORT_LAYER;
  g.sort = 0;
  g.alpha = 0;                                   // always fades IN, even on the first draw
  if (!draw(g, points, paint)) { try { g.destroy(); } catch (_) { /* never added */ } return null; }
  host.addChild(g);
  const entry = { g, want: 1, alpha: 0, paint, src };
  _covers.set(label, entry);
  return entry;
}

function step() {
  const dt = canvas?.app?.ticker?.deltaMS ?? 16;
  let busy = false;
  for (const [label, e] of [..._covers]) {
    if (e.g.destroyed) { _covers.delete(label); continue; }
    e.alpha = stepAlpha(e.alpha, e.want, dt);
    e.g.alpha = e.alpha;
    if (e.alpha !== e.want) busy = true;
    // ⚠ Only once it has finished fading OUT, or the room would blink away mid-fade.
    else if (e.want === 0) { e.g.destroy(); _covers.delete(label); }
  }
  if (!busy) stopTicking();
}

function startTicking() {
  if (_ticking) return;
  const ticker = canvas?.app?.ticker;
  if (!ticker) {
    for (const e of _covers.values()) { e.alpha = e.want; if (!e.g.destroyed) e.g.alpha = e.alpha; }
    return;
  }
  _ticking = true;
  ticker.add(step);
}

function stopTicking() {
  if (!_ticking) return;
  canvas?.app?.ticker?.remove(step);
  _ticking = false;
}

/** Recompute what is painted where and start the fades. Cheap, and safe to call often. */
export function repaintCovers() {
  const data = areaData();
  if (!data) { dropCovers(); return []; }
  const texture = indoorTexture(data.indoorMap ?? null);
  const vis = visibleAreas();
  const plan = paintPlan(data.areas, {
    visible: vis?.visible ?? null,
    seesAll: seesEverything(),
    // ⚠ Only once the picture is actually HERE. Claiming an indoor map we cannot yet draw would
    //   leave a seen room painted with nothing, which over an exterior background is a hole.
    hasIndoorMap: !!texture
  });
  const want = new Set();
  for (const { label, paint } of plan) {
    if (!paint) continue;
    const e = ensure(label, data.areas[label].shape, paint);
    if (e) { e.want = 1; want.add(label); }
  }
  for (const [label, e] of _covers) if (!want.has(label)) e.want = 0;
  if (_covers.size) startTicking();
  // ⚠ THE NAME PLATE GOES WITH THE ROOM, and by `shut`, not by what was painted: with an indoor map
  //   a room you cannot see into needs no paint at all, and still must not announce itself.
  labelsCovered(plan.filter((p) => p.shut).map((p) => p.label));
  return [...want];
}

/** Destroy every paint at once: a shape changed, or the map did. */
export function dropCovers() {
  stopTicking();
  labelsCovered(null);
  for (const e of _covers.values()) { try { e.g.destroy(); } catch (_) { /* already gone */ } }
  _covers.clear();
}

/** The rooms currently wearing a paint on this client, for tests and for the console. */
export function liveCovers() { return [..._covers.keys()]; }

export function installCover() {
  // ⚠ THE PRIMARY GROUP IS REBUILT WITH EACH SCENE, taking our Graphics with it. Dropping the
  //   references rather than destroying them avoids touching objects the canvas already tore down.
  //   The texture goes too: a new scene may name a different indoor map, or none.
  Hooks.on("canvasReady", () => {
    stopTicking();
    _covers.clear();
    _tex = { src: null, texture: null };
    repaintCovers();
  });

  // A flag toggled, a room retraced, a new indoor map chosen: the polygons and the fill are baked
  // into the Graphics, so the only honest answer is to throw them away and draw again.
  Hooks.on("updateScene", (scene, changes) => {
    if (scene?.id !== canvas?.scene?.id) return;
    const fk = changes?.flags;
    if (!fk) return;
    if (!(CONFIG.flagScope in fk) && !(("-=" + CONFIG.flagScope) in fk)) return;
    dropCovers();
    repaintCovers();
  });

  onViewChange(() => repaintCovers());          // the GM turned the dial
  onVisibilityChange(() => repaintCovers());    // somebody crossed a room boundary
}
