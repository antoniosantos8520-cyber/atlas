// Atlas.
// Generic, any-system zone-based fog of war / area line-of-sight for Foundry VTT.
// Build plan and the decisions behind it: docs/0.6.0-build.md. User manual: docs/.
//
// Entry point. Wires the runtime; exposes the API. (los.mjs/data.mjs are pure + tested;
// runtime.mjs is the per-client visibility engine. editor.mjs/marker.mjs land in later phases.)
import { CONFIG, configure } from "./config.mjs";
import { installRuntime, refresh as refreshVisibility } from "./runtime.mjs";
import { installTooltip } from "./tooltip.mjs";
import { hasLOS, tokenArea, areaAtPoint, distance } from "./los.mjs";
import { readAreaData, writeAreaData, sightConnections, setIndoor, isIndoor,
         setIndoorMap, indoorMapOf } from "./data.mjs";
import { placeRoom, removeMarker, clearAllAreas, rectPoints, renameArea, registerMarkerSheet, installMarkerHoverGuard } from "./marker.mjs";
import { applyAreaEffect, removeAreaEffect, readAreaEffects, restyleOutlines } from "./effects.mjs";
import { initTrace } from "./trace.mjs";
import { installEditor, registerControls, renderEditorInto, openEditorWindow } from "./editor.mjs";
import { registerSettings } from "./settings.mjs";
import { installMovement } from "./movement.mjs";
import { openRoomPanel, installRoomPanel, refreshRoomPanel } from "./room-panel.mjs";
import { installBlackout } from "./blackout.mjs";
import { installMoveArea } from "./move-area.mjs";
import { installPairMode } from "./pair.mjs";
import { installActiveRoom } from "./active-room.mjs";
import { installLabels, rebuildLabels, refreshLabels } from "./labels.mjs";
import { installViewpoint, toggleView as flipView, viewAs as lookThrough,
         resetView as backToGM, viewMode as whichView } from "./viewpoint.mjs";
import { installViewBanner } from "./view-banner.mjs";
import { installCover, repaintCovers, liveCovers } from "./cover.mjs";
import { openMapsDialog } from "./maps-dialog.mjs";
import { installPeek, togglePeekMode, setPeek, peekToken } from "./peek.mjs";

const MODULE_ID = "atlas";

