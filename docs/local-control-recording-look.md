# How a recording looks

A recording is proof a person watches, so its defaults have to make a readable video from an agent working at its
own pace: long pauses while the model thinks, input that lands in a millisecond, and text that appears all at once.
`tab.record()` and `win.record()` give every agent the same result without extra calls.

## The pointer

One pointer, one motion, two places: the live view in Mako and the saved video. Both come from
`@mako/control-runtime/pointer` (`pointer-motion.ts` for where the pointer is, `pointer-art.ts` for what it looks
like), which has no Node APIs so the desk can import it. A pose is one matrix (`poseMatrix`): the desk applies it as
a CSS `matrix()` about the tip, and a recording maps the still sprite's pixels through the same matrix. The two
cannot drift apart.

- A glide follows a cubic Bézier arc. Eight bends are scored and the one that stays in the picture, bows about 12%
  of the distance and prefers bowing upward wins; a hop under a tenth of the diagonal goes straight. Progress along
  the arc is an underdamped spring (damping 0.8, about 1% overshoot), so the pointer settles instead of stopping dead.
- In a recording a glide takes 150–350 ms, growing with the square root of the distance as a share of the picture's
  diagonal; live it takes 110–220 ms, because live input waits for it (below).
- The pointer leans into its travel (at most 16°) and stretches along it (at most 1.12×) at speed, squashes for
  140 ms as the button goes down, and each click ripples: a soft disc under a ring that widens and fades over 520 ms.
- It appears with a 160 ms fade, blur and grow, and leaves the same way over 240 ms. Before the first input there is
  no pointer; the first glide starts from the middle of the picture.
- After a click it stays on its target for 120 ms before leaving, shortening the next glide (to 50 ms at least) when
  the next input follows closely. A drag with the button held never glides back in time.
- While the agent is working and the pointer has rested 1.2 s, it drifts in a small figure-eight, so a thinking agent
  does not look frozen. The live view steps that drift at 30 fps and drops it for reduced motion.
- The artwork is Mako's own: a dark arrow with a white rim, an accent glow in two layers (a wide soft halo and a
  crisp edge, so it reads on white and on dark pages) and a contact shadow. Its height follows the picture, at least
  4.2% of its height and 30 page pixels. The glow is the theme accent (`--sea` live, `POINTER_ACCENT` in video).

### Recordings

Input is dispatched at once and never slowed for the camera. The picture is composed afterwards, so the pointer is
drawn gliding into each target before the moment input got there, and lands exactly as the input lands. The live
browser encoder trails capture by `MOTION_LOOKAHEAD_MS` (500 ms) so it knows the next input before it draws the
glide into it; the retained history stays two seconds of capture, lookahead included. A native window's pointer is
drawn after stop from the driver's journal, so it always knows what comes next. The sprite is rasterized once per
height and posed per frame in `recording-render.ts`.

### The live view

While someone watches an agent's browser in Mako (the preview card or its enlarged view), the host follows that
tab's pointer input (`ControlPreviews.point` → `BrowserService.previewPointer`). Each mouse move is announced as a
`control-pointer` host event carrying when the pointer will arrive, and the input itself waits for that arrival
(`BrowserConnection.gateInput`, `live-pointer.ts`), so the click lands where the person sees the pointer land. Order
is kept, and drag steps, presses and releases in place and moves under 2 px pass at once. Nobody watching means no
gate and no added time. The desk draws the pointer over the picture (`control-preview-pointer.tsx`) with the same
motion, mapped through the picture's `object-fit` box, and lets it leave when the agent stops.

## Keys

`keys` (default on) shows what the agent typed and the keys it pressed in a pill at the bottom middle: text as
typed, keys as glyphs (`⏎`, `⇥`, `⌘A`). Keys less than 1.5 s apart join one hint, which stays 1.4 s after its last
key and keeps the last 42 characters. A field that is a password, or whose autocomplete names a password, a one-time
code or a card, shows dots instead of its text. Only `type` and `press` make hints; raw CDP input does not. Native
windows have no key hints yet: the driver's journal carries pointer dispatches only.

## Dead time

`idle: "trim"` (default) plays any still stretch for at most `RECORDING_IDLE_HOLD_MS` (0.7 s), long enough to read
an action's result. What counts as activity:

- the pointer moving, a new click, a new or longer key hint, a zoom; a ripple fading or a hint going away does not
  restart the hold;
- a picture that changed enough. Each new browser frame is reduced to a 128-pixel-wide colour thumbnail and compared
  with the last one that counted: at least three cells changed by more than 28 levels, one by more than 90, or an
  average change above 3 levels. A picture that only returns to the one before the last change is a blink. A text
  caret blinking or a small spinner turning is therefore no activity, and a pause with a focused field is cut. (The
  first version counted every changed pixel: a focused field kept a 12 s flow at 10.5 s of video; it now plays in
  7 s.)

A small change inside a stretch being cut is not drawn, so the stretch can be removed; the next activity shows the
newest picture. Timeline times stay wall-clock, and `timeline.idle.trims` lists every cut.

## Zoom

`zoom` (default on, browser tabs) eases the picture in to 1.6× toward each click over 450 ms before it, follows the
pointer through a 320 ms low-pass (an average of its recent poses, so the frame glides rather than jumps between
targets) while clicks keep coming, and eases out 1.5 s after the last one. The action is otherwise small in a
full-page frame, so zoom is the default; `zoom: false` keeps the whole page. A native window's pointer is drawn over
the driver's video by the video helper, which has no zoom.

## Encoding

H.264 in fragmented MP4 through the video helper (VideoToolbox on a Mac, OpenH264 on Linux, Media Foundation on
Windows), up to 60 fps for tabs, a key frame a second. A finished browser recording also writes `poster.jpg`, its
last picture with the pointer, and names it in the receipt's `poster`.

## Prior art

Codex's desktop app (checked in its 26.1204 bundle) draws its agent's pointer live over its in-app browser: an
arrowhead sprite with a coloured glow, moved by springs along a cubic Bézier chosen from about twenty candidate arcs,
with short moves taken straight, and the agent's input waits for the pointer to arrive. Mako took the lessons (spring
motion on scored arcs, a pointer that reads at video size, input that waits only while it is watched) with its own
artwork, and draws the same pointer into its recordings.

`scripts/test-recording-motion.ts` checks the motion rules, `scripts/test-live-pointer.ts` the live gate, `scripts/test-recording-render.ts` what is drawn, and
`scripts/test-control-recording-idle.ts` the cuts, including a blinking caret.
