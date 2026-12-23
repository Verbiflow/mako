# Local Control map

Local Control is how agents use browsers and computers: one provider-neutral engine (`@mako/control`,
`@mako/control-runtime`, the host's `control` domain and the patched native driver in `vendor/cua-driver`) behind
the `mako-computer` MCP server, its Node SDK and the `mako-control` CLI. The design page is
[browser and computer control](browser-and-computer-control.md); this page says where each part is described.

## Pages

- [API reference](local-control-api.md): the `js` tool, programs, targets, reads, actions, images and recordings.
- [Composable commands](local-control-cli.md): the CLI over the same engine and the shell contract.
- [Architecture and change boundaries](local-control-architecture.md): one owner per resource, diagnostics and the
  tests a change to a backend or transport needs.
- [When a native `act` or `fill` stops watching](local-control-act-settle.md).
- [Mako is driving this window](local-control-drive.md): the glow, the bar and taking a window back.
- [How a recording looks](local-control-recording-look.md), [Mac recording composition](local-control-mac-recording-composition.md)
  and [Mac window screenshots and coordinate input](local-control-mac-window-frame.md).
- [Interactive streaming](local-control-streaming.md): previews, live video and their transports.
- [Measuring control media](local-control-media-bench.md).
- [Desktop and cloud](local-control-runtime.md), [packaging](local-control-packaging.md),
  [Windows](local-control-windows.md) and [disposable Linux machines](local-control-ci.md).
- [Package boundaries](package-boundaries.md): what each Node package owns and exports.

## Decisions to preserve

- One provider-neutral TypeScript engine behind MCP, SDK and CLI; composability is required.
  Preserve task ownership across separate shell invocations. Local Mac, remote
  browsers and Linux cloud jobs use that engine with verified backend
  capabilities. Live streaming is an engine output, not a third automation system.
- MCP is the primary Mako agent integration: persistent JavaScript calls the typed
  session directly. The optional CLI borrows that engine independently of MCP.
  Never create a second task owner, target cache or input/recording implementation
  per interface. The native driver's private protocol stays separate.
- Live preview/recording performance target: 1920×1080 at 60 distinct fps.
  1440p/4K is optional, not a release gate. Preserve full-detail explicit screenshots
  and exact coordinate geometry. Do not resize user pages to satisfy a video target.
- Accuracy comes before throughput. Dispatch and UI quiet are not task success;
  verify exact target state. Never replay an action with an uncertain outcome.
- Observation and images are explicit. Scoped reads must preserve completeness,
  exact values and ref/lineage validity; text reads must not capture screenshots.
- Regular Chromium profiles use the extension and the user's saved browser choice.
  Prefer the OS-default supported Chromium browser where no choice exists; do not
  silently substitute Chrome, another profile, or direct debugging after failure.
  Keep explicit CDP routes for desk/Electron and owned cloud/test browsers.
- Preserve popup/opener/named-window semantics. An isolated cloud desktop contains
  focus effects; a regular desktop cannot claim universal background popup behavior.
- Retain the patched Cua native executable. Browser control is Mako-owned. Remove
  proven unused dependencies, not verified native functionality or license files.
- A live Mako desk is a real app client. Looking at the interface without
  changing anything uses the fixture desk (`npm run desk:fixture`), whose host
  refuses every call outside `packages/host/src/contracts/fixture-desk-policy.ts`. Add a
  channel to that allowlist only after reading its handler; a renderer stub or
  label is not a boundary.

## Working on it

Before committing Local Control source, run `npm run lint`, not only the
typecheck and suites. Its `lint:anti-slop` step runs while a local update
compiles, and on October 1 it failed an update with 73 errors from these
packages. The rules ban `typeof`, conditional empty-object spreads, `unknown`
parameters other than `cause`, and type assertions without a `SAFETY:` comment.
Decode values with Zod instead. A program's values can come from the REPL's own
realm, where `instanceof` checks fail.

The installed app runs control workers in Electron's Node mode, and the repo
runs them under Node. Anything a worker spawns must not inherit
`ELECTRON_RUN_AS_NODE`, and only an installed or packaged test shows a
mistake there.

Some checks drive real windows, the installed app or a Linux image, so no CI job runs them. Run them by hand
after changing what they cover:

- Native input on a Mac (they type and click in fixture windows): `scripts/test-native-settling.mjs`,
  `test-native-keyboard-target.mjs`, `test-native-human-input.mjs`, `test-native-menu.mjs`,
  `test-native-file-sheet.mjs`, `test-native-terminal-acceptance.mjs`, `test-native-capture-rate.mjs` and
  `test-native-pointer-recording.mjs`.
- The installed app: `scripts/test-installed-browser.mjs`, `test-installed-control-agent.mjs`,
  `test-packaged-control-mcp.mjs` and `audit-installed-control-recovery.mjs`.
- A regular Chrome profile: `scripts/audit-browser-focus.mjs`.
- Inside the Linux runtime image: `scripts/test-control-cli-start-cancel.mjs`.
- What `mako-computer` costs an agent per call (the host's `/computer` route, a session's first and warm cells, its
  worker's memory, and with `--driver <cua-driver>` the driver's app and window listings): `npm run bench:computer-mcp`.
  Per action in a headless Chromium: `npm run bench:control-actions`.
- Recording memory, with no UI: `npx tsx --tsconfig tsconfig.scripts.json scripts/audit-recording-render.ts`
  (add `--defer-release` for the A/B run).

The September and October 2026 workstreams (LC-01 to LC-29), their issue ledger and their dated evidence pages
were removed on 2026-12-20 once each had landed or been superseded; `git log -- docs/local-control-history.md`
finds them.
