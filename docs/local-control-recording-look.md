# How a recording looks

A recording is proof a person watches, so its defaults have to make a readable video from an agent working at its
own pace: long pauses while the model thinks, input that lands in a millisecond, and text that appears all at once.
`tab.record()` and `win.record()` give every agent the same result without extra calls.

## The pointer

Input is dispatched at once and never slowed for the camera. The picture is composed afterwards, so the pointer is
drawn gliding into each target before the moment input got there, and lands exactly as the input lands
(`recording-motion.ts`).

- A glide takes 150–350 ms, growing with the square root of the distance as a share of the picture's diagonal. It
  follows a minimum-jerk ease (quick in the middle, settling at the end) along a shallow arc; a straight line at a
  constant speed reads as robotic.
- The first glide starts from the middle of the picture and fades the pointer in; before it there is no pointer.
- After a click the pointer stays on its target for 120 ms before leaving, shortening the next glide (to 50 ms at
  least) when the agent's next input follows closely. Quick moves such as a drag's never glide back in time.
- The pointer is Mako's own: a dark arrow with a light rim and a soft shadow, about 32 page pixels tall, rasterized
  at the size the picture needs (`recording-render.ts`). It squashes slightly for 120 ms as the button goes down.
- Each click draws a ripple: a soft disc under a ring that widens and fades over 520 ms, in Mako's accent orange.

The live browser encoder trails capture by `MOTION_LOOKAHEAD_MS` (500 ms) so it knows the next input before it draws
the glide into it. The retained history stays two seconds of capture, lookahead included. A native window's pointer
is drawn after stop from the driver's journal, so it always knows what comes next.

## The live pointer in an app's window

While an agent drives an app's window, the same pointer is drawn live, before each input, in two places: over the
window on the person's own screen, and over the window's picture in the desk's preview card. Both use the shared
artwork and motion (`@mako/control-runtime/pointer`), so the screen, the card and a recording agree.

**How the input waits.** Before a driver `click`, `double_click`, `right_click`, `scroll` or `drag`, the agent's control
session works out where it lands from the driver's latest read of the window (`native-pointer.ts`): pixel
coordinates scale from the driver's picture to the window's points, and an element token lands on the middle of its
element's frame. It then asks the host (`POST /computer-pointer`), whose `NativePointers` runs the browser's
`LivePointer` gate for the Thread's window: it announces the move, and answers once the pointer has arrived, 110–220
ms by distance. A drag glides to its start and presses; its end is drawn over the driver's own drag and isn't waited
for. A driver click is a press and a release in one call, so the host follows each press (and a drag's end) with its
release 40 ms later: two presses in a row are how the motion reads a drag, which it draws starting from the first
press, and without the release each click's pointer would set off from the last click while the driver was still
busy and be most of the way over before its sample arrived. A zoomed picture's pixels, a token from a snapshot never read and any point outside the window move no pointer.
Nothing waits when nobody watches, and the session never waits more than 600 ms or on a failure.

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
waits for the glide, 110–220 ms by distance, and 2–5 ms besides. The overlay, measured on a 14-core M3 Max over
three runs (`app.getAppMetrics()`, a share of the whole machine): while the pointer drifts its page takes 0.36% and
the GPU process 0.24% (about 5% and 3% of one core); gliding, an action every 0.7 s, the GPU process takes 0.35%;
hidden, after the turn, both take nothing. The window server's own load (78–99% of one core on that machine, from
its other displays and apps) moved by no more than its run-to-run noise between the phases.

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

`zoom` (default off, browser tabs) eases the picture in to 1.6× toward each click over 450 ms before it, follows the
pointer while clicks keep coming, and eases out 1.5 s after the last one. A native window's pointer is drawn over
the driver's video by the video helper, which has no zoom.

## Encoding

H.264 in fragmented MP4 through the video helper (VideoToolbox on a Mac, OpenH264 on Linux, Media Foundation on
Windows), up to 60 fps for tabs, a key frame a second. A finished browser recording also writes `poster.jpg`, its
last picture with the pointer, and names it in the receipt's `poster`.

## Prior art

Codex's desktop app (checked in its 26.1204 bundle) draws its agent's pointer live over its in-app browser rather than
into a video: an arrowhead sprite with a coloured glow, moved by critically damped springs along a cubic Bézier
chosen from about twenty candidate arcs, with short moves under 196 px taken as a quick straight "scoot". The agent's
input waits for the pointer to arrive. Mako takes the lesson (eased, curved, distance-scaled motion, and a pointer that
reads at video size) but keeps input instant and composes the motion afterwards, and draws its own pointer.

`scripts/test-recording-motion.ts` checks the motion rules, `scripts/test-recording-render.ts` what is drawn, and
`scripts/test-control-recording-idle.ts` the cuts, including a blinking caret.
