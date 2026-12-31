# Architecture: layers, the host, and the hosted boundary

This page holds the three layers and their one direction of knowledge, how the host and its domains are put together, and the hosted service boundary, and the versions of each wire between builds. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Overview

Mako is a meta-harness. Claude Code, Codex, Cursor, Grok, Devin, and OpenCode
are peer providers with provider-owned control and observation transports. No provider
is privileged in public types, bridge names, UI language, continuation, or
session handling.

Mako has no embedded coding-agent runtime. A tab (`workspaces/agent-host.ts`)
owns only the workspace and git boundary; every coding agent runs through a provider-owned
process. Never expose Pi as a provider, bridge, IPC namespace, message type,
UI label, or "native" path.

`ignore/` is reference-only and gitignored: DeepSeek Harness, Pierre, T3 Code,
ORCA, Codex, Zed, Superset, OpenCode, macOS Harness, CUA, and Browser Use.
Study material, never imported or edited.

Prior art worth knowing: ORCA's sidebar flattens groups into a `header | item`
row list with a user-selectable group-by, which is what the rail's grouping follows (`railGrouping`).
Codex's "backtrack" (Esc-Esc) navigates your past prompts to fork from one,
which is what the turn navigator and each prompt's Edit and Fork controls are
for. There is no separate History or Context sidebar: rewind and fork live on
the transcript's exchanges, and token or spend readings appear only in the
composer meter's popover and Settings › Usage, never as a per-thread panel.

## Layers

One direction of knowledge, no exceptions:

1. **Host** (`@mako/host` in `packages/host/`, and the parts of `electron/`
   that haven't moved there yet) owns the agent runtime and git. It speaks
   one wire contract, the modules in `packages/host/src/contracts/`
   (`@mako/host/contracts/<name>`), and nothing else crosses the boundary.
   Import the contract module that declares a name; there is no barrel.
2. **State** (`src/state/`) is React-free. `store.ts` is the observable;
   `session.ts` applies host events and owns every mutation the UI can make.
3. **Components** (`src/components/`) are presentation. They read through
   selectors and call domain actions in `src/state/`. Components and desk code
   never import `src/lib/bridge.ts`; ESLint enforces that boundary.

Outside `packages/host`, code imports the host by name (`@mako/host/…`),
never through a relative path into it. What runs TypeScript reads it from
source: tsx, Vite and the renderer's and scripts' typechecks, through the
`paths` in `tsconfig.json`, `tsconfig.app.json` and `tsconfig.scripts.json`
and Vite's alias, so a test or the desk sees an edit without a build.
Compiled JavaScript (`dist-electron/`, the packaged app) reads its `dist/`
through the package's `exports`, as `tsconfig.electron.json` does through its
project reference. The host's packages (`host`, `sessions`, `protocol`, `git`,
`lazy`) compile without their comments (`removeComments`): every start of a
host reads its modules whole and V8 keeps each one's source in the heap, at two
bytes a character for a module with a single `…` or `→` in it. With comments,
a headless host read 20.2 MB of JavaScript and kept 37 MB of strings; without,
16.3 MB and 29 MB. Editors and the typechecks read the source, so no reader
loses a comment; `control` and `control-runtime`, whose declarations outside
consumers read, keep theirs. The renderer reaches only `@mako/host/contracts/*`. The
package imports nothing from Electron, not even a type:
`scripts/check-host-electron.mjs` and ESLint fail on it.

