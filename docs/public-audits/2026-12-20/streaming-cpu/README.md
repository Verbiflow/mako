# What a streaming answer costs the desk

A comparison with another desktop agent app put Mako's CPU at 40% of one core while a single answer streamed at
50 words a second, against 10% for the other app, and 58% against 17% with four agents streaming. Mako repainted the
answer 62 times a second against 37, and a word reached the screen 32 ms after the model sent it at the median,
against 18 ms. This audit finds where that went and what is left.

## Method

A production build of the desk runs from a scratch data root and a scratch home, with Claude Code pointed at a local
stub model. The stub streams numbered words 20 ms apart (50 a second), with a paragraph every ten words. Nothing
reaches a real model. Each measurement is the comparison's own:

- **CPU**: the whole process tree (the Electron main, renderer and GPU processes, the host, the CLI), sampled by `top`
  once a second for 8 s, mid-answer.
- **Repaints**: ScreenCaptureKit counts how often the answer's region of the window changes in the same 8 s.
- **Token to pixel**: 20 words 300 ms apart; for each, the time from the stub writing it to the first change of the
  answer's region. The capture's clock and the stub's are both the Mac's monotonic clock.
- **Agents**: 1 and 4 Threads answering at once, the window on one of them.

Before is the renderer of `main` at the start of this work, after is this branch's; both run against the same host
build, swapped run by run (before, after, before, …), 3 runs each, on a Mac whose load average stood between 18 and 28
throughout. Medians, with the range of the 3 runs:

| | Before | After |
| --- | --- | --- |
| CPU, one answer at 50 words/s | 40% (38–41) | 25% (24–27) |
| of which the renderer | 24% | 14% |
| of which the GPU process | 10.4% | 5.9% |
| CPU, 1 agent | 36% (35–36) | 25% (21–25) |
| CPU, 4 agents | 54% (52–55) | 39% (31–45) |
| Repaints of the answer | 62/s | 21/s |
| Gap between repaints, p95 | 20 ms | 56 ms |
| Token to pixel, p50 | 30 ms (27–31) | 21 ms (18–21) |
| Token to pixel, p95 | 61 ms | 33 ms |

Every word was drawn in every run. In the runs where the capture itself kept its full frame rate, token to pixel came
to 17–18 ms; on this loaded Mac, the capture dropped frames in others.

## What it was

A Chromium trace of 5 s mid-answer, before: the renderer's main thread was busy 18% of the time, and it began 121 main
frames a second, one per display refresh at 120 Hz. Script was 4.5%. The rest was frames: style, layout, paint and a
commit each, and a frame for the GPU process to composite and present.

1. **The word fade.** Each new word faded in over a few hundred milliseconds, drawn through the CSS Custom Highlight
   API from a `requestAnimationFrame` loop. So while an answer streamed, every display refresh was a frame, whatever
   arrived. Words are now drawn as they land, in full colour, the way a terminal prints them. That halved the
   renderer's main thread (18% to 9%) and took the GPU process's main thread from 6% to 2% in the trace.
2. **The paint pace.** With the fade gone, a paragraph repainted every 32 ms. Each paint is a React commit, a style
   pass, a layout, a paint and a presented frame, and frames, not words, were most of the cost: painting every 32 ms
   cost about a fifth more of the app's CPU than every 48 ms. A paragraph now paints at most every 48 ms (three of
   the host's 16 ms ahead frames), and the first word after a pause still paints at once, so token to pixel is not
   held back by it.
3. **A reloaded page heard nothing ahead.** The host says a conversation's waiting text to this machine's windows
   every 16 ms, so a window needn't wait for the batches, which a long answer sends only every 400 ms or at a
   paragraph's end. A window that hides tells its host, which stops; but a reload keeps the window's stream, and the
   new page assumed it showed and said nothing. A page reloaded after its window had once hidden heard nothing ahead
   for as long as it lived, and painted a long answer once a paragraph. A page that starts now says where it stands.

## What is left

After these changes, one answer costs about 25% of a core: the renderer 14%, the GPU process 6%, the host 2.5%, the
Electron main 2% and the CLI 1%. What stands between that and 15%:

- **Frames that aren't the answer's.** In a 5 s trace after, the renderer began 39 main frames a second for 21
  paints. About 10 a second are the transcript's `onScrollEnd`, which schedules a frame after each scroll the
  follow makes; others are its row check (a `MutationObserver` that schedules a frame) and its reading report.
  These live in `conversation-timeline.tsx`.
