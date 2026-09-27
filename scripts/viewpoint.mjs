// Atlas: THE VIEWPOINT. Whose eyes is this client drawing through?
//
// Until now that question was answered by IDENTITY, in eight places: `game.user.isGM` meant "see
// everything" and `CONFIG.isOwnView(doc)` meant "this token seeds my fog". Both are really the
// same question asked of a fixed viewer, and a fixed viewer is why a GM cannot check their own
// map: they see through every wall by definition, so nothing they look at tells them what the
// table will see.
//
// This file makes the viewer a VALUE instead. Three settings of one dial:
//
//   gm                             see everything (what a GM had before, and the default)
//   player, tokens selected        see exactly what those tokens see
//   player, nothing selected       refused: the toggle asks you to pick a token first
//
// A real player is always the first case's opposite: they have no dial, `seesAll` is false for
// them forever, and their own tokens seed their view exactly as before.
//
// ⚠ IT CHANGES WHAT IS DRAWN, NEVER WHAT YOU CAN DO. No authoring gate reads this file, and
//   neither does the traffic rule in movement.mjs: a GM in player view keeps full control of
//   every token, including ones the preview is hiding, so the mode can never trap you.
//
// ⚠ PER CLIENT AND NOTHING ELSE. Nothing here is written to a scene or sent over a socket. A
//   player's screen cannot observe that the GM is previewing, which is the whole point.
import { CONFIG } from "./config.mjs";

export const GM_VIEW = "gm";
export const PLAYER_VIEW = "player";

let _mode = GM_VIEW;
let _pinned = [];            // token ids to look through; empty only via an explicit viewAs()
const _listeners = [];

// ---- the pure core (no Foundry, driven directly by the tests) ----

/**
 * Does this viewer see everything, regardless of the sight rules? PURE.
 *
 * ⚠ ONLY a GM ever can, and only while the dial is on `gm`. Asking about the mode alone would
 *   hand a player the whole map the moment anything set it.
 */
export function seesAll({ isGM = false, mode = GM_VIEW } = {}) {
  return !!isGM && mode !== PLAYER_VIEW;
}

/**
 * Does this token seed the view: does standing in a room make that room, and everything visible
 * from it, visible to the viewer? PURE.
 *
 * The same answer also decides whether the token itself always draws, and whether its movement
 * invalidates the fog cache. Those were three separate reads of `isOwnView` and they have to
 * agree, so they are one question here.
 *
 * ⚠ `isOwn` IS NOT USABLE IN PLAYER VIEW. A GM owns every actor in the world, so `isOwnView` is
 *   true of every token on the canvas for them, and seeding from it would quietly reveal the map
 *   through the eyes of the whole cast at once. Player view seeds from the pins, or from actual
 *   player ownership, and never from "mine".
 *
 * @param {string|null} id            the token's id
 * @param {object} o
 * @param {string} o.mode             GM_VIEW or PLAYER_VIEW
 * @param {string[]} o.pinned         token ids being looked through; empty is the party
 * @param {boolean} o.isOwn           CONFIG.isOwnView: does the viewer own this token
 * @param {boolean} o.isPlayerOwned   is this token owned by some non-GM player
 */
export function seedsView(id, { mode = GM_VIEW, pinned = [], isOwn = false, isPlayerOwned = false } = {}) {
  if (mode !== PLAYER_VIEW) return !!isOwn;
  if (pinned?.length) return !!id && pinned.includes(id);
  return !!isPlayerOwned;
}

/**
 * What the dial should read next, given where it is and what is selected. PURE.
 *
 * ⚠ A MULTI-SELECT IS NOT AN ERROR, it is a question: "what do these three between them see".
 *   A drag-select across a room is the common way to end up with several, and collapsing that to
 *   the party view, or to whichever token happened to be first, would read as the toggle
 *   misfiring.
 */
export function nextView({ mode = GM_VIEW, controlled = [] } = {}) {
  if (mode === PLAYER_VIEW) return { mode: GM_VIEW, pinned: [] };
  // ⚠⚠ NOTHING SELECTED IS A REFUSAL, NOT THE PARTY VIEW. It was the party view, and that was
  //    wrong for a reason worth writing down: a party spread across a map sees nearly all of it
  //    between them, so the preview came out indistinguishable from the GM's own screen and read
  //    as the toggle doing nothing (user, 2026-09-24: "showing what i can see as if i owned all
  //    the tokens"). A mode whose commonest entry looks like a no-op teaches you to distrust it.
  //    The party view is still reachable, deliberately, through ATLAS.viewAs() with no arguments.
  if (!controlled.length) return { mode: GM_VIEW, pinned: [], needsSelection: true };
  return { mode: PLAYER_VIEW, pinned: [...controlled] };
}

