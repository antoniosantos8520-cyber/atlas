// Atlas: THE PEEK. One player, one room, right now.
//
// A player says they are putting an eye to the window. The table settles whether they may and what
// it costs; if it lands, the Keeper selects that token, presses the macro, and clicks the room. That
// room opens FOR THAT PLAYER ONLY, and nothing else opens with it.
//
// ⚠⚠ GRANTED, NEVER AN ORIGIN. The room is unioned into the answer AFTER the sight graph has been
//    walked, so a peek shows you that room and stops there: peeking into a hall does not hand over
//    everything the hall connects to (user, 2026-09-24: "it shows only that area nothing else no
//    matter the connections").
//
// ⚠ IT IS A LOOK, NOT A SENSE. The obvious home for this was `extraAreas`, the host hook, and that
//   would have been wrong: that path marks areas SENSED, which draws creatures as anonymous black
//   silhouettes and leaves the roof on. An eye at a window sees the room and the people in it, so a
//   peek adds to `visible` and the indoor map opens over exactly one room.
//
// ⚠ THE GRANT LIVES ON THE TOKEN, as a flag, so it replicates to the peeker's own client with no
//   socket of our own, several tokens can each hold their own, and the Keeper's write is the only
//   authority. It is deliberately NOT secret: the player being granted it already knows.
//
// ⚠ IT IS A LIVE THING AND IT ENDS (user: "the peek is something that player is doing right now").
//   Turning the mode off ends it. Changing room ends it. Loading the scene ends every one of them.
//   Turning it back on is a fresh peek, never a resumed one.
import { CONFIG } from "./config.mjs";
import { areaAtPoint } from "./los.mjs";

let _token = null;       // the token id being peeked FOR, or null when the mode is off
let _el = null;          // the floating readout
let _hover = null;       // the room under the cursor, as last seen
let _busy = false;       // a write is in flight
let _down = null;        // where a press landed, so a DRAG is never read as a click

// ⚠ A right DRAG is how you pan, and a peek can stay on while the Keeper works, so panning must
//   keep working. A press that travels is a pan; one that stays put is a click.
const SLOP_PX = 8;

// ---- the pure core ----

/** The peek riding on a token's flags, or null. PURE, and tolerant of every shape of junk. */
export function peekOf(flags) {
  const raw = flags?.peek;
  if (!raw || typeof raw !== "object") return null;
  const areas = Array.isArray(raw.areas) ? raw.areas.filter((l) => typeof l === "string" && l) : [];
  const from = typeof raw.from === "string" && raw.from ? raw.from : null;
  return areas.length ? { from, areas } : null;
}

/**
 * Add or take back one room. PURE.
 *
 * ⚠ CLICKING A GRANTED ROOM TAKES IT BACK, so a misclick costs one more click rather than the whole
 *   peek. The Keeper is aiming at small polygons on a busy map while a player waits.
 */
export function togglePeek(peek, label, from = null) {
  if (!label) return peek;
  const held = peekOf({ peek }) ?? { from: from ?? peek?.from ?? null, areas: [] };
  const areas = held.areas.includes(label)
    ? held.areas.filter((l) => l !== label)
    : [...held.areas, label];
  return areas.length ? { from: held.from ?? from ?? null, areas } : null;
}

/**
 * Which of a peek's rooms actually open. PURE.
 *
 * ⚠⚠ THERE IS NO PEEKING INTO A BLACKED-OUT ROOM (user, 2026-09-24). Blackout says the room is not
 *    on their map at all, and a peek that half-opened it would leave the room both hidden and not.
 *    Lift the blackout first if the peek is meant to land.
 * ⚠ A room that has since been deleted grants nothing rather than throwing.
 */
export function grantedAreas(peek, areas = {}) {
  const held = peekOf({ peek });
  if (!held) return [];
  return held.areas.filter((l) => areas?.[l] && !areas[l].blackout);
}

/**
 * Is this peek over, because the token is no longer where it was standing when it looked? PURE.
 *
 * ⚠ A ROOM CHANGE, NOT ANY NUDGE (user: "vision returns to normal on a room change as a safety
 *   feature for everyone"). Tidying a token half a square must not silently end a live peek, and a
 *   player who has walked out of the doorway is plainly no longer at it.
 */