- **The working mark.** The rail's mark for a working Thread (`live-mark-glint`, `live-mark-bob`) redraws the rail 30
  times a second while an agent works, on top of the answer's paints. Pausing it saved about 3.5% of the app's CPU in
  an A/B on the same stream. It is a choice of motion, not a defect.
- **Per-task overhead.** In a JS profile of 5 s after, the renderer's main thread was busy 11% of the time, of which
  script was 2.5% and style and layout about 1%; the rest is the cost of each task and frame itself: 50 IPC messages
  a second (text ahead every 16 ms, batches every 50 ms), a store notification each, and a commit per paint.
  Sending text ahead every 48 ms instead of 16 saved 1–2% and made each word wait about 7 ms longer, so it stays at
  16.

Token to pixel: of the 17–21 ms, about 5 ms is the path from the model's stream through the CLI, the host and the
Electron main to the renderer; about 2 ms is the renderer's own work (the message, the store, a React render); the
rest is waiting for the next display refresh (up to 8.3 ms at 120 Hz) and the GPU process presenting the frame.

This page first said a word streamed steadily was about 120 ms old on screen, 95 ms of it before the window heard
it. That was the clocks, not the desk: the stub and the page each stamped words with `performance.timeOrigin +
performance.now()`, and each process's origin drifts from the wall clock on its own. Stamped with `Date.now()` in
both, the window hears a word 3 ms after the stub writes it, and the newest word on screen is 17 ms old at the
median (the second round, below).

## Second round: the transcript's own frames

The same method, on main after the first round and on two more changes to `conversation-timeline.tsx`, swapped run by
run, 3 runs each. The Mac was less loaded than in the first round (load average 9 to 17), so these numbers compare
with each other, not with the first table. Each run also stamped every word in the stub and on the page with
`Date.now()` to read how old the newest word on screen is while an answer streams.

| | Main | After |
| --- | --- | --- |
| CPU, one answer at 50 words/s | 22.1% (20.7–22.4) | 21.0% (20.6–22.2) |
| of which the renderer | 12.5% | 11.7% |
| CPU, 1 agent | 19.5% (19.4–23.0) | 21.2% (21.0–24.1) |
| CPU, 4 agents | 30.8% (28.5–38.0) | 30.1% (29.7–34.7) |
| Token to pixel, p50 | 15.5 ms (15.0–17.3) | 16.2 ms (13.1–16.7) |
| Newest word on screen, age p50 / p95 | 14 / 35 ms | 15 / 33 ms |
| A word's wait until it's on screen, p50 | 29 ms | 29 ms |
| The window hearing a word, p50 | 1 ms | 1 ms |

The 1- and 4-agent runs show the window on a short Thread, where the transcript does little, and their ranges overlap.

1. **The scroll end asked for the reading report each paint.** Following the end, the transcript scrolls each paint,
   and each scroll ends. The scroll was paced to a report a second, but its `scrollend` asked for one at once: a
   frame that read every mounted turn's box, about 10 a second. It is paced like the scroll now: 47 frame requests
   from it in 5 s of streaming before, none after.
2. **The followed end, half a pixel past itself.** On a 2× display the scroll offset stops on half a pixel, and
   `scrollHeight` is rounded. With room at the end of a fractional height, the end being followed read as past its
   end, so Safari's shrink fix stopped the scroll, set it back and started it again in a frame of its own, about 13
   times a second. Within a pixel of the end is the end now.

`test-follow-ui.mjs` holds both: 30 paints of a growing answer under a followed end ask for at most 3 reports and never
stop the scroll (37 reports and 28 stops before).

The word lag: there is none to cut. The window hears a word about 1 ms after the stub writes it (the resolution of
`Date.now()`). A word then waits for the next paint, at most 48 ms: 29 ms at the median.

### What is left

- **The working mark and the rail's spinner**, about 6 points. While an agent works, their transform animations keep
  the renderer's compositor drawing at every refresh (601 draws in 5 s at 120 Hz). With every animation on the page
  paused for the run, one answer streaming cost 16.7–17.6% (renderer about 10%, GPU process 3.5%) against 21% with
  them running.
- **Main frames that draw nothing.** With every animation paused the GPU process presents about 22 frames a second,
  one per paint, but the renderer still begins about 38 main frames: the follow scroll's `scroll` and `scrollend`
  events, the hover events Chromium sends when content moves under a resting pointer, and the row check.
- **Each text said ahead.** About 60 a second reach the renderer, and each is a projection, a store notification and
  every subscriber's selector, about 1% of a core. Painting is held to 48 ms either way.
