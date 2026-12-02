// Atlas — the RUNTIME (the hard part). Per-client, live, automatic fog of war.
//
// This is Foundry glue around the already-tested pure core (los.mjs). It:
//   1) overrides Token.prototype.isVisible so EACH client filters tokens by its own LOS — NOT the
//      global `hidden` flag (that would blank a token for everyone). The tokens stay un-hidden;
//      every client decides for itself what to draw.
//   2) computes the local player's visible-area set (their rooms + everything reachable by hasLOS),
//      cached 200ms (isVisible is read constantly).
//   3) a refreshToken boundary sensor: when MY token crosses a room edge, invalidate the cache +
//      request a visibility refresh → enemies/players hide & reveal live as anyone moves.
//   4) SELF-GATES: on any scene without area data, every path is a cheap no-op.
//
// All Foundry calls live inside functions (nothing runs at import) so the file parses in Node too.
import { CONFIG } from "./config.mjs";
import { tokenArea, reachableAreas, neighbors } from "./los.mjs";
import { sightConnections } from "./data.mjs";
import { retargetPanel, openRoomPanel } from "./room-panel.mjs";
import { seesEverything, seedsViewNow, previewing, onViewChange, resetView, forgetToken } from "./viewpoint.mjs";
import { grantedAreas } from "./peek.mjs";

let _installed = false;
let _origIsVisible = null;
const _lastArea = new Map();                          // my tokenId → last area label (sensor change-detection)
let _cache = { time: 0, visible: null, own: null, data: null };

// read the scene's area data raw (no clone — read-only, hot path); null if the scene has no areas
function peekAreaData() {
  const raw = canvas?.scene?.getFlag(CONFIG.flagScope, "areaData");
  return (raw && raw.areas && Object.keys(raw.areas).length) ? raw : null;
}

function invalidateCache() { _cache.time = 0; }

// the set of areas the local player can currently see (cached 200ms). A token always maps to an
// area (inside, or nearest in a gap), so this is never empty while the player has a token on-scene.
function localVisibleAreas() {
  const now = Date.now();
  if (now - _cache.time < 200 && _cache.data) return _cache;
  const data = peekAreaData();
  if (!data) { _cache = { time: now, visible: null, sensed: null, own: null, data: null }; return _cache; }
  const own = new Set();
  const viewers = [];
  for (const tok of canvas.tokens?.placeables ?? []) {
    const doc = tok.document;
    if (!seedsViewNow(doc)) continue;                 // only the viewpoint's tokens seed the view
    if (doc.flags?.[CONFIG.flagScope]?.areaMarker) continue;
    viewers.push(tok);
    const area = tokenArea(tok.center.x, tok.center.y, data.areas);
    if (area) own.add(area);
  }
  // ⚠ SIGHT graph, not the travel graph: a doorway seals sight across one connection without
  //   disconnecting the rooms. A blacked-out room is sealed inside hasLOS itself.
  const visible = reachableAreas(sightConnections(data), [...own], data.areas);
  // ⚠⚠ A PEEK IS GRANTED, NEVER AN ORIGIN. The Keeper hands one room to one token, and it goes
  //    in HERE, after the graph has been walked, so it opens that room and stops: peeking into a
  //    hall does not hand over everything the hall connects to. Seeding from it instead would do
  //    exactly that, and would look right on a small map.
  // ⚠ A LOOK, NOT A SENSE, so it joins `visible` and not `sensed`: the creatures in there draw
  //   as themselves and the indoor map opens over that one room.
  for (const tok of viewers) {
    const peek = tok.document?.flags?.[CONFIG.flagScope]?.peek;
    if (peek) for (const label of grantedAreas(peek, data.areas)) visible.add(label);
  }
  // Host "sense" effects (e.g. tremor sense) reveal EXTRA areas beyond LOS. Tracked as SENSED, NOT seen:
  // a sensed token renders (so the player knows something's there) but as an anonymous silhouette, and
  // it NEVER gains line of sight (hasLOS is computed separately) — so it can't be targeted/attacked.
  // ⚠⚠ A BLACKED-OUT ROOM IS NEVER SENSED. A host sense walks its own graph on purpose (a tremor
  //   sense reaches through the ground, not along the doors), so it does not consult the sight
  //   rules that seal a hidden room, and without this line a creature standing in one renders as a
  //   silhouette: the player is told something is there, in a room that is not supposed to exist.
  const sensed = new Set();
  try {
    // ⚠⚠ THE HOST IS TOLD WHOSE EYES THESE ARE. A sense hook has no other way to know: left
    //    to work it out alone it asks "which Crust-bearing tokens do I OWN", and a GM owns every
    //    actor in the world, so previewing through one Delver kept handing out another Delver's
    //    tremor sense (user, 2026-09-24: "when i select someone who is not bunk they should not
    //    still be seeing the crust vision from him"). It is the same mistake the eight isGM sites
    //    made, one layer out: identity where the question was viewpoint.
    // ⚠ ADDITIVE. A host that ignores `viewers` behaves exactly as it did.
    const extra = CONFIG.extraAreas?.(own, data, { neighbors, viewers });
    if (extra) for (const a of extra) if (!visible.has(a) && !data.areas?.[a]?.blackout) sensed.add(a);
  } catch (e) { console.warn("Atlas | extraAreas hook error — ignored", e); }
  _cache = { time: now, visible, sensed, own, data };
  return _cache;
}