export function peekEnded(peek, nowRoom) {
  const held = peekOf({ peek });
  if (!held) return false;
  if (!held.from) return false;                 // granted before we knew where they stood
  return !!nowRoom && nowRoom !== held.from;
}

/** The words by the cursor. PURE. */
export function readoutText(name, peek, hover) {
  const held = peekOf({ peek });
  const got = held ? held.areas.join(" ") : "";
  const who = name || "a token";
  if (!hover) return got ? `${who} sees ${got}` : `${who}: click a room`;
  const has = held?.areas.includes(hover);
  return `${who}: ${hover} ${has ? "back" : "open"}${got ? `  ·  ${got}` : ""}`;
}

// ---- the glue ----

/** The token being peeked for, or null. */
export function peekToken() { return _token; }
export function peekOn() { return _token !== null; }

function tokenObj() { return _token ? canvas?.tokens?.get?.(_token) ?? null : null; }

function paint() {
  if (!_el) return;
  const tok = tokenObj();
  const peek = tok?.document?.flags?.[CONFIG.flagScope]?.peek ?? null;
  _el.innerHTML = `<i class="fa-solid fa-eye"></i><span class="atlas-pk-t">${
    readoutText(tok?.document?.name, peek, _hover)}</span>`;
}

function place(x, y) {
  if (!_el) return;
  _el.style.left = `${x}px`;
  _el.style.top = `${y}px`;
}

function roomAt(event) {
  const w = event.getLocalPosition?.(canvas.stage);
  const areas = canvas?.scene?.flags?.[CONFIG.flagScope]?.areaData?.areas;
  if (!w || !areas) return null;
  return areaAtPoint(w.x, w.y, areas);
}

function onMove(event) {
  if (!peekOn()) return;
  const g = event.global ?? event.data?.global;
  if (!g) return;
  place(g.x, g.y);
  const label = roomAt(event);
  if (label === _hover) return;
  _hover = label;
  paint();
}

function onDown(e) {
  if (!peekOn()) { _down = null; return; }
  _down = { button: e.button ?? 0, x: e.global?.x ?? 0, y: e.global?.y ?? 0 };
}

async function onUp(e) {
  const from = _down;
  _down = null;
  if (!from || !peekOn() || _busy) return;
  const dx = (e.global?.x ?? 0) - from.x;
  const dy = (e.global?.y ?? 0) - from.y;
  if ((dx * dx) + (dy * dy) > SLOP_PX * SLOP_PX) return;        // that was a drag
  if (from.button === 2) { setPeek(null); return; }             // right-click cancels
  if (from.button !== 0) return;
  const label = roomAt(e);
  if (!label) return;
  const tok = tokenObj();
  if (!tok) { setPeek(null); return; }
  _busy = true;
  try {
    const here = areaAtPoint(tok.center.x, tok.center.y,
      canvas.scene.flags[CONFIG.flagScope].areaData.areas);
    const next = togglePeek(tok.document.flags?.[CONFIG.flagScope]?.peek ?? null, label, here);
    await write(tok.document, next);
  } finally { _busy = false; }
  paint();
}

async function write(doc, peek) {
  try {
    if (peek) await doc.setFlag(CONFIG.flagScope, "peek", peek);
    else await doc.unsetFlag(CONFIG.flagScope, "peek");
  } catch (e) { console.warn("Atlas | peek write failed", e); }
}

/** Clear the peek on one token, if it has one. */
export async function clearPeek(doc) {
  if (!doc?.flags?.[CONFIG.flagScope]?.peek) return false;
  await write(doc, null);
  return true;
}

function arm() {
  if (_el || !canvas?.ready) return;
  const el = document.createElement("div");
  el.id = "atlas-peek-readout";
  document.body.appendChild(el);
  _el = el;
  _hover = null;
  canvas.stage.on?.("pointermove", onMove);
  canvas.stage.addEventListener?.("pointerdown", onDown);
  canvas.stage.addEventListener?.("pointerup", onUp);
  paint();
}

