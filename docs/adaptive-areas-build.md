# Adaptive areas, and the viewpoint toggle

**Status: built and in the repo, but OFF by default and marked work in progress.**

> The user, 2026-09-24, when this was design only: "until this is working and working good and
> smooth it is not part of the already built atlas system so do not be asking to github it unless
> i tell you i want to."
>
> The user, 2026-09-27, releasing it on those terms: "the adative areas is still to convuluted to
> force people to try and use it. its code can go in but the buttons to turn it on can be hidden
> or turn off or marked WIP for now."
>
> ⚠⚠ SO THE CODE SHIPS AND THE DOOR IS SHUT. The `adaptiveAreas` world setting is false out of
> the box, and while it is false the Maps button is not drawn and its press does nothing, so a
> Keeper who never asks for this never meets it. Turning the setting OFF is not an undo: a scene
> that already carries an interior map keeps showing it, because hiding an unfinished feature is
> not a reason to throw away somebody's work.

One checkpoint at a time. The user tests live in Foundry between steps and says whether it passed.
Only then does the next step exist.

---

## The idea

An **area** carries the art it wears, and the view adapts to where each player is standing. Stand
outside a house and you see the roofed version of the map; the rooms open up as you can see into
them, and close again when you cannot. Same rule that hides a creature, applied to the map itself.

Two decisions that shape everything below:

1. **The reveal is live and it is pure LOS.** The cover asks the same question the tokens already
   ask, on the same signal. No "seen once" memory, no new state. Presence falls out of it, because
   you can always see the room you are standing in.
2. **The area owns its look.** Not a tile draped over rooms and masked. The polygon is the clip,
   which means this is blackout's draw with a different fill.

## Why the viewpoint toggle comes first

A cover is off for a GM by definition, so without a way to look through a player's eyes you cannot
see your own work. It is a hard dependency, not a nicety.

It also earns its keep on its own: checking enemy visibility and doorway wiring is the thing you
would use it for tomorrow, whether or not the covers ever get built.

---

## The seam

`localVisibleAreas()` in `scripts/runtime.mjs` is the one place the view is computed. It seeds a
set `own` by asking `CONFIG.isOwnView(doc)` of every token, walks the sight graph from there, and
hands back `{ visible, sensed, own, data }`. Everything else reads that answer.

So the whole toggle is: **make the seed a function of a viewpoint rather than of identity.**

| Mode | Seed |
|---|---|
| GM | everything (the existing early returns) |
| Player, with a token selected | that token's area |
| Player, nothing selected | every player-owned token's area (the party view) |

The sites that are genuinely viewpoint, and must follow:

| File | What |
|---|---|
| `runtime.mjs:42` | `isOwnView` seeds `own`. THE seam. |
| `runtime.mjs:92` | `isGM` early return in the `isVisible` override |
| `runtime.mjs:95` | `isOwnView`, my own token always draws |
| `runtime.mjs:151` | `isGM` in `refreshSenseAppearance` (the sensed silhouette) |
| `runtime.mjs:224` | `isOwnView` in the movement sensor: whose move invalidates my cache |
| `blackout.mjs:54` | `isGM` sees every room and every line |
| `labels.mjs:106` | `isGM` feeds `targetAlpha` |
| `tooltip.mjs:25` | `hoverHidden(area, isGM)` |

⚠ Everything else that tests `isGM` is an **authoring gate** ("may I edit this"), not a viewpoint.
Those do not change. `movement.mjs:76` in particular stays: traffic is about what you may do, and
the preview must never take control away.

---

## Checkpoints

### CP1: the viewpoint seam, with no visible change  — BUILT, user-verified

New `scripts/viewpoint.mjs`: the mode, the seed rule, and a pure `viewpointSeed()` that the tests
can drive without Foundry. Route the eight sites above through it. Default mode is `gm`, so
behaviour is identical to today.

**Ready to test:** nothing should look different. Play a couple of minutes as GM, log in a player,
confirm fog, blackout, labels, hover readout and silhouettes all behave exactly as they did.

