# Developing Mako

This page holds lint, disk space, checks that hold on a loaded runner, and running and checking the UI. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Zero lint debt

Locally, `npm run lint` runs ESLint in one process and checks the repository
rules in sequence. This keeps separate checkouts from each starting a
worker per core. GitHub Actions runs the checks in parallel.

Every source change must leave both ESLint and Oxlint clean. Run `npm run lint`
before handoff; `npm run lint:anti-slop` must report zero warnings and zero
errors. Do not disable, downgrade, or bypass anti-slop rules. A narrowly scoped
exception is allowed only when the owning external API makes a typed boundary
impossible, and it must include a precise safety invariant plus a regression
test. Existing debt is never a reason to add new debt.

## One build per checkout

`npm run build` creates `.mako-build.lock` at the checkout root before patching
the SDKs or pruning output. A second build exits immediately. Retry when the
first finishes, or use another checkout. Standalone build steps, installs,
type checks and Git updates don't take this lock. Keep them separate from a
full build in the same checkout.

Ordinary failures release the lock after all running steps finish. An abrupt
exit can leave it behind. Pause new builds and check the reported PID and UTC
start time against the original terminal or job and the process tree (Task
Manager on Windows, Activity Monitor on macOS, or `ps` on Linux). Verify that
the build and its children, including npm, tsgo and Vite, have all stopped
writing in that checkout. A missing PID, old timestamp or empty lock alone
proves nothing. If unsure, use another checkout.

Once verified, rename only that checkout's `.mako-build.lock` directory to
a fresh unused name, then retry `npm run build`. Delete the renamed directory
after confirming it contains only the empty owner directory or is empty itself.

Run `node scripts/test-build-parallel.mjs` to exercise contention and recovery
with stub builds.

## Disk space

Scratch copies of the checkout, scratch builds, packaged apps, test homes and
benchmark worlds go in the Thread's scratch folder (`$MAKO_THREAD_SCRATCH_DIR`),
never the data folder (`$MAKO_THREAD_DATA_DIR`, for screenshots and reports),
and you delete them before you hand off the task. Mako removes a Thread's scratch
once it is archived, its Fin finished, or it has been quiet three days; told to
use the data folder, Fins left 175 GB there on one Mac (`thread-data/<app key>`,
which `AppDataRetention` now offers to remove in Settings › Maintenance). The
benches that write a scratch tree take `$MAKO_THREAD_SCRATCH_DIR` first. Never copy `release/` or `node_modules` by hand: one hand-made update
rehearsal copied `release/`, reached 25.6 GB and filled the disk. To rehearse
a Settings update, run `npm run test:settings-build` (`-- --as-installed-updater`
rehearses an older installed updater, which passes no `MAKO_BUILD_SOURCE`); it
removes its working folder unless given `--keep`. Builds clean up after
themselves, so keep it that way when you change them: `package-mac.mjs` keeps
the newest three packaged builds in `release/` (`scripts/lib/prune-release.mjs`),
`update:local` removes its `.local-update-*` output when it ends, and Settings
builds and `update:local` refuse to start when the disk lacks room
(`ensureBuildSpace`). A new script that writes a build or a copy removes it on
every exit path.

## Timing a cost

A check that holds code to a time budget, such as a keystroke's search over 5,000 Threads inside a 16 ms frame
(`test-palette-rank.ts`), measures the code, not the runner. Run the work once untimed so it's compiled, then time each
case several times and keep its fastest run: another process on the core, a garbage collection left by an earlier
test or the first round's compiling only ever add time, so the fastest run is the code's own cost. A percentile over
single runs measures the runner. The palette's p95 over 45 single runs, the first of them cold, read 17.6 ms on a
2-vCPU Linux runner where its median was 5.5 ms, and failed 7 times in two days with nothing else in its shard. Keep
the budget where the product needs it. When a case comes close, look at what it spends its time on: the palette's typo
pass spent half of each keystroke building a fresh distance table for each word it tried.

## Timing-safe checks outside the page

A CI runner shares its CPUs with the other checks the gate runs at once, so anything a check sends can take far longer
to arrive than it does here, and two processes' doings come in either order. The rules:

- **Wait for the receiver to say it has something before reading what it has.** `test-gate-write-hold` read what the
  conversation server's gate heard 200 ms after posting to it; a cold `fetch` reached it in about 50 ms here and in up
  to 275 ms with three busy loops per core, so the gate had sometimes heard nothing yet. It now waits for the gate's own
  call, then checks the post is still held.
- **Two processes' events aren't ordered: wait for the end state.** The watcher can hear its new child is ready while
  the old one, sent SIGTERM, is still exiting, so `test-watch-backend` reading the children once could see the old one
  still there. It now waits until only the new child runs.
- **Read a moment where it happens, not after other waits.** What a timed-out drain left must be read as the drain
  rejects. `test-native-shutdown` read it only after waiting for every child's `stopping` file, while the process
  runner's own stop sends SIGKILL 100 ms after SIGTERM, so on a starved gate the children were dead and their claims
  rightly released by then. It now reads the counts in the drain's rejection, with a drain timeout shorter than any
  step of the runner's stop. It also checks the property itself at every release: no claim is released while its
  child still runs.
- **Never raise a timeout or retry to make a check pass.** Run a changed check 30 times in a row with a busy loop per
  core before calling it fixed.

## Real models and the person's accounts

Nothing a test, probe, proof, benchmark or eval runs sends to a real model or a real harness account unless the person
opts in for that run:

```sh
MAKO_REAL_MODELS=1 npm run test:session-flows -- claude
```

Agents never set `MAKO_REAL_MODELS`, not even to see a suite refuse. They prove a change on the scripted model
(`scripts/scripted-model.ts`) in a sealed home (`sandboxed` in `scripts/harness-sandbox.ts`), and leave a real-model
run to the person. A Fin once ran `npm run test:live`, whose `test:acp-registry` part ran a Devin check on the
person's own account.

The opt-in sits where a script reaches the person or a real model (`scripts/lib/real-models.mjs`), so it holds however
the script is run, by name, in a chain or in CI:

- the person's sign-ins: `readPersonSignIns`, which every scratch home and packaged app signed in as them reads
  (`scratchHostHome`, `scratchHarnessHome`, `enterScratchHome`, `PackagedApp` without a `HOME` of its own);