function disarm() {
  _down = null;
  try { canvas?.stage?.off?.("pointermove", onMove); } catch (_) { /* stage may be gone */ }
  try { canvas?.stage?.removeEventListener?.("pointerdown", onDown); } catch (_) { /* gone */ }
  try { canvas?.stage?.removeEventListener?.("pointerup", onUp); } catch (_) { /* gone */ }
  try { _el?.remove?.(); } catch (_) { /* already detached */ }
  _el = null;
  _hover = null;
}

/**
 * Turn the peek on for a token, or off.
 *
 * ⚠⚠ TURNING IT OFF REVOKES THE GRANT, and turning it back on is a FRESH peek (user, 2026-09-24:
 *    "it ends when the gm needs to do something else and turns off the peek mode for that player if
 *    it is turned back on it is a fresh peek"). One state, so there is never a live grant with the
 *    mode dark and nothing on screen saying so.
 */
export async function setPeek(tokenOrId) {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: the peek is a GM tool."); return null; }
  const id = typeof tokenOrId === "string" ? tokenOrId : (tokenOrId?.document?.id ?? tokenOrId?.id ?? null);

  if (_token && _token !== id) await clearPeek(canvas?.tokens?.get?.(_token)?.document);
  if (!id) {
    if (_token) await clearPeek(tokenObj()?.document);
    _token = null;
    disarm();
    return null;
  }
  _token = id;
  arm();
  paint();
  return _token;
}

/** The macro: peek for the selected token, or end the one that is running. */
export function togglePeekMode() {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: the peek is a GM tool."); return null; }
  if (peekOn()) return setPeek(null);
  const held = (canvas?.tokens?.controlled ?? []).filter((t) => {
    const f = t.document?.flags?.[CONFIG.flagScope];
    return !!t.document?.actor && !f?.areaMarker && !f?.markerActor;
  });
  if (held.length !== 1) {
    ui.notifications?.warn(held.length
      ? "Atlas: peek works on ONE token. Select just the one doing the looking."
      : "Atlas: select the token that is peeking, then press again.");
    return null;
  }
  return setPeek(held[0]);
}

export function installPeek() {
  // ⚠ A ROOM CHANGE ENDS IT, on the GM's client, because only they may write another token's flags.
  Hooks.on("updateToken", (doc, changes) => {
    if (!game.user?.isGM) return;
    if (changes?.x === undefined && changes?.y === undefined) return;
    const peek = doc.flags?.[CONFIG.flagScope]?.peek;
    if (!peek) return;
    const areas = doc.parent?.flags?.[CONFIG.flagScope]?.areaData?.areas;
    if (!areas) return;
    // ⚠⚠ THE COORDS OUT OF THE UPDATE, NEVER THE PLACEABLE'S. At this point in the pipeline
    //    `doc.object.center` still holds where the token WAS, so asking it reads the old room,
    //    every move looks like "still at the window", and the peek never ends. Walked straight into
    //    the trap the host system's own codex writes down as item 18. `getCenterPoint` is also what
    //    gets a big token and hex geometry right, which is why movement.mjs uses it too.
    const c = doc.getCenterPoint({ x: changes.x ?? doc.x, y: changes.y ?? doc.y });
    const here = areaAtPoint(c.x, c.y, areas);
    if (!peekEnded(peek, here)) return;
    clearPeek(doc);
    if (_token === doc.id) setPeek(null);
  });

  // ⚠⚠ EVERY PEEK DIES WITH THE SCENE LOAD (user: "any scene reload will clear all peeking"). A
  //    grant is real data, so one left on at the end of a session is still there next week, with
  //    nobody in the room and nothing on screen to say a player can see into it.
  Hooks.on("canvasReady", async () => {
    _token = null;
    disarm();
    if (!game.user?.isGM) return;
    const stale = (canvas?.scene?.tokens?.contents ?? []).filter((d) => d.flags?.[CONFIG.flagScope]?.peek);
    for (const doc of stale) await clearPeek(doc);
    if (stale.length) console.log(`Atlas | cleared ${stale.length} stale peek(s) on scene load`);
  });

  window.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && peekOn()) setPeek(null); });
}
