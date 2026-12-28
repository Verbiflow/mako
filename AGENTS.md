# Mako

Mako is a meta-harness. Claude Code, Codex, Cursor, Grok, Devin, Antigravity and OpenCode are peer providers, each
with its own control and observation transport. No provider is privileged in public types, bridge names, UI language,
continuation or session handling.

Mako has no embedded coding-agent runtime: every coding agent runs through a provider-owned process. Never expose Pi
as a provider, bridge, IPC namespace, message type, UI label or "native" path.

`ignore/` is reference-only and gitignored (T3 Code, ORCA, Codex, Zed, OpenCode and others): study it, never import
or edit it.

Words: a **Thread** is one conversation the person sees. A Thread another started or took is a **Fin**; a Thread with
its Fins is a **Shiver**; an **Apex** is a Thread the person made one, to own an area. The person reads "the Thread
that started it", never "lead" as a noun.

## Layers

Knowledge goes one way:

1. **Host** (`@mako/host`, `packages/host/`) owns the agent runtime and Git. It speaks one wire contract, the modules
   in `packages/host/src/contracts/` (`@mako/host/contracts/<name>`). Import the module that declares a name; there
   is no barrel. The host imports nothing from Electron, not even a type.
2. **State** (`src/state/`) is React-free. `store.ts` is the observable; `session.ts` applies host events and owns
   every mutation the UI can make.
3. **Components** (`src/components/`) are presentation. They read through selectors and call domain actions in
   `src/state/`; they never import `src/lib/bridge.ts`.

Outside `packages/host`, import the host by name (`@mako/host/…`), never by a relative path into it. Inside it,
`contracts/` imports only itself, `base/` only itself and the contracts, and a domain folder reaches another domain
only through its `<domain>/index.ts`. ESLint and `scripts/check-host-boundaries.mjs` hold all of this.

## Provider neutrality

A harness is installed once, from `packages/host/src/harnesses/<id>/index.ts`, and contributes its capabilities
(metadata and models, execution, accounts, MCP, skills) to `providerHost`. A harness capability goes through the
harness contract (`HARNESS_CONTRACT` in `harnesses/harness-contract.ts`) and the harness's definition. Shared code
never keeps its own list of provider ids or switches on one; provider-specific wire syntax and paths stay under that
provider's folder. `docs/adding-a-harness.md` walks through a new one.

## Product rules

- Errors fix themselves, offer the one action that fixes them, or stay in the logs. No dead-end notices.
- Agents do things through tools. No agent-facing words send the person to the app for what a tool does; an agent
  asks the person only for a decision that's theirs.
- Switch accounts only by click or explicit desktop approval for a verified plan hold (docs/multiple-accounts.md).
- Never send a secret's value over IPC, into logs, tests or snapshots.

## This repository is public

Mako's hosted service lives in a separate private repository (`../mako-backend`). It consumes this one's packages;
nothing here imports from it, even behind a flag. Hosted design, pricing and planning notes don't belong in this
repository's files, commits or pull requests. Neither does a machine's identity: tests, fixtures and audits use a
placeholder home (`/Users/someone`), a temporary folder or the repository root, and `example.com` addresses.
`npm run check:public-text` runs the check CI runs. Gitignored docs (`docs/audits/`, `docs/meta-harness*`) are
symlinks into the private checkout: never `git add -f` them. Public audits go in `docs/public-audits/<date>/<topic>/`.

## Before you hand off

- `npm run lint` passes with zero warnings and zero errors. Don't disable, downgrade or bypass a lint rule to get
  there; existing debt is never a reason to add more.
- Verify the feature locally. Run `npm run typecheck`, `npm run build` and the affected suites
  (`npm run test:<name>` or `npx tsx scripts/test-<name>.ts`). Add a focused regression test.
- Keep pull requests and the merge queue fast. Don't add CI jobs or gate merges on routine checks.
  Discuss exceptions first, and only for type checks or failures that would prevent a release.
