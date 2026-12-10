# Mako's own harness builds

Each Mako release pins one build of every harness it runs from a CLI: Claude Code, Codex, OpenCode, Grok, Devin and Antigravity. Cursor isn't among them: its sessions run on the SDK Mako bundles. Mako runs its Sessions on its own copies, on the Mac and on cloud machines alike. The person's own installs stay theirs: Mako reads their version to say how it differs, and never runs, updates or relinks them.

This replaces cloud machines installing each device's build for a Thread (the image record's `follows`, `RuntimePins`, the per-harness `runtime-kit.ts`). That path made a move wait on an install, ran old builds in the cloud, and needed the compatibility spans re-measured against whatever a device happened to run.

## The manifest

`packages/host/src/harnesses/harness-builds.ts` (`HARNESS_BUILDS`) lists, for each pinned harness, the version this release runs (its `versions.tested`) and, for each target (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `win32-x64`, `win32-arm64`), the archive's URL, its sha256 and size, how it unpacks, and the executable's path inside it. A target the vendor doesn't build for is left out.

- It lives in `@mako/host`, so the desktop app, the Linux host image and a cloud machine all read the same file, and a release tag carries it.
- `scripts/pin-harness-builds.ts` writes it. It asks each harness where `tested`'s build for a target is published (`updates.pinned.artifact`, beside the harness's `versions.ts`), downloads every archive and records its digest. The daily bump runs it for the harness it moves. `--check` fails CI when an entry's version isn't its harness's `tested`.
- Sources are the vendor's own artifacts: npm's per-platform packages (Codex, OpenCode, Grok, the Agent SDK's Claude Code build), Devin's per-version archives and Google's agy archives. Where a vendor withdraws builds (Devin), the entry also names Mako's kept copy (a prerelease of this repository, `harness-builds.yml`), tried when the vendor's answers anything but the pinned bytes.

## The daily bump

`.github/workflows/harness-versions.yml` reads every vendor's newest release each morning (`scripts/bump-harness-versions.ts --json`) and opens one pull request, as the bot, for each harness whose newest release is newer than `tested`, or whose `tested` build the vendor has withdrawn. Each moves `tested`, pins the new build, and reruns the drift tools and the session flows against a scripted model, on Linux and then on macOS.

- **Its own results are checks.** The bump posts two commit statuses on the pull request's head: `harness-bump/drift` (the drift tools and checks on Linux, whose table is the pull request's body) and `harness-bump/macos` (pending until the session flows on macOS report, then their outcome). With CI's own checks, they decide whether it's green.
- **Green lands itself.** `.github/workflows/harness-bump-land.yml` (`scripts/harness-bump-land.mjs`) runs whenever a workflow on a bump's branch finishes, at the end of each bump run, and every half hour. A bot-opened pull request on a `harness-versions/*` branch whose head has every check run and status succeeded, skipped or neutral, nothing pending, `harness-bump/drift`, `harness-bump/macos` and `pr-gate` all there, and no conflict, is squash-merged with the bot's token, pinned to that head: on main it's one commit, "Move <harness> to <version> (#n)". A fix someone pushes to a bump lands it the same way once that head's checks pass; such a head carries no bump statuses, so its own checks decide.
- **Red stays open.** A bump with any failed, cancelled or timed-out check is labelled `bump-red` and gets one comment per head naming what failed. It is never merged, and nothing in Mako's Update goes to that version. Each bump run's summary lists every open bump and what failed on each red one. A later head (a fix, or the bump regenerated on a newer main) is weighed afresh, and the label comes off once it isn't red.
- **Siblings are regenerated.** Every bump rewrites `docs/adding-a-harness.md` and `package-lock.json`, so once one lands the others conflict. After each merge the lander starts the bump workflow again, and a bump whose branch is behind main is regenerated on main and force-pushed to the same branch, its statuses posted afresh. A branch with someone else's commits on it is left alone; a release whose pull request was closed or merged is never reopened.
- **A withdrawn build** is bumped away from on the same path, even to a release that isn't newer. When the feed names nothing to move to, the run's `withdrawn` job fails, since every install of it fails and no pull request will say so.
- **After it lands**, the machine image follows: it is repinned to the Mako revision whose `tested` moved, so a Mac and a machine run the same build again (see "The cloud image" below).