### CP2: the toggle, the macro, and the indicator  — BUILT, awaiting live test

`ATLAS.viewAs()` and a macro. GM / Player, driven by the current selection, party view when nothing
is selected. A loud, persistent on-screen indicator while Player mode is live.

⚠ It changes what is **drawn**, never what you can **do**. Full control of every token is kept,
including ones the preview hides, so the mode can never trap you.
⚠ Purely this client. No scene writes, no sockets, nothing a player can pick up.

**Ready to test:** select a player token, flip to Player, confirm you see what they see. Select an
enemy, same. Deselect, confirm the party view. Flip back.

Verified by script before handover: the API loads, the dial turns, the banner appears and clears
with the right words, and two tokens either side of a doorway each vanish from the other's
viewpoint and return in GM view.

### CP3: the trustworthy sweep  — COLLAPSED INTO CP1 AND CP2

This was scoped as its own pass and turned out not to need one. Routing all eight sites in CP1
carried blackout, the labels, the connection lines, the hover readout and the sensed silhouettes
with it, because they were already reading the same two questions. That is the argument for one
viewpoint value rather than a flag per feature, and it paid immediately.

The one real item, found by reading in CP1, was fixed in CP2 rather than shipped knowingly
broken: the override hands back Foundry's own `base` for a token the viewpoint admits, and `base`
is true for a GM looking at a token hidden with the eye icon, so the preview showed hidden
tokens. Player view now honours `doc.hidden`. Verified live: a GM sees the ambush, the preview
does not, GM view restores it.

⚠ A partial preview is worse than none, because you will believe it. If a surface is ever found
not following the viewpoint, it is a bug of this class and gets fixed at the viewpoint, never
with a second flag.

**Ready to test:** as part of CP2, side by side against a real player login. Every surface should
agree.

### CP2a: found in testing, fixed in place

Three things the live pass turned up, all of one kind.

1. **A silhouette outlived the dial.** `refreshSenseAppearance` opened with a bare early return
   when you see everything, which was safe only while the viewer could never change: a GM had no
   way to silhouette anything, so there was nothing to undo. Now it clears first, and the view
   change sweeps every token before the refresh re-applies what the new viewer earns.

2. **An empty selection entered the party view**, which on a spread-out party is nearly the whole
   map and so looked identical to the GM view. The commonest way in read as the toggle doing
   nothing. The toggle now asks you to select a token; the party view stays reachable through
   `ATLAS.viewAs()` with no arguments.

3. ⚠⚠ **THE HOST SENSE HOOK WAS NEVER TOLD WHOSE EYES IT WAS COMPUTING.** `extraAreas` got the
   areas and nothing else, so the host worked the rest out by ownership, and a GM owns every actor
   in the world. Previewing through any Delver handed out every Delver sense at once: selecting
   Cyrena still drew Bunk tremor sense. This is the same mistake the eight isGM sites made, one
   layer further out, and it could not be fixed from either side alone.

   ATLAS now passes `viewers`, the tokens the view is being computed for, into the hook context.
   Additive: a host that ignores it behaves exactly as before. The host system was updated to scope
   its sense to `viewers` with a fallback for an older ATLAS. Verified live: Bunk senses, Cyrena
   standing in the same room does not, and switching back returns it.

   ⚠ A HOST-FACING API CHANGE, so it belongs in the README (done) and in the release notes
   whenever this work ships.

4. **A misclick on a room label made it the viewpoint.** Atlas hosts every room name on a real
   token, so a stray click puts furniture into the selection and the toggle computed "what does the
   letter D see". Nothing seeds the view, so the answer is a blank map, which reads as the feature
   breaking rather than as a misclick. Only a creature can be a viewpoint now: the marker flag plus
   the host's own `filterToken`, which already knows its props from its creatures.

   ⚠⚠ **NOT BY ACTOR TYPE**, which was the obvious move and is wrong in both directions.
   Measured on the live scene: 35 tokens report actor type "delver" and **33 of them are room
   labels**. A type test would have admitted every single label and refused the enemies, whose view
   a GM legitimately wants. The marker flag is the fact; the type is a coincidence of whatever
   actor type the host yielded when Atlas seeded its hidden actor.

   A label caught in a drag-select is dropped rather than refusing the whole press, and the warning
   names the actual mistake: telling someone to select a token is useless advice when they did.