- Review the diff and remove dead paths, duplicate logic and unnecessary wrappers in the code you touched.
- After changing host methods, run `npm run generate:host-inputs`.
- A change to what crosses between builds (the link, the public API and its events, the daemons' wires) raises
  that surface's version or records why it needn't: `npm run test:protocol` says which (`docs/architecture.md`).
- Prove a UI change on the running desk or the mock desk (`docs/development.md`, "Working on the UI").
- Test a host or desk change on a throwaway host, `npm run dev:host` or `npm run dev:desk`, ready in seconds and
  sharing nothing with the person's (`docs/development.md`, "Testing a host or desk change"). Never restart, attach
  to or start another host on the person's.
- Scratch copies, builds, test homes and benchmark worlds go in `$MAKO_THREAD_SCRATCH_DIR` and are deleted before you
  hand off. Never copy `release/` or `node_modules` by hand.

## Writing

Comments, docs, commit messages and UI words are plain sentences that say why. When you change a behavior, update the
page in `docs/` that describes it, or add one. Keep this file short: design notes, incident history and per-area
rules go in `docs/<area>.md`, never here (`scripts/check-repo-rules.mjs` caps its size).

## Where the docs are

Each area's design and the reasons behind it:

- `docs/architecture.md`: the three layers and their one direction of knowledge, how the host and its domains are put together, and the hosted service boundary, and the versions of each wire between builds.
- `docs/providers.md`: how each harness is installed, launched, observed and continued through the harness contract.
- `docs/access-and-steering.md`: the access ladder, approvals, plan mode, steering, Fins, Apexes and how agents act through tools.
- `docs/usage.md`: context, spend and the usage ledger.
- `docs/hot-path.md`: streaming, batching and keeping the desk fast.
- `docs/transcript.md`: the session tree, exchanges, and never losing a paragraph.
- `docs/extending-the-desk.md`: the four registries in src/extend/.
- `docs/mcp.md`: Mako's MCP registry and servers.
- `docs/browser-and-computer-control.md`: @mako/control, browsers agents drive, computer use.
- `docs/renderer-loading.md`: the desk scheme, code cache and first paint.
- `docs/development.md`: lint, disk space, and running and checking the UI.
- `docs/tracing.md`: following a request across devices, log retention and volume, one line per outcome, sync status.
- `docs/files.md`: the Files view, its index, and watching.
- `docs/secrets.md`: the sealed secret store and its keys.
- `docs/git.md`: @mako/git, worktrees, attribution, Changes and pull requests.
- `docs/design-rules.md`: tokens, chrome, motion and component rules (docs/design.md is the reference page).
- `docs/product-surface.md`: what the desk shows and doesn't, the calm rail, and notifications.
- `docs/automations.md`: prompt-driven recurring work run as Threads.
- `docs/updates-and-exit.md`: updates, quitting and restarting.
- `docs/daemons.md`: the sync daemon and per-profile hosts.
- `docs/design.md`: the design system (tokens, shape, components, motion).
- `docs/harness-concepts.md`, `docs/adding-a-harness.md`, `docs/harness-conformance.md`,
  `docs/pinned-harness-builds.md`, `docs/multiple-accounts.md`: harnesses and their accounts.
- `docs/agent-abilities.md`, `docs/oir.md`: what agents can do, and how instructions layer.
- `docs/one-conversation.md`, `docs/delivery-queue.md`, `docs/run-events.md`, `docs/storage.md`: conversations, their
  delivery, events and storage. `docs/thread-index.md`: finding every Thread at any age.
- `docs/device-network.md`, `docs/direct-routes.md`, `docs/device-wake.md`, `docs/cloud-experience.md`,
  `docs/linux-device.md`, `docs/windows.md`, `docs/screen-view.md`, `docs/screen-native.md`: devices, the cloud
  and other platforms.
- `docs/notifications.md`, `docs/macos-release.md`, `docs/ci-runners.md`: notifications, releases and CI.
- `docs/local-control-map.md` (and the other `docs/local-control-*.md`), `docs/package-boundaries.md`: browser and
  computer control.
