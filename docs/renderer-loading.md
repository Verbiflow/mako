# How a renderer loads

This page holds the desk scheme, code cache and first paint. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## How a renderer loads

The packaged desk loads `mako-app://desk/index.html`
(`desk-scheme.ts`, `desk-protocol.ts`). Electron registers the scheme as
`standard` with `codeCache`. The previous `file:` loader lacked that
registration. Electron 43 can cache `file:` scripts with those privileges too.
The handler serves only files under `dist/` through
Electron's file loader, and the desk-browser policy admits only the exact
document path. The scheme is also the storage origin: `renderer-storage.ts`
moves the `file://` origin's localStorage (drafts, preferences, review notes)
across once per profile through the blank `storage-bridge.html`, records a
marker only on success, and deletes nothing. In development the desk stays on
Vite's origin.

### When compiled code is reused

Bundled desk windows set `v8CacheOptions: "bypassHeatCheck"`. This lets
Chromium write bytecode for eligible scripts under `Code Cache/js` on first
use after an update. With the default heat check most scripts get a marker
first and bytecode on the second load. The benefit comes on the next visit.
A chunk opened only once costs extra writes. Vite keeps the default.

On macOS with Electron 43.8.12, we built the production mock desk
(`scripts/desk-performance.html`) and served it at the desk document URL in
a hidden sandboxed window. Each trial seeded a fresh profile, removed just
`Code Cache/js` to model changed scripts, then started Electron three times.
The OS file cache stayed warm. These are medians of nine untraced trials per
setting, alternating which setting went first. Paint starts at navigation.
CPU and resident memory are for the renderer process around 1.25 seconds
after navigation. Each pair shows default → bypass.

| Launch | First contentful paint (ms) | CPU (ms) | Resident memory (MiB) | JS cache entries on disk (bytes) |
| --- | ---: | ---: | ---: | ---: |
| Cold code cache | 368 → 372 | 798 → 809 | 267 → 270 | 19,634 → 3,465,818 |
| First return | 408 → 372 | 838 → 727 | 271 → 266 | 4,254,258 → 4,254,258 |
| Second return | 364 → 376 | 729 → 735 | 263 → 263 | 4,254,258 → 4,254,258 |

A separate trace counted desk modules with `producedCacheSize` in
`v8.produceModuleCache` and accepted `consumedCacheSize` in `v8.compileModule`.
The default wrote 0, 79 and 0 modules and reused 0, 0 and 79. Bypass wrote
77, 2 and 0 and reused 0, 77 and 79. Neither rejected any. Timings vary
with machine load. Both settings used the same cache by the third launch.

### When a desk stops responding

Only the bundled desk document opts into JavaScript stack collection via
`Document-Policy`. Electron 43 needs no process switch. On `unresponsive`
the desktop logs the warning immediately, then asks the main frame for
its current stack. The stack reader and repeat-crash dialog load on demand
from `renderer-diagnostics.ts` so neither adds to the first window's startup.
An idle frame can leave that request unanswered.
Main stops waiting after 500 ms and keeps at most one outstanding request
per frame. Recovery or a lost frame discards the sample.

A local `desktop.log` line marked `hang stack` holds up to eight generated
locations. Match the first 12 hex digits of the SHA-256 of a JavaScript
file's basename in that build's `dist/assets` to the chunk ID, then use
the one-based line and column. Main examines only the first 8,192 characters
and keeps no function names, exception text, URLs or paths from the stack.
The watcher leaves the renderer running and writes no crash report for a hang.

### Renderer isolation and startup

Every renderer runs with `sandbox: true`. A sandboxed preload is loaded by
Chromium, not Node, so it cannot `import`: `scripts/build-preload.mjs` bundles
`electron/preload.ts` into `dist-electron/preload.cjs` (`build:electron` runs
it; the dev launcher watches it). The preload imports only
`contracts/renderer-bridge.ts` and type-only contracts, because the other
contracts' schemas are values and would put all of zod into every renderer.
`test-preload.mjs` loads the bundle sandboxed.

