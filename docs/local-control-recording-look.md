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
  of the distance and prefers bowing upward wins; a hop under a tenth of the diagonal goes straight.
- Progress along the arc is a minimum-jerk curve on a clock that runs a little fast early: the pointer gathers speed
  from rest, peaks at about 2.1 times its average speed a little before halfway and settles softly. The first version
  used a spring released from rest, which peaked at 2.95 times its average 15% in: the pointer jumped off its start.
- A glide takes 280–650 ms, growing with the square root of the distance as a share of the picture's diagonal, live
  and in video alike. The first version took 150–350 ms (110–220 ms live), so a long move covered up to 136 pixels a
  frame at 60 fps and read as laggy jumps. Now the largest step is about 55 pixels a frame, measured by tracking
  the pointer in decoded video, and `scripts/test-recording-motion.ts` holds a long move under an eighteenth of the
  diagonal a frame. Live input waits for the glide, so this is also what watching costs an agent per move.
- In flight the arrowhead turns its tip to face its travel, like something flying: it turns in over the first fifth
  of the move and back to its rest heading (`POINTER_REST_HEADING`, up and to the left) over the last third, so it
  lands pointing as a pointer does. The turn is measured through the move's chord, so a move straight away from the
  rest heading never flips direction between frames; a short hop only tilts, at most 40°. It stretches along its
  travel (at most 1.12×) at speed, squashes for 140 ms as the button goes down, and each click ripples: a soft disc
  under a ring that widens and fades over 520 ms.
- It appears with a 160 ms fade, blur and grow, and leaves the same way over 240 ms; once it has left there is no
  pose, so the live view stops drawing. Before the first input there is no pointer; the first glide starts from the
  middle of the picture.
- After a click it stays on its target for 120 ms before leaving, shortening the next glide (to 50 ms at least) when
  the next input follows closely. A drag with the button held never glides back in time.
- While the agent is working and the pointer has rested 1.2 s, it drifts in a small figure-eight, so a thinking agent
  does not look frozen. The live view steps that drift at 30 fps and drops it for reduced motion.
- The artwork is Mako's own: a tail-less arrowhead with swept wings and a notched base, a dark body with a thin white
  rim, and an accent glow in two layers (a tight bright edge and a wide soft halo, so it reads on white and on dark
  pages). Its frame is square and centred on the tip, so a turn never carries the glow outside it. Its length follows
  the picture, at least 3.6% of its height and 26 page pixels. The glow is the theme accent (`--sea` live,
  `POINTER_ACCENT` in video).
- The pointer layer is drawn per output frame from the motion, never per captured page frame: a page that changes a
  few times a second still shows the pointer gliding at the display's rate live and at the encoder's rate in video.

### Recordings

The browser encoder trails capture by `MOTION_LOOKAHEAD_MS` (700 ms) to show the glide into a target without
slowing input. A script can tap opposite sides of a page just two frames apart. When the available time would
make a glide faster than a full-screen flight, the arrow fades at the endpoints. The most recent tap and up to
three earlier rings stay on their targets as they fade. A held drag keeps its path. The last frame includes
input between the final frame boundary and stop.

The journal keeps the original page coordinates. For the video, each browser sample is mapped once using its
viewport, page scale, top offset and letterboxing. A later viewport change cannot move an earlier click.
The artwork keeps its size in the output picture. Native windows use the driver's journal after stop.

### The live view

While someone watches an agent's browser in Mako (the preview card or its enlarged view), the host follows that
tab's pointer input (`ControlPreviews.point` → `BrowserService.previewPointer`). Each mouse move is announced as a
`control-pointer` host event carrying when the pointer will arrive, and the input itself waits for that arrival
(`BrowserConnection.gateInput`, `live-pointer.ts`), so the click lands where the person sees the pointer land. Order
is kept, and drag steps, presses and releases in place and moves under 2 px pass at once. Nobody watching means no
gate and no added time. The desk draws the pointer over the picture (`control-preview-pointer.tsx`) with the same
motion, mapped through the picture's `object-fit` box, and lets it leave when the agent stops. A page's first CSS blur compiles its
filter, which held one frame for about 200 ms in measurement and made the first glide jump, so the hidden pointer is
drawn blurred and all but transparent for its first two frames.

## The live pointer in an app's window

While an agent drives an app's window, the same pointer is drawn live, before each input, in two places: over the
window on the person's own screen, and over the window's picture in the desk's preview card. Both use the shared
artwork and motion (`@mako/control-runtime/pointer`), so the screen, the card and a recording agree.