Inside the package, `contracts/` is the wire and imports only itself;
`base/` is what every domain stands on (the environment, the log, crash
reports, the platform, secrets, the lifecycle, the scheduler, the lock, heavy
packages) and imports only itself and the contracts. Each domain is a folder
that reaches another domain only through its entry, `<domain>/index.ts`, and
files directly in `src/` compose the host. `openCore` in `core.ts` runs the core's steps in order; each step
is a `core-*.ts` file that wires one domain or one path (the cloud's conversations, the event fan-out) and hands
back what later steps take, and a value a step needs before the step that makes it is a field of `LateParts`
(`core-parts.ts`), read with `?.`. A domain too large to read and
run in one stretch of the host's thread has a second entry for those files
alone, `<domain>/load.ts`: its modules in parts, the last its `index.ts`,
which `create-host.ts` imports a part a turn of the loop before the core
opens (workspaces, harnesses, conversations: with the compile cache warm no
part holds the loop 50 ms, where each whole held it 60 to 90). A part is
only modules the entry imports anyway; a harness added to the host is a
part of `harnesses/load.ts`. That part is the harness's description (its
definition, capabilities, accounts and profile); the code that runs its
sessions, its SDK and its decoder load at its first start
(`harnesses/session-code.ts`, `DecoderLoader`), or on a cloud machine at its
boot-time run ahead, so a host reads only the harnesses it starts. Inside a
part, code only one use reads loads at that use: OpenCode's client at its first
catalog read, a video poster's helper at the first video, a locally signed
Mac's builder in `Updates.start`, the calls to another device (`RemoteControl`)
with browser and computer use, the recipe guide's text at `recipe_save`'s guide.
`check:host-headless` fails one change that adds 150 KB or more to what every
start loads, judged against the commit it started from without building that
commit (`scripts/lib/start-growth.mjs`): an absolute budget failed again every
few weeks as ordinary features added a few kilobytes each, while what it is for
is the one import that puts a package or a domain into every start.
`transport/` is how a host is reached: the socket server and the method table, and the wire's client end
(`connection.ts`, and `service.ts` for where a host lives and how it starts),
which the desktop imports by file and another host through the entry.
`application/` is the host's own life: its lifecycle (quit, restart, install
and what each waits for), its updates and local builds, and the installer that
replaces the app after the host quits. `control/` is browser and computer use:
the browsers agents drive, the computer-use driver, the previews of both, and
the host's end of `/desktop` (`desktop-channel.ts`), on which it asks the
desktop app for what only Electron can do. `git/` is the Git of each tab:
status, staging, commits and their drafts by a utility model, and pull
requests; `GitTab` names what it needs of the tab Workspaces holds, and its
utility language models load through `git/heavy.ts`. `tools/` is what agents
and people call besides the harness's own tools: every harness's MCP servers,
skills, hooks and commands, copied between harnesses, the plugins, and the
`mako` and `mako-computer` servers each agent is handed. `mako-external`, the
remote server agents outside Mako start runs with, is never copied into a
launch, by its name or its address (`isMakoExternal`): inside a Thread,
`agents_start` does that. Each harness declares
where it keeps its MCP servers and skills in the shapes `tools/` names
(`ProviderMcpSource`, `ProviderSkillSource`); `ToolHarnesses` is what Tools
reads of them, and `openTools` builds the registries from it. `usage/` is what
the harnesses spent and what Mako reports: the usage ledger, its pricing and
the scan of each harness's own store (`ProviderUsageHistory`), telemetry, and
the Mako cloud account. The ledger is read off the host, in a worker whose
script composition names (`packages/host/src/usage-worker.ts`, which supplies the
harnesses). `threads/` is every session on this Mac and the Threads
they belong to: the Thread store, the catalog over every harness's native
store (`catalog.ts`, on the sessions daemon or a worker), the session
ledger, archives and stops, titles, groups and chat folders. Each harness
says how it sees its sessions open in other apps (`ProviderProcessProbe`);
`ThreadHarnesses` is what Threads reads of them. `workspaces/` is the folders
agents work in: each window's tabs and their files, search and watches (one
watcher child serves every watch), Thread worktrees and their spares,
recipes and each Thread's apps, their processes, traces and checks,
checkpoints, moves between checkouts, automations and the harnesses'
artifact previews. It reads the live conversations through
`WorkspaceConversations`; composition makes what its tabs share
(`TabServices`). The package declares
every package it imports (`scripts/check-package-dependencies.mjs`, which holds every package to it). The packaged app copies
the packages' builds in, so the app's own `dependencies` list what they depend on; the same check holds it. The package reaches its own files
by relative path. `scripts/check-host-boundaries.mjs`, in `npm run lint`,
holds all of it, type imports included.

## How the host is put together