- a file of their sign-in, linked into a sealed home: `personSignInFile` (Devin's `credentials.toml`);
- an API key from the shell: `shellApiKey` (`CURSOR_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and the others);
- OpenCode Zen's hosted free models: `openCodeFreeModels`.

Without the opt-in each throws before anything is sent: `<script>: refused a run signed in as the person: it sends … It
runs only with MAKO_REAL_MODELS=1 …`.
A script that is a real-model suite also calls `requireRealModels` first, so it refuses before it builds or starts
anything. In a chain beside stand-in tests it runs with `--if-real-models`, which turns the refusal into a line
(`Devin relocate: skipped, it sends two prompts to the person's Devin account (MAKO_REAL_MODELS=1 runs it)`) and lets
the chain go on: `npm run test:live` runs its stand-in parts and skips the real ones. A script whose real part is one
branch among stand-ins wraps it in `realModelsFor`, which says it skipped that part. A script that runs a harness on
the person's sign-in in their own home has no chokepoint to pass: `scripts/test-scratch-home.ts` makes it be named
there (`onTheirSignIn`) and call `requireRealModels`.

A sealed home keeps a harness off the person's accounts, but not off a hosted model that needs none: OpenCode with
nothing set answers from OpenCode Zen's free models, and a harness given a fixture key and no endpoint sends its prompt
to its provider. So the check is on where the harness's model is, at the moment it starts, in two places.

**A sealed host.** A host started with `MAKO_SEALED=1` starts a harness only when that harness's model is on this
computer and its home isn't the user's own (`packages/host/src/harnesses/sealed-launch.ts`), whatever it starts it
for: a session, a run, a utility call, a sign-in, a model list, a profile, a usage reading or a prefetch. It reaches
no account otherwise. Each harness declares two things in its definition, through the harness contract:

- `modelEndpoint`, where its model is, read from its environment, command line and settings files as the harness
  reads them: Claude's managed settings, `--settings`, and project and user settings over its environment; Codex's
  `-c` overrides, profile, `config.toml` and ChatGPT sign-in; OpenCode's every config from the user's and
  `~/.opencode` to the project's from its repository's root down, and `enabled_providers`; every URL Grok may use;
  Antigravity's key endpoint or its Google sign-in; the Cursor SDK's child, by its real path;
- `runsAs`, what it runs as: its commands' names, the real files of installs not named as its command (Claude Code's
  `versions/<version>`, Grok's `grok-<version>`), the script it is when Node runs it (Claude Code's `cli.js`, Codex's
  npm `codex.js`, a Cursor version's `index.js`, the Cursor SDK's child), the variables that name its folders, and the
  variables that sign it in.

A harness joins one list, `harnesses/harness-list.ts`, which holds what each runs as and which a script loads without
the host; where each reads its model is a table keyed by the list's ids (`harnesses/model-endpoints.ts`), as is the
host's install of each (`harnessModules`), so the compiler holds both to it. A sealed host and a script's launch guard
read each harness one way. `HarnessAccounts.launch` checks every launch, held or not, except an account read that
starts nothing (`readOnly`: Tools reading a harness's MCP or skill config), and `spawnProviderProcess`, which
starts every harness process, checks each again by what it runs as (`harnesses/sealed-spawn.ts`): by its command's
name, the real file a path to it names, or its script on Node. A one-shot, Antigravity's usage reading and Grok's
inspection are checked the same way. A launch that took an account's environment without `launch`, such as Codex's
rate-limit reading, is held there. The home check needs the home variable the system's runtime reads (`HOME`, or
`USERPROFILE` on Windows): without it a harness runs in the user's own home whatever the other says. It then checks
`HOME`, `USERPROFILE` and every harness folder variable against the user's own home. A launch must also name each
folder a harness must be told (`HarnessFolder.named`): `CODEX_HOME`, since Codex on Windows otherwise takes the
system's profile folder whatever `USERPROFILE` says, and `GROK_HOME`, which Mako's host names on every launch. That
rule holds on every system, so a script that leaves one out fails where it's written. A refused launch fails with why: `A sealed host (MAKO_SEALED=1) starts opencode only on
a model on this computer; this launch sends its prompts to OpenCode Zen's hosted free models. Point it at a
stand-in.` The variable passes through whatever starts the host (`nice`, a shell, Electron, a packaged app, `npx`),
and only the host knows which harness it starts and where that harness's model is. Every test, bench and development
world seals its hosts:

- a script that imports the launch guard itself (below) seals its host and every child it starts, Node or not. The
  guard that `.npmrc` and CI's entries load (`harness-launch-guard.mjs?seal-only`, below) seals homes and sign-ins
  but sets no `MAKO_SEALED`: a suite started only that way runs its hosts unchecked, its harnesses in sealed homes
  with no sign-in, so a hosted model that needs no account (Zen's free ones, a proxy holding a key) is still
  reachable from it. A parent that set it passes it down;
- `npm run dev:host` and `dev:desk` (`startDevHost`), `desk-iterate` (`previewEnvironment`) and `PackagedApp` seal
  theirs themselves, whatever their caller passes, so an agent trying a change in a throwaway host sends nothing to a
  hosted model, Zen's included;
- only the person's `MAKO_REAL_MODELS=1` leaves them unsealed.

A sealed host's own requests (`base/host-fetch.ts`) take no credential to another computer: `hostFetch` refuses one
with a credential in its headers (a usage reading, a reset, a utility model's call or catalog), and `accountFetch`,
for a request that signs in with a key in its body (Devin's status), refuses any. A request to a stand-in on this
computer goes, as does one with no credential. A test or development world whose host can see the person's home or
variables would otherwise read their usage, or spend, on their account.

The person's own host has no `MAKO_SEALED` and reads no model's endpoint. It pays one test of a field per launch and
per request, and one read of a variable per harness process it spawns.

**The seal: a test's process tree in a home of its own.** A harness that runs and finds no account of the person's
can't send to one, however it was started. So the launch guard (below) also seals the process tree it's loaded in
(`scripts/lib/harness-seal.mjs`), through `HOME`, which every harness finds its folders from:

- **The top.** The first guarded process makes a sealed home in the temporary folder (`mako-sealed-home-*`, its own
  `.gitconfig` with a placeholder identity, no credential helper, and `core.autocrlf` off, so a test's line ends are as
  it wrote them on every system) and takes out of its environment, once: every
  account variable (each harness's `runsAs.accountVariables`, and any `*_API_KEY`, `*_TOKEN`, `*_SECRET`, `PASSWORD`,
  `CREDENTIALS`), each harness folder and credential file that names one outside a test's folders, `ZDOTDIR`,
  `BASH_ENV`, `ENV` and `GIT_CONFIG_GLOBAL` likewise, Mako's runtime variables, `MAKO_SESSION_*`, `MAKO_CONTROL_*`
  and `SSH_AUTH_SOCK`. Then it sets `HOME` (and `USERPROFILE`, `HOMEDRIVE`/`HOMEPATH` on Windows) to the sealed home,
  and what a default can't cover: a folder a launch must name (`CODEX_HOME`, `GROK_HOME`), Claude's sign-in scope
  (`CLAUDE_SECURESTORAGE_CONFIG_DIR`), Windows' `APPDATA` and `LOCALAPPDATA`, and each `noAccount` `value` (below). It
  keeps the npm cache, Playwright's browsers and, when they exist, `~/.cargo` and `~/.rustup` (as `CARGO_HOME` and
  `RUSTUP_HOME`) where they were: a build needs its toolchain, and none of them signs a harness in. Cargo's
  `credentials.toml` can hold a crates.io token, which only `cargo publish` sends. The sealed home stands for no
  one: `readPersonSignIns()` under it reads the person's own home, and so refuses without the opt-in, rather than
  handing a proof no sign-ins; a test's stand-in person, named in `HOME`, is read as before.
- **What a test may name.** `seal.json`, beside the sealed home, records the roots (the sealed home, the temporary
  folder, `/tmp` off Windows, `MAKO_THREAD_SCRATCH_DIR`), the person's homes (the system's, `MAKO_PERSON_HOME`, and the
  top's own `HOME` when no root holds it) and their protected folders (each harness's, `Library/Keychains`, `.ssh`,
  `.npmrc`, `.aws`, Mako's `accounts` and `secrets`). A path is a test's when the deepest of these that holds it is a
  root, all compared by real path: macOS names its temporary folder `/var/…` and `/private/var/…`, and a sandbox
  realpaths its own. A person's home or protected folder deeper than a root (a fixture person in the temporary folder)
  is still theirs, and a root that is a person's home, or inside one of their protected folders, is dropped.
- **Every launch below** (`sealChild`, which `sealed(env)` applies to every child) keeps its home when it's a test's,
  else gets the sealed one. Each harness folder is then held to that home: missing, an ordinary one stays missing, so
  its default follows the launch's home; a named folder, Claude's sign-in scope and Windows' folders are derived from
  the launch's own home, never the top's, and so is one the top derived that a launch given another home kept from
  `{ ...process.env, HOME }`. Claude's scope is its `CLAUDE_CONFIG_DIR` when that is set, as each of the host's
  accounts sets one, so one account's token never lands in another's folder. A folder or file naming one outside a
  test's folders is derived again or removed. Nothing a test gave on purpose (its stand-in keys and endpoints) is
  taken out below the top. What is replaced is recorded by name in the sealed home, never its value.
- **The marker.** Every child gets `MAKO_SEALED_HOME`, even from an environment built without `MAKO_*` (`sandboxed()`),
  and trusts it only by its own folder: named as the seal names one, its real path as `seal.json` records it, this
  user's alone, with a live process holding it. Anything else makes the reader a top of its own. A shim, which runs
  with no guard, reads the same marker; with none it fails closed, its only root the temporary folder.
- **What each harness declares** (`runsAs.noAccount`, docs/adding-a-harness.md): `home` folders derived from the
  launch's home (Claude's sign-in scope, `from` its config folder), `file`s left missing or removed when they name one
  outside a test's folders (`GROK_AUTH_PATH`, `OPENCODE_DB` read from its data folder, the AWS and Google credential
  files), and `value`s every launch gets: `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, `AWS_EC2_METADATA_DISABLED=true`,
  `GCE_METADATA_HOST=127.0.0.1:9`, `CURSOR_API_KEY_FILE=/dev/null`. `npm run generate:host-inputs` writes them,
  each package's inert scripts and how a launch is known as each harness's (its commands, launchers, installs and
  scripts, as `harnesses/harness-list.ts` has them) to `scripts/lib/harness-seal.json`, which CI's gate checks is
  current, and `test:credential-seal` holds to the host's list launch by launch. So neither the seal nor telling a
  harness from anything else needs a host build: a job that hasn't built it starts `git`, `npm`, `oxlint` by its path
  or esbuild's service as with it. Only holding a harness's launch reads the host's build, which refuses it without
  one, never lets it through.
- **Passes.** A script that pushes or fetches on purpose keeps `GH_TOKEN`, `GITHUB_TOKEN` and `SSH_AUTH_SOCK` for its
  whole tree, by its file's name (`scripts/lib/seal-passes.mjs`); never a harness's or model provider's variable.
- **A summary.** CI's gate and suite shards print what the seal did, by name: the sealed home, what the top took out,
  what a launch had replaced. A shard that ran unsealed says so.
- **Opted in** (`MAKO_REAL_MODELS=1`), nothing is sealed.

**Where the guard loads.** The root `.npmrc`'s `node-options=--require=@mako/seal` loads it into every Node process
npm starts in this checkout, each worker thread it starts included (a `--require` runs in every thread, a `SHARE_ENV`
one such as ESLint's `--concurrency` makes too, where an `--import` runs on the main thread alone) (`npm run`, `npm test -w`, `npx`, `npm exec`, a nested `npm run`, a package's own script),
and a guarded process passes it on by its file to every child, Node or not, wherever the child runs. Measured, and
held by `npm run test:credential-seal`:

- **Inert scripts.** A script that only builds, lints, installs or starts the person's own app (`npm run dev`, which
  runs `web`) isn't sealed: each package's scripts are classed by what each step runs
  (`scripts/generate-harness-seal.ts`), a nested `npm run` deciding for itself, and an unknown script is a test's.
  Only the process npm started for the script is inert: the program its command names (its file, a package's program,
  or npm itself for a nested run), and that process's worker threads. A process below it inherits npm's variables,
  since the person's app passes them to every harness and shell it starts, and is sealed when it loads the guard. A
  script that imports the guard itself is sealed under any npm script. An inert process takes the `.npmrc`'s entry
  out of its `NODE_OPTIONS`, so a Node its app starts in a folder outside this checkout starts. Inside a sealed tree a
  build stays sealed. A dependency's own script (esbuild's install, as `npm ci` runs it before anything is built) is
  inert too, outside a sealed tree. A script that starts the person's app, packages or releases it must be inert, and
  the suite says so. The inert scripts today, by package:

<!-- inert-scripts: npm run generate:host-inputs writes this list (scripts/generate-harness-seal.ts) -->
- `mako`: `build`, `build:browser-extension`, `build:control-runtime`, `build:electron`, `build:screen-native`, `control:build`, `control:test`, `desk:fixture`, `desktop`, `dev`, `dev:desk`, `dev:fixtures`, `dev:host`, `dev:hot`, `format`, `generate:codex-inputs`, `generate:host-inputs`, `icons:browser`, `install:mac:local`, `lint`, `lint:rules`, `package`, `package:mac`, `package:mac:local`, `package:win`, `postinstall`, `preview`, `protocol:build`, `release`, `typecheck`, `verify:sessions`, `web`, `web:production`
- `@mako/client`: `build`
- `@mako/control`: `build`, `typecheck`
- `@mako/control-runtime`: `build`, `typecheck`
- `@mako/git`: `build`
- `@mako/host`: `build`
- `@mako/lazy`: `build`
- `@mako/protocol`: `build`
- `@mako/sessions`: `build`
- `@mako/web-client`: `build`
<!-- /inert-scripts -->