**How the input waits.** Before a driver `click`, `double_click`, `right_click`, `scroll` or `drag`, the agent's control
session works out where it lands from the driver's latest read of the window (`native-pointer.ts`): pixel
coordinates scale from the driver's picture to the window's points, and an element token lands on the middle of its
element's frame. It then asks the host (`POST /computer-pointer`), whose `NativePointers` runs the browser's
`LivePointer` gate for the Thread's window: it announces the move, and answers once the pointer has arrived, 280–650
ms by distance. A drag glides to its start and presses; its end is drawn over the driver's own drag and isn't waited
for. A driver click is a press and a release in one call, so the host follows each press (and a drag's end) with its
release 40 ms later: two presses in a row are how the motion reads a drag, which it draws starting from the first
press, and without the release each click's pointer would set off from the last click while the driver was still
busy and be most of the way over before its sample arrived. A zoomed picture's pixels, a token from a snapshot never
read and any point outside the window move no pointer.
Nothing waits when nobody watches. The session waits at most 800 ms, the longest glide and 150 ms besides, and never
on a failure.

**Who watches.** The card watches while the desk reads the Thread's preview. The person watches their own screen,
through the desktop app they opened, unless the screen is locked or they have been idle two minutes. On the screen
the pointer is drawn only where the person can see the input land: the session reads the window server's list of
on-screen windows (`list_windows({on_screen_only: true})`, 6–18 ms, given at most 150 ms, after which this action's
pointer stays off the screen) and the point must be in the window, the window on
this Space, and no app window in front of it over the point. Otherwise the agent works in a window behind another and
a pointer over the window in front would say it acts there, so the screen shows none, and a pointer already shown
leaves. The host's answer says whether a desktop app is open on its machine to show a pointer at all; while none is,
the session skips the window list.

**The overlay.** `electron/agent-pointer-electron.ts` makes one window per display the pointer goes to: transparent,
frameless, click-through (`setIgnoreMouseEvents`), a non-activating panel that is never focusable and is only ever
shown inactive, above menus and full-screen apps on every Space. It is content-protected, so screenshots, the agent's
window captures, recordings (which draw their own pointer) and screen sharing never show it. Its page
(`src/agent-pointer/page.ts`, built beside the live video page) runs `pointerAt` in animation frames only while
something moves: a glide, a ripple, a fade, or 30 steps a second while the agent thinks. Still, it schedules nothing.
When a Thread's turn ends (its grant stops authorizing) or it has made no move for 45 s, its pointer fades out, and
the overlay hides once it has nothing left to draw.

**Telling it from the person's mouse.** The agent's input is background input posted to the window: the system
cursor never moves. The person's pointer is the system's; the agent's is Mako's arrow with the sea-coloured halo, and
it is drawn only over the window the agent acts in.

**What it costs.** Measured on an Apple silicon Mac against a scratch Electron window and the real driver, through the
host's control service (`scripts/test-native-pointer.ts` prints the latency on every run): nobody watching, a pointer
action pays the request's loopback round trip, 1–3 ms (median), and the on-screen window list, 6–18 ms; watched, it
waits for the glide, 280–650 ms by distance, and 2–5 ms besides. The overlay, measured on an M3 Max over three runs
from each process's CPU time (percent of one core): gliding, an action every 0.7 s, its page takes 5% and the GPU
process 4%; drifting while the agent thinks, 3–4% and 2%; hidden after the turn, nothing. The window server, which
also serves the machine's other apps, went from 47–54% before the pointer to 52–76% while it showed, and back when it
hid.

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

`zoom` is on by default for browser recordings. An isolated press eases in to 1.18× over 600 ms about the
clicked pixel, holds until 1.5 seconds after the press and eases out over 600 ms. A move to another target
brings the camera back out before it lands. Different targets within 450 ms keep the page still so the
viewer can follow rapid taps. The camera never pans after the flying arrow. Use `zoom: false` to keep the
whole page throughout. Native window recordings have no camera zoom.

## Encoding

H.264 in fragmented MP4 through the video helper (VideoToolbox on a Mac, OpenH264 on Linux, Media Foundation on
Windows), up to 60 fps for tabs, a key frame a second. A finished browser recording also writes `poster.jpg`, its
last picture with the pointer, and names it in the receipt's `poster`.

## Prior art

Codex's desktop app (checked in its 26.1204 bundle) draws its agent's pointer live over its in-app browser: an
arrowhead sprite with a coloured glow that turns to its path's tangent, moved by springs along a cubic Bézier chosen
from about twenty candidate arcs over about 0.3–0.75 s, with short moves taken straight, and the agent's input waits
for the pointer to arrive. Mako took the lessons (eased motion on scored arcs long enough to read, an arrowhead that
flies along its path, a pointer that reads at video size, input that waits only while it is watched) with its own
artwork, and draws the same pointer into its recordings.

`scripts/test-recording-motion.ts` checks the motion rules, `scripts/test-live-pointer.ts` the live gate, `scripts/test-recording-render.ts` what is drawn, and
`scripts/test-control-recording-idle.ts` the cuts, including a blinking caret.
