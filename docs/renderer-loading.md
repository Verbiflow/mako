# How a renderer loads

This page holds the desk scheme, code cache and first paint. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## How a renderer loads

The packaged desk is `mako-app://desk/index.html`, never a `file:` URL
(`desk-scheme.ts`, `desk-protocol.ts`). Chromium keeps no V8 code cache for
`file:` scripts, so every window compiled the whole bundle on every launch;
the scheme is registered `standard` with `codeCache`, and one launch fills
`Code Cache/js`. The handler serves only files under `dist/` through
Electron's file loader, and the desk-browser policy admits only the exact
document path. The scheme is also the storage origin: `renderer-storage.ts`
moves the `file://` origin's localStorage (drafts, preferences, review notes)
across once per profile through the blank `storage-bridge.html`, records a
marker only on success, and deletes nothing. In development the desk stays on
Vite's origin.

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