`gh workflow run harness-versions.yml -f proof=<harness>` proves the path without touching main: it reruns the bump for that harness at the version it's at (`--write --again`), on a scratch base branch (`harness-bump-proof/<run id>`) cut from the dispatched commit, and the lander lands it there once it's green.

## Download, verify, storage

`PinnedBuilds` (`packages/host/src/harnesses/pinned-builds.ts`) keeps Mako's copies under the user root: `~/.mako/harness-builds/<harness>/<version>/`. Every profile and checkout host of the person shares them; an isolated host (a test, a proof) keeps its own.

- A download streams into `<harness>/.partial-<id>/`, hashing as it writes. A sha256 that differs throws the bytes away. The archive is unpacked with `tar` (Grok's npm build is brotli inside it), the executable is asked for `--version`, which must name the pinned version, and the folder is renamed into place with a `build.json` naming its executable. Two hosts racing keep whichever lands first.
- Progress is the host's reading of the harness (`HarnessUpdateInfo.phase` and `progress`), so Settings, onboarding, the harness picker and the composer show one download.
- `MAKO_HARNESS_BUILDS` names the folder in the host's environment, so workers and child processes find the same copies.
- Each harness's resolver puts Mako's copy first: an explicit path setting (`CLAUDE_CODE_EXECUTABLE`, `CODEX_EXECUTABLE`, `OPENCODE_BIN_PATH`, `DEVIN_CLI_PATH`) still wins, then for Claude Code the Agent SDK's bundled build (the same version), then Mako's copy. In a host, Mako never falls back to the person's own install: while its copy isn't in place the harness reads as not installed (`pinnedExecutable` answers `null`), a start waits for the download, and a download that fails fails the start with its reason (`RuntimeUpdates.ready`). Only where Mako runs no copy of a harness (outside a host, with no `MAKO_HARNESS_BUILDS`, or with no build for the machine's target) does its resolver look where it always did.
- A host downloads Mako's build of a harness the person already uses (their own install is found, or Mako kept an older copy) shortly after it starts. Any other harness is downloaded when the person installs it.
- A start never finds no copy. A harness Mako pins can start while its copy isn't in place (`LiveDrivers.startable`): the start waits for the download under way, or begins one (`RuntimeUpdates.ready`), and the starting conversation says "Getting Antigravity ready… 40%" from the harness's row. A copy that can't be downloaded fails the start with the download's reason.
- Every window hears when a copy lands or goes (`harness-descriptors`), and a new Thread reads the host's descriptors when it's sent. A window opened before the copy landed never routes by what it read then. A new Thread always starts through the live driver; Mako has no headless start.
- Copies of versions no manifest on this Mac names, unused for 14 days, are removed at start. A running host touches its versions' `used` mark at every launch.

Each copy runs with its vendor's own updater off, so it never changes itself or the person's install: `DISABLE_AUTOUPDATER`, `OPENCODE_DISABLE_AUTOUPDATE`, `GROK_DISABLE_AUTOUPDATER`, and the switches Devin and agy read (see Auth and updates below).

## When a Mac's copies change

A Mac's harness builds follow its Mako build, never the vendors' latest. Each Mako build carries its manifest, so the versions a Mac runs change exactly when it installs a Mako build whose manifest names others. A harness bump is a commit to the manifest on main (the daily bump workflow), and a Mac gets it with the next Mako build it installs: a release's update, or on a locally signed install, the build it makes of main by itself once agents are quiet (`docs/updates-and-exit.md`, "Building and installing by itself").

- **Claude Code** comes inside the app: the Agent SDK in Mako's lockfile ships its build for each platform, and the app carries it (`claudeRuntime`: `CLAUDE_CODE_EXECUTABLE` if set, else the SDK's bundled build). It changes when the app does, with nothing to download. A host built without it (a Linux image without Claude) downloads the same build into the folder below.
- **Every other pinned harness** (Codex, OpenCode, Grok, Devin, Antigravity) is a copy in `~/.mako/harness-builds/<harness>/<version>/`, downloaded from the manifest's URL and checked by its sha256. Versions sit side by side, so an install never replaces a copy a running Session uses.
- **Downloaded** when the next build is ready, before it installs (prefetch, below), for each harness Mako already keeps a copy of; at a host's start (20 seconds in, then every 6 hours, `fetchOwnCopies`) for a harness the person uses whose pinned copy isn't in place yet, which covers a build installed before its prefetch finished; when the person installs a harness in Settings; and at a Session's start that finds no copy, which waits for the download.
- **Removed** at a host's start once no manifest on this Mac names the version and no host has launched it for 14 days.
- **Never** the person's own installs: Mako doesn't run, update or relink them, and each copy runs with its vendor's updater off.

## Prefetch before an update

An app update installs only once the next release's builds are in place, so the app and its harnesses switch together.

- A locally built update reads the manifest of the checkout it built: for a build Mako made by itself, Mako's clean copy of the upstream commit.
- A downloaded update reads the manifest at its release's tag.
- `PinnedBuilds.prefetch` downloads that manifest's builds of every harness Mako keeps a copy of, beside the current ones, as soon as the update is ready. `Updates.prepareInstall` waits for it, up to 5 minutes; an automatic install doesn't even ask until it has finished, either way.
- A prefetch that can't finish (offline) doesn't hold the update back: the new release downloads at its first start, and a start waits for it.

## The cloud image

The Linux host image installs from the same manifest. `scripts/linux-host/install-harnesses.mjs` asks the image's host to install each harness, as Settings does, and that is now the pinned download into `~/.mako/harness-builds`. The image keeps those folders when it clears the rest of the home's Mako state. Only the machine's own platform and architecture are fetched: one archive per harness, none of npm's other variants.

A cloud machine runs exactly what a Mac on the same release runs. A move installs nothing. `RuntimePins`, `prebaked.json`, `prebake-runtimes.mjs` and `seed-harnesses.mjs` are gone, and the image's build context carries no harness archives.

"The same release" holds only between a Mac and a machine on the same Mako. Since 2026-12-09 the image is repinned to Mako's main as it moves, so any Mac not on the newest Mako runs older builds than the cloud's, and a Mac built from a newer main can run newer ones. On 2026-12-06 that was OpenCode 2.4.5 on Macs and 2.4.4 on machines. Both sides say it in their logs, and nothing refuses, holds or adds a step to a move for it:

- **The Mac.** As a Thread begins a move to the cloud, `HarnessSkewLog` reads the cloud's image record beside the move, never waited on, and logs any harness the Thread moves on whose build here isn't the image's (`harnessSkew`, the `moves` log, once per image and harness): "opencode 2.4.5 here, 2.4.4 in the cloud".
- **The machine.** Its arrival logs each harness whose sender's span (`interchangeable.through`) isn't its own installed build.
- **The hosted service.** Its CI fails while staging's image runs other builds than Mako's main.

## Sessions another build wrote

The rule every native resume, restore and move already takes (`restoreGate`) now weighs Mako's copy (`RuntimeUpdates.restoreRuntime`: the pinned version, the only install, owned by Mako), with the harness's measured span (`versions.interchangeable`).

- Written by the same build, an older one, or one within the span: it resumes natively, as it is. That covers every Mako-run session when both ends run the same release.
- A session still in its harness's store that the person went on with in their own CLI after Mako's last launch is weighed by what wrote it since, not only by what its records name (`ownResumeGate`, one rule for every harness). Codex states its build only in a rollout's first `session_meta` and OpenCode only in a session's row as it's made, so a session Mako began and the person resumed in a newer CLI still names only Mako's build; Grok and Devin state none. Each of Mako's launches writes its stream until its process is gone, so a native write after the newest stream's end (live, or as the record store captured it; `SessionCatalog.foreignWrites`) is another program's, and so is every write of a session Mako never ran. For those writes, what the harness leaves beside its store is read as the resume asks (Grok's and Devin's logs naming the session and each process's version, the only install there was, the newest release by the last write): a newer build named is refused, a build named or bounded no newer resumes natively. Where nothing names them, only an install of the person's newer than Mako's build, outside the span and in place before the last write, could have written something Mako's build can't read (`RestoreRuntime.theirs`, read off each install as Settings reads it): with none it resumes natively; with one it goes on from Mako's transcript, saying the session may have been written by a build as new as that install. An updater replaces a build with a newer one, so writes before a newer install arrived were an older build's. Cursor's `cursor-agent` is numbered by day and writes its own stores, weighed where the SDK imports them, never as a newer Cursor SDK. `packages/sessions/test/foreign-writes.mjs` and `scripts/test-kept-resume.ts` cover it.
- Written by a newer build outside the span (the person's own newer CLI in a terminal, or a cloud machine on a newer release): Mako doesn't refuse it. The conversation goes on in a new native session of the pinned build, given Mako's transcript of everything before (the `handoff` transport, `ContextManifest`). The Thread says once, plainly, that the history moved without some of the harness's own detail. Nothing offers an update: the build is Mako's, and the next Mako release moves it.
- The same holds for every move: to the cloud, back to the Mac, to another of the person's devices, from a device to the cloud, and a hand-off while a turn runs. Versions never block, gate or add a step to any of them, and the window offers no update before a move or a way back: one press moves the Thread. The popover's check (`mako:thread-harness-check`) says only what its tree of agents or a harness the cloud doesn't run would keep, and neither an arrival (`MoveArrival`, on a machine or another device) nor a return (`CloudReturns`) refuses a Session for its version: the destination resumes natively where the span allows and continues from the transcript where it doesn't. Until 2026-12-10 the Local and Cloud chips said a harness here older than the cloud's before a move ("Update Codex, then move", "Move anyway"), blocked moves to the person's other devices for the cloud's versions, and a return could stay in the cloud until an update; all of that is gone, and a return plan an older build left with `outdated` still parses and is read by nothing.
- The span a move weighs is the newer Mako's. A harness bump measures the new build against the old ones before it ships, so only the Mako that moved on knows the old build reads the new one's sessions; a cloud machine's image runs the Mako it was pinned to. Each session a move sends carries its sender's span (`MoveArrivalInput`'s `interchangeable`), and the arriving place joins it to its own for every restore and resume after (`RuntimeUpdates.learnSpan`). Before this (2026-12-06), Macs on OpenCode 2.4.5 moved Threads to machines on 2.4.4, which hadn't measured 2.4.5: each arrived unopened, its hand-over's start failed, and with no native session there no device could take it ("Nothing of this Thread has started in the cloud yet").
- A pulled session's writers are every build its versions name (`importSession`). A store takes another's marks only where it has none, so a session pulled ahead as a machine got ready, then pulled again as it arrived, kept the writers of its start: the machine resumed natively what a newer build had written. Read back for its conversation, its records name a folder for Mako's streams of it (`RecordReads`): a host whose user root lay outside its home captured them outside it, and a restore writes nothing for such a root unless given one, so the session read back as nothing. Its kept row is one at a path under this host's home, never the sender's row its records brought, which names where the sender's harness kept it: opened there, nothing read it. And the catalog says the row it keeps (`keepPulled`), so a host's own list of the catalog has it before the first message's resume looks for it. Its resume weighs the records pulled as a finished copy (`RecordStore.pulled`), where `restoreKept` refused them as none. `scripts/test-pulled-sessions.ts` covers each.
- What it couldn't read stays in Mako's record store, unwritten into the harness's store (`receiveRecords`' `keepOutdated`). A Session that moved stays bound to its session: on a Mac, the harness still holds the copy from before the move, stale, and the kept records name the newer writer, so the next message goes on from the transcript instead of resuming that copy. A Session begun in the cloud has no copy here: the catalog reads its records back and keeps a row of them where it would be (`keepPulled`), and its conversation is made from that row and goes on from it the same way.
- On the arriving place, a session it may not read is still opened, as a conversation taken hibernated over the kept row (`ArrivingSession.transcript`, `LiveConversations.startHibernated`): no process starts, the hand-over's start finds the conversation, and its first message wakes it into a new session of the harness handed Mako's transcript, the line above the reply saying which build wrote it. Before this (2026-12-06), the arrival left it unopened and the hand-over's start resumed the native session anyway, which its harness's store didn't hold: "The OpenCode native session could not be resolved in the configured stores", the start and every message after failing. Nothing in it names a harness (`scripts/test-arrival-transcript.ts` runs every registered one).

## Auth and updates

Mako's copy reads the same login as the person's install. HOME, the XDG folders and each harness's own variables (`CODEX_HOME`, `GROK_AUTH_PATH`, `CLAUDE_CONFIG_DIR`) decide where it looks, never the binary's path. Checked on a Mac on 2026-12-02, each copy write-confined to its scratch folder while it read the person's login.

| Harness | Login | Tied to the binary? | Checked live | Its own updater |
| --- | --- | --- | --- | --- |
| Claude Code | keychain item `Claude Code-credentials`, `~/.claude`, `~/.claude.json` | No: the item is written and read through `/usr/bin/security`, which its ACL trusts | `claude auth status`: signed in | `DISABLE_AUTOUPDATER=1`; it would write `~/.local/share/claude/versions` |
| Codex | `~/.codex/auth.json`; in keyring mode, item `Codex Auth`, keyed by the home folder | No: a keyring item's ACL holds Codex's designated requirement and team, which the pinned copy (same signer) meets | `codex login status`: signed in | none replaces the binary; the TUI only names an upgrade command |
| OpenCode | its database under `$XDG_DATA_HOME/opencode` | No (no keychain) | no read-only command: every run opens its log and database for writing; in a scratch home it reads the login of that home's database | `OPENCODE_DISABLE_AUTOUPDATE=1`; it would reinstall the person's install |
| Grok | `$GROK_AUTH_PATH`, else `~/.grok/auth.json` | No (no keychain) | ACP `initialize`: `cached_token`, signed in | `GROK_DISABLE_AUTOUPDATER=1`; it updates only from `$GROK_HOME/bin` |
| Devin | `$XDG_DATA_HOME/devin/credentials.toml` | No (no keychain) | `devin auth status`: signed in | no environment switch: `auto_update: false` in its `config.json`, which Mako writes into each account's config it keeps; a copy outside its installer's layout says auto-update isn't available, and Mako never runs `devin update` |
| agy | an API key Mako passes (`GEMINI_API_KEY`); a Google sign-in goes through `/usr/bin/security` | No: same as Claude Code | `agy usage --json`: answers for the person's state | `AGY_CLI_DISABLE_AUTO_UPDATE=true`: without it agy replaces its binary in place |

- Mako's own accounts (`~/.mako/accounts/<harness>/<name>`) point the harness at another config or data folder by environment, whichever binary runs.
- The cloud sign-in export reads the Mac's sign-in from the host, not through the binary.
- Every launch of Mako's copy sets its updater switch (`updates.pinned.environment`), so a copy never changes itself or anything the person installed.

Mako's copies write to the same home folders as the person's own installs, and can be newer than them: Codex in `~/.codex`, Grok in `~/.grok`, Devin in `~/.local/share/devin`, OpenCode in its database. A newer copy migrates a shared store as it opens it, so whether the person's older build still reads that store is measured, not assumed: `scripts/measure-shared-home.ts <harness> <older> <newer>` runs the older build in a scratch home, then the newer in the same home, then has the older start a session, resume its own and the newer's, and list them. On 2026-12-02, each pinned build against the build this Mac's person runs:

| Harness | Older, newer | What the newer changed | The older after it |
| --- | --- | --- | --- |
| Codex | 0.170.0, 0.173.0 | `state_5.sqlite`: migrations 62 to 64 (a `session_model_ids` table, thread listing indexes) | starts, resumes both: it passes over applied migrations it doesn't know |
| OpenCode | 2.1.4, 2.4.3 | its database: tables and columns of later releases (`session_v2.time_busy` among them, nullable) | starts, resumes both, lists all three |
| Grok | 1.0.88, 1.0.98 | no schema | starts, resumes both |
| Devin | 3000.10.23 (Devin.app's CLI), 3000.16.11 | its database's schema | starts, resumes both, lists all three |
| Claude Code | 2.1.327, 2.1.334 | no schema | starts, resumes both |

agy keeps Mako's conversations apart from its terminal CLI's already: Mako's under `~/.gemini/antigravity-acp` (a Google sign-in) or `mako-antigravity-key` (a key), the CLI's under `antigravity-cli`; its conversations are a database each. A bump runs the measurement for the harness it moves, against the build it replaces (see the bump workflow), so a release that would break an older install is seen before it ships.

## Removing the per-device path

Callers moved first, then the old code went. Older builds keep reading each other on the wire.

1. Macs no longer send their versions (`PUT /v1/accounts/:id/harness-versions`, `move-ready`'s `runtimes`) and no longer read `follows`.
2. Machines no longer choose builds. The schemas keep the optional fields (`move-ready`'s `runtimes` and its answer's, the agent's `sign-ins` `versions`, a sign-in's `version`, the image record's `follows`), accepted from an older device, machine or cloud and read by nothing, so an older build's message still parses.
3. The cloud keeps answering the versions route with success and drops its storage and `follows`. Its image record names the manifest's versions.
4. `RuntimePins`, `chooseRuntime`, the runtime kits, `prebaked.json` and their tests are gone.

`npmRuntimeInstall` went with the kits: nothing installs from npm any more. Devin's sha256-checked archive download became the general download path. The measured spans stay as they are.