// ---- the per-client visibility override (the core trick) ----

// Stamped on the getter we install, so a second install can recognise our own work.
// Without it the capture below would take OUR getter as the base and recurse forever.
const PATCHED = Symbol.for("atlas.isVisible");

function installVisibilityOverride() {
  // The namespaced class FIRST: merely reading the old global logs v13+'s deprecation warning.
  const proto = (foundry.canvas?.placeables?.Token ?? globalThis.Token)?.prototype;
  if (!proto) { console.warn("Atlas | Token prototype not found — visibility override skipped"); return; }
  // Ask the CLASS ITSELF first. Token defines its own isVisible, the real one that
  // tests the sight polygons; PlaceableObject defines one too, and that one returns
  // true for any token that is not hidden. Reaching up the prototype chain FIRST
  // captures the permissive base and permanently shadows Token's getter, which turns
  // wall-based token vision off on every scene this module does not gate. The chain
  // is the fallback, for a Token class that stops defining its own.
  const own = Object.getOwnPropertyDescriptor(proto, "isVisible");
  if (own?.get?.[PATCHED]) return;                    // already installed
  _origIsVisible = own
    || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(proto), "isVisible");
  if (!_origIsVisible?.get) { console.warn("Atlas | isVisible getter not found — override skipped"); return; }

  Object.defineProperty(proto, "isVisible", {
    configurable: true,
    get() {
      const base = _origIsVisible.get.call(this);
      try {
        if (seesEverything()) return base;            // the GM, with the dial at rest, sees everything
        // ⚠⚠ IN A PREVIEW, `base` IS STILL THE GM ANSWER, and Foundry draws a GM every token
        //    hidden with the eye icon. Without this the preview reassures you about the one thing
        //    you most wanted it to check: that the ambush waiting in the next room is not on
        //    screen. A preview that lies is worse than not having one.
        if (previewing() && this.document?.hidden) return false;
        if (!base) return false;                      // already invisible (native vision / manual hide)
        const doc = this.document;
        if (!CONFIG.filterToken(doc) || seedsViewNow(doc)) return base;  // marker / the eyes I am using → default
        const vis = localVisibleAreas();
        if (!vis.visible) return base;                // SELF-GATE: scene has no areas → no-op
        const area = tokenArea(this.center.x, this.center.y, vis.data.areas);
        if (!area) return true;                       // (no areas at all — defensive; self-gate covers it)
        // ⚠⚠ A HIDDEN ROOM HIDES WHAT IS IN IT, BY EVERY PATH. Stated here rather than left to the
        //   sight rules alone, because "is this token drawn" is decided here and a future reveal
        //   route (another sense, a host override, a new cache field) would otherwise reopen it.
        if (vis.data.areas?.[area]?.blackout) return false;
        return vis.visible.has(area) || (vis.sensed?.has(area) ?? false);  // seen OR sensed → renders
      } catch (e) {
        console.warn("Atlas | isVisible override error — falling back to default", e);
        return base;
      }
    }
  });
  Object.getOwnPropertyDescriptor(proto, "isVisible").get[PATCHED] = true;
}

// nudge Foundry to re-evaluate every token's visibility (re-reads isVisible)
function requestVisibilityRefresh() {
  for (const t of canvas.tokens?.placeables ?? []) {
    try { t.renderFlags?.set?.({ refreshVisibility: true }); } catch (_) { /* version-guard */ }
  }
  announceVisibility();
}

