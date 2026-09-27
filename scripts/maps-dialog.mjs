// Atlas: THE MAPS DIALOG. Which pictures this scene has, and which one the roofs come off to show.
//
// A scene keeps a small palette of maps. The first slot is the one Foundry already knows about, the
// scene background, and it is the map everybody starts from: for a building, the roofed view. The
// slots after it are alternates you lay in yourself, and ONE of them is live: the picture an indoor
// room shows when sight reaches into it.
//
// ⚠ THE BASE SLOT IS READ-ONLY HERE, on purpose. It is Foundry's own scene background and it has a
//   proper editor already, with the dimensions, the padding and the grid alongside it. A second
//   place to set the same field is a second place for it to be wrong.
//
// ⚠ THE PALETTE AND THE LIVE ONE ARE DIFFERENT FACTS. `maps` is what you have laid in; `indoorMap`
//   is which of them is showing. Keeping both means swapping the interior for a different one is a
//   click rather than a re-pick, and it is the seam a per-room slot (a second floor) grows from.
import { CONFIG } from "./config.mjs";
import { readAreaData, writeAreaData, mapsOf, addMap, removeMap, setIndoorMap, indoorMapOf } from "./data.mjs";

const ID = "atlas-maps-dialog";

/** The file's own name, for a row that would otherwise be a long unreadable path. */
export function mapName(src) {
  if (!src) return "";
  const tail = String(src).split("/").pop() ?? String(src);
  return decodeURIComponent(tail);
}

/**
 * The dialog's markup. PURE, so the empty and the full cases are pinned by tests.
 *
 * @param {object} o
 * @param {?string} o.base     the scene background, or null if the scene has none
 * @param {string[]} o.maps    the alternates laid in on this scene
 * @param {?string} o.live     which alternate indoor rooms are showing
 */
export function mapsDialogHTML({ base = null, maps = [], live = null } = {}) {
  const slot = (i, src, kind) => {
    const isLive = kind === "alt" && src === live;
    return `<div class="atlas-map-slot${isLive ? " live" : ""}">
      <span class="atlas-map-n">${i}</span>
      <div class="atlas-map-meta">
        <b>${kind === "base" ? "Base" : (isLive ? "Interior" : "Spare")}</b>
        <span class="atlas-map-src" title="${src ? String(src).replace(/"/g, "&quot;") : ""}">${
          src ? mapName(src) : "no image set"}</span>
      </div>
      ${kind === "base"
        ? `<span class="atlas-map-note">scene background</span>`
        : `<button type="button" class="atlas-map-btn${isLive ? " on" : ""}" data-atlas-map-use="${
            String(src).replace(/"/g, "&quot;")}" title="${isLive
              ? "This is the interior. Indoor rooms show it when sight reaches them."
              : "Make this the interior: indoor rooms will show this one."}">
            <i class="fa-solid ${isLive ? "fa-eye" : "fa-eye-slash"}"></i>
          </button>
          <button type="button" class="atlas-map-btn kill" data-atlas-map-drop="${
            String(src).replace(/"/g, "&quot;")}" title="Take this map off the scene.">
            <i class="fa-solid fa-trash"></i>
          </button>`}
    </div>`;
  };

  const rows = [slot(1, base, "base"), ...maps.map((src, i) => slot(i + 2, src, "alt"))].join("");
  const note = !base
    ? `<p class="atlas-map-warn">This scene has no background image. Set one in the scene's own configuration: it is the map everyone starts from.</p>`
    : !maps.length
      ? `<p class="atlas-map-hint">Add the same view with the roofs off, then mark rooms Indoor on the room panel.</p>`
      : !live
        ? `<p class="atlas-map-warn">No interior is live, so indoor rooms darken instead of opening. Press the eye on one.</p>`
        : "";

  return `<div class="atlas-maps">
    ${rows}
    ${note}
    <button type="button" class="atlas-map-add" data-atlas-map-add>
      <i class="fa-solid fa-plus"></i><span>Add a map</span>
    </button>
  </div>`;
}

// ---- the dialog itself ----

function paint(root, scene) {
  const data = readAreaData(scene);
  root.innerHTML = mapsDialogHTML({
    base: scene?.background?.src ?? null,
    maps: mapsOf(data),
    live: indoorMapOf(data)
  });
}

function pick(onPicked) {
  const FP = foundry.applications?.apps?.FilePicker?.implementation ?? globalThis.FilePicker;
  if (!FP) { ui.notifications?.error("Atlas: no file picker available."); return; }
  new FP({ type: "image", callback: (path) => onPicked(path) }).render(true);
}

/**
 * Open it. One at a time, and it repaints itself after every write.
 *
 * ⚠ REPAINTS FROM THE SCENE, never from what it last drew. Every button here is a scene write, and
 *   a dialog holding its own copy of the answer is how it drifts from the map behind it.
 */
export async function openMapsDialog(scene = canvas?.scene) {
  if (!game.user?.isGM) { ui.notifications?.warn("Atlas: the maps are GM-only."); return null; }
  if (!scene) return null;
  const D = foundry.applications?.api?.DialogV2;
  if (!D) { ui.notifications?.error("Atlas: this Foundry build has no DialogV2."); return null; }

  const dlg = new D({
    id: ID,
    window: { title: `Atlas — Maps · ${scene.name}`, icon: "fa-solid fa-layer-group" },
    // ⚠ AN EMPTY HOST, FILLED AFTER THE RENDER. Handing DialogV2 finished markup means binding
    //   listeners to an element it has already thrown away, and the buttons quietly do nothing.
    content: `<div class="atlas-maps-host"></div>`,
    buttons: [{ action: "close", label: "Done", default: true }]
  });
  await dlg.render(true);

  const host = dlg.element?.querySelector?.(".atlas-maps-host");
  if (!host) return dlg;
  const repaint = () => paint(host, scene);
  repaint();

  host.addEventListener("click", async (ev) => {
    const add = ev.target?.closest?.("[data-atlas-map-add]");
    if (add) {
      pick(async (path) => { await writeAreaData(scene, addMap(readAreaData(scene), path)); repaint(); });
      return;
    }
    const use = ev.target?.closest?.("[data-atlas-map-use]");
    if (use) {
      const src = use.dataset.atlasMapUse;
      const now = indoorMapOf(readAreaData(scene));
      // ⚠ Pressing the live one puts it OUT, which is the only way back to "no interior" without
      //   deleting a picture you spent time cropping.
      await writeAreaData(scene, setIndoorMap(readAreaData(scene), now === src ? null : src));
      repaint();
      return;
    }
    const drop = ev.target?.closest?.("[data-atlas-map-drop]");
    if (drop) {
      await writeAreaData(scene, removeMap(readAreaData(scene), drop.dataset.atlasMapDrop));
      repaint();
    }
  });
  return dlg;
}