/**
 * Can this token be a viewpoint at all? PURE.
 *
 * ⚠⚠ A ROOM LABEL IS A TOKEN, AND CLICKING ONE SELECTS IT. Atlas hosts every room's name on a
 *    real token, so a stray click on the map puts furniture into canvas.tokens.controlled and the
 *    toggle would then compute "what does the letter D see". Nothing seeds the view, so the answer
 *    is a blank map, which reads as the feature breaking rather than as a misclick.
 *
 * ⚠⚠ DO NOT FILTER THIS BY ACTOR TYPE. It is the obvious move and it is wrong in both
 *    directions. A marker actor wears whatever type the host system yielded, which in at least one
 *    host is the SAME type its player characters use, so a type test lets the labels through. And
 *    an enemy's view is a thing a GM legitimately wants ("can the ambush see them yet?"), which a
 *    player-character test would refuse. The marker FLAG is the fact; the type is a coincidence.
 *
 * ⚠ `passesFilter` is the host's own `filterToken`, which already separates its props (a party
 *   pin, a ward lamp, a thrown axe) from its creatures. Reuse it rather than growing a second hook
 *   that can disagree with the first.
 */
export function canView({ hasActor = false, isMarker = false, passesFilter = true } = {}) {
  if (isMarker) return false;
  if (!hasActor) return false;
  return !!passesFilter;
}

/**
 * The words on the indicator, or "" when there is nothing to warn about. PURE.
 *
 * ⚠ A GM who forgets the dial is turned and starts running the session is flying blind, so this
 *   is never subtle and never empty while player view is live.
 */
export function viewLabel({ mode = GM_VIEW, pinned = [], names = [] } = {}) {
  if (mode !== PLAYER_VIEW) return "";
  if (!pinned?.length) return "Seeing what the party sees";
  const named = names.filter(Boolean);
  if (!named.length) return "Seeing what the selection sees";
  if (named.length <= 2) return `Seeing what ${named.join(" and ")} sees`;
  return `Seeing what ${named.length} tokens see`;
}

// ---- the dial, and the glue that reads it ----

/** The current mode. */
export function viewMode() { return _mode; }

/** The token ids being looked through. Empty means the party view. */
export function viewPinned() { return [..._pinned]; }

/** Is this client previewing rather than looking with its own eyes? */
export function previewing() { return _mode === PLAYER_VIEW; }