// ---- the answer, published ----
//
// ⚠ ONE ANSWER, MANY DRAWINGS. Covers ask exactly what the tokens ask, and must ask it the same
//   way: a second computation that walks the graph itself would drift from this one the first
//   time a rule changed, and the symptom would be a roof over a room whose occupants are on
//   screen. Anything that draws from sight reads THIS.
const _visListeners = [];

/** The rooms the current viewpoint can see and sense, or null on a scene with no areas. */
export function visibleAreas() {
  const v = localVisibleAreas();
  return v?.data ? { visible: v.visible, sensed: v.sensed, own: v.own, data: v.data } : null;
}

/**
 * Register a callback for "the answer may have changed, redraw".
 *
 * ⚠ A CALLBACK, NOT AN IMPORT, for the same reason viewpoint.mjs uses one: cover.mjs reads this
 *   file, so this file must not read cover.mjs.
 */
export function onVisibilityChange(fn) {
  if (typeof fn === "function" && !_visListeners.includes(fn)) _visListeners.push(fn);
}

function announceVisibility() {
  for (const fn of _visListeners) {
    try { fn(); } catch (e) { console.warn("Atlas | visibility listener failed, ignored", e); }
  }
}

// Public: force an immediate visibility recompute. A host calls ATLAS.refresh() after toggling a sense
// effect so the change shows at once, without waiting on the 200ms cache or the next token move.
export function refresh() { invalidateCache(); requestVisibilityRefresh(); }

// ---- SENSED tokens: render as an anonymous black silhouette (per-client, sensing player only) ----
// A token revealed by a sense (not LOS) shows as a featureless black shape with ALL identifying detail
// hidden — you know something's there and roughly where, not whether it's a guard, a bandit, or a wolf.
// Purely local PIXI state (tint/child visibility), so it's never exposed to other players or the GM.
// ⚠⚠ EVERY CHILD, NOT A LIST OF NAMES. This used to hide nameplate, bars, effects, border and
//    tooltip by name, which covers what CORE draws and nothing else. A host system hangs its own
//    overlays on the token placeable (a health arc, the number inside it), and those sailed
//    straight through: the table saw featureless black shapes wearing health bars and a number
//    (user, 2026-09-24: "i am seeing a lot of silohettes with numbers on them"). A silhouette is
//    "something is there and nothing more", so anything drawn on the token goes, whatever added it
//    and whatever the next Foundry version calls it.
// ⚠ The token's IMAGE is not a child: it lives in the primary group as `token.mesh`, so clearing
//   the children leaves the shape itself intact, which is the whole point.
// ⚠ ONLY WHAT WE HID IS REMEMBERED. A child somebody else had already hidden is not ours to
//   restore, and re-showing it later would put back something the host meant to keep off.
function silhouette(token) {
  if (token.mesh) token.mesh.tint = 0x000000;                 // solid black — image unseen
  const hidden = token._atlasHidden ?? [];
  // Re-scanned on every refresh rather than once: Foundry rebuilds these children, so a list taken
  // at the first pass goes stale and the replacements draw.
  for (const child of token.children ?? []) {
    if (!child?.visible) continue;
    child.visible = false;
    if (!hidden.includes(child)) hidden.push(child);
  }
  token._atlasHidden = hidden;
  token._atlasSilhouette = true;
}

// Undo the silhouette — only what WE changed — and let Foundry recompute the real appearance.
function clearSilhouette(token) {
  if (!token._atlasSilhouette) return;
  token._atlasSilhouette = false;
  // ⚠ PUT BACK WHAT WE TOOK, BY HAND. Foundry's re-derive below only knows about its OWN children,
  //   so a host's health arc hidden by us would stay hidden for the rest of the session: the bug
  //   would move from "the silhouette shows a health bar" to "this creature has lost its health
  //   bar forever", which is worse because nothing on screen says why.
  for (const child of token._atlasHidden ?? []) {
    try { if (!child.destroyed) child.visible = true; } catch (_) { /* gone with a redraw */ }
  }
  token._atlasHidden = null;
  if (token.mesh) token.mesh.tint = 0xFFFFFF;                 // drop the black tint…
  // …then ask Foundry to re-derive mesh tint + child visibility from the document.
  try { token.renderFlags?.set?.({ refreshMesh: true, refreshNameplate: true, refreshBars: true, refreshEffects: true, refreshState: true }); } catch (_) { /* version-guard */ }
}

