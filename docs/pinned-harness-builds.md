# Mako's own harness builds

Each Mako release pins one build of every harness it runs from a CLI: Claude Code, Codex, OpenCode, Grok, Devin and Antigravity. Cursor isn't among them: its sessions run on the SDK Mako bundles. Mako runs its Sessions on its own copies, on the Mac and on cloud machines alike. The person's own installs stay theirs: Mako reads their version to say how it differs, and never runs, updates or relinks them.

This replaces cloud machines installing each device's build for a Thread (the image record's `follows`, `RuntimePins`, the per-harness `runtime-kit.ts`). That path made a move wait on an install, ran old builds in the cloud, and needed the compatibility spans re-measured against whatever a device happened to run.

## The manifest

`packages/host/harness-builds.json` lists, for each pinned harness, the version this release runs (its `versions.tested`) and, for each target (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`), the archive's URL, its sha256 and size, how it unpacks, and the executable's path inside it. A target the vendor doesn't build for is left out.

- It lives in `@mako/host`, so the desktop app, the Linux host image and a cloud machine all read the same file, and a release tag carries it.
- `scripts/pin-harness-builds.ts` writes it. It asks each harness where `tested`'s build for a target is published (`updates.pinned.artifact`, beside the harness's `versions.ts`), downloads every archive and records its digest. The daily bump runs it for the harness it moves. `--check` fails CI when an entry's version isn't its harness's `tested`.
- Sources are the vendor's own artifacts: npm's per-platform packages (Codex, OpenCode, Grok, the Agent SDK's Claude Code build), Devin's per-version archives and Google's agy archives. Where a vendor withdraws builds (Devin), the entry also names Mako's kept copy (a prerelease of this repository, `harness-builds.yml`), tried when the vendor's answers anything but the pinned bytes.

## Download, verify, storage

`PinnedBuilds` (`packages/host/src/harnesses/pinned-builds.ts`) keeps Mako's copies under the user root: `~/.mako/harness-builds/<harness>/<version>/`. Every profile and checkout host of the person shares them; an isolated host (a test, a proof) keeps its own.

- A download streams into `<harness>/.partial-<id>/`, hashing as it writes. A sha256 that differs throws the bytes away. The archive is unpacked with `tar` (Grok's npm build is brotli inside it), the executable is asked for `--version`, which must name the pinned version, and the folder is renamed into place with a `build.json` naming its executable. Two hosts racing keep whichever lands first.
- Progress is the host's reading of the harness (`HarnessUpdateInfo.phase` and `progress`), so Settings, onboarding, the harness picker and the composer show one download.
- `MAKO_HARNESS_BUILDS` names the folder in the host's environment, so workers and child processes find the same copies.
- Each harness's resolver puts Mako's copy first: an explicit path setting (`CLAUDE_CODE_EXECUTABLE`, `CODEX_EXECUTABLE`, `OPENCODE_BIN_PATH`, `DEVIN_CLI_PATH`) still wins, then for Claude Code the Agent SDK's bundled build (the same version), then Mako's copy. The person's install is used only while Mako's copy isn't in place: a first start after an update waits for its download, and only a download that fails falls back to theirs, which the log records.
- A host downloads Mako's build of a harness the person already uses (their own install is found, or Mako kept an older copy) shortly after it starts. Any other harness is downloaded when the person installs it.
- Copies of versions no manifest on this Mac names, unused for 14 days, are removed at start. A running host touches its versions' `used` mark at every launch.

Each copy runs with its vendor's own updater off, so it never changes itself or the person's install: `DISABLE_AUTOUPDATER`, `OPENCODE_DISABLE_AUTOUPDATE`, `GROK_DISABLE_AUTOUPDATER`, and the switches Devin and agy read (see Auth and updates below).

## Prefetch before an update

An app update installs only once the next release's builds are in place, so the app and its harnesses switch together.

- A locally built update reads the manifest of the checkout it built.
- A downloaded update reads the manifest at its release's tag.
- `PinnedBuilds.prefetch` downloads that manifest's builds of every harness Mako keeps a copy of, beside the current ones. `Updates.prepareInstall` waits for it.
- A prefetch that can't finish (offline) doesn't hold the update back: the new release downloads at its first start, and a start waits for it.

## The cloud image

The Linux host image installs from the same manifest. `scripts/linux-host/install-harnesses.mjs` asks the image's host to install each harness, as Settings does, and that is now the pinned download into `~/.mako/harness-builds`. The image keeps those folders when it clears the rest of the home's Mako state. Only the machine's own platform and architecture are fetched: one archive per harness, none of npm's other variants.

A cloud machine runs exactly what a Mac on the same release runs. A move installs nothing. `RuntimePins`, `prebaked.json`, `prebake-runtimes.mjs` and `seed-harnesses.mjs` go.

## Sessions another build wrote

The rule every native resume, restore and move already takes (`restoreGate`) now weighs Mako's copy (`RuntimeUpdates.restoreRuntime`: the pinned version, the only install, owned by Mako), with the harness's measured span (`versions.interchangeable`).

- Written by the same build, an older one, or one within the span: it resumes natively, as it is. That covers every Mako-run session when both ends run the same release.
- Written by a newer build outside the span (the person's own newer CLI in a terminal, or a cloud machine on a newer release): Mako doesn't refuse it. The conversation goes on in a new native session of the pinned build, given Mako's transcript of everything before (the `handoff` transport, `ContextManifest`). The Thread says once, plainly, that the history moved without some of the harness's own detail. Nothing offers an update: the build is Mako's, and the next Mako release moves it.
- The same holds for moves both ways: neither the move check nor the arrival refuses a Session for its version. The destination resumes natively where the span allows and continues from the transcript where it doesn't.

## Auth and updates

Mako's copy reads the same login as the person's install: the same home, the same files, the same keychain items. Findings per harness, and what Mako sets so a copy never writes outside its own folder, are in the "Auth findings" section below once checked on a Mac. Mako's own accounts (`~/.mako/accounts/<harness>/…`) point the harness at another home or config folder by environment, whichever binary runs, and the cloud sign-in export reads the Mac's sign-in, not the binary.

## Removing the per-device path

Callers move first, then the old code goes. Older builds keep reading each other on the wire.

1. Macs stop sending their versions (`PUT /v1/accounts/:id/harness-versions`, `move-ready`'s `wanted`) and stop reading `follows`.
2. Machines stop choosing builds. The schemas keep the optional fields so an older device's request still parses, and an older Mac reading a newer image record sees no `follows`, which it already handles.
3. The cloud keeps answering the versions route with success and drops its storage and `follows`. Its image record names the manifest's versions.
4. `RuntimePins`, `chooseRuntime`, the runtime kits and their tests go.

`npmRuntimeInstall` goes with the kits: nothing installs from npm any more. Devin's sha256-checked archive download becomes the general download path. The measured spans stay as they are.