// The public API surface a host system's own tools can call.
const ATLAS = {
  id: MODULE_ID,
  // ⚠ READ FROM THE MANIFEST, never a second copy. This shipped wrong once already: the literal
  //   said 0.3.0 against a 0.4.0 manifest, because a release bumped one and not the other.
  get version() { return game.modules?.get(MODULE_ID)?.version ?? "1.0.2"; },
  get config() { return CONFIG; },
  configure,                                                   // configure({ flagScope, isOwnView, filterToken, extraAreas, ... })
  refresh() { return refreshVisibility(); },                   // force an immediate visibility recompute (after a host toggles a sense effect)
  hasLOS(scene, from, to) {                                    // convenience LOS query for a scene
    const d = readAreaData(scene);
    return hasLOS(sightConnections(d), from, to, d.areas);   // ⚠ SIGHT graph: doorways removed
  },
  // --- area queries (for host movement-cost / positioning systems) ---
  hasAreas(scene) {                                            // does this scene have any traced areas?
    const d = readAreaData(scene ?? canvas.scene);
    return !!(d.areas && Object.keys(d.areas).length);
  },
  areaOf(x, y, scene) {                                        // which room is this point associated with (inside OR nearest — for fog)
    const d = readAreaData(scene ?? canvas.scene);
    return tokenArea(x, y, d.areas || {});
  },
  areaLabels(scene) {                                          // every traced room label on the scene (for host sweeps, e.g. fire's round bump)
    const d = readAreaData(scene ?? canvas.scene);
    return Object.keys(d.areas || {});
  },
  roomAt(x, y, scene) {                                        // which room is this point STRICTLY inside (null in a gap — for movement entry)
    const d = readAreaData(scene ?? canvas.scene);
    return areaAtPoint(x, y, d.areas || {});
  },
  roomDistance(from, to, scene) {                              // shortest hop count between two rooms over the connection graph (-1 unreachable)
    const d = readAreaData(scene ?? canvas.scene);
    return distance(d.connections || [], from, to);
  },
  // --- area EFFECTS (Web / Fire / Smoke — they STACK; definitions in CONFIG.areaEffects; mechanics are the host's) ---
  areaEffects(label, scene) { return readAreaEffects(scene, label); },               // [ { id, ...state }, ... ] in lay order
  setAreaEffect(label, effect, scene) { return applyAreaEffect(scene, label, effect); },  // id string or { id, ...state }; stacks + applies the def's LOS-writes + retints
  clearAreaEffect(label, id, scene) { return removeAreaEffect(scene, label, id ?? null); },  // remove one by id, or ALL with no id; LOS left as-is (GM re-toggles)
  // --- authoring (Phase 5) ---
  placeRoom(points, scene) { return placeRoom(scene ?? canvas.scene, points); },   // points = flat polygon [x,y,...]
  placeRect(x, y, w, h, scene) { return placeRoom(scene ?? canvas.scene, rectPoints(x, y, w, h)); },
  removeArea(label, scene) { return removeMarker(scene ?? canvas.scene, label); },
  renameArea(label, name, scene) { return renameArea(scene ?? canvas.scene, label, name); },  // "" reverts to letter-only
  reset(scene) { return clearAllAreas(scene ?? canvas.scene); },                    // wipe a scene's areas (tokens+outlines+data)
  // --- editor (Phase 6) ---
  renderEditor(el, scene) { return renderEditorInto(el, scene ?? canvas.scene); },  // mount the panel into a host element
  openEditor() { return openEditorWindow(); },                                      // standalone window
  // one window that FOLLOWS the room you are working on, instead of a dialog per room
  openRoomPanel(label) { return openRoomPanel(label ?? null); },
  // --- labels (opacity + size are user settings; these force an immediate apply) ---
  rebuildLabels(scene) { return rebuildLabels(scene ?? canvas.scene); },            // redraw label textures at the current size slider
  refreshLabels() { return refreshLabels(); },                                      // re-apply resting/hover opacity now
  restyleOutlines(scene) { return restyleOutlines(scene ?? canvas.scene); },        // re-apply the overlay colour/opacity settings
  // --- the VIEWPOINT: look through a token's eyes to check your own map (GM only, this client only) ---
  toggleView() { return flipView(); },                                             // the macro: into the selection's eyes, or back
  viewAs(...tokens) { return lookThrough(...tokens); },                            // documents, placeables or ids; none = the party view
  viewAsGM() { return backToGM(); },                                               // the escape hatch
  viewMode() { return whichView(); },                                              // "gm" or "player"
  createViewMacro() { return makeViewMacro(); },                                   // drops the toggle into the Macro Directory
  createPeekMacro() { return makePeekMacro(); },                                   // and the peek
  // --- indoor rooms: the roof comes off what you can see into (per client, live) ---
  setIndoorMap(src, scene) { return applyIndoorMap(scene ?? canvas.scene, src); },  // the same view, roofs off
  indoorMap(scene) { return indoorMapOf(readAreaData(scene ?? canvas.scene)); },
  setIndoor(labels, on = true, scene) { return applyIndoor(scene ?? canvas.scene, labels, on); },
  isIndoor(label, scene) { return isIndoor(readAreaData(scene ?? canvas.scene), label); },
  // --- the peek: one room, one player, right now (GM only) ---
  peek() { return togglePeekMode(); },                                             // the macro: on for the selected token, or off
  peekAs(token) { return setPeek(token ?? null); },                                // or name the token outright
  peeking() { return peekToken(); },                                               // whose peek is running
  openMaps(scene) { return openMapsDialog(scene ?? canvas.scene); },               // the scene's map palette
  covers() { return liveCovers(); },                                               // what is painted on THIS screen now
  refreshCovers() { return repaintCovers(); },
};

/**
 * Put the player-view toggle in the Macro Directory, ready to drag to the hotbar.
 *
 * ⚠ ON DEMAND, NEVER ON INSTALL. Creating world documents behind a GM's back is how a module
 *   ends up owning a corner of somebody else's world. The user asked for a macro, so this makes
 *   one when asked and not before.
 */
async function makeViewMacro() {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: the player view is a GM tool."); return null; }
  return makeMacro("Atlas: player view", "ATLAS.toggleView();", "icons/svg/eye.svg");
}

/** The peek: select the token that is looking, press, then click the room. */
async function makePeekMacro() {
  return makeMacro("Atlas: peek", "ATLAS.peek();", "icons/svg/door-exit.svg");
}

async function makeMacro(name, command, img) {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: macros are GM-only."); return null; }
  const existing = game.macros?.find((m) => m.name === name);
  if (existing) {
    if (existing.command !== command) await existing.update({ command });
    ui.notifications?.info(`Atlas: "${name}" is already in your Macro Directory.`);
    return existing;
  }
  // ⚠ The class through foundry.documents first: the bare global is the deprecated spelling.
  const Cls = foundry.documents?.Macro ?? globalThis.Macro;
  const macro = await Cls.create({ name, type: "script", scope: "global", command, img });
  ui.notifications?.info(`Atlas: "${name}" added. Drag it from the Macro Directory to your hotbar.`);
  return macro;
}