// Decide a token's appearance on THIS client each refresh: silhouette if its area is sensed-only, else
// normal. GM always sees normal. Re-applied every refresh (Foundry re-derives the sprite from the doc).
function refreshSenseAppearance(token) {
  // ⚠⚠ CLEAR BEFORE RETURNING. This was a bare early return, which was safe only while the
  //    viewer could never change: a GM had no way to silhouette anything, so there was never
  //    anything to undo. In a preview they can, and returning without clearing leaves the token
  //    black on the GM's own map with nothing left that will ever repaint it (user, 2026-09-24:
  //    "staying on once i toggle the view off").
  if (seesEverything()) { clearSilhouette(token); return; }   // GM at rest sees everything as-is
  if (token.document?.flags?.[CONFIG.flagScope]?.areaMarker) return;
  const v = localVisibleAreas();
  if (!v.data) { clearSilhouette(token); return; }            // SELF-GATE: no areas → normal
  const area = tokenArea(token.center.x, token.center.y, v.data.areas);
  if (area && v.sensed?.has(area)) silhouette(token);
  else clearSilhouette(token);
}

export function installRuntime() {
  if (_installed) return;
  _installed = true;

  installVisibilityOverride();

  // Marker tokens own their clicks. Host systems patch Token.prototype for
  // their own right-click UI (radial menus, smart mice), and the marker's
  // hidden actor auto-picks a HOST actor type — so without this a room label
  // inherits whatever menu the host hangs on that type. An INSTANCE method
  // wins over any prototype patch regardless of load order; pinning core's
  // BASE implementation keeps vanilla control/HUD behavior for the GM.
  //
  // A LEFT click also points the room panel at this room, so one window follows the GM around the
  // map instead of a dialog opening per room. It retargets only an OPEN panel: clicking a label
  // must never conjure a window nobody asked for.
  // ⚠ MUST be assigned in drawToken. PlaceableObject#draw fires this hook on the line before
  //   activateListeners() captures these callbacks BY REFERENCE, so a later assignment is ignored.
  // ⚠ Pinning PlaceableObject's base, not Token's, is the same choice as the right click above, and
  //   it does drop one thing: Token#_onClickLeft's branch for the TARGET tool. On a room label that
  //   is the behaviour we want (a room is furniture, not a creature), and it is also what keeps a
  //   host system's own left-click patch off the labels.
  // ⚠ The label is read at CLICK time, not captured here, so a relabelled room can never send the
  //   panel to a room that no longer exists.
  Hooks.on("drawToken", (token) => {
    if (!token.document?.flags?.[CONFIG.flagScope]?.areaMarker) return;
    const P = foundry.canvas?.placeables?.PlaceableObject?.prototype;
    const right = P?._onClickRight;
    token._onClickRight = right ?? function (event) { event.stopPropagation?.(); };
    const left = P?._onClickLeft;
    const labelOf = (t) => t.document?.flags?.[CONFIG.flagScope]?.areaMarker?.label;
    token._onClickLeft = function (event) {
      left?.call(this, event);                          // vanilla control/select first
      const label = labelOf(this);
      if (label) retargetPanel(label);
    };
    // A DOUBLE click OPENS the panel on this room. It deliberately does NOT call the base, which
    // would open the marker actor's sheet: that sheet was the old per-room card, and it is retired
    // from the canvas (USER 2026-09-23). It survives only in the sidebar, where it is the notice
    // telling you to leave the hidden actor alone.
    // ⚠ The first mousedown of a double click has already fired the single-click path, so the panel
    //   is usually pointed at this room before it opens. Opening is idempotent, so that is harmless.
    token._onClickLeft2 = function (event) {
      event?.stopPropagation?.();
      const label = labelOf(this);
      if (label) openRoomPanel(label);
    };
  });

  // boundary sensor — fires every frame during movement; act only when MY token changes room
  Hooks.on("refreshToken", (token) => {
    // ⚠⚠ A PREVIEW NEVER MOVES ANYONE. Foundry builds a drag ghost with
    // document.clone({}, { keepId: true }), so the ghost carries the REAL token's id and
    // fires this hook at the cursor, every frame, while the real token sits still at home.
    // Unguarded, _lastArea gets stamped with the room under the CURSOR: the token's later
    // genuine arrival in that room then reads cur === last and requests NO refresh, and the
    // fog holds whatever was last drawn until some unrelated event redraws it. The ghost and
    // the original re-stamp each other, so it presents as an intermittent "it fixes itself if
    // you jiggle something" rather than a clean failure. isPreview is core's own tell and
    // covers the drag, config-sheet and creation ghosts alike. Nothing is lost by skipping
    // one: localVisibleAreas reads canvas.tokens.placeables, and a ghost lives in
    // layer.preview, so a ghost was never counted in the answer anyway.
    if (token.isPreview) return;
    const doc = token.document;
    // ⚠ THE SENSOR FOLLOWS THE VIEWPOINT TOO. In a preview it is the token being looked
    //   through whose movement re-computes the fog, not the GM's own tokens, or the preview
    //   freezes the moment you start moving the token you are watching.
    if (!seedsViewNow(doc)) return;
    if (doc.flags?.[CONFIG.flagScope]?.areaMarker) return;
    const data = peekAreaData();
    if (!data) return;                                // SELF-GATE
    const cur = tokenArea(token.center.x, token.center.y, data.areas);   // always an area (inside or nearest)
    const last = _lastArea.get(doc.id) ?? null;
    if (cur && cur !== last) {                         // crossed into a different area → recompute my fog
      _lastArea.set(doc.id, cur);
      invalidateCache();
      requestVisibilityRefresh();
    }
  });

  // sensed-token appearance — runs for EVERY token (not just mine): silhouette the ones a sense reveals.
  Hooks.on("refreshToken", (token) => {
    try { refreshSenseAppearance(token); } catch (e) { console.warn("Atlas | sense-appearance error — ignored", e); }
  });

  // ⚠⚠ A TOKEN FLAG IS NOT A SCENE FLAG, and the fog cache did not know that. Everything else
  //    that changes what you can see arrives as a scene update, a turned dial or a room
  //    crossing, so those were the only three things that invalidated. A peek is written onto
  //    the TOKEN, which is an updateToken, which matched none of them: the 200ms cache went on
  //    answering with the old set and the grant did nothing until some unrelated event poked
  //    it. The Keeper had to flip the player-view dial on and off to see their own peek land
  //    (user, 2026-09-24: "sometimes a action is required to get a vision refresh we don't want
  //    that").
  // ⚠ EVERY CLIENT, not just the Keeper's. The player being granted the look is the one who
  //   most needs the redraw, and the flag reaches them as the same hook.
  // ⚠ An unset arrives as the `-=peek` deletion key, not as `peek`, so a revoke is invisible
  //   to a plain property test and the room would stay open after the peek ended.
  Hooks.on("updateToken", (doc, changes) => {
    const fk = changes?.flags?.[CONFIG.flagScope];
    if (!fk || !("peek" in fk || "-=peek" in fk)) return;
    invalidateCache();
    requestVisibilityRefresh();
  });

  // a LOS toggle / reset must hide & reveal live, not only on movement
  Hooks.on("updateScene", (scene, changes) => {
    if (scene?.id !== canvas?.scene?.id) return;
    const fk = changes?.flags;
    if (!fk) return;
    if (!(CONFIG.flagScope in fk) && !(("-=" + CONFIG.flagScope) in fk)) return;
    invalidateCache();
    requestVisibilityRefresh();
  });

  // The view changed under us: every cached answer on this client is now about the wrong viewer.
  // ⚠ localVisibleAreas() holds its answer for 200ms and the canvas holds whatever it last
  //   drew, so without this a turned dial shows the previous viewer's map. A preview that lags
  //   is a preview that lies, which is worse than not having one.
  onViewChange(() => {
    _lastArea.clear();
    invalidateCache();
    // ⚠ STRIP EVERY SILHOUETTE, then let the refresh below re-apply the ones the new viewer
    //   earns. Leaning on the refresh alone to undo them assumes it reaches every token, and a
    //   token it misses stays black with no second chance.
    for (const t of canvas?.tokens?.placeables ?? []) {
      try { clearSilhouette(t); } catch (_) { /* mid-draw: the refresh below catches it */ }
    }
    requestVisibilityRefresh();
  });

  // ⚠ NEVER STRAND THE CLIENT LOOKING THROUGH EYES THAT ARE GONE. A deleted token would
  //   otherwise leave the fog pinned to a viewer that no longer exists, with no way back except
  //   knowing the dial is there.
  Hooks.on("deleteToken", (doc) => forgetToken(doc?.id));

  // fresh scene → forget per-token room memory, and stop looking through last scene's token
  Hooks.on("canvasReady", () => { resetView(); _lastArea.clear(); invalidateCache(); });

  console.log("Atlas | runtime installed (per-client visibility + boundary sensor)");
}
