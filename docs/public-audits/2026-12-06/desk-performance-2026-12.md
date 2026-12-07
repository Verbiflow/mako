# Desk performance, December 2026

What the desk renderer (the React app in `src/`, also served to the laptop
browser and the phone) costs once it loads, measured, and what changed. The
host process and Electron's main process were audited separately.

## How it was measured

`npm run audit:desk` (`scripts/audit-desk-performance.mjs`) loads the whole
desk on the mock bridge (`scripts/desk-performance.html`), built for
production, in a hidden Electron 43 window with a scratch profile, and drives
it through the DevTools protocol. A stub React DevTools hook counts commits
and walks the fibers that rendered; timers, frames and observers are wrapped
to count what woke the page. Render counts come from their own passes, never
from a timed one. Times are medians of three page loads on an M3 Max, twice,
on a quiet machine; counts are the same on every run. `--dev` names the
components and the modules that set each timer.

The fixture is the mock desk (`?mock`): 18 or 19 rail Threads, and for the
long cases its Apex (`&app=apex`) with 300 turns before a live turn and Fins
working.

## Findings

| What | Before | After | PR |
| --- | --- | --- | --- |
| Working Apex covered by another app's window, GPU process | 13% of a core | 0 (after 2 min unattended) | #1944 |
| Same, its renderer | 6–16% of a core | 0 | #1944 |
| Working Apex under a window of its own size (macOS) | 6.3% GPU until 2 min unattended | 0.2% at once | #2019 |
| Working Apex shown, main-thread task time | 70–75 ms/s | 32–38 ms/s | #1944 |
| Working Apex shown and looked at, GPU process | 14.5–15.5% of a core | 6.5–7% | #2000 |
| Working Apex shown, restyles in 10 s | 1,230 | 356–375 | #1944 |
| Minimized window, wakes in 10 s | 22 | 2 (the mock's own) | #1944 |
| Components drawn per Thread switch | 3,730 | 2,560 | #1943 |
| Longest task before the first turn | 107–109 ms | 88–89 ms | #1999 |
| Components drawn at start, to a second after the first turn | 5,336 | 4,184 | rail menus on first use |
| Components drawn per Thread switch, again | 2,552 | 2,444 | rail menus on first use |
| Components drawn per key, 4,000-character draft | 134 | 53 | #1943 |
| Components drawn per key, mention list open | 312 | 150 | #1943 |
| React commits per key, long draft / mention list open | 3 / 3 | 1 / 1 | #1991 |
| Components drawn per key, mention list open | 150 | 83 | #1991 |
| Drafts written to storage per key | every draft, stringified | none; the one changed, 250 ms after the last key | #1991 |
| Code highlighter worker file | 10.2 MB | 229 KB | #1942 |
| Its heap after TypeScript, Python, Rust blocks | 11.9 MB | 2.4 MB | #1942 |
| First code block highlighted | 137 ms | 96 ms | #1942 |
| Built desk assets | 37 MB | 31 MB | #1942 |

What was already fine, and stays held by the check:

| What | Measured |
| --- | --- |
| Start: first contentful paint / interactive | 264 ms / 541–549 ms |
| Start: long tasks in the first 5 s | 2, 166–176 ms in all; one of 110–120 ms before the first turn |
| Start: script loaded / run in the first 5 s | 3.3 MB in 122 files / 200–205 ms |
| Thread switch, click to its turns painted | 28 ms warm, 35 ms cold (p50), 113 ms worst |
| Key in a 4,000-character draft, to the next frame | 3.5 ms (p50), 5.5 ms worst |
| Palette open (⌘K to painted) | 100 ms first, 77 ms again |
| Streamed answer, per batch | 0.3 commits, 2.5 components, 0.4 ms to apply, 2.9 ms of task |
| Streamed answer, frames | 8.3 ms p50, 9.1 ms p95, none over 33 ms, no long task |
| Scrolling 300 turns | 8.3 ms p50, 17 ms worst frame, no long task |
| Terminal dock, first open | 350 ms (xterm loads then) |
| Idle, default desk shown / hidden | 1.1 ms/s / 0 |
| Five rounds of 19 switches and a streamed answer | DOM nodes, listeners flat; no object URL left |

### A covered window drew every frame, in the GPU process too

The Electron-side audit found Chromium's GPU process averaging 13.5% of a
core over three days on the person's Mac, mostly idle. `npm run audit:desk
-- --phases gpu` shows the same cost and where it comes from. It shows the
desk on screen as the app does (without focus, throttled when hidden) and
reads each process's CPU seconds and wake-ups from Electron:

| Window | GPU process | Renderer | GPU wakes/s | Running animations |
| --- | --- | --- | --- | --- |
| Quiet desk, shown | 0.3% | 0.2% | 9–13 | 0 |
| Working Apex, shown | 12–16% | 7–13% | 245 | 7–17 |
| Same, every animation paused | 0.2–0.3% | 0.3–0.5% | 25 | 0 |
| Covered wholly by another app's window | 6–13% | 6–16% | 245 | 7–17 |
| Hidden, app hidden (⌘H) or minimized | 0 | 0–0.2% | 1 | 0 |

Every animation was already on screen and on the visibility gate; none ran
off screen or in a hidden window. The gap is a covered window: Chromium in
Electron 43 keeps its page `visible` (`MacWebContentsOcclusionChecker` is in
the binary but doesn't act on these windows, and Electron has no occlusion
event), so a desk behind an editor with a Fin working composited at the
display's 120 Hz all day. Animating `transform` and `opacity` keeps the main
thread out of it, not the compositor and the GPU process.

The gate now also rests motion in an unattended window: two minutes with
neither focus nor a pointer, key or wheel in it, and every mark, spinner and
shimmer stands on a still frame; focus or the pointer over the window moves
them again. With it:

| Window | GPU process | Renderer | GPU wakes/s |
| --- | --- | --- | --- |
| Working Apex, unattended 2 min | 0–1.5% | 0–1.2% | 1–31 |
| Covered by another app's window | 0 | 0–0.1% | 1 |
| Pointed at again | 10–15% | 6–9% | 250 |

The phase's window appears on the Mac's screen; the person's own pointer
passing over it counts as attention, and in one run of four it kept the
marks moving through the unattended reading, as it should.

The covered readings above were the phase's own mistake: its cover window
never showed (its main module awaited `app.whenReady()` at the top, which
never settles in Electron's ESM entry), so those rows read a window in
view. With the cover shown, Chromium does hide a page under a larger
window, after a second or two, but not one under a window of exactly its
own bounds (two maximized windows, the usual case), and `isVisible()`
stays true either way. `backgroundThrottling` and `paintWhenInitiallyHidden`
don't see occlusion at all.

So the desktop app reads it itself. `mako-sleep-watch --covered` (the
helper the app already ships) takes window numbers on stdin and, once a
second while any is watched, asks CGWindowList (no permission needed)
whether app windows above it, opaque and below the Dock, cover it whole.
The main process (`window-cover-electron.ts`) watches each desk window
only while it is shown, not minimized and not focused, and sends the page
`window-covered`; the gate rests every loop while covered and stops
counting the unattended two minutes, which stay as the stand-in wherever
the helper isn't (other platforms, the browser, the phone). Under a
window of its own size, with the cover now shown:

| Working Apex | GPU process | Renderer | GPU wakes/s |
| --- | --- | --- | --- |
| Shown, no focus | 6.3% | 6.0% | 249 |
| Covered, at once (Chromium: `visible`) | 0.2% | 1.7% | 24 |
| Uncovered again | 5.8% | 6.4% | 241 |

Reduced motion already stood every mark still. What a working, attended
desk costs (12–15% GPU while the person looks at it) is the price of the
marks moving at all; see what's left.

### Attended motion moved at 120 Hz

`npm run audit:desk -- --phases motion` shows the working Apex (20 turns, a
Shiver of Fins, the rail's spinners) on screen without focus for thirty
seconds, then with every animation paused. Every loop moved a few pixels
at the display's 120 Hz, so the compositor drew the window 120 times a
second. Each loop the gate starts now moves in steps, 30 a second, its curve
kept (`steps(n)` on the effect, the keyframes' easing within it), and every
loop starts on one grid of steps, so all the marks on screen change in the
same frame and nothing is drawn between. The shimmer's sweep, on its own
clock, steps on every other step of that grid instead of its own 73 ms.

| Working Apex, shown | GPU process | Renderer | Main-thread task time | Restyles in 10 s |
| --- | --- | --- | --- | --- |
| Before | 14.5–15.5% | 8.9–9.3% | 39–44 ms/s | 338–361 |
| Stepped at 30 | 7.0–7.2% | 5.7–6.7% | 28–31 ms/s | 193–205 |
| And the sweep on the grid | 6.5–7.0% | 5.8–6.4% | 30–33 ms/s | 179–183 |
| Every animation paused | 3.0–3.2% | 2.7–4.0% | | |
| Nothing moving at all | 0.7% | 0.9% | | |

What is left is the compositor itself: any loop running keeps it waking
every frame to find nothing changed. One spinner alone, stepped, costs 1.9%
over a still window, and every loop at 15 a second instead of 30 cost
within 0.3% of the same, so the marks keep 30. The four shimmer labels cost
2.4%, every step of their crest a repaint. Driving the loops from a script
clock at 30 or 20 a second, seeking paused animations, cut the GPU process
to 5.4–6.3% but doubled the renderer (12%, 3,600 restyles in 10 s), and
was dropped. The 4% the leftovers aimed for would take fewer moving marks,
which the person would see.

### The shimmer restyled every frame

With Fins working, the window spent 70–75 ms of every second on its main
thread doing nothing anyone asked for. Pausing every animation brought it to
7 ms/s; turning off the shimmer alone, to 22 ms/s. The shimmer's crest was a
CSS animation of `background-position`, which can't run on the compositor,
and Chromium restyled and repainted it every frame although it was drawn in
`steps(30)`. Three labels sweeping cost 55 ms/s.

How far across the crest is, 0 to 1, is now `--shimmer-at`, which CSS turns
into its place. One clock (`motion-steps.ts`, loaded with the first label
that sweeps) sets it on every sweeping label, waking only at a step that
moves it (21 a cycle, none while the crest rests), on the same visibility
gate as before. It looks the same; `test-animations-ui.mjs` reads the crest's
places per frame.

The gate is in the first paint, so the desk's paint budget rose 200 bytes
(`check-desk-start-set.mjs`, 2,797,000 → 2,797,200). The gate was trimmed and
the clock moved out of the first paint to hold it to that.

The rest of the shown cost is the live marks, the spinner and the shiver bar:
transform and opacity animations, cheaper each, many of them.

### A hidden window still woke every second

The transcript's row check (`conversation-timeline.tsx`) ran a one-second
interval and a frame whether or not the window showed, and the composer asked
the host each minute which account had room. Both now run through
`everyWhileShown`, which the desk's other clocks already used.

### Every rail row drew again on every switch

Each row read which Thread the viewer showed, a path that changes on every
switch, so all 18 rows rendered again, each with its context menu, dropdown
and tips: Radix's `Presence`, `Popper` and `Menu` were most of the 3,730
components. A row now reads only whether it is the one shown. What remains
per switch is mostly the transcript that opens and the Changes rows.

### Every rail row mounted its menus, closed

Each Thread row mounted its right-click menu, its `…` menu and its Restore
dialog, closed, and each project and Apex folder header its two menus: Radix's
`Menu`, `Popper`, `Presence`, `Portal` and their slots, about 60 components a
row, drawn at start and again whenever the row drew. `ContextMenuOnDemand` and
`MenuOnDemand` (`src/components/ui/menu.tsx`) leave the row as it is until its
menu is first asked for: a right-click, the keyboard's menu key or a held
finger mounts the right-click menu with a trigger of its own, out of sight,
and hands it the same event at the same point; a press, Enter, Space or ↓ on
`…` mounts that menu open. Each stays mounted after. The Restore dialog mounts
when Restore is first chosen, and is code of its own (`src/desk/pieces.ts`),
which pays for the two components' bytes in the first paint. The start renders 22%
fewer components (5,336 to 4,184 in a production build) and a switch about
110 fewer. `test-rail-calm-ui.mjs` opens both menus on rows never asked, by
right-click and by keyboard.

### The composer's surroundings drew with every key

A key re-rendered the composer, and with it the model picker, plan toggle,
queue, side panel, goal bar, Fin asks, the place line and every notice
producer. They read their own stores and take stable props, so they are
memoized now.

### The code highlighter loaded all of Shiki

Vite builds workers as classic scripts by default, which inlines every
dynamic import: the highlight worker was a single 10 MB file of every grammar
and theme, fetched, parsed and kept by the first code block's worker. Workers
are built as modules now (`worker.format: "es"` in `vite.config.ts`; the desk
already starts them with `type: "module"`), so each grammar is a chunk loaded
when a block needs it.

### The first render was one task

`root.render` drew the whole desk in one go: evaluating the App chunk, the
first render of every pane and rail row, and then the first layout of all of
it, forced by `use-row-flip.ts` reading every row's position in a layout
effect so it would know where rows started from. That was one 107–109 ms task
before the first turn. The first render is a transition now, so React draws
it in slices and yields between them, and the rail's row positions are read
when the renderer is idle: nothing moves on a first fill, and a reorder before
then simply doesn't glide. The longest task before the first turn is 88–89 ms
(median of five loads, twice), the long tasks' total in the first five
seconds 139–148 ms from 160–163, and the first paint 236–240 ms from 240–248.

What is left in that task is the first Thread itself: the boot payload lands,
the transcript renders its turns' Markdown and lays them out
(`layOutEnd`, so the newest turn paints at the end), and the composer and side
tabs measure themselves. All of it is needed for the first turn's frame.

### No leak in a long session

The first memory reading showed 169 detached nodes and 23 listeners more
every round. That was the audit: `DOM.getDetachedDomNodes` hands DevTools the
nodes, DevTools keeps them, and asking each round kept each round's
just-closed transcript. Read once, at the end, there is one detached
transcript and one rail row (what React holds from its last commit), DOM
nodes and listeners are flat, and no object URL is left live. The heap grows
0.25 MB a round of 19 switches; a snapshot diff puts 1.7 MB of 2 MB of it in
compiled code, which V8 compiles lazily as new paths run. With an answer
streamed each round it grows 0.57 MB, the answer's own text and items.

In a development build the heap grows 25 MB in seven rounds: React's
development build records a `PerformanceMeasure` per component render and
nothing clears them. Production React doesn't.

## The check

`npm run test:desk-performance` runs the audit with `--check`: the stream,
typing, switch and working-Apex idle phases once each, on a development
build (counts are the same as production's, with no build first), and fails
when a count is over its budget in `BUDGETS`. It holds counts, never times,
so a slower runner can't fail it. It is a Mac suite in `ci-suites.mjs`.

| Budget | Now | Before the fixes |
| --- | --- | --- |
| Commits per streamed batch ≤ 1 | 0.3 | 0.3 |
| Components per streamed batch ≤ 8 | 2.5 | 2.5 |
| Commits per key, long draft and mention list ≤ 1 | 1 | 3 |
| Components per key ≤ 60 | 52 | 134 |
| Components per key, mention list open ≤ 100 | 83 | 312 |
| Components per switch ≤ 2,600 | 2,444 | 3,730 |
| Components at start ≤ 4,500 | 4,044 | 5,196 |
| Hidden window's wakes in 10 s ≤ 3 | 2 | 23 |
| Settled desk shown, wakes in 10 s ≤ 12; hidden ≤ 1 | 10; 0 | 14; 0 |
| Working Apex's restyles in 10 s ≤ 800 | 356–394 | 1,230 |

## What's left

- **Start.** The longest task before the first turn is 88 ms: the first
  Thread's own render and layout, its Markdown most of the render. Rendering
  the turns off screen above the pane after the first paint, rather than in
  it, is the next step.
- **Typing.** Done: one commit per key (a deferred copy of the draft drew the
  Apex route note again, and a key's release set the mention to an equal
  value), and `drafts.ts` keeps each draft under a key of its own, written
  250 ms after the last key, within two seconds of steady typing, and at once
  when the window hides or before Quit. The writer loads after the first
  paint, outside the start set.
- **Attended motion.** Stepped at 30 a second on one grid (above): a
  working Apex the person is looking at costs 6.5–7% of a core in the GPU
  process, from 15%. Under 4% would take fewer moving marks at once (one
  per Thread rather than per Fin); that is a design call.
- **Smaller wakes.** Two MutationObservers in `conversation-timeline.tsx`
  fire per streamed token. The rest are done: a loading bar's glint
  (`Skeleton`, `.skeleton::after`) is on the visibility gate; the stage's
  layout check (`stage-layout-watch.ts`, loaded after the first paint) reads
  when a box it measures resizes or a pane comes or goes, not every 2 s, so a
  settled desk shown wakes 10 times in 10 s instead of 14 (1.6 → 0.9 ms/s of
  task; `idle` holds it under 12); and the phone's probe sends only while a
  reading waits and the page shows, and its Safari late-timer runs only while
  shown (`test-web-probe-timers.ts`).
- **A behaviour bug seen on the way, fixed.** `project-drag.ts` left a
  capture-phase click blocker when a drag ended without a click (let go
  outside the window, or over a header that moved away), and it swallowed the
  person's next click anywhere. The blocker now lasts only the pointerup's
  task, which is where a drop's own click comes; `test:rail-ui` drops a
  project with no click after it and clicks a header next.