`packages/host/src/host-main.ts` is the program: what belongs to the process. It reads
the configuration (`processHostConfig` in `host-config.ts`; no socket exits
64), opens the log, takes the data root's lock, and owns signals and the exit.
A `mako-host` command that took the lock to read (a `join` ending, a `status`
of an older build) is waited out, `CLI_HOLD_MS` at most, unless something
answers on the host's socket, which is a host and refuses at once; `status`
itself takes no lock (`device-cli.ts`), since a reading must never turn a
starting host away, as one polled with `status` inside a container did.
`createHost(config, owner)` in `create-host.ts` is the host. Its `start()` listens
on the socket, then loads the core's domains of `packages/host/src/` (`CORE`),
their modules imported in dependency order (`CORE_IMPORTS`); its `stop()` releases everything in one fixed
order. Before draining host calls, `HostStopping` cancels outside work: the
owners registered together in `core.ts`, provider children, commands and
HTTP requests (including response bodies). Keep local commits and stores
open through that drain. Register new outside waiters with that scope. Start commands through
`hostCommand`/`hostExecFile`, streaming children through `hostSpawn`, and
IPC children through `hostFork`. These runners and provider launches own isolated
process groups on macOS and Linux. They keep their stop registration until
cleanup confirms no live group member remains, even after the parent exits.
On Linux each child they start, and the named launches that run agents' work
(a Thread's apps and checks, update builds), asks the
kernel to end it before the host when memory runs out (`CHILD_OOM_SCORE`,
`base/memory-kills.ts`), while the service keeps the host's own score low
(`mako-host.service`, docs/linux-device.md). A provider process the kernel
ends so, a SIGKILL Mako didn't send while its cgroup's `oom_kill` count rose
(`killedForMemory`), fails its turn as `out-of-memory`, in those words, and
waits for the person's Continue turn rather than Mako's own continuation.
Deliberate daemon, app, installer and editor handoffs keep their independent
lifetimes at the named launch exceptions. `check-host-children.mjs` (in lint) rejects
raw Node process starts in the host and every local package it references,
except its documented owner and handoff boundaries. Git's commands and object
reader use one independent process runner; `hostGit` injects the host's scoped
adapter, and `Git.close()` joins child cleanup. A write to what a repository's
checkouts share (its refs, its worktrees, its configuration: `writesShared`)
waits for the writes asked for before it in that repository, keyed by the
folder they share (`commonDirOf`), so Mako's own writes (a spare being made, a
Thread's branch made or deleted) never meet at a lock; network commands,
those that run hooks or rewrite files (`commit`, `merge`, `stash`, a `checkout` of an existing branch) stay out of
that turn (a worktree is added `--no-checkout` in it, then filled and its post-checkout hook run as `worktree add` runs it, `fillWorktree`; one added with its files takes no turn, and two of those at once in one repository can fail, each reading the other's half-written record), and a
write that waits past `WRITE_TURN_WAIT_MS` fails naming what held it. Every
non-read command waits out a ref lock another program holds
(`REF_LOCK_WAIT`, 3 s), and a failed write is logged with Git's own words.
`test:git` and `test-worktree-writes.ts` hold it. `HostStopping.run` also binds
the control-runtime and sessions adapters per async context, so package code
cannot start an unregistered child under a host call. Standalone workers keep
their own lifetime; no process adapter is changed globally. UTF-8 buffered
commands follow Node's decoded-string slicing at `maxBuffer` overflow;
borrowed SDK checks cancel their operation without taking the client's
ownership. An unfinished login reports that Mako quit and asks for a new
sign-in; a saved result stays saved (`test:stop-provider-checks`). A stop still running at 2 s and 10 s logs
`stopping is slow` with its step and the named work open. A host that can't start says why on stderr and in `host.log`, stops
through its lifecycle and exits 1.

A desktop's host starts for the window the person just opened, so its start holds the foreground for that window's
desk (`Foreground.awaitFirstDesk`, 10 s at most): what it takes up besides, the Fins the last host left and its routine
work, waits until the first `mako:boot` answer has left the host (the server's `answered`, on the response's `finish`),
not merely been made. A person-sized desk's answer is 0.6 MB, written over many turns of the loop; released as it was
made, the resume took those turns and the desktop had its boot 1.3–2.1 s after the core loaded rather than 0.5–0.9 s.
The Fins the last host left wait for that desk alone (`Foreground.firstDeskAnswered`, `takeUpLeft`), never for the
foreground to be free: every harness launch waits for them while it holds the foreground itself, and a cloud machine
holds it until its first harness has started (`awaitFirstStart`). Waiting for the foreground to be free, each waited
for the other until a cap ran out: a fresh cloud machine's first harness started 120 s late, and a desktop's launch
made before the resume waited up to 60 s.

Each domain file has an `open…` factory that takes its dependencies and
returns its services, and a `declare…Methods(methods, deps)` that declares the
methods those services answer, next to their code. Methods are declared only
once every service exists, so no handler sees a half-built host. Where two
domains need each other, `createHost` passes a getter (`live: () =>
conversations?.live`) rather than a domain importing another's files.

- **Methods.** `HostMethods` (`packages/host/src/transport/methods.ts`) is
  the one table every transport calls. `methods.handle("mako:…", (…args) => …)` parses the
  arguments with the generated schema, refuses outside a fixture desk's
  allowlist, routes a call about another host's conversation there, and pages
  history. Declaring a method twice throws. A contract method no domain
  declares stops the host before it listens (`methods.undeclared()`). After
  adding or changing a handler, run `npm run generate:host-inputs`.
- **Recurring work** goes through `HostJobs.every(name, everyMs, run)`, never
  `setInterval`: each job is named, runs on an unreferenced timer that varies
  by a tenth either way, skips a run while the last is still going, logs a
  failure as `jobs <name> failed`, and stops with the host.
- **A person's calls go before background work.** Each run of a job, and the
  journals' sweep, runs as background work (`asBackground`). Between two of
  its slices (`inSlices`, `sliceTurn`) it waits while a call is open: a
  window's live read, any other desk call, an agent's tool call
  (`InteractiveGate`). A call stops holding work back once it has been open a
  second, and one wait ends after a second, so a stream of calls slows
  background work but never stops it. A call that background work makes for
  itself holds nothing back. Before this, an hourly job ran 95% of the host's
  thread for two minutes while windows' reads queued behind its slices.
- **A held loop says what held it.** `loop event loop held` names every piece
  of work open at a hold, most of it waiting on a process or a reply. Its
  `utilization` is how busy the loop was over the last 10 to 20 seconds
  (`utilizationOverMs`): most of a busy host's time goes in tasks too short
  to be holds, about 80% on one Mac. Lines come at most one a second; the
  holds kept out are counted in the next line (`alsoHeldSinceLastLine`,
  `alsoHeldMs`), or in `loop more holds since the last line` once the watch
  stops. A hold
  of five seconds or more (one second with `MAKO_HELD_LOOP_PROFILE=1`) starts
  a 10-second profile of the host's own thread once the loop turns freely
  (`HeldLoopProfiler`, at most one per 10 minutes; its start is itself a
  hold of a few hundred milliseconds, V8 listing its compiled functions),
  logged as `held loop profiled` with its longest slices by the host's own
  functions. On a day of
  many Fins the log blamed worktree summaries and live reads while Git
  spawns held the thread. `npm run bench:host-load` runs a real host on a
  world of that day's size (52 Threads' worktrees, 95 apps, Fins editing,
  building and writing transcripts, three windows polling). A shared
  runner's speed varies by several times between runs, so its limits are
  calibrated in the same run by a yardstick process timed beside the host;
  it fails only on a clear regression (a loop held for seconds, or several
  times the yardstick's waits), never on a fixed number of milliseconds, and
  writes every number to the job's summary. CI runs it as `host-load`.
- **A flush costs its own conversation's change.** What `LiveConversations.write`
  calls (`relocations.changed` and its `settled` listeners, `emit` and its)
  never reads every conversation, Fin, Thread or worktree: who works is kept
  as conversations change (`WorkingSet`), the person's asks of a tree until an
  edge, a report, an answer or a Fin's own ask changes (`Agents.personAsk`),
  and a roster takes the one entry that moved. A Fin's batch that moved only
  its progress (text, a tool's output) works its entry out once per
  `PROGRESS_MS` (250 ms), and the session report reads a conversation's row
  once per `FINS_COALESCE_MS` while its own state, requests, control and
  permissions stand: any of those moving is another object, handled at once. Both had run for every batch, to find the same. The report's check
  asks the store nothing: a check that read the tree's edges and roster at
  every batch cost what it saved. `npm run test:flush-costs`
  holds each to what must change it at once and what must not;
  `bench:host-load --scale person --record` says where the thread's time
  went by source (`host-load-sources.ts`), and `npm run bench:host-person`
  (local, with `MAKO_BENCH_OUT` naming a folder) fails when the steady busy
  share or a hold outside start and stop passes its budget, or when, left
  alone after the run (`--rest`), the host holds more than one descriptor on
  journals for each conversation in memory (`--max-journal-files`). What walks a
  whole journal or every journal isn't on the thread either: a cold open's
  count and turn lines come from a reader (`JournalReaders.scan`), the
  start's listing, the stop's closes, the sweep that measures each journal's
  copy and the one that lets conversations go over the memory budget go a
  slice at a time (`listJournals`, `LiveClosing.stop`, `settleNow`,
  `unloadOverBudget`), and a whole catalog is placed a batch a turn
  (`ThreadStore.placeAll`). Whether a Thread's journals had settled, which
  the scratch, worktree, record and collector passes and Settings › Maintenance
  ask of every Thread, is read on a worker and kept while the file's stat
  stands (`JournalRetirements`); read on the thread, the hourly cold pass held
  the person's host 5.5 to 6.6 s. That worker lives while reads come
  (`READER_REST_MS`, three minutes) and takes each batch over its port: started
  for every read, it loaded its modules again about once a minute while Fins
  worked. Awaiting a step that finishes within its slice
  doesn't leave the thread: a loop over many such steps keeps one slice's
  time for all of them.
- **A journal keeps a turn index** (`turn_index`, `turnRowOf`): a line for
  each block that begins a turn or names a request, written in the
  transaction that writes the block, on the journal's connection and on the
  writer's, and removed with it at a rewind. A cold open reads the index and
  the newest blocks (`readTurnIndex`) and never walks `blocks`, on the host's thread and with
  no reader (`turnIndexWhole`): 35 to 50 ms in slices for a 150 MB
  conversation of 5,330 requests that took 2.3 s to walk, 8 to 10 s with its
  pages out of the disk's cache. The index is whole only once built from a walk
  (`buildTurnIndex`, on the reader's thread at a journal's first cold open);
  each commit then says so again by writing its revision in `progress` row
  2, so a commit by a build that knows no index leaves the two rows apart
  and the journal is walked and indexed again. `test:journal-writer` holds
  the index equal to the walk through appends, a block changing kind, a
  rewind, an older build's commit and a host killed mid-stream.
- **The Thread store keeps what a commit didn't change.** The parent edges,
  each Thread's record and its conversations stand through a commit that
  wrote none of the tables they're read from, and are read again after one
  that did, another process's commit, a rollback, and the store's opening.
  Every table says what its writes can change (`HELD_BY_TABLE`); a statement
  `sql` hands out goes by its table (`heldBy`), and a table without a line or
  a statement that can't be read drops everything, so what is added
  unclassified is slow, never stale. Read again at every commit, 30 Fins
  ending their turns at once re-read every Fin's for each of their commits.
  After its opening the store writes only through `sql`: `test:flush-costs`
  fails on a table of the schema without a line, and on the connection used
  directly outside the opening.
- **A running turn's streamed flushes are written off the thread**
  (`JournalWriter`, `LiveJournal.streamed`). A flush that is only blocks new
  or grown and the revision, of a turn running before and after it, goes to
  the writer's connection, in order, one transaction a message, and what
  comes while one is written waits as one message more. Every other flush (a
  request, the session's state, a permission, the base, the controls, Mako's
  log, a turn's start and end) the journal commits on its own connection
  before the batch goes out, after waiting for the writer (`settleWrites`),
  as does every read of its rows (`db`). So what a window or a harness is
  told happened is committed first, as it always was, and a host killed
  mid-stream may lose the last streamed frames the writer hadn't written
  (one transaction under way and one waiting), which the provider's own
  record still holds. A write that fails on the writer is made good by the
  journal from memory, block by block, and failing that is a
  `JournalWriteError` like any commit. `MAKO_JOURNAL_WRITER=0` has each
  journal write its own. `npm run test:journal-writer` holds it (a reader
  following a write, close and stop with writes waiting, a failed write, a
  host killed mid-stream).
- **A streamed flush writes as few pages as it can.** A WAL commit appends
  one frame per page it changes, and a streaming turn commits about 20
  times a second, so its cost is its pages. Its activity row is written
  only in a new second, which is all `journalActivity`'s readers go by, and
  exact at every host commit and close. A journal this build makes keeps
  `block_appends` without a primary key (`BLOCK_APPENDS_TABLE`), whose index
  was a page of every flush; an append still fails where its place is taken
  (`APPEND`), as the key made it. A journal made before keeps its keyed
  table, and every build reads and writes both alike
  (`scripts/test-journal-older-reader.ts`). `bench:journal-stream-pages`
  went from 4.09 frames a flush to 2.14, and `--budget` fails past 2.5.
- **A hold says whether the thread ran.** `bench:host-load --record` keeps
  the thread's own CPU time for each hold: one that used little of its gap
  waited (a file call, or not being run), and no function on its stack
  explains it. `--max-run-ms` budgets what the thread computed,
  `--max-hold-ms` any hold. File calls a flush or a recurring job makes go
  off the thread where they can: the process log appends what is pending as
  one awaited write, the Git index lock's steps are awaited, `docker context
  inspect` runs in the probe child, whether this host holds a session
  (`SessionMemory.owns`) is answered from what was read until that session's
  hold is written (another host's commits looked for once a turn of the
  loop), and a launch, a discovery query and the advertised tools find
  their executable awaited and kept (`Executables`, held by
  `DiscoveryProcesses`), `gh` and an MCP server's command awaited each time
  (`findExecutable`); `resolveExecutable` waits on the thread and is for
  code that runs once or at the person's own action. Codex processes' output is handled a turn's worth at
  a time (`StdoutPace`): what one turn of the loop has no time for waits,
  its pipe paused, for the next. The rollout a Codex message's handling
  reads is read ahead, awaited (`CodexRolloutTail.load`, the pace's
  `before`), with that process's output queued behind it in order; `read`
  takes what was loaded and goes to the file itself only for what wasn't.
  The writer holds a journal's connection only while it streams: opened at
  its first streamed flush, let go at rest, and a journal's close lets go of
  it without waiting on the thread (`JournalWrites.release`, awaited before
  the file is tidied); waited on the thread, a close sat behind every other
  journal's writes. As the host stops, the journal writer closes every
  journal's writes awaited (`JournalWriter.closeAll`) before the journals
  close.
- **A Session report only needs holds from the session ledger.** One scan
  of hold keys covers the recent rows and their older companions. Only
  matching rows check liveness. The desk still reads remembered settings
  and routes when it lists the catalog.
- **A history read in for its own work waits for the person's.** A
  conversation read in for work that doesn't show it (resuming Fins, a
  restart's cut turns) reads the history its journal names by its session
  (`baseSource`) later (`LiveSources.readBaseLater`): one at a time, while no
  read the person waits on runs (a window's, a message's: `readBase`), and not
  at all once it's let go before its turn; dispatch reads it only with
  something to send. Only IDs wait in the queue. Unloading removes the ID so
  a slow foreground read cannot retain discarded journals or snapshots.
  A host starting read 45 Fins in at once, each reading its
  whole history beside the windows' own, and the windows waited 5 to 32 s
  (`test-history-reads-later.ts`). `npm run bench:thread-open -- --home <a
  scratch home> --conversations <journal copies> [--background <more>] --mode
  startup|open` times a window's first answer and whole history on real-size
  sessions through the real sync daemon.
- **A journal at rest gives back its pages** (`LiveJournal.rest`): SQLite
  keeps up to 2 MB of pages for each connection, and every conversation in
  memory has one. Read in, or quiet after its turn, a journal frees them.
  A conversation in memory weighs its content and `RESIDENT_HELD_BYTES`
  beside it (its connection, statements and log index, about 160 KB outside
  the heap), so a few hundred small ones at rest count against the budget
  and are let go to their listing's line; reading one back takes about a
  millisecond. What waits on the person (an approval, a question, an
  agent's ask) keeps a conversation in memory, so a row never reads one back
  to say what it waits on. A journal nothing has read or written for a minute
  closes its connection (`JournalDormancy`, `LiveJournal.sleep`), and its next
  read or write opens it again, in about half a millisecond: SQLite keeps a
  file open once more for each kind of connection another thread opened and
  closed on it (the primer's, the writer's, a reader's) for as long as any
  connection in the process holds it, so every conversation in memory held
  about six descriptors (5,336 sessions, 312 of them in memory: about 2,000).
  A running turn, writes with the writer and a place on the checkpoint worker
  keep it open; a WAL ahead of its checkpoint is checkpointed on the primer's
  thread first, since closing the last connection checkpoints it on the
  closing thread. `test-journal-dormancy.ts` and `test-live-retention.ts` hold
  a journal at rest to no descriptors.
  The host's young generation is held to 32 MB (`HOST_YOUNG_GENERATION`,
  `--max-semi-space-size=16`, in `HOST_NODE_OPTIONS` and `mako-host`'s first
  line): left to itself V8 grew it to 128 MB, which a host at rest kept with
  4 MB in it. V8 reads the flag for every isolate it makes and takes it over
  a worker's own `maxYoungGenerationSizeMb`, so every worker had 32 MB too:
  fourteen workers held 505 MB of heap with 225 MB in use. The host clears the
  flag once its own heap is made (`releaseWorkerYoungGenerations`), and every
  worker names its size: 4 MB unless it asks for more (`workerLimits`, which
  `StoppableWorker` applies; the journal readers and the catalog ask for 32).
  A worker naming none would get V8's own, up to 128 MB.
  `test-worker-limits.ts` holds both. The same fourteen then held 385 MB.
  The helpers the host forks (the watcher child, the git helper) start with
  2 MB semi-spaces (`HELPER_YOUNG_GENERATION`, through `helperExecArgv`): at
  V8's own sizes the watcher child, reading `ps`'s whole table for each probe,
  grew to 240 MB of footprint holding next to nothing.
  `bench:host-load --memory` writes what the host's memory is made of
  (`regions-*.txt`, each thread's heap, a sample of the live heap by the
  function that allocated it).
- **A worker loads only what it uses.** Each worker thread reads its own
  modules, so an import that reaches a package's index there loads the whole
  package again: the journal's workers (the listers a start runs, the
  retirement reader, the cold reader) each loaded 412 modules, 3.9 MB, while
  `live-journal.ts` took three names from `@mako/sessions`' index, and 211,
  1.7 MB, from their own modules (`@mako/sessions/thread-schema`,
  `/entry-sink`). The host's log finds its owner through `base/host-scope.ts`,
  not `host-stopping.ts` and the process runners it loads. `check:host-headless`
  holds every worker entry to its bytes (`WORKER_BYTES`; `bench:host-headless
  --workers` lists each one's).
- **What a start peaks at, the host keeps.** On a Mac the host runs under
  Electron's Helper, whose allocator (PartitionAlloc, shared with V8) holds on
  to what a worker's SQLite and heap took after the worker ends;
  `MallocSpaceEfficient` and `malloc_zone_pressure_relief` don't reach it.
  So work run at once at start is paid for at rest: four journal listers left
  117 MB, two leave 82 MB and list faster (`LISTERS`,
  `journal-listing.ts`). Run fewer workers at once rather than freeing later.
  Better still, run none: each journal's listing is kept between starts with
  its files' stamp (`journal-listings.v8`, per build), and a start opens only
  the journals written since, so a relaunch with nothing changed starts no
  lister.
- **A worker that can reach zlib ends itself.** It is a `StoppableWorker`
  (`base/worker-stop.ts`) whose entry calls `exitWhenStopped()`; the host
  `stop()`s it and terminates it only past a 10 s grace. `terminate()` that
  lands between a zlib handle's construction and its `init` aborts the whole
  process in Node 24 (nodejs/node#67485): the attribution reader, closed while
  it decompressed stored content, did. `test-worker-stop.ts` holds it.
- **Follow, don't poll.** What only says where something stands (a line a
  window shows) reads what each owner already holds, and is woken by the
  owner's own change (its event or callback). That read never sets off the
  work it reports (a sign-in check, a harness's store, a network call). What
  says nothing as it changes gets a slow job that `needs` a demand on only
  while it's under way, and looks only while a window watches
  (`CloudTurnOnFollower`).
- **Two file readers** (`workspaces/file-readers.ts`). `readSignedFile` serves
  only a `mako-file://asset/…` URL this host signed; it is the one thing the
  gateway's link (`PortRelay`: phones, other devices, cloud machines) reads
  files through, and the relay itself passes on nothing but `/file/asset/…`.
  `readWindowFile` also opens any path in a workspace, absolute ones included,
  so it is for a window on this Mac alone; handing it to the link lets anyone
  on the account read the Mac's files. For the same reason a signed URL a
  window holds doesn't expire there (`verifyFilePreview`'s `ageless`): a
  gallery opened on a video its transcript read two hours before had only a
  dead URL. A changed file and another host's URL are still refused. A page
  the agent made loads on `mako-page://asset/…`, the one CORS-enabled scheme,
  whose handler passes the window's reader a signed URL and nothing else.
- **Schemas are built on first use.** A module-level composite schema, exported
  or the module's own, is `z.lazy(() => z.object(…))` unless something reads
  its structure (`.shape`, `.options`, `.extend` …): `scripts/lazy-schemas.mjs`
  (in `npm run lint`, `--fix` wraps them) holds it. A lazy schema parses as
  the eager one did; a start builds only those it parses.
- **No module-level state.** What the host holds lives in what `createHost`
  builds, so a test makes the one domain it needs. `check-host-module-state.mjs`
  (in `npm run lint`) fails on any module-level `let` and any empty
  collection or instance at module scope in a file the host loads, its
  packages included. A cache lives in the instance whose users own it
  (`InstalledBrowsers`, `ProtocolReference`, `RecordingRenderer`), and a
  worker or child process is told what it must know (`strictStores`). What
  the process resolves once (its environment, machine, secret store, crash
  reports, log) is made where it starts and handed down. What
  any module reports without a handle on its owner (log lines, unknown native
  records, provider spawns and exits) is published on a `topic` (a Node
  diagnostics channel, `base/topic.ts`) and kept by whoever subscribes:
  the process keeps the log, the host keeps `NativeUnknown` and
  `ProviderChildren` from `start` to `stop`. Anything can watch one by name
  (`diagnostics_channel.subscribe("mako:host-log", …)`).
- **Time across a sleep.** A Mac's monotonic clock (`performance.now`,
  `process.hrtime`) and every `setTimeout` run on through its sleep, and a
  timer that came due fires as the Mac wakes, a DarkWake's few seconds
  included; on Linux they stop. So the host never tells a sleep from the
  monotonic clock alone, and a limit on work counts only time awake.
  `AwakeClock` (`base/awake-clock.ts`) counts it from the gaps between its
  ticks, and ticks only while the work runs: update build steps, a provider's
  startup silence and total, and any command limit of a minute or more
  (`hostExecFile`). Where nothing ticks, the system's record of its last sleep
  (`readLastSleep`, `base/machine-sleep.ts`: `kern.sleeptime` and
  `kern.waketime` on a Mac) says whether and when it slept: the wake watch's
  look before a launch, the event loop watch (a late check is no hold for the
  time asleep), and a Fin's quiet, counted from the later of its last activity
  and the last wake. Tests run both kinds of machine on `SleepingMachine`
  (`scripts/lib/sleeping-machine.ts`).

### The Fins engine

`Agents` (`packages/host/src/conversations/agents.ts`) is the one engine every Fin goes through, and what the rest of
the host calls. It builds the parts below, takes in what conversations do (`moved`, `settled`, `inputDelivered`),
picks up what the last host left (`resume`), and answers each public call through the part that owns it. It was one
class of 12,000 lines whose methods all shared one object's fields, so any change could reach any state.

Each part holds the state it changes; another part reads it or asks for a change by a method. A part takes what it
needs by name: its own `Pick` of `AgentsDeps`, the parts above it in this table, and an `engine` of the few calls it
makes to parts below it, which `Agents` fills in. So no part takes the engine itself, and none imports a part below
it. A new behavior goes in the part whose state it changes.

| File (`conversations/`) | Owns |
| --- | --- |
| `fin-index.ts` | What this host keeps of the store: each Fin's latest report and answer, and which conversation is whose |
| `fin-states.ts` | How each Fin stands now, worked out and never saved |
| `fin-rows.ts` | Each Fin's entry in its Apex's roster, and who hears it move (`childMoved`) |
| `fin-callers.ts` | Who calls, for which Fin, and what bounds that caller |
| `fin-notes.ts` | An Apex's shared notes, each told to its Fins once |
| `thread-reach.ts` | The Threads and files a message brings, and finding other Apexes by name |
| `fin-room.ts` | The places Fins hold here, on each device and in the cloud, and what's full |
| `start-queue.ts` | Starts that wait, their order, and starting what can go (`drain`) |
| `fin-models.ts` | The harness, model and access a Fin starts on |
| `placed-fins.ts` | This device's record of its Fins on other devices and in the cloud |
| `away-starts.ts` | A start sent to another place, kept until that place answers |
| `away-stops.ts` | A stop sent to another place, sent again until it lands |
| `fin-starts.ts` | Starting a Fin here: admission, launch, and a `wait` start's hold |
| `fins-here.ts` | What other places ask of this host |
| `tree-moves.ts` | An Apex moving to another device with its Fins |
| `fin-deliveries.ts` | Getting words into a Fin's conversation, whatever state it's in |
| `fin-messages.ts` | `agents_send`, and the person's redirects and direct messages |
| `fin-reports.ts` | A Fin's reports: kept once, told, and settled |
| `fin-questions.ts` | What a Fin asks, who answers and when, and each answer carried to it |
| `fin-owed.ts` | What a Thread still owes its Fins and its Apex |
| `fin-turns.ts` | What a Fin's turn ending means |
| `cut-turns.ts` | Turns an exit, a crash or a lost process cut short |
| `fin-waits.ts` | `wait`, its held wait (`agents_wait` before), and Mako's own check-in on a Shiver |
| `fin-ends.ts` | Stopping a Fin, and archiving one |
| `fin-closing.ts` | Closing Fins that finished long ago |
| `agent-moves.ts` | `agents_move`: a Fin going on elsewhere |
| `lead-news.ts` | Quiet and colliding Fins, and moves its Apex hears of |
| `front-door.ts` | What an agent's turn starts with |
| `fin-views.ts` | `agents_list`, `agents_status` and `agents_read` |

What a part is built on is in files with no state: `agent-deps.ts` (`AgentsDeps`), `queued-starts.ts`,
`fin-requests.ts`, `fin-asks.ts` and `fin-words.ts`.

## Following a host call across devices

`npm run trace -- <correlationId>` gathers these lines from this device and the person's paired desktops
(`docs/tracing.md`). In `host.log`, follow a `correlationId` from the caller's `gateway-client` scope through the receiving
host's `gateway` scope and back. A live read, for example, can show `op=host.live-read` at stages
`send`, `receive`, `handle` and `reply`. Check `route` on each attempt. A device can answer directly
(`direct`) or through the gateway (`gateway`), and a waking machine can receive work from its agent
(`carried`). A repeat can still use the gateway after a direct route opens. `elapsedMs` at handle
measures work on the receiving host. At reply it includes the round trip.

An operation can share its caller's correlation with uploads, a forwarded read or a subsequent start.
Use `op` and `attempt` to distinguish them. HTTP requests keep their own IDs. A move's handover keeps
its existing correlation across recovery. Where available, `parentCorrelationId` links these back to
the initiating call. Only canonical UUIDs are retained as correlations. The operation rows use fixed
codes and counts and omit identity, arguments, addresses, reply contents and exception text.

Check `delivery` on refusals. A `not-applied` result covers one attempt only. An earlier loss can still
leave the call `unconfirmed`. Look for a receipt or settlement before drawing a conclusion about a
move or start. A saved copy answering a read appears as a fallback. A workspace refresh can stop
before sending anything, so check the listing, grant and signing stages for a skip reason.

By default, similar operation rows on a link are folded for one minute. The next matching row
reports the suppressed count in `repeats`. Failures, retries and slow replies have separate counts.
A missing row alone cannot establish whether a call arrived. These diagnostics use the existing
local log and operation envelope. They change neither wire versions nor telemetry settings.

## Hosted service boundary

Mako's hosted service is developed in a separate private repository, checked out beside this one as `../mako-backend`. The dependency runs one way: that repository consumes this one's packages as pinned artifacts, and nothing here imports from it, even behind a flag. Clients and the runtime reach hosted features only over the network, through open protocol packages and their tests. Everything committed here is public, so hosted design, pricing and planning notes don't belong in this repository's files, commit messages or pull requests. Neither does a machine's identity: a test, fixture or audit names a placeholder home (`/Users/someone`), a path from its own temporary folder or the repository root, and an `example.com` address. The Public text workflow fails a pull request whose added lines, new file names, commit messages, title or body hold a home folder, macOS's per-user temporary folder, a personal address or a name in `scripts/public-text-denylist.txt`; `npm run check:public-text` runs it locally.

Planning and audit docs under `docs/` that are gitignored (`docs/audits/`, `docs/meta-harness/`, `docs/meta-harness*.md` and the other ignored pages) are symlinks into the private checkout. Read and write them at their usual paths; a new audit in `docs/audits/<date>/<topic>/` lands in the private checkout directly. Never `git add -f` them. Audits meant to be public go in `docs/public-audits/<date>/<topic>/`, which is committed here. On a fresh checkout, run the private checkout's link script in `../mako-backend` to create the symlinks.

## Wire versions

Four surfaces cross between builds that update apart, each gated by its own version: the link (`LINK_VERSION`, with
`PROTOCOL_VERSION` for envelopes, `packages/protocol/src/version.ts`, every module of `@mako/protocol` but the two
below), the public API (`PUBLIC_API_VERSION`) and its events (`RUN_EVENTS_VERSION`), the sync daemon's requests and
answers (`PROTOCOL_VERSION` in `packages/sessions/src/daemon.ts`, `daemonWireSurface`).
`packages/protocol/protocol-fingerprint.json` holds a hash of
each surface's exported zod schemas (as JSON Schema, so a field, a type or a `.max()` shows) and constants, key by
key, against its versions (`scripts/lib/protocol-fingerprint.ts`). `scripts/test-protocol-fingerprint.ts`, in
`npm run test:protocol`, fails when a key changed or went while its surface's version stayed: raise the version, or,
when every build out there still reads it and a test proves it, record it with
`npm run protocol:record -- --compatible "<why, and the test that proves it>"`. A key that's only new needs
`npm run protocol:record` alone. On 2026-12-07 an installed sync daemon read 4,096 characters of a link's
authorization while the cloud's connection tokens had grown to 4.7 KB: #1587 had raised the limit to 8,192 under the
same daemon protocol, and the check refuses exactly that. A limit kept in a refinement says it with `.meta()`, which
the hash sees (`boundedText`). `npx tsx scripts/protocol-fingerprint-history.ts <range>` runs the check over history:
over the 300 commits before it landed it would have stopped 16 changes, 10 of them in the last 100.

The gateway already carries a problem's type, status and outcome. A held cloud owner uses `owner-unavailable`
with status 409. The local host socket preserves that status as an optional field. Older readers ignore the field
and see an ordinary outage, and a missing status still decodes as an ordinary outage. This needs no link version
change. The cloud conversations and preload tests exercise both outcomes through the existing envelopes.

A history read's kinds (`LiveHistoryReadSchema`) go from a window to the host that owns its conversation, across a
peer or the cloud, and the two can be different builds. Adding the `prompts` and `prompt` kinds raised no version: an
owner from before them refuses the read when it parses it, and the window then marks that conversation's index
refused for its epoch and draws the questions it has loaded, as it did before; a window from before them never asks.
The gateway relays a read without reading its kind. `scripts/test-live-history-transport.ts` reads both kinds through
an owner's socket and a peer forwarding to it.

A placement's `owner` (`AgentsPlaceInput`, the account whose its Apex is) raised no `ORCHESTRATION_VERSION`, which
two devices must share to place at all: raising it would stop every placement between a device on this build and one
on the build before. A device from before reads the call by a schema that drops keys it doesn't know, so it starts
the Fin as it always did, nobody's; and a device of this build given no `owner` by one from before starts it as
nobody's too. `test-fins-placed.ts` (`placement-owner`) places with no owner, another account's and its own. The
account a Fin was placed for also rides on its edge (`Placed.owner`), which a move carries as it is (`MoveTree`'s
records are JSON): a build from before reads the edge by a schema that drops the key, and names the Fin for nobody.
A move's handoff gained the account its Thread's journals were launched for where it left (`Handoff.account`) with no
version either: every hop carries the handoff as JSON or reads it by `HandoffSchema`, which drops a key it doesn't
know, so a destination from before owns none of the Thread's journals, as it never did, and a source from before sends
none.

A snapshot or part read can ask for its answer packed (`pack`, `transport/history-packing.ts`), which raised no
version either: an owner from before it drops the hint when it parses the read and answers plain JSON, and an owner
packs only a read that asked, so a reader from before it never meets a packed frame. A browser's session keeps no
bases and never asks. `npm run test:history-packing` reads through both old ends and a restarted owner.

The video helper's stdin commands (`mako-video`, `native/video-composite/composite.h`) aren't one of the five. A
helper ships inside the same build as the host that drives it (the Mac app's `Contents/MacOS`, the Linux image), but
a host can still meet a helper from another build (`MAKO_VIDEO_HELPER`, a helper on PATH), so a command a helper may
not know is negotiated, never assumed: the host asks `mako-video features` as each recording starts and sends composed
recording pictures (`'S'`, `'X'`, `'F'` formats 3 and 4) only to a helper that answers `"composite"` at the host's
`RECORDING_COMPOSITE_VERSION`. Any other helper, an older one that prints its usage, or one whose answer can't be read
gets rendered pictures as before (`scripts/test-video-helper-protocol.ts`, `scripts/test-recording-composite.ts`). A
change to a composed picture's layout raises both versions, `RECORDING_COMPOSITE_VERSION` in `video-helper-composite.ts` and
`MV_COMPOSITE_VERSION` in `composite.h`. `"reduce"` (the helper resizes smaller exactly as sharp does) is a capability
beside the version, not a change to the picture: a helper that doesn't say it gets only pictures kept at their size or
enlarged, so adding it raised neither version.

The public API's v1 promises the names in `packages/protocol/stable-public-api.json`: its calls, the fields of what
it takes and answers, its events and their fields, and its words (scopes, statuses, webhooks, problem codes). A name
v1 promised stays; a new one ships as `experimental_<name>` (a field, an event type or a word) until
`npm run protocol:record -- --promote` makes it part of the promise (`scripts/lib/public-api-names.ts`).

### Selected display copies

A desktop offers `copyWatch=1` on its account socket. Only a gateway that accepts that version answers
`copy-ready`. Until then the desktop sends no watches. The runtime link and older account connections
keep their existing frames. Each `copy-watch` names an opaque watch, the Session, its placement tag and
the last version read. A matching committed display can prompt a reread with just the watch ID and
the newer version. The tag covers the account, device, Session, Thread, conversation, generation,
harness and native ID as of capture. It grants no access. An untagged version never prompts a reread.