function samePins(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Turn the dial. Returns the mode that settled.
 *
 * ⚠ Every consumer caches. localVisibleAreas() holds its answer for 200ms and the canvas holds
 *   whatever it last drew, so a change here is worthless without the listeners firing, and a
 *   stale preview is a preview that lies.
 */
export function setViewMode(mode = GM_VIEW, tokenIds = []) {
  const want = (mode === PLAYER_VIEW && game.user?.isGM) ? PLAYER_VIEW : GM_VIEW;
  const ids = Array.isArray(tokenIds) ? tokenIds.filter(Boolean) : (tokenIds ? [tokenIds] : []);
  const pin = want === PLAYER_VIEW ? ids : [];
  if (want === _mode && samePins(pin, _pinned)) return _mode;
  _mode = want;
  _pinned = pin;
  announce();
  return _mode;
}

/**
 * Register a callback for "the view changed, redraw whatever you hold".
 *
 * ⚠ A CALLBACK, NOT AN IMPORT. runtime.mjs, blackout.mjs and labels.mjs all consume the
 *   viewpoint, and any of them importing back into it would close a cycle. This is the same
 *   push-state shape labelsMovable() and hoverArea() already use.
 */
export function onViewChange(fn) {
  if (typeof fn === "function" && !_listeners.includes(fn)) _listeners.push(fn);
}

function announce() {
  for (const fn of _listeners) {
    try { fn(_mode, [..._pinned]); } catch (e) { console.warn("Atlas | view-change listener failed, ignored", e); }
  }
}

/** Is this token owned by an actual player, as opposed to by the GM who owns everything? */
function playerOwned(doc) {
  try { return !!doc?.actor?.hasPlayerOwner; } catch (_) { return false; }
}

/**
 * Does the viewer see everything right now? Replaces the bare `game.user.isGM` at every site that
 * was asking about SIGHT rather than about permission.
 */
export function seesEverything() {
  return seesAll({ isGM: !!game.user?.isGM, mode: _mode });
}

/**
 * Does this token seed the current view? Replaces `CONFIG.isOwnView(doc)` at the three runtime
 * sites that were asking which tokens the fog is computed FROM.
 */
export function seedsViewNow(doc) {
  return seedsView(doc?.id ?? null, {
    mode: _mode,
    pinned: _pinned,
    isOwn: CONFIG.isOwnView(doc),
    isPlayerOwned: playerOwned(doc)
  });
}

/**
 * Drop a pin when the token it names leaves the canvas, so a deleted or scene-changed token does
 * not strand the client looking through eyes that no longer exist.
 */
export function forgetToken(tokenId) {
  if (!tokenId || !_pinned.includes(tokenId)) return;
  const left = _pinned.filter((id) => id !== tokenId);
  // ⚠ The LAST pin going away returns the dial, rather than silently falling through to the party
  //   view: the token you were watching is gone, and quietly widening the preview instead of
  //   handing the map back is the sort of thing you notice three rooms later.
  if (left.length) setViewMode(PLAYER_VIEW, left);
  else setViewMode(GM_VIEW);
}

/** Back to the GM's own eyes. Used by the scene change, and by anything that needs an escape. */
export function resetView() { return setViewMode(GM_VIEW); }

// ---- the surface a macro presses ----

/** Is this placeable a creature we can look through? Glue: reads the flags and the host hook. */
function viewable(tok) {
  const doc = tok?.document;
  if (!doc) return false;
  const flags = doc.flags?.[CONFIG.flagScope];
  let passesFilter = true;
  // ⚠ A HOST HOOK THAT THROWS MUST NOT COST YOU THE TOGGLE. Atlas's own contract elsewhere is to
  //   warn and carry on, so a broken filter admits the token rather than locking the tool.
  try { if (CONFIG.filterToken) passesFilter = !!CONFIG.filterToken(doc); }
  catch (e) { console.warn("Atlas | filterToken threw while picking a viewpoint, ignored", e); }
  return canView({
    hasActor: !!doc.actor,
    isMarker: !!(flags?.areaMarker || flags?.markerActor),
    passesFilter
  });
}

/** The ids of the tokens currently selected on this client that can actually BE a viewpoint. */
function controlledIds() {
  return (canvas?.tokens?.controlled ?? []).filter(viewable).map((t) => t.document.id);
}

/**
 * The toggle. Into the selected tokens' eyes, or back to your own.
 *
 * ⚠ GM ONLY, and it says so rather than failing quietly: a player pressing a macro someone shared
 *   with them should learn that it was never theirs.
 */
export function toggleView() {
  if (!game.user?.isGM) {
    ui.notifications?.warn("Atlas: the player view is a GM tool.");
    return GM_VIEW;
  }
  const held = (canvas?.tokens?.controlled ?? []).length;
  const { mode, pinned, needsSelection } = nextView({ mode: _mode, controlled: controlledIds() });
  if (needsSelection) {
    // ⚠ NAME THE ACTUAL MISTAKE. "Select a token" is useless advice to someone who has one
    //   selected; they need to be told that the thing they clicked was a room label.
    ui.notifications?.warn(held
      ? "Atlas: a room label is not a creature. Select a token to see what it sees."
      : "Atlas: select a token first, then press again to see what it sees.");
    return GM_VIEW;
  }
  return setViewMode(mode, pinned);
}

/**
 * Look through specific tokens (documents, placeables or ids). Pass nothing for the party view.
 *
 * ⚠ FURNITURE IS REFUSED HERE TOO, not only at the toggle: a macro or a host calling this with a
 *   room label deserves the same answer as a misclick, and a rule enforced at one door only is a
 *   rule that will be walked around.
 */
export function viewAs(...tokens) {
  const byId = new Map((canvas?.tokens?.placeables ?? []).map((t) => [t.document?.id, t]));
  const ids = tokens.flat().filter(Boolean)
    .map((t) => (typeof t === "string" ? byId.get(t) : (t?.document ? t : byId.get(t?.id))))
    .filter(viewable)
    .map((t) => t.document.id);
  return setViewMode(PLAYER_VIEW, ids);
}

/**
 * The names behind the current pins, for the indicator. Glue, because it reads the canvas.
 *
 * ⚠ The token's OWN name, not the actor's: two tokens of one actor are two different viewpoints
 *   and the banner has to be able to tell you which.
 */
export function pinnedNames() {
  const byId = new Map((canvas?.tokens?.placeables ?? []).map((t) => [t.document?.id, t.document?.name]));
  return _pinned.map((id) => byId.get(id)).filter(Boolean);
}

/** The banner's line, assembled from the live canvas. */
export function currentViewLabel() {
  return viewLabel({ mode: _mode, pinned: _pinned, names: pinnedNames() });
}

export function installViewpoint() {
  // ⚠ THE PREVIEW FOLLOWS THE SELECTION, because "what does this one see" is a question you ask of
  //   token after token. Making you toggle off and on between each would turn a sweep of the map
  //   into twice the clicks, and the mode is meant to be lived in while you wire a building.
  Hooks.on("controlToken", () => {
    if (_mode !== PLAYER_VIEW) return;
    const ids = controlledIds();
    // ⚠ A DESELECT HOLDS THE CURRENT EYES. Clicking empty canvas is constant while you work, and
    //   widening to the party on every stray click is how the preview silently became the GM
    //   view again without anyone touching the dial.
    if (!ids.length) return;
    setViewMode(PLAYER_VIEW, ids);
  });
}