/**
 * Mark one room or many as indoor.
 *
 * ⚠ ONE WRITE FOR THE WHOLE LIST. Marking up a building means six rooms at once, and six
 *   separate setFlag calls would be six scene updates, six re-renders and six redraws.
 */
async function applyIndoor(scene, labels, on) {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: indoor rooms are GM-only."); return null; }
  if (!scene) return null;
  let data = readAreaData(scene);
  for (const label of (Array.isArray(labels) ? labels : [labels])) data = setIndoor(data, label, on);
  return writeAreaData(scene, data);
}

/**
 * Point the scene at its indoor map. Pass nothing to clear it.
 *
 * ⚠ THE TWO PICTURES MUST BE THE SAME FRAME. They are stretched onto the same scene rect, so a
 *   different SHAPE slides the floor against the walls. Nothing can detect a different CROP, so
 *   the aspect ratio is checked and the rest is said out loud.
 */
async function applyIndoorMap(scene, src) {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: the indoor map is GM-only."); return null; }
  if (!scene) return null;
  // ⚠⚠ AN IMAGE THAT WILL NOT LOAD IS REFUSED, NOT STORED. The first version measured the
  //    picture, swallowed the failure and wrote the path anyway, so a typo left the scene
  //    pointing at nothing and the only sign was a console error at the moment you set it: by
  //    the time you noticed the floor never appearing, the cause had scrolled away. Found by
  //    the user pasting the placeholder path out of my own example, 2026-09-24.
  if (src && !(await measure(src, scene))) return null;
  return writeAreaData(scene, setIndoorMap(readAreaData(scene), src));
}

/**
 * Load the image and check it is the same shape as the scene. Returns false if it is not usable.
 *
 * ⚠ A DIFFERENT SHAPE IS A WARNING, NOT A REFUSAL. Both maps get cropped out of a book by hand
 *   and a few pixels either way is normal; a genuinely different FRAMING cannot be detected at
 *   all, so the check says what it can and lets the author judge.
 */
async function measure(src, scene) {
  let tex = null;
  try {
    const load = foundry.canvas?.loadTexture ?? globalThis.loadTexture;
    tex = await load?.(src);
  } catch (e) { tex = null; }
  if (!tex?.width) {
    ui.notifications?.error(`Atlas: "${src}" could not be loaded, so it was not set as the indoor map.`);
    return false;
  }
  const d = scene.dimensions;
  if (d?.sceneWidth) {
    const want = d.sceneWidth / d.sceneHeight;
    const got = tex.width / tex.height;
    if (Math.abs(want - got) / want > 0.01) {
      ui.notifications?.warn(`Atlas: the indoor map is ${tex.width}x${tex.height}, a different shape ` +
        `from this scene (${Math.round(d.sceneWidth)}x${Math.round(d.sceneHeight)}). It is stretched ` +
        "to fit, so the floor may not line up with the walls.");
    }
  }
  return true;
}

// expose globally + on the module document (Foundry-recommended) so a host can call it
globalThis.ATLAS = ATLAS;

Hooks.once("init", () => {
  console.log("Atlas | init");
  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = ATLAS;
  // label size moves the textures (a document rewrite) and overlay colour/opacity
  // rewrites the outline Drawings; label opacity is per-client display only
  registerSettings({
    onRebuild: () => rebuildLabels(canvas.scene),
    onRefresh: () => refreshLabels(),
    onOverlay: () => restyleOutlines(canvas.scene),
    onTraffic: () => refreshRoomPanel()        // the room panel draws this rule as a switch
  });
});

// install the runtime once classes exist (before the canvas draws tokens), plus the hover readout,
// the editor's live-refresh hook, the trace cleanup hook, and the GM scene-control button
Hooks.once("setup", () => { installRuntime(); installTooltip(); installEditor(); initTrace(); installMarkerHoverGuard(); installLabels(); installMovement(); installRoomPanel(); installBlackout(); installMoveArea(); installPairMode(); installActiveRoom(); installViewpoint(); installViewBanner(); installCover(); installPeek(); });

registerControls();

Hooks.once("ready", () => {
  registerMarkerSheet();                        // stub sheet for the marker actor (no full system sheet)
  console.log(`Atlas | ready (v${ATLAS.version}) — runtime active`);
});