### CP4: auto-cover, solid fill. The go/no-go  — BUILT, awaiting live test

A per-area `cover` flag. An area you cannot see fills with a solid colour, live, faded in and out.
No art, no UI, no image handling. This is blackout's draw with the trigger moved from the flag to
the sight check.

⚠ Fade, never snap, or a token standing in a doorway flickers the cover on and off.

**Ready to test:** this is the real question, and it is not "can we draw a roof". It is whether live
peeling feels good, and whether dooring a building is practical to author. Wire one real building:
doorway every connection that is a wall or a shut door, leave the archways clear. If it feels wrong
here, almost nothing has been spent.

### CP4a: what the go/no-go turned up

**The layering was the whole of the drawing problem.** The primary canvas group orders its children
by elevation, then by `sortLayer`, and only then by `sort`. Foundry puts the scene background at
0, every Drawing at 600 and every token at 700, and a fresh `PrimaryGraphics` defaults to
`sortLayer` **0**, so one added without setting it sinks under the map and is never seen. Covers
sit at 650: over the room's outline, its lines and its door icons, under every token.

**A covered room announced its own name.** The label is a token, so it draws above the cover, and a
shut room sat under a readable plate saying "C. Library". `targetAlpha` now takes `covered` and
answers it exactly as it answers a blackout.

