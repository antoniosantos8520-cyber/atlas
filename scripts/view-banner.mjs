// Atlas: THE PREVIEW BANNER. The one thing on screen that says you are not looking with your own
// eyes.
//
// ⚠⚠ THIS IS A SAFETY RAIL, NOT DECORATION. A GM who forgets the dial is turned and starts running
//    the session is blind in the exact way the module is designed to make players blind: enemies
//    they should see are simply absent, and nothing about that looks like a bug. The banner is
//    deliberately loud, sits above everything, and never fades out on its own. If it is ever made
//    subtle, this feature becomes a trap.
//
// It is also the way OUT. Clicking it returns the GM's own view, so someone who finds themselves
// in the mode without knowing how they got there can leave without knowing about the macro.
import { onViewChange, previewing, currentViewLabel, resetView } from "./viewpoint.mjs";

const ID = "atlas-view-banner";

function ensure() {
  let el = document.getElementById(ID);
  if (el) return el;
  el = document.createElement("div");
  el.id = ID;
  el.setAttribute("role", "status");
  el.addEventListener("click", () => resetView());
  // ⚠ document.body, not #interface: Foundry rebuilds its interface tree, and a banner that goes
  //   with it would vanish exactly when it is most needed.
  document.body.appendChild(el);
  return el;
}

function clear() {
  document.getElementById(ID)?.remove();
}

/** Draw or remove the banner to match the dial. */
export function paintBanner() {
  if (!previewing()) { clear(); return; }
  const el = ensure();
  const text = currentViewLabel();
  el.innerHTML =
    `<i class="fa-solid fa-eye"></i><span class="atlas-view-what"></span>` +
    `<span class="atlas-view-exit">click to return to the GM view</span>`;
  const what = el.querySelector(".atlas-view-what");
  if (what) what.textContent = text;           // textContent: a token's name is not markup
}

export function installViewBanner() {
  onViewChange(() => paintBanner());
  // A scene change rebuilds the DOM around us, and the dial is reset on canvasReady anyway, so
  // repainting here keeps the two in step whichever order they fire in.
  Hooks.on("canvasReady", () => paintBanner());
}
