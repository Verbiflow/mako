# Mako is driving this window

While an agent sends input to an app's window on the person's own Mac, the person sees which window it is and can
take it back at any moment. This page holds the glow and the bar the desktop draws, the pause when the person takes
over, Stop, and why each piece is where it is. [Browser and computer control](browser-and-computer-control.md) holds
the rest of computer use.

## What the person sees

- **A glow around the window.** A soft bloom of the brand's sea just outside the window's edge, never over what the
  window shows. It is still at rest: an input landing lifts it once, 600 ms in 18 steps at 30 a second, so the person
  sees the agent act without anything moving between inputs. Paused, it goes quiet: a faint neutral edge.
- **A bar under it.** Centred just below the window's bottom edge, or inside it when the window reaches the bottom of
  its display, and always on the display. "Mako is using this window" with Stop; paused, "Mako paused" with Resume and
  Stop. It is a small square-cornered surface in the desk's own tokens (`--popover`, `--elevation-raised`, Geist at
  `--text-label`), arriving from 4 pt below on `--duration-menu` and leaving on `--duration-menu-out`. Never a
  centred dialog, and never in the way of what the agent works on.
- **Both belong to the window.** The glow and the bar are two windows of their own, each ordered directly above the
  driven window (`moveAbove`), not above everything: whatever covers the driven window covers them too, so they never
  draw over the person's work, and a window behind others shows nothing until it's in view. They are put back above it
  twice a second, since the person may raise it. They follow the window as it moves (the helper looks ten times a
  second) and hide while it's off screen, minimised or on another Space.
- **They never get in the way.** Both are non-activating panels that never take focus, so pressing Stop leaves the
  person in the app they were in. The glow is click-through. Both are content-protected, so the agent's own window
  captures, recordings and screen sharing never show them.
- **They follow the system's appearance**, light or dark, since they sit over other apps' windows.