**A blacked-out room is PAINTED OUT, not left undrawn** (user: "its covering an actual drawing of a
room ... unless we want to show a bare canvas which i do not"). Hiding Atlas's own outline was
enough on a blank grid and hides nothing on a battlemap where the room is drawn into the background
art. Blackout is now a cover whose paint is flat black and whose trigger is the Keeper's hand rather
than sight. The two paints are not interchangeable: a cover keeps a hair of translucency so it reads
as a lid, a blackout must be flatly opaque or the map shows through the thing it is hiding.

⚠⚠ **A SHIPPED BUG, FOUND BY LOOKING THROUGH THE TOGGLE.** `blackout.mjs` set
`drawing.alpha = 0` to take a hidden room off the players' map. A Drawing renders through
`drawing.shape`, which is parented to the PrimaryCanvasGroup; the placeable is the control handles,
and its alpha changes nothing you can see. So on a player's screen a blacked-out room kept its
outline, the connection lines still ran to it and any door icon still rode them: the exact three
things that file's own header promises to take away. It shipped in 1.0.0 and nobody saw it, because
a GM never looks at a player's canvas. That is the entire argument for the viewpoint toggle, proved
on its first real outing. Fixed by painting `drawing.shape`.

⚠ **RELATED, NOT FIXED: maps wired before 1.0.1 cannot have their lines hidden.** The `areaPair`
stamp arrived in 1.0.1, and blackout matches lines by it. Measured: the demo scene has 4 lines and 1
door with no pair; Phareflaw Lighthouse has 42 lines and 4 doors, all stamped. Re-cutting and
re-making a connection restamps it. Left alone deliberately, since no live map is affected.

### CP5: the indoor map  — BUILT, awaiting live test

⚠⚠ **THE MODEL INVERTED HERE, and the user's version is the right one** (2026-09-24: "set base
map, then the player draws the areas, set indoor map same size same position automatically as the
base map, then areas have a indoor/outdoor toggle, indoor is covered unless a natural LOS exist").

CP4 assumed the scene background was the FLOORPLAN and painted the rooms you could not see. The
background is really the **exterior**: the roofed view, which is what everyone starts from and what
the scene thumbnail should show. An area marked **indoor** is a room under that roof, and sight
reaching into it draws the indoor map through its outline.

The consequence is that nothing extra needs toggling, because **setting an indoor map is what
chooses the mode**:

| | background is | an indoor room |
|---|---|---|
| indoor map set | the exterior | reveals the floor when seen |
| no indoor map | the floorplan | darkens when it is NOT seen |

The second is CP4's behaviour, kept: it is what a map that only ships one image can do.

Outdoor areas need no setup at all. The yard is the same in both pictures.

**Data:** `indoor: true` per area (a plain switch: the picture is not the room's business), and
`areaData.indoorMap`, one path for the whole scene.

⚠⚠ **ANCHOR THE TEXTURE TO SCENE COORDINATES, never the polygon's own bounds.** A texture fill
with no matrix starts at the shape's origin, so each room would show the whole map squashed into
itself and six rooms of one building would disagree with each other. The Graphics is a child of the
primary group, whose local space IS the canvas, so the polygon points and the matrix share a space
by construction.

⚠ The image is **stretched to the scene rect** rather than assumed to match pixel for pixel: both
maps get cropped out of a book by hand. Aspect ratio is checked on assignment and a mismatch says so
out loud. Nothing can detect a differently CROPPED image, so the framing is still the author's job.

⚠ **BLACKOUT SHORT-CIRCUITS, for the Keeper too.** Painting the floor over a blacked-out room
would bury the black hatching that is the only thing telling them the room is hidden, and that
marker matters more to the person running the game than seeing the furniture.

Assigned from the console at this checkpoint, so the drawing got tested before any time went into
authoring it:

```js
ATLAS.setIndoorMap("worlds/x/inside.webp")
ATLAS.setIndoor(["A","B","D"], true)
```

**Verified live**, with two different images so the windowing was unmistakable: the GM gets the floor
in every indoor room, a preview through a token in A paints A and B with their own separate regions
of the shared image, C and E take no paint at all so the base map shows through, and the blacked-out
room stays flat black. ⚠ The harness could not set a scene background programmatically, so the
base layer in those shots is the scene's flat grey rather than a roofed map. That half is yours to
confirm on a real scene.

**Ready to test:** a real building, on a real pair of maps.

### CP6a: the room controls  — BUILT, awaiting live test

**Atlas stops shipping Web / Fire / Smoke** (user, 2026-09-24: "web fire smoke can go"). They put
three buttons on every room card whether or not the table had a use for them, and took the space the
room controls needed. `CONFIG.areaEffects` is now empty; the SEAM is untouched, a host registers
whatever its own rules call for, and the card grows an Effect row only when there is something to put
in it. Time Without Tide spreads Atlas's table into its own, so it keeps its Ward and loses the other
three, which is the intended result.

**The Room row** replaced them: one Indoor / Outdoor control, a quarter of the row wide, with the
three empty slots left visible so the next room-level control drops in beside it (user: "save the
rest for other controls").

**The Indoor button is STICKY**, like Connect and Doorway and for the same reason: marking up a
building is six rooms and coming back to the panel between each is the tedious way (user: "make the
buttons sticky so if i hit indoor i can click several rooms in a row").

⚠ The press ARMS, it does not flip the room it is sitting on. Every room is flipped the same way,
by clicking it on the map, so there is one gesture rather than two. While the brush is live the panel
deliberately does NOT follow your clicks: you are marking up a building, not reading one room.

⚠ `.on` is whether THIS room is indoors; `.armed` is whether the next map click flips one. Two
different facts, so two different states on one button, and the label says which.

⚠⚠ **AN INDOOR MAP THAT WILL NOT LOAD IS NOW REFUSED, NOT STORED.** The first cut measured the
image, swallowed the failure and wrote the path anyway, so a typo left the scene pointing at nothing
with the only sign a console error at the moment you set it. By the time you noticed the floor never
appearing, the cause had scrolled away. Found by the user pasting the placeholder path straight out
of my own example. A different SHAPE is still only a warning, because both maps get cropped by hand.

**Revised the same day, on testing.** Three corrections, all from the user:

- **The effect row is gone entirely**, not conditionally. The data and the API are untouched: a
  host still lays and clears effects and still retints the outline. What went is the strip of
  buttons on every room card.
- ⚠⚠ **TWO BUTTONS, ONE JOB EACH.** Indoor SETS indoor, Outdoor SETS outdoor, and neither
  toggles. A toggle makes you read a room before you can act on it, and a sweep across six rooms
  flips whichever ones were already right back to wrong. A brush that only ever sets is
  idempotent, so you can sweep without counting, and a click that would change nothing writes
  nothing.
- **The panel follows the clicks after all.** I had frozen it on the theory that a card chasing
  the cursor through six rooms is noise. It is the opposite: the card is where the badge is, so
  following IS the feedback that the click landed on the room you meant.

**A house or a tree sits beside the letter** on the card head, because indoor is a fact about the
room in the same way its name is, and you read it at a glance between clicks.

⚠ **ALL ROOMS DEFAULT TO OUTDOORS** and nothing is written at creation: a room with no `indoor`
key reads as outdoors, so every map that already exists behaves exactly as it did. There is no
migration, and there must never need to be one.

**Verified live** on the copied Phareflaw scene: a fresh room shows a tree with Outdoor lit; arming
Indoor lights `armed` while the badge stays a tree (the brush is not the room); setting it swaps
the badge to a house and lights Indoor; pressing Outdoor takes the indoor brush down; Escape puts
both down. No effect row, and the card sections are Room and Map.

### CP6c: the maps dialog and right-click  — BUILT, awaiting live test

**A Maps button on the Map row** opens the scene's palette. It is a scene-level control on a room
row because that section is already about the scene (New, Square, Traffic all are), and the pictures
are the first thing you set and the last thing you think about.

**The dialog**: slot 1 is the scene background, read-only, because Foundry has a proper editor for
it already with the dimensions and the grid beside it, and a second place to set one field is a
second place for it to be wrong. Slots 2+ are yours, added through the file picker. One of them is
the **interior**: press its eye and indoor rooms show it. Press the live one again to put it out
without deleting a picture you spent time cropping.

⚠ **THE PALETTE AND THE LIVE ONE ARE DIFFERENT FACTS.** `maps` is what the scene has;
`indoorMap` is which of them is showing. Swapping the interior is then one click rather than a
re-pick, and it is the seam a per-room slot (the second floor) grows out of.

⚠ Dropping the live map clears `indoorMap` with it, or the scene points at a picture it no
longer has and every indoor room quietly goes back to darkening.

**Right-click puts a brush down**, the reflex Connect already answers. A right DRAG is still a pan,
so the press only counts when the cursor barely moved.

⚠⚠ **A BUG THE UNIT TESTS COULD NOT SEE.** `setIndoorMap(data, null)` deleted the key, which
is right for a plain object and wrong for this write: `writeAreaData` goes through `setFlag`,
which MERGES, so a key that is absent from the update is simply not mentioned and the OLD value
survives in the scene. Clearing the interior looked like it worked (the row went) while every indoor
room went on reading a picture that had been dropped. It now writes an explicit null. Same trap
`marker.mjs` already documents for areas, walked into anyway. Found by driving the real dialog,
not by the suite, which is the argument for doing both.

### CP6b: the maps dialog  — NOT BUILT

The user's shape: "a file picker for scene maps it opens a dialog that has slots the first slot is
already filled with the default scene map, a + button to ad new images from a file picker."

Base slot and indoor slot are straightforward. **The + implies more than two**, and that is the
second-floor feature rather than a dialog detail: more than one alternate means an area has to say
WHICH slot it wears, so `indoor: true` becomes a slot reference and `areaData.indoorMap` becomes
`areaData.maps[]`. Worth settling that before building the dialog, so the + is real on the day it
appears rather than a button that explains why it cannot do anything yet.

### CP6c: the editor UI

The flow to build toward, in the user's own order:

```
set the base map  ->  draw the areas  ->  set the indoor map  ->  mark which areas are indoor
```

1. **Base map**: Foundry's own scene config. No Atlas UI, nothing to invent.
2. **Draw the areas**: the existing tools.
3. **Indoor map**: a FilePicker on the **Areas editor**, because it is scene-level rather than
   per-room. Alignment is automatic: both images are the same frame, so it is anchored to the scene
   rect with no handles to drag. The aspect check warns when the two do not match.
4. **Indoor / Outdoor**: a two-state control on the **room panel**, beside Blackout. Default
   outdoor, so an existing map behaves exactly as it does today.

⚠ **BULK MARKING BELONGS IN THE EDITOR, not the panel.** A building is six rooms and the panel
holds one at a time. The Areas editor already exists to audit a whole map at once (it is where the
connection matrix lives), so an indoor column there is the natural place to mark a building up in one
pass. Same split the module already uses: the panel is one room, the editor is the map.

### CP8: the peek  — BUILT, awaiting live test

A player puts an eye to a window. The table settles whether they may and what it costs; if it lands,
the Keeper selects that token, presses the macro, and clicks the room. **That room opens for that
player only, and nothing else opens with it.**

⚠⚠ **GRANTED, NEVER AN ORIGIN.** The room is unioned into the answer AFTER the sight graph has
been walked, so a peek shows that room and stops. Seeding from it instead would hand over everything
the room connects to, and would look correct on a small map. Verified on the lighthouse: peeking
into the Parlor left its three neighbours (U, Z, AA) shut.

⚠ **IT IS A LOOK, NOT A SENSE.** The obvious home was `extraAreas`, and that would have been
wrong: that path marks areas SENSED, which draws creatures as anonymous silhouettes and leaves the
roof on. An eye at a window sees the room and the people in it, so a peek joins `visible` and the
indoor map opens over exactly one room.

**The grant rides on the token** as `flags.atlas.peek = { from, areas }`, so it replicates to the
peeker's own client with no socket, several tokens can each hold their own, and the Keeper's write is
the only authority.

**Four rules, all the user's, 2026-09-24:**

- Turning the mode off revokes the grant, and turning it back on is a FRESH peek, never a resumed
  one. One state, so there is never a live grant with the mode dark and nothing saying so.
- It ends on a **room change**, not on any nudge, "as a safety feature for everyone": tidying a
  token half a square must not silently end a live peek.
- **No peeking into a blacked-out room.** Blackout says the room is not on their map at all, and a
  peek that half-opened it would leave the room both hidden and not. Lift the blackout first.
- **Every peek dies on scene load.** A grant is real data, so one left on at the end of a session is
  still there next week with nobody in the room.

⚠⚠ **A BUG, AND IT WAS THE HOST CODEX'S OWN ITEM 18.** The first cut asked `doc.object.center`
inside `updateToken` to find out which room the token had moved to. At that point in the pipeline
the placeable still holds the OLD position, so every move read as "still at the window" and the peek
never ended. Fixed by taking the coordinates out of the update and running them through
`getCenterPoint`, which is what `movement.mjs` already does and also what gets a big token and hex
geometry right.

**Verified live:** armed on Cyrena standing in the Side Yard; granting the Parlor took the roof off
that one room while the rest of the house stayed tiled; its neighbours stayed shut; walking to
another room cleared the flag and closed it.

⚠ **NOT VERIFIED: the left-click gesture itself.** Core's own stage handlers sit on the same
emitter and run first, so a synthetic press cannot reach ours. The rule it calls is pure and tested,
and the arming, the grant, the revoke and the sweep are all confirmed. The click is the user's to
make.

### CP8a: the peek did not land until something else poked the canvas

⚠⚠ **A TOKEN FLAG IS NOT A SCENE FLAG, and the fog cache did not know that.** Everything else
that changes what a client can see arrives as a scene update, a turned dial, or a room crossing, so
those were the only three things that invalidated the 200ms cache. A peek is written onto the
TOKEN, which is an `updateToken`, which matched none of them. The grant did nothing until some
unrelated event happened to invalidate: the Keeper had to flip the player-view dial on and off to
see their own peek land (user, 2026-09-24: "sometimes a action is required to get a vision refresh
we don't want that").

Fixed with an `updateToken` hook in the runtime, on **every** client rather than the Keeper's,
because the player being granted the look is the one who most needs the redraw.

⚠ An unset arrives as the `-=peek` deletion key, not as `peek`, so a plain property test would
have seen the grant and missed the revoke, and the room would have stayed open after the peek ended.

⚠⚠ **MY OWN VERIFICATION HID THIS.** The CP8 check called `ATLAS.refresh()` immediately after
writing the flag, which is exactly the poke the bug needed. A test that performs the workaround
cannot fail. Anything that is supposed to happen BY ITSELF has to be tested with nothing after it.

**Verified properly this time, on two clients at once:** the Keeper in player view and the actual
player who owns the token. The grant lands on both with nothing touched afterwards, and the revoke
closes it on both.

⚠ **A GHOST I CHASED, recorded so nobody chases it again.** Walking between rooms appeared to
leave the covers frozen. It does not. A move across this map animates for several seconds, and the
placeable's centre stays in the old room until it lands, so every reading taken during the flight
shows the old answer. Waiting for the animation to finish shows movement updating correctly with
nothing poked. **Measure after the token stops, or you measure the animation.**

### CP8b: a silhouette was wearing a health bar and a number

⚠⚠ **HIDE EVERY CHILD, NEVER A LIST OF NAMES.** The silhouette hid nameplate, bars, effects,
border and tooltip by name, which covers what CORE draws on a token and nothing else. A host system
hangs its own overlays on the same placeable, and those sailed straight through: the table saw
featureless black shapes wearing health bars with a number in them (user, 2026-09-24: "i am seeing
a lot of silohettes with numbers on them"). Measured on the live scene, a sensed Gillybelch had
eleven children, eight visible, and the one carrying the text "2" was not on the list.

A silhouette means "something is there and nothing more", so anything drawn on the token goes,
whatever added it and whatever the next Foundry version decides to call it.

⚠ The token's IMAGE is safe, because it is not a child: it lives in the primary group as
`token.mesh`. Clearing the children leaves the shape, which is the whole point.

⚠⚠ **AND GIVE THEM BACK, BY HAND.** Foundry's re-derive on clear only knows about its OWN
children, so a host's health arc hidden by us would have stayed hidden for the rest of the session.
That is a worse bug than the one being fixed, because nothing on screen would say why a creature had
lost its health bar. Only what we hid is remembered, so a child somebody else had already hidden is
never re-shown.

⚠ The list is re-scanned on every refresh rather than taken once, because Foundry rebuilds these
children and a list from the first pass goes stale while its replacements draw.

**Verified live, twice over:** at rest 8 of 11 children visible; sensed, 0 visible and 8 remembered;
back to Keeper view, 8 visible and nothing remembered, matching the resting state exactly. A second
round behaved identically, so nothing leaks between passes.

Tokens in a BLACKED-OUT room were never affected: they fail `isVisible` outright, so Foundry draws
nothing of them at all.

### CP7: the extras, only if wanted

- A connection that **draws no travel line**, so a second floor can live elsewhere on the sheet and
  be wired by a stairs connection without a line running across the map.
- A pass on texture memory with a full-size second map image.

---

## Decided, so it does not get relitigated

- **Doorways, not Through, are the indoor sight control.** Through only applies to rooms a route
  passes *through*, so it never fires between two adjacent rooms. Door the walls and the shut
  doors, leave the archways clear, and sight caps at one hop inside a building without Through
  being involved. Through keeps the corridor job: seen into, not seen down.
- **The roof is not cut up.** One full-map alternate, the same dimensions as the scene background,
  registered once. Both images are the same page of the same book, so they line up by construction.
- **It is not a filter or a blend mode.** The roof pixels are not there to be revealed, so a second
  image is required. A tint or darken cover, however, needs no art at all and works on any map.
- **Live, not sticky.** The user chose it, and wants sight lines to reveal rooms rather than only
  standing in them.
- **A second floor** is its own patch of rooms elsewhere on the sheet, wired by a stairs connection,
  because the connection graph never required adjacency. True stacked floors (same x and y,
  elevation bands) would mean `areaOf` takes an elevation, and this map does not need it.
