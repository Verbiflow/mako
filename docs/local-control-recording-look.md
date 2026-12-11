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
