# When a native `act` or `fill` stops watching

`act(action, args)` in a `computer` program dispatches one action, then reads the window until it shows what the
action did; `fill` writes a control's value and reads it back. Both live in `packages/control/src/computer/steps.ts`.

They used to re-read on a fixed grid: `act` every 250 ms for 2.5 s, `fill` every 150 ms for 1.5 s. An action with no
visible effect therefore cost 2.5 s (2.8 s with the reads), and a change was seen up to 250 ms after it happened,
however early it came.

## What ends the watch now

- **Re-reads follow the time since dispatch.** The gap before the next read is a third of the time since dispatch,
  between 25 and 200 ms. A change is seen at most a third of its own delay late, and never more than 200 ms late,
  plus the read that sees it.
- **The driver's answer wakes a read.** `act` dispatches without waiting for the driver. When the driver answers, the
  window is read at once instead of at the next grid point. On a Mac the driver answers only after the application's
  accessibility notifications have been quiet for 75 ms (up to a second; `settling` in the driver's result). That is
  the accessibility signal the step can use.
- **Quiet ends an action with no visible effect.** When the caller gives neither `wait` nor a postcondition, `act`
  stops one second after dispatch if the window hasn't changed, provided it has read the window at least once after
  the driver answered. It has no other end: a driver slower than 2.5 s to answer is waited for, and the step ends
  `quiet` at the first read after its answer, never on a wait the caller didn't give. `fill` without `wait` stops once the window has stayed the same for a second without showing
  the text (500 ms missed a field that showed it 560 ms after the write). Either way the receipt's `verification.ended` says `quiet`.
- **An explicit `wait` and a postcondition behave as before.** They are watched to their deadline (the postcondition's
  default is still 2.5 s). The last read now falls on the deadline instead of up to one grid step after it.
- Every receipt says what ended the watch: `ended: "seen" | "quiet" | "wait"`. `ms` is the time from dispatch to the
  last read.

## Why not a frame signal

The video helper knows when a window's pixels change (XDamage on X11, plane compares after ScreenCaptureKit, Windows
Graphics Capture), but it runs only while a live view or recording is open. A program step can reach only the
driver's actions. Starting a capture for each action would cost more than the reads it saves, and on a Mac it would
add a screen capture to every click. The driver's accessibility settling is already in its answer, so the step uses
that, and falls back to the schedule above on Linux and Windows, whose drivers report no settling.

## The risk

A transition that paints nothing, and changes no accessibility element, for longer than one second now ends as
`unchanged` with `ended: "quiet"`. That is the case the old 2.5 s covered: a WebKit page transition outlasted the old
400 ms settle. The quiet window covers that 400 ms more than twice. A caller that knows a step is slow passes `wait`,
and the step then watches that long.

## Measured

`scripts/bench-native-act.ts` times both steps through the real step code against a fake driver. Each case runs 20
times and must end the same way every time. Median milliseconds per step, with a 20 ms window read and a driver that
answers in 10 ms:

| case | before | after |
| --- | ---: | ---: |
| act, change at once | 73 | 73 |
| act, change 120 ms after dispatch | 345 | 181 |
| act, change at 300 ms | 344 | 373 |
| act, change at 600 ms | 617 | 711 |
| act, no visible change | 2,792 | 1,022 (`quiet`) |
| act, no change, `wait: 2500` | 2,791 | 2,574 |
| act, postcondition never met | 2,793 | 2,574 |
| act, change at 1500 ms | 1,704 (changed) | 1,022 (`unchanged`, `quiet`) |
| act, change at 1500 ms, `wait: 2500` | 1,705 | 1,600 |
| fill, shown at once | 33 | 33 |
| fill, shown at 120 ms | 204 | 128 |
| fill, shown at 300 ms | 376 | 392 |
| fill, never shown | 1,579 | 1,053 (`quiet`) |
| fill, never shown, `wait: 1500` | 1,576 | 1,533 |

A single fixed delay can land just after a grid read, as 300 and 600 ms did for the old grid. `--sweep` sets a change
at every 40 ms from 40 to 960 ms. Across those delays the old grid saw an `act` change 139 ms late on average (at most
265), and the new schedule sees it 80 ms late (at most 210). For `fill` the averages are 91 and 82 ms (at most 168 and
203: the old grid read every 150 ms, the new one at most every 200). A later run on the same Mac gave 139 and 77 ms for
`act`, and 84 and 87 ms for `fill`: `fill` sees a change about as late as before; what it gains is the quiet end.

With a 150 ms window read, an `act` with no visible change went from 2,623 to 1,065 ms and a `fill` never shown from
1,677 to 1,314. With a driver that takes a second to answer, an `act` with no visible change went from 2,790 to
1,023 ms and a `fill` never shown from 2,570 to 2,044. A change can't come back sooner than the driver's answer,
because the step returns the driver's result.

`scripts/test-computer-tools.ts` asserts these bounds: quiet, exact explicit waits, the postcondition's full wait, a
slow driver answer, and fill's quiet counted from the window's last change. `computerHelpers(api, state, clock)` takes
the clock the steps read and wait on (the system clock by default), and those tests pass a virtual one that jumps to
the next timer once nothing else is pending, so a bound fails only when the schedule changes, never because the machine
was busy. The benchmark keeps the system clock, because it measures real time.