- **npm replaces `NODE_OPTIONS`.** A step that needs a Node option sets `npm_config_node_options` beside the guard
  (`release.yml`'s lint heap), and no workflow sets `NODE_OPTIONS` around npm. That setting, in the environment or
  as `--node-options=` on npm's command line, replaces the `.npmrc`'s, so one that leaves out
  `--require=@mako/seal` runs npm's scripts unsealed (limit 8).
- **Node 22.12 or later** (`engines` in package.json). The `.npmrc` loads the guard with `--require` on an ES module,
  which needs Node's `require` of ES modules: an `--import` would run on the main thread alone, and leave a
  `SHARE_ENV` worker unsealed.
- **CI's direct entries.** What a workflow starts with Node and no npm (`node scripts/ci-gate.mjs`) is past the
  `.npmrc`: each takes the guard as its first import, or is listed as starting no test
  (`scripts/lib/workflow-entries.mjs`, read from every workflow's and composite action's `run:` lines: 47 today, 23
  of them guarded). `ci-gate.mjs`, `ci-suites.mjs`, `ci-ui-warm.mjs` and `lib/run-suite.mjs` load it first, so every
  suite CI runs is sealed even if its own file doesn't. Inline Node (`node -e`, `node -p`, a heredoc) can't take an
  import; it may read and print, never start a process.
- **Package tests.** One run straight with `node` (`node packages/sessions/test/x.mjs`) is past npm. So no package
  test's static imports may reach the host's launch code (`provider-process.ts`, `provider-launch.ts`,
  `sealed-spawn.ts`), a sandbox or host-start helper, or start a harness by name (`scripts/lib/package-test-graph.mjs`);
  one that needs to belongs in scripts/. Two import a computed name, which the walk can't follow:
  `packages/sessions/test/record-locks.mjs` and `catalog-identity.mjs`.
- **Non-Node entry points.** The 25 `.sh` and `.ps1` files under scripts/ are sealed only through a Node they start
  from npm or a guarded parent. `check-codex-sandbox.sh` runs `codex --version` and `codex sandbox`, which send to no
  model. `windows-host/antigravity-accounts.ps1` is unsealed on purpose: it proves junctions in a throwaway standard
  user's own profile on a disposable runner, and starts no harness.
- **The packaged app** ignores `NODE_OPTIONS`, so no guard runs inside it. What holds there is the environment its
  guarded spawner gave it (a test's home, the `value`s, the marker), `MAKO_SEALED=1` in its host, and the shims first
  on its PATH. Development Electron takes `NODE_OPTIONS` and is guarded.

**What the seal can't close:**

1. A store opened by name past `HOME`: the login keychain stays unlocked, so a child that names it by its path reads
   its unscoped items (Cursor's `cursor-api-key`, agy's own). Claude's and Codex's names are scoped to the sealed or
   test home, which no keychain of the person's holds. On Windows, Credential Manager belongs to the logon.
2. A process that drops or restores `HOME` and starts a harness past the guard (`env -u HOME`, `env -i`, `exec -c`,
   `sudo`, `su -`), a startup or secrets file sourced by its absolute path that exports a key, or a marker copied out
   of a sealed process.
3. Machine-wide settings: Claude's managed settings, Grok's `/etc/grok`, the shells' and git's system files.
4. The data-protection keychain, which no pinned build is entitled to today.
5. Work outside the process tree: ssh, a running tmux server, launchd and `open -a` (the packaged app's LaunchServices
   start in `test-packaged-startup.mjs`, where only `MAKO_SEALED` in its host holds), IPC to the person's host by an
   explicit socket path, a proxy holding a key, and Azure's instance metadata.
6. A key the test holds itself, or one in the working folder's project settings (an untracked
   `.claude/settings.local.json`, `opencode.json`, `.env`).
7. A Node entry point started outside npm and any guarded process: a bare `node file` or `tsx file` from a shell, a
   package test run through one of its two computed imports, a `.sh` or `.ps1` that starts Node outside npm, or
   anything run outside this checkout, where its `.npmrc` isn't read.
8. npm's own `node-options` setting given in the environment (`npm_config_node_options`) or on its command line
   (`--node-options=`): npm takes it over the project's `.npmrc`, so the scripts it runs load no guard unless the
   setting names `--require=@mako/seal` itself. A script that imports the guard itself is still sealed.

On Linux, whether the keyring libraries refuse the `disabled:` session bus rather than start one is proven there; on
Windows, the seal is proven on CI's runners (`host-windows.yml`, `cross-platform.yml`).

**The launch guard**, for a harness CLI a script starts itself, with no host between. Every script that can start a
harness or a host loads `scripts/lib/harness-launch-guard.mjs`, itself or through the sealed-run helpers
(`harness-sandbox.ts`, `sealed-drivers.ts`, `scripted-model.ts`, `scripted-harness-env.ts`, `harness-binaries.ts`,
`scratch-harness-home.ts`, `lib/proof-host.ts`). It needs the host built (`npm run -s build -w @mako/host`): it reads
each harness's `runsAs` and `modelEndpoint` from it, and says so if it isn't. A launch is refused unless its model is
on this computer and it runs outside the person's own home (their `HOME` or `USERPROFILE`, or a harness's folder in
it such as `CODEX_HOME=~/.codex`), where a URL on this computer may still be a proxy to their account or a local model
they keep: `<script>: refused starting opencode (opencode run hi) with no stand-in for its model (pointNowhere or
pointAt in scripts/scripted-harness-env.ts sets one): it sends prompts to OpenCode Zen's hosted free models, which
isn't on this computer. …`, on stderr as well as thrown, so code that reads a failed start as an answer can't hide it.
It holds a launch in two places (`scripts/lib/harness-launch-check.mjs`):

- **Shims, for a harness started by name from anything.** Every child of a guarded process finds a folder of shims
  first on its PATH, one per harness's command (a shell script, or a batch file on Windows). A shell's line, `env`,
  `nice`, `timeout`, `nohup`, `xargs`, `find -exec`, `script`, Python's `os.system`, Perl's `exec`, `eval`, a command in
  a variable, `$(which claude)`, PowerShell or a `.ps1` all find the shim, which checks the launch as it was given and
  then runs the next of that name on the PATH (`scripts/lib/harness-shim.mjs`), keeping the process on POSIX. There is
  one folder of shims per PATH, made once in the temporary folder for this checkout and Node; a shim never runs another,
  nor a link to one, and a folder by that name that isn't this user's alone (another user may make one first in a
  shared temporary folder) is never used: a folder of its own is made under a name nobody could guess. The folder is
  named for everything in it, so a changed shim is a new folder, never an older checkout's reused. The host's own
  lookup of a program (`resolveExecutable`, `findExecutable`) takes a shim for an installed harness only when a
  program of its name comes after it on the PATH, and then returns the shim, so a launch still goes through it; a shim
  named by its path (a harness's lookup that hands its find to the launch) is what runs. A child given an
  environment with no PATH (`{ env: { HOME } }`) gets the shims before the folders its shell would search without one
  (`/usr/local/bin`, `/usr/bin`, `/bin`), and not the working folder, which a shell's own default has too. On Windows,
  where an environment may hold its PATH as both `Path` and `PATH` and Node keeps one, each is sealed. A harness's
  name is any its installers give it: `agent` is Cursor's and Grok's both, and the file it links to says whose. A
  program that starts a harness given its first argument is held then alone (`runsAs.launchers`): Cursor's installer
  puts a `cursor` on the PATH that runs its agent for `cursor agent`, and given anything else it's the editor's. A
  path to a link of another name to it (`cur agent`) is held by the file the link names.
- **Shell startup files.** A shell's startup files can put other folders before the shims: the person's `~/.zshrc`
  and `~/.zprofile` put the folders their harnesses install in first (`~/.local/bin`, `~/.opencode/bin`, `~/.grok/bin`,
  nvm's), a login shell's `path_helper` puts `/usr/local/bin` first, where npm and Homebrew on Intel put CLIs, and
  `~/.zshrc` may hold an alias for a harness by its path. So zsh is given the guard's own `ZDOTDIR` and bash its own
  `BASH_ENV`: each of those startup files runs the person's own, then puts the shims first again and drops an alias by
  a harness's name. A function by each harness's name, which bash and macOS's `sh` take from the environment and zsh
  from the guard's files, runs its shim whatever a line does to the PATH (`PATH=dir:$PATH claude`).
- **In process, for what a shim can't see.** A launch this process makes by a harness's path (through `child_process`,
  or the bindings it uses reached directly: `process.binding("spawn_sync")` and `process.binding("process_wrap")`'s
  `Process`), Node running a harness's script (Claude Code's `cli.js`, the Cursor SDK's child, which takes no
  `NODE_OPTIONS`), or inline Node that runs a harness's executable (Mako's ConPTY bridge on Windows). Every child, a
  binding's too, takes the guard in `NODE_OPTIONS`, and `MAKO_SEALED` when this process has it, so Node anywhere below is held the same way. A
  harness Node runs as a script, or loads in a process of its own (`node -e 'require(…/cli.js)'`, a loader script that
  imports it, CommonJS that tsx compiles), is checked as it loads.