The host's own modules are compiled once per build: `compile-cache.ts`
enables Node's module compile cache under `<data root>/compile-cache` before
`entry.ts` imports anything (about 20 ms of a 220 ms import phase;
`MAKO_COMPILE_CACHE=0` disables it for a measurement). Electron's main
process is a client of the host and starts on what a client needs: the
wire's contracts, the host's base and the transport's client end. It reaches
a package by the sub-path it uses, never through a package's or a host
domain's entry, and loads what a desktop handler needs at the host's first
ask (`desktop-answers-electron.ts`); `check-main-start-set.mjs`, in
`npm run lint`, holds it. Through `@mako/sessions` and the application
domain's entry it read every harness's tool names, Git and the model SDKs'
loaders before its first window, half of its 1.00 MiB start. Main checks the
arguments only of the calls it answers or acts on itself (the client calls and
`DESKTOP_OWN_CALLS`, with `desktop-call-inputs.ts`, generated from the host's
handlers as the host's own table is) and forwards every other call as the
window sent it, for the host to check (`HostMethods`); it registers each call
by name from `host-channels.ts`, so the whole table (`host-call-inputs.ts`,
190 KB) stays out of its start. The check keeps that table out and holds
main's start to a budget of files and source bytes. A window's `mako:boot`
crosses main unread too: main adds what the desktop answers itself (its folder
chooser, and in development its source root) as one more field by text
(`withDesktopBoot`, `BootPayload.desktop`), and the window reads the two
together (`bootMachine`). Client windows are
created with the shell colour as `backgroundColor` and shown on
`ready-to-show`, so neither the first frame nor a maximize flashes white.

`dependencies` in `package.json` is what the host imports at runtime and
nothing else: electron-builder ships that tree in `app.asar`, and the
renderer's libraries (bundled by Vite), the CSS toolchain and the test tooling
belong in `devDependencies`. React, `react-dom` and `esbuild` stay runtime
dependencies because Cursor canvas previews bundle a canvas in the host.

What the desk loads before it draws is `npm run check:desk-start`
(`scripts/check-desk-start-set.mjs`, in the gate): the start set `index.html`
reaches and what the first paint waits for, in a production build. Each run
says both sizes against their baselines in the log and the job's summary, and
fails on a jump of more than 10% (a view, dialog or library joining the
start) or on any Office viewer before the first paint. A few KB more is
read in the summary, not failed on: budgets a few KB above the sets failed 54
gate runs in three weeks. Lower a baseline with the change that makes the
start lighter.

What the desk costs once loaded is `npm run audit:desk`
(`scripts/audit-desk-performance.mjs`): the whole desk on the mock bridge
(`scripts/desk-performance.html`), built for production, in a hidden Electron
window driven through the DevTools protocol. It times start, a Thread switch,
a key in a long draft, the palette, a streamed answer, a scroll through 300
turns, the terminal and Changes, and the code highlighter; with `--phases
gpu`, what a shown, covered, hidden and unattended window costs the GPU
process and the renderer, in a window on screen; counts React's
commits and rendered components from a commit hook; and reads idle cost shown
and hidden, the heap over five rounds of switching, and (`--phases bundle`)
where the start set's bytes are. `--check` holds counts, never times, to the
budgets at the top of the script, and `npm run report:desk-performance`
(`--report`, main's `desk-performance` job) writes each beside its budget to
the job's summary and fails nothing: components per streamed batch, per key and per switch and at start,
commits per key, a settled desk's wakes shown and a hidden window's, and the
restyles of a working Apex. Raise a budget only with the measured reason in its
comment. The December 2026 numbers and what each
fix moved are in `docs/public-audits/2026-12-06/desk-performance-2026-12.md`. Detached DOM
nodes are read once, at the end: DevTools keeps every node it is handed, so
asking each round looked like a leak. The desk's first render is a
transition (`src/main.tsx`), so React draws it in slices; a layout read in a
row or pane's first layout effect forces the whole desk's first layout into
that one task, so a measurement nothing uses until something moves waits for
idle (`use-row-flip.ts`).

## The phone's web client

The web client (`src/web-client/`, built as `packages/web-client`) paints the
Thread list from a first load that holds only the list, its connection and
its live store. The transcript, the sheets, the row menu and the desk's own
state come later through `chunk()` (`src/lib/code-chunk.ts`), read after the
first paint (`readNextScreens` in `app.tsx`). On a phone's line every 100 KB
of script is about half a second, so one static import matters: a module the
list reads that imports `state/acp.ts` brings the whole desk state with it.
That is why `state/window-routes.ts` holds only the routes and
`state/window-open.ts` opens Threads, why the list's palette rows are in
`palette/listed-threads.ts` and the review opener in `state/review-opener.ts`,
and why the web client imports its host calls and direct routes when it first
uses them. Before these splits the host page's first scripts were 564 KB
gzipped; after them, 299 KB. The build's `INEFFECTIVE_DYNAMIC_IMPORT`
warnings name modules a dynamic import didn't split off. None of the five
left is in the phone's first load; check that a new one isn't either.

A Thread opened again after the app was ended draws what this browser kept of
it while its opening read is out (`kept-pages.ts`). The newest page of each of
the last eight Threads opened is kept in IndexedDB (`mako-pages`), per
account, a second after the Mac's page lands; keeping one never subscribes to
anything. The kept page is drawn through the live door (`previewKeptPage` in
`state/live-recovery.ts`) only while the read is out, never over content
already drawn and never once the Thread has its Mac's page, which then
replaces it. Signing out forgets them. `scripts/test-live-door.ts` holds this.

Coming back after more than ten seconds away (`LONG_AWAY_MS` in `resume.ts`),
the old socket gets 700 ms (`LONG_RETURN_ANSWER_MS`) to answer its probe
instead of the usual three seconds. A phone's radio leaves a socket silent,
not closed, and waiting out the full probe held the newest message back by
about 3.4 seconds. The socket session's `wake(onPong, answerMs)` shortens the
deadline of a probe already out and never lengthens it.

A call made while its socket is being asked whether it's alive waits for the
answer (`check.held` in `packages/protocol/src/socket.ts`). It goes out once
the socket is heard. If the socket is dropped, the call is answered
`not-applied`, never `unknown`, because it was never written. A message sent
the moment the person is back is therefore repeated on the new socket under
its ID and arrives once. Before this hold, it went into the dead socket, its
outcome was unknown, and the outbox only waited for a receipt that never came
("Delivery hasn't been confirmed"). A message written into a socket that died
unnoticed is still unknown and still waits for its receipt: prompts are
receipt-only on loss (`receiptOnlyOnLoss`). The capsule above the composer
says "Reconnecting…" only for messages waiting on the link (`awaitsLink`).
`packages/protocol/test/socket-liveness.mjs` holds the probe and the hold.

The page's `connect` is the app's first request and everything else waits on
it, so a host page may ask for the connection before the scripts arrive and
hand that answer to the first `connect` call.

The app fills the rectangle the phone shows (`keyboard.ts`). It is as tall as
the visual viewport (`--app-height`), and while a field is focused its top
follows the visual viewport's (`--app-top`), because iOS pans the page to the
field instead of resizing it. The keyboard's height is the layout viewport
less what's visible (`keyboardCovers`: `documentElement.clientHeight` less
`visualViewport.height`). It is never read from `innerHeight`: iOS 27 shrinks
`innerHeight` with the keyboard, in Safari and on the Home Screen, so a sum
built on it always said no keyboard was up. While the keyboard is up the root
says so (`data-keyboard`), and every composer at the foot of a Thread folds
its status line, so the box sits on the keyboard. A send made at the end of
the transcript puts the keyboard away, and so does a drag on the transcript
toward older messages. The host page's status bar style decides how much of
the screen a Home Screen app gets: on iOS 27, `black-translucent` leaves the
status bar's height at the bottom as a band no page can draw in, and the
default gives the page the whole screen below the status bar.

iOS reads the status bar style once, when the icon is added, and never at
launch, so an icon added while the host page said `black-translucent` keeps
the band whatever the page says now. Such an icon is the only standalone page
on iOS with a top safe area in portrait, and `old-icon.ts` finds it by that:
it switches the viewport to `viewport-fit=auto`, after which iOS gives the page
the whole screen below the status bar. With `auto` iOS reports no bottom inset
although the home indicator still sits over the page's foot, so the inset
measured before the switch is kept in `--safe-bottom` (21 px in landscape on a
phone that had one), and every bar's foot reads
`var(--safe-bottom, env(safe-area-inset-bottom))` rather than the `env()`
value alone. The icon has storage of its own, so it remembers and switches
before its first paint next time; a new icon remembers nothing and never
switches.

A newer build reaches an open page through `build.json` (`update.ts`). The
page normally reloads into it at a quiet moment, eight seconds untouched. A
Home Screen app is brought forward frozen with the build it started with, and
a person back for thirty seconds touches it the whole time, so coming back from
hidden is also a moment to look: the page asks for the build at once and, if
it's newer and nothing has been touched since, reloads before they begin
(`takeOnReturn`, within three seconds of the return).