The live pointer ([how a recording looks](local-control-recording-look.md#the-live-pointer-in-an-apps-window)) still
glides to each click over all of this; the glow and the bar are about which window, the pointer about where.

## The pause

The person takes over a window when they:

- press a mouse or trackpad button, or scroll, in it (the front window under the point, past the overlay's own
  click-through glows; a press on the bar is the bar's);
- press a key while its app is in front;
- press Escape, anywhere: Escape always pauses every drive on the Mac.

Moving the pointer alone is not taking over: a person crossing a window on the way elsewhere leaves the agent alone.

Only the hardware's input counts. The desktop's helper (`mako-sleep-watch --input`, `native/sleep-watch-macos`) reads
a listen-only event tap at the HID level and keeps an event only when its source process is 0, which is what the
keyboard, mouse and trackpad themselves post. An event another process posts carries that process's id, and macOS
won't let a process post one as 0. So the agent's own input never pauses it, whichever route it takes: posted to the
window's process (the driver's background input) never reaches that tap at all, and posted to the whole session or
the HID level (foreground delivery, another automation app) carries its poster's id. Mouse events need no
permission. Keys come from the same tap where macOS lets the helper listen to the keyboard (Accessibility or Input
Monitoring); without that, from the keyboard's idle time on the hardware's own clock, which posted keys don't move,
and Escape's key state, read 30 times a second.

The pause is at once and holds every Thread driving that window. Before each input to an app, the agent's control
session asks the host (`POST /computer-drive`, `native-drive.ts`; `NativeDrives` in the host). A paused Thread's input
is refused there, before the driver hears it, as `person-paused` with outcome `not-dispatched`:

> Paused by the person: they clicked in the window you were driving, so Mako paused your computer use and sent
> nothing. This is not an error, and nothing is broken or needs retrying. Stop using the computer for this turn and
> tell them what you were doing and what is left; you can go on when they reply.

It is never read as a crash or a false stop: the turn goes on, the driver session and its snapshots stay, the desk's
preview card marks no failed action, and nothing is replayed. Reads still go: the person taking over doesn't stop an
agent from looking. It resumes when the person presses Resume while the turn still runs, or with the Thread's next
turn, which their next message starts (the host drops a drive when its turn's grant ends, as the pointer's leaves, so
the bar and its Resume leave with the turn). The refusal never sends the person to the bar: the agent's next input
usually comes before they could press it, the agent then ends its turn, and the bar leaves with it, so the agent's
words say only that it goes on when they reply.

When a pointer action waits for its live preview, the session asks again just before sending input. For coordinates
with a screenshot view, it first checks the same window's place again. A move, resize, missing window or new sheet
during the glide invalidates the coordinates. An element from a superseded snapshot also expires during the glide.
The last drive request uses the `X-Mako-Drive: check` header so the host answers without showing another action.
The preview's press and release are scheduled before the hold.
They show the intended point and do not prove the driver received a click.

These checks cover changes observed before submission. They cannot recall input already sent to the driver.
Cancellation after submission still needs a fresh observation and never replays the action.

## Stop

Stop ends the Thread's computer use for the rest of its turn: the glow and the bar leave, and every later input is
refused as `person-stopped`, which tells the agent to say what it was doing and use the computer again only once the
person asks. It doesn't cancel the turn, so the agent can still say where it got to; the preview card's Stop and the
composer's stop the whole turn.

## In the transcript

A call the person held back says so calmly, the same in every harness: its row ends "paused by you" or "stopped by
you" in the faint tone, never "failed" in red, and the turn's line puts it first among what the turn did ("Stopped by
you · used another tool"). It never counts as a failure, so it doesn't make the turn's line ask for attention. The
transcript knows it by the answer's first words, `Error person-paused (` or `Error person-stopped (`, which the control
runtime writes for every harness (`personHold` in `src/lib/tools.ts`; `scripts/test-turn-rows.ts` builds the answer with
the runtime's own `driveRefusal` and `programErrorText`, so the two can't drift apart).

A known limit: a computer program that a pause or Stop ends partway fails as a whole, so whatever that program had
already emitted (a screenshot taken between two inputs, say) doesn't reach the agent. What it typed or clicked before
the refusal did happen; the agent reads the window again before going on, as it does after any failed program.

## Across harnesses

Nothing here knows which harness runs the agent. The gate sits in the control session every provider's agent shares
(`invokeTool`), the host's drives are keyed by the Thread, and the words are the control fault every program reads.

## Where things are

| Piece | File |
| --- | --- |
| The gate an input asks, and the refusal | `packages/control-runtime/src/native-drive.ts`, `nativeDriveTarget` in `control-session.ts` |
| The wire between session and host | `packages/control-runtime/src/contracts/native-drive.ts` |
| Each Thread's drive: shown, paused, stopped | `packages/host/src/control/native-drives.ts`, `/computer-drive` in `service.ts` |
| Host and desktop | `agent-drive` ask and `drive` frame in `packages/host/src/contracts/desktop-channel.ts` |
| Whose window the person's input took, where the glow and bar go | `packages/host/src/contracts/agent-drive.ts` |
| The overlay windows and the helper | `electron/agent-drive-electron.ts`, `electron/agent-drive-preload.ts` |
| The page and its look | `src/agent-drive/page.ts`, `src/agent-drive/agent-drive.css` (tokens copied from `src/index.css` by `scripts/build-preload.mjs`) |
| The person's input and window frames | `native/sleep-watch-macos/main.swift`, `--input` |

`scripts/test-native-drive.ts` (in `npm run test:control-preview`) covers which calls ask, the refusal's words, the
host's pause, Resume, Stop, idle and turn end, a real control session whose refused click never reaches its driver
while reads go on, and the overlay's arithmetic.

A checkout's desktop takes `MAKO_DRIVE_PROOF_PERSON=<pid>` to count that process's posted input as the person's,
since no program can post hardware input, and `MAKO_DRIVE_PROOF_THEME=light|dark`; both leave the overlay capturable,
for filming a proof. A packaged app ignores them.

`scripts/test-native-glide.ts` runs a watched pointer through the loopback service and checks the exact order of
the preview samples, hold, placement reads and driver calls. It covers Stop, pause, a replacement window, movement,
resize, a new sheet, superseded element tokens, cancellation on either side of dispatch and a successful click.