- **Worker threads.** Each worker a guarded process starts loads the guard before its own code, however the process
  loaded it: from the `NODE_OPTIONS` of the environment the worker is given (`--require`, as `--import` runs on a
  main thread alone). Never by an `execArgv` of the guard's: Node refuses V8 and process-wide flags in one given (the
  host runs with `HOST_NODE_OPTIONS`), and drops them quietly only when a worker inherits them, so a worker keeps the
  flags and the module type it would have had. Node takes a process-wide option in a worker's `NODE_OPTIONS`
  (`--use-openssl-ca`) only when they read as its parent's, so a worker given the process's own puts the guard in the
  process's too, for good: a write that only ever adds it and is never undone, so threads sharing the environment
  can't undo one another's. A worker given an environment of its own gets it sealed as a child's is, the marker
  included, so its guard joins its thread's seal rather than making one (on Windows, given no `TEMP`, it had no
  temporary folder to make one in). A child still gets them without it, and takes the guard as a process does. A worker that
  shares the process's environment (`SHARE_ENV`) and its options, given no `execArgv`, can't be given the guard unless
  the process started with it (npm's `--require`), and is refused elsewhere: ESLint's `--concurrency` started by npm
  runs, and in a process that got the guard any other way it is refused; an environment that isn't one is Node's to
  refuse.

The guard catches a script's mistakes; it isn't a sandbox, and a script that means to get past it can. What none of
these sees, and isn't held by the guard, each left because it takes a deliberate step or a shell no script here uses.
A host anywhere below is still sealed.

- A line that changes its PATH (`PATH=dir:$PATH`, zsh's `path=(…)`, `env -P dir`, `env -S 'PATH=…'`) and then starts
  a harness through any program that runs its argument (`exec`, `exec -a`, `command`, `env`, `xargs`, `nohup`, `nice`,
  `timeout`, `caffeinate`, Perl, Python): these look past the guard's function, and holding them would mean knowing
  every program that runs another.
- A shell that reads none of the guard's startup files, whose own or a line before puts a harness folder first:
  Linux's `sh` (dash) and ksh, which name no startup file a variable can put first except an interactive one's `ENV`;
  tcsh and csh (`.tcshrc`, `.cshrc`); fish; PowerShell's profile; and `zsh -f` or `zsh --emulate sh`, which read none
  by choice. A script here starts PowerShell with `-NoProfile`.
- An interactive bash's alias for a harness from `~/.bashrc`: an alias comes before a function, and `BASH_ENV`, the
  file the guard can name, isn't read by an interactive bash.
- A shell under `env -i`: it searches its own default folders, `/usr/local/bin` and the working folder among them,
  and nothing between it and the guard sees its environment. (Node's child given no PATH gets the shims, above.)
- A harness started through a process this one didn't start: `ssh` to any computer, this one too, runs it from sshd's
  environment, and a tmux server already running starts a new session's commands from its own. The guard holds the
  `ssh` or `tmux` it starts, not what they hand on.
- A program that isn't Node starting a harness by its full path, or a harness's script run on bun or deno: the shims
  only see a name, and holding a path means holding the program, which only an OS sandbox could.
- A hard link or a copy of a harness's file under another name, outside its install's folder: a file is known by its
  real path and name, and knowing one by its contents would mean reading every program a script starts. Nor a
  symbolic link of another name started by that name from a shell, which no shim has; nor `cursor` given a flag
  before `agent`, or Cursor's editor run on its own `cli.js agent`, which take a call no script here makes.
- On Windows, a native program that starts a harness's `.exe` by name: Windows finds an `.exe` before a batch file,
  and as with a full path, only an OS sandbox could hold it.
- In a guarded Node process: a static `import` of a harness's script in a script whose first import is the guard
  (ES modules load the whole graph before the guard runs; it's held when the guard comes through `NODE_OPTIONS`, as in
  every child); a harness's script run through a link of another name under `--preserve-symlinks`; and its source
  run with `new Function` or `vm`. A loader sees a module by its file, and these never name one.

An advisory lint, `npm run check:real-model-reach`, warns about the common forms of the first and fourth of these in the
repository's own scripts and npm scripts: a line that changes its PATH (`PATH=`, zsh's `path=(…)`, `env -i`, `-P` or
`-S`, `unset PATH`, fish's `set -x PATH`, PowerShell's `$env:PATH =`, Python's `os.environ['PATH'] =`) and names a
harness. It reads common spellings, not every way a shell can spell one, and CI never runs it: what holds at run time
is the seal and the guard. A workflow's steps run in CI's own shell, which the guard never runs under.

`pointAt` points each harness at a scripted model; a run that sends no prompt (listing servers, reading hooks,
generating a schema) points it nowhere with `pointNowhere`, a closed port on this computer, so a prompt it sent anyway
would go nowhere. A test's stand-in for a harness must also win over Mako's own copies: a shell Mako opened sets
`MAKO_HARNESS_BUILDS`, whose copies come before `PATH`, so a test that puts its stand-in on `PATH` unsets it.
`--version` and `--help` start anyway, and so does a script a test wrote into the temporary folder in a harness's name,
its own stand-in, except for what it runs: a stand-in that runs a harness's own binary by its path is that harness. An
OpenCode stand-in's config comes from `openCodeStandIn` (`scripts/scripted-harness-env.ts`), which enables the
stand-in's provider alone and names its small model there: with another provider left on, Zen's among them, the
session's title or a model OpenCode picks goes there instead. The guard and a sealed host refuse a config that enables
a provider with no base URL on this computer, or names a model on a provider it doesn't enable.

A child given a home of its own (a sealed home, a throwaway host, a bench's world, a packaged app with its own `HOME`)
takes none of the shell's account variables: its environment starts from `withoutAccounts`
(`scripts/lib/account-variables.mjs`), the one list (each harness's keys and tokens, Google's, Vertex's, OpenRouter's,
Groq's, AWS's, Azure's and any `*_API_KEY` or `*_TOKEN`), never the shell's whole environment or a list of the
script's own, nor the shell's folders under the person's home that a harness or an installer writes in (a harness's
own, as `CODEX_HOME` or `GROK_HOME`, XDG's, npm's): each harness finds its folder in the home the child is given
(`withoutHomeFolders`). A packaged app doesn't take the guard through `NODE_OPTIONS` (Electron ignores it once packaged); its
host is sealed through `MAKO_SEALED`, and it runs on the person's sign-ins only through `readPersonSignIns`, which
refuses the person's home however it is named: through a link, or in another case on macOS.

The guard costs a script's launches little: a guarded Node process reads the host's list of harnesses once, and checks
each module it loads against the harnesses' script paths; one that starts no harness costs a name lookup, and the file
system is read only for a harness's name, Node or a path, whose real file is then read. A harness started by name
through a shim costs one Node start for the check. A zsh or bash a guarded script starts reads one startup file of the
guard's per stage, with no process of its own. A sealed host pays one settings read per harness launch, on a path that
starts a process anyway.

`npm run test:real-model-guard` (in the pull request gate) holds the mechanism by running it, never by reading which
files do what. The guard refuses and skips as it says, and each chokepoint refuses before it makes or reads anything.
Each harness is refused with nothing pointing it at a stand-in, by name or path from Node and by name from a shell, and
starts once `pointAt` points it at one. Each other way of starting one the guard knows of is refused; a probe of a
program the computer lacks is counted as not run. Each reader holds the cases a reader once got wrong. A harness is held:
- after a shell's startup files put its folder first (a home whose every startup file does, and an alias);
- by its install's real file or a symbolic link of any name to it (Grok's `agent` as Grok, Cursor's as Cursor), and as
  `cursor agent`;
- by its script loaded in a process of its own or a worker thread;
- through either spawn binding from a process or a worker (whose child is sealed);
- from a worker of a process run with V8 and process-wide flags, or given an `execArgv` of its own;
- from a child given no PATH or two cases of it, and without a folder it must be told.

A sealed host refuses each harness on a hosted model or in the user's own home, sends no credential to another
computer, reads a session's, a native run's and a utility call's launch end to end, and reaches no account through a
launch with no holder or a harness process it spawns. It runs on Windows too: `npx tsx scripts/test-real-model-guard.ts`.

What would reach a real model if the seal weren't there is the advisory lint's (`npm run check:real-model-reach`, run
by hand, never by CI, always exit 0). It warns about:
- a file that sets `MAKO_REAL_MODELS`, which only the person sets, on the command line of a run of their own;
- an OpenCode provider config written by hand rather than with `openCodeStandIn`;
- the PATH lines above;
- code a script writes for Node that imports a bare path, which Windows reads as a URL;
- a host file that gathers several harnesses outside `harness-list.ts`;
- a helper that starts a host without sealing it.

Its few named files are the ones that show or implement what a rule looks for. No CI job runs a real model.

## Testing a host or desk change

Test a change to the host or the desk on a throwaway host, never on the person's: the host they run is running
their agents, and restarting it, attaching to it or starting another host on its data disturbs them.

```sh
npm run dev:host                      # a throwaway host; restarts on every host edit
npm run dev:desk                      # the same host, with the desk as a web page on it
npm run dev:host -- --name second     # any number side by side, one name each
npm run dev:host -- --once            # start, print, stop: a check that it starts
```

`dev:host` prints the host's socket and data root, then a line for each edit to `packages/host/src` or a package
the host imports, saying how long the restart took, and what the type check found. `dev:desk` prints the page's
address: the Thread's fourth port inside Mako (`--port` or `DEV_DESK_PORT` for another), on the Thread's own host
name. Renderer edits reach the page through Vite; host edits restart the host and the page reconnects. Ctrl+C stops
the host and removes its root; `--keep` leaves it to look at. Call the host as a window does with
`startDevHost(...).call` (`scripts/lib/dev-host.mjs`), or read it with
`node packages/host/dist/mako-host.js inspect --data-root <data>`.

What a throwaway host shares with the person's host, and with other throwaway hosts: nothing.

- **Its root** is `$MAKO_THREAD_SCRATCH_DIR/mako-dev-hosts/<name>` (the system's temporary folder outside Mako),
  outside the application-data folder, which makes it an isolated host (`HostEnvironment.isolated`): its Thread
  store, secrets, accounts, attribution and catalog are in its data root, and it starts no shared catalog reader and
  no login sync.
- **Its socket or Windows pipe and its locks** are named after its data root.
- **Its home** is a scratch one in its root, so the harnesses it starts read and write none of the person's
  sessions, settings or sign-ins, and a Mac's login keychain isn't reachable from it. Its secrets are sealed with a
  key file in its root (`MAKO_SECRET_KEY_FILE`).
- **Its environment** has none of the launch variables of the host a Fin runs under (`MAKO_*`), no account variable
  (`withoutAccounts`) and no cloud. It is signed in nowhere, so it has no device identity and no device links.
- **It is sealed** (`MAKO_SEALED=1`): it starts a harness only on a stand-in model on this computer, so a Thread
  started in it to try a change sends nothing to a hosted model. Point a harness at the scripted model (`pointAt` in
  `scripts/scripted-harness-env.ts`) to run a turn; only the person's `MAKO_REAL_MODELS=1` unseals it.
- **Its lifetime** is its launcher's: the launcher holds the host's lease, and a launcher that is killed leaves a
  host that stops itself 15 seconds later; the next start of the same name removes what it left.

`npm run test:dev-host` holds all of this: two throwaway hosts beside each other under a launcher whose environment
names another host, sharing no socket, root, home, process or preference.

It is fast because it waits for nothing a host doesn't need to run:

- **No Electron build.** A host is Node; the desk needs only the host and the renderer, which Vite compiles.
  `npm run build:electron` took 11 to 38 s even with nothing to rebuild.
- **No type check before the restart.** The host compiles with `verbatimModuleSyntax` and `erasableSyntaxOnly`, so
  each changed file is transpiled alone (`scripts/lib/host-build.mjs`), byte for byte what tsgo writes, in
  milliseconds. tsgo took 1 to 1.5 s for an edit inside a function and 15.5 s for one that changed an exported type.
  The type check runs beside the new host and reports when it's done. The packages the host imports go through
  `tsgo -b`, only when one of them changed.
- **Bundled as the packaged app is** (`scripts/bundle-main.mjs`, incrementally). Unbundled, a start spends most of
  its time resolving and reading ~1,500 modules. `--unbundled` runs the package's own modules.
- **One compile cache** for every throwaway host of the checkout (`MAKO_COMPILE_CACHE_DIR`); with a cold one in each
  new root, a start took 9 to 13 s.
- **Nothing of the person's to read.** The fixture desk discovers the person's real catalog: 31.5 s for 5,762
  sessions on 2026-12-22.
- **Vite's prebundled dependencies are kept** between runs, and the page's modules are transformed while the host
  starts.
- **The page is one bundle** (Vite's `experimental.bundledDev`), not ~1,130 modules each asked for on its own: a
  browser with nothing cached drew the rail 0.6 s after asking for the page instead of 1.5 to 2.5 s. Edits still
  arrive as hot updates. `--unbundled-page` serves the modules one by one.

`npm run bench:dev-loop` measures it: from the command to a usable host, and real edits to host sources from the
save to the restarted host answering (`-- --desk` for the desk, drawn in headless Chromium). On 2026-12-22, on an
M3 Max at load average 30 to 40 from other Threads' builds, each pair measured back to back. "Before" is
`npm run build:electron` and a host started on a new data root, until it answers a window's first call:

| | Before | Throwaway host |
|---|---|---|
| Host edit inside a function, to a usable host | 6.0 to 22.8 s, median 22.0 s | 1.3 to 2.5 s, median 1.4 s |
| Host edit to an exported type, to a usable host | 13.5 to 24.3 s, median 18.1 s | 1.2 to 2.3 s, median 1.7 s |
| Command to a usable host | `build:electron` with nothing to build, 11 to 15 s, then 2.4 to 9.1 s | 2.2 to 3.7 s |
| Command to the desk drawn | `desk:fixture` 14.8 s with the build current, 66 s with a build to do | 5.8 to 14.1 s |
| Host edit to the open desk answering | `build:electron`, then the fixture host replaced | 2.3 to 6.8 s |

The same bench on a Windows 11 PC and in a Linux container (Debian 12 on arm64, `node:24`, on that Mac), from a fresh
clone of the branch; "before" wasn't measured there:

| | Windows | Linux |
|---|---|---|
| Host edit inside a function, to a usable host | 2.3 to 2.6 s, median 2.4 s | 2.2 to 3.7 s, median 3.3 s |
| Host edit to an exported type, to a usable host | 2.5 s each time | 2.2 to 2.7 s, median 2.2 s |
| Command to a usable host | 3.5 s; 9.2 s in a clone that never built the host | 7.3 s; 14.5 s in a clone that never built the host |
| Command to the desk drawn | 14.6 s | 10.1 s |
| Host edit to the open desk answering | 2.6 to 3.1 s | 2.1 to 3.0 s |

In a clone that never built the host, the first start builds it and the packages it imports with one `tsgo -b`
(8 to 13 s above); every start after that takes the quick path.

Use `npm run desk:fixture` to look at the person's real Threads without being able to change them, and
`scripts/desk-iterate.mjs` (below) for an Electron window.

## Working on the UI

For a Mac desktop preview with hot updates, see [Desktop iteration](desktop-iteration.md).
Its explicit `--shared` mode requires an already running host and leaves its
lifecycle to the installed desk.

`npm run dev` (or `npm run web`) attaches a local web UI to the `dev` profile's
persistent host, starting it if absent; `npm run desktop` attaches a desktop
client to that same host. The installed app runs its own host on the default
profile, so a development restart never drops the desk you work in and an
in-app install never closes a development session. Pass `--shared` to attach
development clients to the installed app's host on purpose. The host owns
provider processes and journals; closing every client or stopping Vite does not
terminate agents. Open Vite's URL without `?mock` for normal UI verification.
Opening a thread does not start an agent; sending a prompt does. `MAKO_PROFILE`
or `--sandbox` explicitly selects another separate host. Never silently create a
second host when attachment fails. Only the installed app, `dev` and a fixture desk
share the person's `~/.mako` (`userRootFor`); a `--sandbox` desk or any other named
profile keeps its Threads, ledger, secrets and settings in its own data root, so a
proof or a check run on one leaves nothing in the person's.

To look at the interface without being able to change anything, run
`npm run desk:fixture`. It serves a web page on a `fixture-<checkout>` profile,
starts no desktop window, and its host refuses every host call outside
`packages/host/src/contracts/fixture-desk-policy.ts` from every client: the page proxy,
Electron windows on its socket, and its own hidden desk windows that agents
drive. Writes, provider calls, git and unknown calls fail with
`fixture-refused` before their arguments are parsed. It still reads the real
conversation catalog, so real titles and transcripts appear. Below the host
calls, the shared Thread store, session ledger and archive are constructed
`readOnly`, and the host hands its harnesses strict `NativeStores`
(`packages/sessions/src/read-only-sqlite.ts`, carried as `HarnessContext.stores`
and as `strictStores` into the usage worker and the Cursor and OpenCode child
isolates), so every harness database opens read-only and every removal
throws `ReadOnlyStoreError`. While a writer has a database open it is read
`mode=ro&readonly_shm=1`, so the main file and `-shm` are held read-only and
commits stay visible; SQLite always opens `-wal` read-write but this
connection never writes it. With no writer it is read `immutable` and
reopened once the file changes. A `dev` desk changes real conversations and
settings. `npm run test:person-stores` holds that a fixture desk, a `--sandbox`
desk and a proof's profile leave the person's `~/.mako` byte for byte as it was,
in a scratch home that `MAKO_PERSON_HOME` makes stand for the person's. In any
other home a test or proof made, every profile shares that home's `~/.mako`, as a
proof of the sync reader needs; packaging's startup check
(`scripts/test-packaged-startup.mjs`) fails if its run left a row in the person's
session ledger.

`?mock&app=<scene>` opens the mock desk on a scene of its own (`src/dev/mock-bridge.ts`). A few speak for a host
reading the account's list again after it missed an update (a repair), for checking what a window does while its reads
are refused and once they aren't (`npm run test:read-again`):

- `?mock&cloud=signed-in&app=away-device&missing-chart` gives the chart in “Trace the slow checkout”
  a missing copy on its first read. Try again in the row or call `window.awayScene.repaired()`
  to see it load without reopening the Thread.
- `?mock&app=away-device&repairing`: another device's Threads whose file reads (a chart in one, a page and a table in
  another) are refused until `window.awayScene.repaired()` says the repair completed.
- `?mock&app=long-thread&repairing`: a long Thread whose every read after its first view is refused until
  `window.longScene.repaired()`. `window.longScene.repair()` begins one later, and `window.longScene.restarted()` ends
  one as a restart of this desk's host does, naming nothing; `window.longScene.batch()` sends a batch of the Thread's,
  and `window.longScene.gap()` moves it on two revisions and sends only the second's batch, which a window holding its
  view can't merge (it returns the revision). `&release` has the window let go of its turns past 64 KB, so a turn
  scrolled back to is read again.
- In both, `stall()` (`window.awayScene.stall()`, `window.longScene.stall()`) says the host's read of the list ended
  with the repair incomplete, and each read meanwhile reads the list again and stalls again, until `heal()`: then the
  next read completes the repair, names what was refused, and is answered.

A UI test that esbuild bundles for Node (`esbuild scripts/test-<name>.tsx --bundle ...`) is built with `--splitting`
into its own `--outdir`, as the desk's own build is. Without it, every `import()` the rendered components reach, such
as each piece in `src/desk/pieces.ts`, is inlined, and the external imports inside are hoisted to the bundle's top: the
file viewer's `pdfjs-dist/...?url` worker then fails to load in Node before the test runs a line. Split, those pieces
stay in chunks Node loads only when the test asks for one.

### Chromium-only APIs

The desk runs in Chromium in the app and in any browser through the web client, Safari included. WebKit has no
`requestIdleCallback` and no `scheduler.postTask`, and a bare call threw on the first frame: the desk drew "Something
in the interface broke" in Safari and in a WKWebView. Schedule idle and visible-priority work through `whenIdle` and
`postTask` in `src/lib/idle.ts`, which fall back to a short task; ESLint's `no-restricted-globals` and
`no-restricted-properties` refuse the bare names everywhere else under `src/`. `npm run test:desk-webkit` (macOS)
builds the mock desk and loads it in a WKWebView, and fails if it draws the error screen instead of a Thread.

### Trace a request across computers

Find the same `correlationId` across the calling host, any relay and the host that
answered. Use the UUID from the affected operation. A conversation ID can span
many requests. The host keeps a caller's non-UUID correlation value on the wire
but omits it from structured log fields, including live log subscriptions.

Run this locally with the logs you have permission to inspect. Supply each
desktop's current or rotated log and any available newline-delimited JSON
records as separate files, in any order.

```sh
node scripts/trace-request.mjs "$request_id" viewer.log owner.log relay.jsonl
```

The command reads files without contacting a service. It numbers inputs from
one, selects exact IDs and prints known diagnostic codes and counters only.
It leaves out messages, file names, request bodies and unrecognized values.
The first 1,000 matches in input order are sorted by reported time. JSON
records with no `at` or `timestamp` appear last. Use ISO timestamps or epoch
milliseconds. Clocks can disagree. Use attempt numbers and local durations to
interpret the sequence. Exit code 1 means no match and 2 means invalid arguments
or an unreadable input. Rotation, sampling, older versions and a direct connection
can all leave gaps. Never repeat an uncertain action based on a missing line.
Test with `node --test scripts/test-trace-request.mjs`.

The host keeps its own log at `<data root>/logs/host.log` (`packages/host/src/base/host-log.ts`,
rotated at 4 MiB into compressed files kept 14 days within 96 MB, `docs/tracing.md`) because it is spawned detached
with its stdio ignored. `npm run trace -- <id>` follows an id through it and the person's paired devices' logs.
Every provider spawn, startup step, refused setting, failed prompt and exit is one
line; `console.warn`/`console.error` are mirrored; crash reports add a summary
line; Settings > Diagnostics reveals the file. Lines are published on
`mako:host-log`; `host-main.ts` keeps them (`installHostLog`), and a test that
wants them opens a log and calls `keepHostLog`. Fields are explicit and stderr
tails are scrubbed of bearer tokens: never log an environment, a header list or
a request body. ACP startup is bounded by silence, not a fixed budget
(`packages/host/src/harnesses/provider-startup.ts`): a step fails after 20 s without any stdout or
stderr from the process, after 120 s regardless, or at once when the process
exits, and the error names the step, what had already finished and whether the
process is alive. Grok once answered `initialize` in 150 ms and then sat silent
for 19 s inside `session/new`; the old fixed 20 s budget killed it while a
provider still connecting MCP servers one notification at a time would have
been killed too. A failed request offers Send again in its recovery details and
keeps the failed record. JSON-RPC error `data` reaches user-facing messages
through `errorMessage`; "Invalid params" alone once hid "Unknown model config
option: effort". In a running ACP session only the current model's unreported
options are fixed; another model's catalog options stay editable because
choosing it switches the session. Every provider process the host spawns (ACP
agents, the Codex app-server, the Claude SDK CLI) is recorded in
`runtime/provider-children.json` under the data root and removed on exit; the
next host reaps what an earlier host left, but only a pid that still runs the
recorded executable and started when the record says (`provider-children.ts`),
with its process group, by SIGTERM and then SIGKILL,
because a killed or replaced host never reaches `stopAcp()` and four idle
cursor-agent processes from three earlier hosts were once found a day later.
A host that stops leaves none running: discovery ends its queries and refuses
any asked after (`DiscoveryProcesses.stop`), and once every owner has stopped
its own, whatever is still recorded gets SIGTERM, then SIGKILL, with its process
group (`ProviderChildren.end`). A Grok sign-in check asked as a host began
stopping once spawned after it and went on writing into a test's scratch home
while the test removed it. A test removes a scratch folder with `removeScratch`
(`scripts/lib/scratch-processes.mjs`), which waits for whatever still runs there
and names it instead of flaking; `test-isolated-host.mjs` asserts none is left.
Mako-owned Node children use `headlessNodeExecutable` (`headless-node.ts`):
on macOS it selects Electron's bundled Helper, whose `LSUIElement` policy
keeps each Cursor SDK process, managed MCP server, browser native host and
daemon out of the Dock. Never launch a headless script through the main
Mako/Electron executable when the Helper is available.
Every harness process (agents, app servers, SDK children, model discovery)
starts through `spawnProviderProcess` (`harnesses/provider-process.ts`), which
refuses a folder that no longer exists with `MissingWorkingDirectoryError`
before spawning. Node reports that case only as `ENOENT` on the executable, and
a picker left open on a deleted worktree once retried Claude discovery there every
two minutes; discovery in a missing folder lists the account's models instead.
Inside the Cursor SDK child, a shell whose remembered folder was deleted
(`cd x`, then `rm -rf x`) made SDK 1.0.31 throw an unobserved `spawn /bin/zsh
ENOENT` rejection that ended the turn with exit code 70. Even with that
rejection tolerated, every later shell call failed. `shell-folder.ts` turns such a call
into a refusal naming both folders and moves the shell to the workspace. The
child logs spawn-failure and abort rejections instead of exiting, and the
`WriteIterableClosedError` a failed exec's unawaited write to its closed
stream rejects with (in SDK 1.0.35 and 1.0.40); any other rejection is still
fatal.
`test-provider-startup.ts`, `test-provider-process.ts`,
`test-cursor-shell-folder.ts`, `test-host-log.ts`, `test-provider-children.ts`
and `test-composer-settings.ts` cover these.

When the host closes for a restart, install or quit it answers every pending
call with `host-restarting` (`packages/host/src/contracts/host-connection.ts`) instead of
resetting the connection. The client turns that, and a dropped socket, into
`RuntimeDisconnectedError`; `packages/host/src/contracts/host-call-recovery.ts`
repeats a call once a host is there to take it (the same one, shown alive, or
the one the event stream reattached to) according to one table,
`packages/host/src/contracts/host-call-policy.ts`: `read` channels change nothing;
`replay` channels are mutations the host settles by a caller-minted id (a
request, conversation, transfer, action or fork id) or whose repeat reaches
the same end state (cancel, close, set a mode), so the host answers a repeat
with the first acceptance and never starts the work twice; everything else
is `never` (a commit, a push, shell input) and only the user decides. A
replay travels as `attempt: 2` in `RuntimeCallSchema` and the host logs it
under `rpc`. Add a channel to `replay` only after reading its handler: it
must return the first acceptance for a repeated id and refuse a repeated id
whose content differs. A send the outage swallowed is kept staged as
`unconfirmed` and re-issued from `reconnect()` under the same id
(`replayUnconfirmedPrompts`), so "Delivery unconfirmed" is reserved for a
host that died with the turn, never for a dropped socket. The renderer
treats the disconnect as the reconnect banner (`HOST_OUTAGE_MESSAGE`), not a
toast. `test-runtime-recovery.ts` covers the table and the second attempt.

A window's connection status follows its event stream, never one call
(`HostLiveness`, `packages/host/src/contracts/host-liveness.ts`, used by
`client-main.ts` and the web bridge). The stream is open while the host runs
and carries a heartbeat every 15 s, so the reconnect banner goes up when it
ends and comes down on the next `ready`, or as soon as the same stream is
heard again. A dropped call with the stream open asks the host's `/health`
and listens to the stream; either answering keeps the window connected and
the call is repeated at once, and only no host at the socket or 35 s of
silence raises the banner. A call that waits past its deadline is
`HostCallTimeoutError`: slow, never a disconnect, never repeated, and
`unconfirmed` for a mutation. Every request to the host opens its own
connection (`agent: false`): on 2026-10-30 a window kept the banner while its
host streamed on, because the host, its event loop held past its five-second
keep-alive, closed a pooled connection a read had just been written to, and
the reset read as the host leaving. `test-host-liveness.ts` covers these.

Switching back to a Thread while a snapshot is in flight shares the read.
If it times out or disconnects and the Thread is still on screen, the new
open gets one read of its own. A second failure leaves Try again with the
transcript. An in-order batch that brings the transcript current also retires
the retry. Batches waiting on a gap still need the snapshot. These are reads
only (`test-live-refresh.ts`).

Every `live-batch` and `LiveSummary` carries the host's `epoch`, minted per
`LiveConversations` instance: its start on its data root (`g<generation>.<root>.…`,
`takeHostStart`, one past the last, kept on disk before it's used), or, from a
build before starts, none. On a cloud machine the root is made from the machine
runtime its agent started the host as (`MAKO_MACHINE_RUNTIME_ID`) and kept only
for that runtime: a host started on a machine restored or forked from another's
disk never says that one's epochs, however alike their randomness, so it never
takes a resend meant for the lost host as its own (`live-resend.ts`). A copy
made from a memory snapshot still runs the copied host, under the copied epoch,
until its agent starts it again as the copy's own runtime at its boot. What keeps
resends from it meanwhile is its agent: it unlinks the host (`unlink`) once it
notices the copy, at its next identity check (every 100 ms), and the copy holds
only the copied machine's credential, which links no longer once a newer
generation of that machine runs. A record's
rename is made durable too, so a power loss never brings back the start before.
Revisions climb within one epoch, but a recovering
host rewrites what it reopens at the same revision and two hosts never share a
counter, so `live-recovery.ts` merges a batch onto held state only within the
epoch, and orders what hosts said by their start, then revision (`olderThan`),
never by a clock. A reply whose order can't be established (a build before
starts, another data root) never replaces what the window holds: the current
host is read afresh. A batch of another start buffers and takes a snapshot;
after it, what waited goes on if it's of a newer start or of the one the stream
last said, and is otherwise past: replayed, it would ask the new host for a
snapshot in its numbering forever (a window once reread one conversation every
280 ms for an hour after a restart). An unstamped batch (an older host) still
applies by revision. `test-prompt-delivery.tsx` covers both.

A read's answer of a start the stream left while it was out, one it can't place
against the start of the stream's last batch (a restart on a data root whose
record was lost), is taken by its caller as any answer is (a start's is still
adopted), but its take doesn't say that start is current (`takeLeft`). It used
to: a second late answer of the old start then dropped the stream's waiting
batches as past, so asks the restarted host sent were never shown. The batches
wait instead, and read the restarted host. `test-ask-notices.ts` drives it:
answers at and past the read's record, a start's read, a failed read on record,
a stray batch of a start never said again, and a restart on the same root.

What reaches the window about a live conversation goes through one door,
`receiveLive` (`src/state/live-door.ts`): a batch, one that waited on a
snapshot, a listing or a reconnect's summaries, an unlisting, its owner's
connection, a move's, a return's or a continue's step, a snapshot (a read's or
an action's answer) and a history page. What its host says unasked goes on the
record of every read of it out (`moved`, `heard`), so no answer of a read
speaks for what came after it was asked. The person closing a conversation is
no word of its host's, so it goes on that record itself (`closeLive`). Three
kinds of read are answered for nothing held, where a late answer used to bring
the closed Session back, its asks with it: a read of it still out when they
close it; one out that names no conversation (a Thread opened by its path, the
rewinds a host recovers); and one keyed by another conversation, when either
answer turns out to be of it. The closed read is no longer the Session's read
in flight (`closeLiveConversation`), and what was asked again of it goes with
it. So once the Session is listed or opened again, every reader goes on as if
no read were out: an open or a return to it reads the Session itself, a batch
merges on the listed row, and a reread or a fresh read goes out. The closed
read's end settles nothing of those reads, and a read asked once it's open
again is taken as ever. A reconnect's summary carries no permission, so a
Session of this host keeps the one it had and is read again.
A reconnect or a new listing supersedes a snapshot still in flight. Its
callers share one fresh read after it settles, even if the old connection
answered that the cached view was unchanged. This includes a remote Thread
on screen that the local host’s boot list omits. Removing the conversation
cancels that follow-up. If the same ID returns under a new owner and the
person opens it before the retired read fails, the visible row gets its own
snapshot. Callers of the retired read still receive no answer they can act on.
`test-ask-notices.ts` generates host restarts, late and stray replies, and
batches and listings while reads are out (300 runs, in `test:notifications`);
`test-live-door.ts` drives each way in under a watch of the store that fails on
any write around the door (`watchDoor`), which the window's suites keep on too
(`failAroundTheDoor`). The watch names a write by the source file of the code
that made it, so a suite run from a bundle carries its source map
(`--sourcemap`, then `node --enable-source-maps`, as test:prompt-delivery does);
without one, the watch refuses to start rather than count nothing.

A window reads a conversation's earlier history, released turns and full
outputs through a view the host captured (`LiveHistoryReader`). A
conversation keeps its newest four views that a window read, and apart from
them the newest four only a background copy read, so a copy reading each
revision of a streaming conversation never pushes out a window's view; its newest stays while memory holds
the conversation, since it shares what memory holds, and the rest stay while
what they keep alive beyond memory fits 128 MB, so one conversation's stream
never pushes out the view of another being read. A read naming a view the host
doesn't hold is refused, and host.log says why under `history`. The window then
takes a current view and reads once more (`withLiveView` in
`live-recovery.ts`); a snapshot its stream overtook still gives its view when
every batch since merged in order (`takeView`), and rereads that bring nothing
newer back off, then stop after five retries. A snapshot the stream overtook
while the window was waiting on it, every batch since held for it and none
taken, is taken and those batches replayed on it (`waitsOn`): reading again
would only bring the same batches back inside a second whole window. It goes
to the read's own taker, as a current answer does: a start answered behind
its own first batches is adopted as the start's (`adoptStart`: the binding it
replies on, the follow-ups typed while it started), where it used to be taken
without being adopted, and a prompt it held that the window then holds, as a
request, a transfer or a steer the host took, isn't staged again beside it
(`holdsPrompt`). A capture or a conditional take that declines it, or takes
less of it, still has it applied through the door wherever the door would take
it (`behind`): over a window still starting the conversation or holding it at
no revision, an older revision of the same start, an older start, the
account's copy, or a start the window can't place (one of another data root,
or naming no generation). It goes through only once, never over a window already at it, and never for a
conversation the window doesn't hold (a capture's). The held batches start no
read of their own while a permanent failure is on record, so nothing else would
bring the window forward, but for a start: its retry reads it again 2 s on,
which shows it then, or never if every retry's answer (three, then it stops)
also lacks the start's request. This also covers reopening a listed Thread
whose owner keeps answering behind the listing, even when there is no
buffered batch. Leaving it cancels that listing’s next retry.
A client making the same call about the same thing 40 times in 10 s is named in host.log under `rpc` (`RepeatedCalls`), and a
window's console warnings and errors land in desktop.log under `renderer`.
`test-live-view-recovery.ts`, `test-live-history-paging.ts` and
`test-repeated-calls.ts` cover them.

A health probe has three answers, not two. `probeRuntime` returns `absent`
(nothing listens; a host may start), `ready`, or `closing`: a host that still
owns the socket answered a reused keep-alive connection with a reset or a
503 while its `close()` swept connections. `runtimeInfo` throws the typed
disconnect for `closing` rather than passing it off as `null`, because a
launcher that read `null` would start a second host into the old one's lock.
Anything that polls the socket while a host leaves or arrives —
`ensureRuntime`, the local installer's `localRuntime`, its quit wait and
startup verification — goes through `settleRuntime`, which waits out
`closing` for ten seconds and then reports it so the caller refuses
explicitly. The install once died here: a probe during the quit it had asked
for surfaced a raw `socket hang up`, the installer treated it as fatal, failed
to cancel the quit for the same reason, and left Mako quitting with nothing
to reinstall it. `test-runtime-transport.ts` covers all three states, both
disconnect shapes, settling through a farewell, and the race against the real
web host's `close()`.

`npm run dev:fixtures` plus `?mock` is an explicit fixture mode for deterministic
edge cases, not the default UI verification path. Changes to host handler
arguments require `npm run generate:host-inputs`, which reads every workspace
package from source, so it needs no build first; `npm run test:web` checks drift
and rejects invalid requests before dispatch. It writes the host's table, every
call's name alone (`host-channels.ts`) and the schemas of Electron main's own
calls (`desktop-call-inputs.ts`, `DESKTOP_OWN_CALLS`); a call main branches on
must be listed there (`test-host-inputs.ts`). The web gateway stays loopback-only
and same-origin; the host endpoint is a private local socket.

Dev launches default to manual renderer updates. Reload UI loads current renderer
code without restarting provider processes; Open shared-host preview opens a separate
preview with independently persisted drafts. Host changes still require an explicit
Restart Mako while the shared host is idle. `npm run dev:hot` opts into automatic
hot updates. Dev UI storage is checkout-specific; agent runtime storage is shared
by default. Client versions negotiate the runtime protocol and supported methods.
An incompatible or unreachable host never authorizes an isolated replacement.

A UI check presses as a person does, through `press` in `scripts/lib/test-window.mjs`: it brings the target into
view, aims at its middle once that's the topmost thing there and has held still two frames with nothing in the page
settling (`pressPoint`), moves the pointer there and presses with trusted CDP input (a finger's tap with `touch`, a
long press with `holdFrames`), and a capturing `pointerdown` listener says where the press landed. A press that landed
outside its target, or on a target whose middle moved since it was aimed at, fails as "<selector> moved between aim and
press", naming both places and what the press landed on. The audit of the UI suites in December 2026 found their real
catches were mostly such layout shifts under a click and races on a slow runner, so a check never presses with
`element.click()` from the page or at a point it computed itself, and nothing retries a press. Nor does a check sleep:
`scripts/check-ui-sleeps.mjs` (in `npm run lint`) refuses an awaited `wait(300)`, `pause`, `sleep`, `delay` or
`new Promise((done) => setTimeout(done, 300))` in a UI check outside a `for`, `while` or `do` loop, where a short wait
between reads of a condition is a poll. A check waits on what it means: a DOM state (`until`), an event, the page's
own frames (`frames`), the page having run what it queued (`pageIdle`, for something that must not happen), or the
page saying it settled (the transcript pane's `data-input-settling` while the reader's input is due to end). The files
that still sleep are listed in the check by name. Run the eight core flows locally with
`MAKO_UI_CPU_THROTTLE=4 node scripts/ci-suites.mjs --pr --smoke 1 1`. The smoke set uses `MAKO_UI_SMOKE=1` to select each
flow. Set `MAKO_UI_CPU_THROTTLE` to slow any check on this Mac.

### Timing-safe UI checks

A CI Mac hands a page its input late: a trackpad pinch's wheels, made 8 ms apart, reached the page 0.4 to 1.2 s after
they were made and up to half a second apart (`test:image-zoom-ui`, December 2026), where this Mac hands them over in
about 25 ms. A check that passes here and fails there almost always assumed input arrives when it's sent. The rules,
and what replaced each wall-clock wait:

- **Stamp input as the hardware does.** Send CDP input with its own `timestamp`: a pinch's wheels 8 ms apart, a
  gesture's touches 16 ms apart, a double tap's two taps inside the double-tap window. Without one, Chromium stamps
  each when it dispatches it, so a slow runner stretches a double tap past its window or a pinch into two pinches.
- **The product reads stamps, not arrival.** What tells gestures apart (one pinch or two, a tap or a press, a flick's
  speed) compares the events' own `timeStamp`s, never `performance.now()` at handling or a timer's firing. A timer may
  end a gesture that went quiet, but an event that its stamps say belongs to the gesture carries it on (`ZoomPan.wheel`,
  `PinchOpen`). A real pinch on a loaded Mac arrives late too, so this is the product's fix, not the test's.
- **Wait for the page to have handled what was sent**, not for a number of frames after sending it. `test-image-zoom-ui`
  keeps a record in the page (`INPUT_SEEN`, capturing listeners on the window): every wheel's size added up, so
  coalesced wheels still count; every finger down and up, which Chromium never coalesces; and the fingers the last touch
  had down. Its `wheel` and `gesture` return once the record shows all of it. Then read the state.
- **Wait on the state that means done**, not on a moment: the picture at rest (`will-change` cleared and its fit
  attribute set), the dialog gone, the row present. `until` polls it on the page's own frames.
- **Compare motion in CSS pixels on both sides.** In `test:follow-ui`, “Jump to latest” reverses while paused halfway
  through its entrance. Chromium on a 2× display reported the exit's first keyframe as 0.309 px while the element
  stayed at 0.154 px. Read the computed transform as the exit starts. The emulated pixel ratio can differ from the
  display scale, so dividing a raw keyframe value by it won't recover the position.
- **Where the input's effect removes its own target**, as a release that closes a viewer does, the page never sees that
  event's end: wait on the effect (the viewer closed) instead.
- **Something must not happen?** First wait until the page handled the input that could have caused it, then let the
  page draw (`frames`) or run what it queued (`pageIdle`), then check.
- **Never raise a timeout or retry to make a check pass.** A longer wait only hides an assumption about timing; find it.
  Run a changed check 30 times in a row with the CPU busy (`MAKO_UI_CPU_THROTTLE=4` and a busy loop per core) before
  calling it fixed.

`npm run test:workspace-ui` exercises production components with isolated fixtures
and trusted CDP input, retaining screenshots in its printed temporary directory.
`node scripts/test-composer-ui.mjs <dev-url>` checks attachment editing with trusted
input, then compares real provider model controls with discovery without sending a
prompt. `npx tsx scripts/check-harness-models.ts --live` requires fresh defaults
from every registered provider; a timeout or missing value fails the check.
`npm run test:tuning` rebuilds the shared session library and checks discovery
lifecycle failures, defaults, and probe cleanup.
`npx tsx scripts/test-prompt-clipboard.ts` checks attachment clipboard metadata,
selection boundaries, and filename collisions. `node scripts/test-clipboard-ui.mjs
<dev-url>` (`npm run test:clipboard-ui`) tests native clipboard copy/cut/paste, transcript copy, undo/redo,
preview recovery, and real-host screenshot pixels without sending a provider prompt.
Omit the URL to run only the isolated fixture checks; screenshots stay in the
printed temporary directory.
`npx tsx scripts/test-devin-settings.ts --live` repeats native discovery and checks
for retained probe sessions;
`npx tsx scripts/test-opencode-settings.ts --live` compares discovery with a fresh
ACP session and deletes that verification session. Neither sends an agent prompt.
`npm run test:dev-updates` checks deferred update delivery. After building Electron,
`node scripts/test-provider-e2e.mjs <provider> --steer --continuation` checks real
mid-turn delivery, idle replies, queueing, native identity, and retained context;
`--restart` stops the host mid-conversation and reopens the same native session
through the provider's own resume (Cursor's SDK `Agent.resume`, Grok's
`session/load`, Codex's thread resume) with no portable history, on the first named provider that can.
`--control` starts the embedded driver and a background AppKit fixture, asks
the installed provider to read a random workspace value and enter/verify it
without naming a control tool in the task prompt. The normal startup advertises
the task-owned `mako-control` MCP adapter. The test checks
the fixture state and continuous frontmost sample independently, and removes
the native session even when the turn fails. Grok needs an advertised tier that
pre-approves lazy MCP calls (currently `MAKO_E2E_MODE=access:full`); Codex needs
a model the installed CLI and account both accept.
The installed OpenCode v2 ACP server rejects concurrent prompts. A free
`opencode/` model passes normal replies and queueing: Zen withdraws them without
notice (`muse-spark-1.3-contributor-free`, then `space-bunny-free` and
`mimo-v2.6-flash-free` in October 2026), so the live tests take them from
OpenCode's own catalog in their isolated home (`scripts/opencode-free-models.ts`,
Zen's default first; `MAKO_OPENCODE_MODEL` chooses); verify it with `--continuation`, not by advertising unsupported
steering. OpenCode starts on its last models.dev catalog and refreshes it after
startup, so a default Mako read from the first can be a model it no longer
routes: the driver treats `models-dev.refreshed` and `integration.updated` as
catalog changes, and a session still on the default it was given moves to the
refreshed default before its next prompt.

A new OpenCode conversation asks its model about 380 ms later through Mako than
`opencode run` does by itself (`npm run bench:vs-bare -- --harness opencode`,
N=5 on 2026-11-18: 917 ms against 533), most of it OpenCode's own: each new
conversation waits for its server's handshake (159 ms) and its plugin activation
(310 ms), and from 2.5.1 its folder's plugin reporting to Mako's relay on a
shared server (`opencode/pool.ts`, "Processes a conversation runs" in
`docs/providers.md`). Starting a conversation ahead while the person types was
looked at and left: a conversation started ahead and never sent leaves a
journal, a Thread in the person's list and a native session for every draft,
and its grant is minted per binding, so it exists only once the conversation
does. `mako:launch-prewarm` still lists the folder's MCP servers and loads what a
first launch loads (`host-warmup.ts`); it carries the folder alone, and the
warm-up already keeps to the harnesses used on this device.
No test, probe or proof runs a real harness in the person's own home. A
session it starts there is a real entry in their Codex, Cursor, Claude or
Grok history, and their own Mako lists it and keeps a copy: deleting the
native session afterwards leaves the row in their sidebar. On 2026-10-27
the moves proofs, packaged-app proofs and session flows had left 585 such
rows there. So each runs in a scratch home (`scripts/scratch-harness-home.ts`):
a CLI or an in-process driver in `scratchHarnessHome` or `enterScratchHome`,
a Mako host or app it starts in `scratchHostHome` (`PackagedApp` does so
itself, in `<root>/home`), each harness signed in with access alone (an
access token with no refresh token, or an API key, read only with `MAKO_REAL_MODELS=1`), the person's CLIs on
`PATH`, and on macOS a keychain of the home's own, where a host keeps its
secrets: macOS finds a login keychain under `HOME`, so the person's is out of
reach. The copies live only as long as their run: 0600 files in 0700 folders,
never inside a Git checkout, removed by the process that made them however it
ends (`ScratchHome.dispose`; a `keep` home such as a moves proof's data root
loses only its sign-ins and keychain), and a run killed outright is swept by
the next one through a registry under the temporary folder. A proof that drives a running host takes a host of its own
(`--data-root`, `scripts/lib/proof-host.ts`), never this Mac's own Mako or
one of its profiles, and checks that host's catalog lists nothing from the
person's harness stores (`harnessStoreRoots`). `scripts/test-scratch-home.ts`
holds every script to it: one that starts a harness session in a host, app or
SDK it runs, or spawns a harness CLI, does so in a scratch or sealed home, or
is named there with why no real harness runs.

A home is sealed on Windows only if every variable a program finds a home from
points into it, so both helpers set them on every platform
(`scripts/lib/sealed-profile.ts`): `HOME` and `USERPROFILE`, `APPDATA` and
`LOCALAPPDATA` under its `AppData`, and `CODEX_HOME` and `GROK_HOME`, made in
advance. Node and most CLIs take the home from `USERPROFILE` on Windows, and
Codex takes its home from the system's profile folder there whatever
`USERPROFILE` says. A sealed home that set only `HOME` once let a scorecard
run on Windows reach the person's own `.codex` and a real model. `assertSealed`
(`scripts/harness-sandbox.ts`) refuses a sealed run with any of those unset or
outside its sandbox; `assertScratchEnvironment` refuses one outside the scratch
home, and on Windows one unset. Both refuse a harness folder a definition reads
(`CLAUDE_CONFIG_DIR`, `GEMINI_HOME`, `CURSOR_DATA_DIR` and the others in
`HARNESS_FOLDERS`) pointing outside. `scripts/test-sealed-homes.ts` simulates
the Windows variables, so it runs the same on every platform. `SessionCatalog.remove` still
takes a run's sessions out of its scratch stores (`--keep-native` retains
them); each `SessionProvider.remove` deletes only its own session under its
own roots and never a Cursor Desktop chat.
`npm run clean:fixture-sessions` lists sessions left in fixture-named temporary
directories by earlier runs and removes them with `--delete`: a temporary
directory named `mako-…`, as every test's `mkdtemp` prefix is.
`scripts/archive-proof-sessions.ts` lists the rows a running Mako shows in
any proof folder (`scripts/lib/proof-folders.ts`: those, the moves proof's
runs and a Thread's data folder) and, given that list, archives them through
the sidebar's own archive, which the person can undo from Archived. Mako
itself lists such sessions like any other: a folder's name or place never
hides a session, since `claude --resume` there lists it, and a second Mako on
this Mac keeps its Threads' worktrees in its own data root.

Normal desktop Quit closes the client, leaving the shared host and provider
processes running. Force Quit of the host and system shutdown are different: journals
recover history, not a running process. Host restart and update installation wait
for active work to finish. The `--background` launch switch keeps test windows
hidden until explicitly activated.

A live session's permission switch is saved only after provider acknowledgement,
separately for each provider. Before a session exists, every live driver declares
the ladder a new session will offer (`modes` on `LiveCapability`; ACP sources record
their verified `nativeModes`), the composer offers it for the selected provider, and
the saved choice travels with the first prompt. The host validates it against the
session's own list at start. Execution
preferences sync between windows; draft text and preview layout remain separate.
