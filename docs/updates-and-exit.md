# Application updates and exit

This page holds updates, quitting and restarting. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Application updates and exit

`packages/host/src/application/lifecycle.ts` owns pending install/restart
operations and the host's `Admission`, which refuses new prompts while it stops. Count native runs, live requests, queued work,
permission waits, startup, workspace operations, and background builds. A stale
Stop confirmation must never stop a newer turn. Ordinary Quit detaches the
client (on a Mac, to the menu bar); explicit Stop closes managed agents and holds queued prompts.
`application/window-shutdown.ts` requires every affected window to acknowledge draft saving.
Do not close a window with failed draft persistence or interpret a missing
acknowledgement as consent.

Each `/events` reader of this build says what it is (`subscribeRuntime`'s `role`, a follower when the caller doesn't
say), and the host owes each kind something different:

- **A window** (`x-mako-window-stream: 1`): a desk window or the browser desk, which hold drafts. The host asks every
  window to save and waits for its word before it stops, and only a window may own its sampling demand.
- **A follower** (`x-mako-follower: 1`): a `@mako/client` script, the CLI following a conversation, an agent. It holds
  a profile host up and makes it attended, like a window, but a stopping host never waits for it: it has no drafts.
- **An observer** (`x-mako-observer: 1`): another host or an agent view. It holds nothing and is never waited on.

A reader that says none of these comes from an older build. One that asked for history is an older desk: the host
treats it as a window, so it is asked to save and the quit waits for its word, or for it to end its last stream, within
the same 15 s deadline a window has. Its going counts as its word, since a desk that has gone can't save any more. A
stream the host ends itself never does: not its own close, and not letting go of a reader with 64 MiB unread. One that
didn't ask for history is an older script, a follower: it is never waited for, so an older `@mako/client` that never
answers doesn't hold a quit.

A window the quit waits on hears the request again each time it starts listening while the quit waits: when it opens
a stream, and when its desk boots. A desk the host let go may never have read the request, which can sit in what it
didn't read, and a desk whose stream dropped may have missed it; either reconnects and hears it. A desk listens only
from its boot (it subscribes, then boots), and its stream can be open long before that: an Electron window opens its
stream as the host answers, before its page has loaded, and keeps it through a reload. So a window still loading when
the quit asks, or reloaded during the quit, hears it when it boots. Each saves and answers once, however often it
hears one request (`application.shutdown`). Without this the quit waited out its 15 s and failed. Nothing waits for
the window: one that never comes back or boots fails the quit at the deadline, as before.

A browser page reloaded during a quit keeps that quit waiting until the 15 s deadline, and the quit then fails. This
is kept on purpose. Each page load is a new client, so the host doesn't ask the new page, and the page that went can't
answer. Dropping a client when its streams close wouldn't save the quit: the new page is a window the quit didn't
list, so it fails anyway ("Another Mako window opened"). It would also lose drafts, because a page whose stream
dropped may only be waiting to reconnect, with drafts it hasn't saved yet. Only a window's word counts, so a quit
never goes on before a draft is safe.

When the desktop closes its own windows and leaves the host running (`closeClient` in `electron/client-main.ts`,
macOS's Quit included), it asks them itself and does the same: it asks again any window whose desk boots while it
closes, so a window still loading when it asked, or reloaded since, answers without waiting for the deadline. It asks
as the boot arrives, before the host has answered it (the desk listens before it boots), so a host that never answers,
the one Restart Mako is for, doesn't keep that window from hearing it. A window that closes before it answers can't
save any more, so its going is its word. A window whose page never boots still holds the close to its deadline. A
close that fails leaves every window open, each saying why. It is over then: a window opened since isn't asked its
request, and the next Quit asks again. A shared preview that finds another host in its profile's place closes the same
way, and a failure there is logged and leaves it open too.

Restart Mako on a window whose host stays lost (`mako:restart-client`) is that same close, then a restart of the
client. Once every window has saved, it looks at the profile's host and ends one that answers nothing (`endHungHost`
in `electron/hung-host.ts`, loaded only then, off the path to the first window), and the client opens again. A
failure in that step is logged and the restart goes on, so the client comes back even when the host couldn't be
ended (a missing or broken module included). The relaunch waits for that step: a client that went first would meet
the same hung host. If the relaunch itself can't happen, it's logged and the close is undone like any failed close:
the windows stay open and usable, and each says "Mako couldn't restart. Try Restart Mako again." A window whose link
to its host was lost while Mako was closing tries it again then (`HostReconnect.resume`): a try that came during the
close, while the window didn't want its host, is kept rather than dropped. Try now always tries, except while Mako
closes.

An older desk, Electron or browser, closes a stream it lost before it opens the next, and a reloading page's stream
ends with the old page, so an older desk that reconnects or reloads during a quit has gone at that gap. It has gone
only after its last stream if two are ever open at once. An older Electron desk reconnects during a quit only if it
hadn't yet heard the request. If such a desk was the last window the quit waited for, the quit goes on before it
saves: an older Electron desk may show its quit was interrupted, while a browser tab outlives the host with its drafts,
which it stores as they're typed. Otherwise its next stream hears the request again and it saves as usual. This
build's windows say they are windows, so the gap never counts for them.

A few dev scripts from before readers said what they are asked for history too: that checkout's
`scripts/bench-host-load.ts`, `scripts/bench-vs-bare.ts` and `scripts/scorecard-sync.ts`. Run against a newer host,
each reads as an older desk, so a quit while one follows waits the full 15 s and fails. No shipped client does this;
stop the script, or run this build's, which says it is a follower.

Every reader hears `app-shutdown`, whether or not a window is open, and the host takes any reader's word for the
current or just-finished request without counting it; a word for any other request is refused.

Until 2026-12-24 a stopping host waited for every reader but an observer, so one `events()` from `@mako/client` held a
quit for 15 s and then failed it. A follower can't get this wrong by leaving out a step it doesn't know about.
`scripts/test-window-shutdown-streams.ts` and `scripts/test-quit-readers-host.mjs` hold this.

A Thread's composer keeps its words under the Thread's path, however it is on screen: viewed, resumed, started, or
a Session the host lists (`listedDraftKey` in `src/state/drafts.ts`). After a restart the Thread can open by its path
before the host lists its Session, and the send then opens that Session. Until 2026-12-18 a listed Session kept its
words under its own ID, so the draft was missing when the Thread opened, and a send brought it back. Words an
earlier build kept under a Session's ID move to the path when the Session is listed. Words that come with files or a
queued edit stay under the ID until they're sent. `scripts/test-draft-restart.ts` covers this across two processes.

Before waiting for host calls to finish, shutdown cancels worktree storage scans.
A scan stops during the directory walk or between repository reads. A partial
report can never authorize cleanup or hold the installer open for the remaining checkouts.

Restart Mako sits in the app menu (Mako › Restart Mako, the `app.restart` app command), the menu bar item and the
command palette. It restarts the host with the windows (`mako:relaunch`, the lifecycle's `restart`), waiting for
agents as Install once agents finish does. Before 2026-12-10 the palette was the only way to restart it.

### Processes agents leave running

A turn can end with a process its agent started still up: a dev server, a watch build, a monitor, a standing
schedule (`isBackgroundProcess`: a roster entry whose `work` is `command`, `monitor` or `task`). Until 2026-12-18 the
host counted any of it, and the harness's own level (`backgroundTasks`), as a running turn (`residentWorkStatus`), so a
Codex Thread whose turn ended at 02:50 with Review Studio still serving on a port read as running on every rail, and a
restart asked for then waited on it with no end and nothing in the log. A server may run for days and the person may
be using it; it isn't the Thread at work.

Now `backgroundProcesses` (`contracts/background-work.ts`) reads what a session's ended turn left running when that's
processes alone; what its level counts beyond the roster's names is taken as more of them once no agent of its works.
A subagent or workflow at work still makes the Thread running, as before. Each reader treats the processes on purpose:

- **The rail and the Thread** read idle (`workOf` is undefined, `conversationShown` says `idle`). On this desk the row
  keeps its idle mark, with a faint terminal glyph after its title, and its tip and label say "npm run dev still
  running" (`AcpPresence.processes`, `processesText`). The transcript's end says "Still running: …" with Stop, no
  hourglass and no sweep (`BackgroundWorkLine`). Another device's row reads idle without the glyph: the account's row
  schema is strict, and naming the process there would take a link version; it shows once the Thread is opened.
- **Restart, install and quit** list them apart from turns (`LifecycleState.background`, `mako:lifecycle-state`), and
  wait only on turns once the person has said they may stop (`LifecycleCommand` `wait` `stops`, by
  `backgroundKeys`). The desk's sheet names each under "Left running by agents", "Review Studio on port 20053 will
  stop", and with nothing else at work offers Restart now; with a turn too, Restart when agents finish stops them
  after it. The menu bar's Restart Mako and Quit Mako Completely say "Stops …" under their names, and choosing one is
  the go-ahead. A restart asked with no window to confirm in (`mako:relaunch`, a script, Windows' Switch when idle)
  still waits on them. A process started after the go-ahead holds the restart again. Stop agents and restart stops
  everything the person reviewed, processes included. Quit's Keep in menu bar leaves the host, and its processes,
  running, so Quit asks nothing for them unless it's set to quit completely.
- **The log** says once, as an operation starts waiting, everything it waits for with its kind
  (`the restart waits`, `for: "Review Studio on port 20053 (background process of …); Tidy the notes (running turn)"`).
- **Building and installing by itself** counts them as work (`working`) and never hands off past its safe point while
  any runs (`handsOff`): nobody is there to say a server may stop, and nothing continues one after an install.
- **Keep awake** doesn't hold the Mac awake for them (`providerWorks` in `cloud-handoffs.ts`): a dev server can run all
  week, and sleep stops it the way it always did.
- **Cloud handoffs** take no Thread for them alone (`workingThreads`): a cloud machine runs no server for this Mac.
- **Hibernation, moves, account switches and fresh variables** still never cut them silently: `canHibernate` and the
  residency snapshot count `backgroundTasks` and busy provider work as before, a move says what holds it
  ("has Review Studio on port 20053 running in the background", `live-moves.ts`), an account switch waits
  (`accountSwitchWait`), and new variables apply on the next start (`refreshEnvironment`).
- **A cut turn's continuation** names them among what it stopped (`stoppedWork` in `interrupted-turn.ts`), unchanged.
- **The history sweep** (`hasActiveWork`, `isWorking`) no longer waits on a Thread for its server.

`scripts/test-live-conversations.ts` (`backgroundWorkKeepsProviderResident`) drives the case from 2026-12-18: ready,
level 1, a working command; `test-application-lifecycle.ts` the wait, its log line and the go-ahead;
`test-application-sheet.tsx` the sheet; `test-menu-bar.ts` the menu; `test-background-work.ts` the reading, and
`test-keep-awake.ts` and `test-cloud-handoffs.ts` what they leave out. The mock desk shows the sheet with
`?mock&lifecycle=background` or `?mock&lifecycle=turn-and-background`.

### What an agent started ends with its session

A harness starts more than itself: MCP servers, shells, and what those start. When its process ends, whether the
Thread is closed, unloaded after its idle window, moved, its process crashed, or the host stops for a restart, an
update or Quit, everything it started ends too. If the host itself was killed, the next one ends it as it starts
(`docs/providers.md`, "What a harness started ends with it"). A host's stop waits for this, so an update never leaves
an old agent's servers behind.

Three things run on, because Mako keeps them on purpose: the Thread's app (`app_start`), a command given to `wait`,
and background work the harness reports, for which the session isn't unloaded while it runs. A command an agent
detached itself (`nohup npm run dev &`) is reported by nobody, so it's none of these and ends with the session, after
the idle window at the latest. The call gate tells the agent so as it starts one. An app opened through macOS for the
person, such as an editor, stays open.

### Quitting and the menu bar

The host outlives every window so agents keep working, which left a host nobody could see after ⌘Q, with no way
to quit or restart it. Since 2026-12-10, on a Mac, Mako lives in the menu bar for as long as its desktop runs
(`electron/menu-bar.ts`, decided over quitting everything as t3code does, which would stop automations, phone
steering and device follow whenever the app is closed):

- **The icon** is the fin as a template image (`scripts/build-menu-bar-icons.mjs` writes `electron/menu-bar-icons.ts`,
  1x and 2x), recoloured by macOS for a light or dark menu bar. While any agent works or waits for the person it
  carries a dot, with a clear ring cut around it; nothing animates. The tooltip says how many.
- **The menu** (`electron/menu-bar-menu.ts`, its words tested in `scripts/test-menu-bar.ts`) reads the host's
  lifecycle every 3 seconds and again as it opens: a line saying what Mako is doing, each agent at work by name with
  the system's status dot (green working, yellow needs you) and its state, a Fin with the Thread that started it
  (clicking one opens its Thread, `app-open-conversation`, once the window lists it), then Open Mako, Restart Mako and Quit Mako Completely.
  With agents at work Restart waits for them; Option as the menu opens offers Restart Mako Now, which cuts their turns
  for the next start to continue. A pending restart, install or quit says so with its Cancel.
- **Quit** (⌘Q, `application.request("quit")`) does what Settings › General › When I quit says: Keep in menu bar,
  the default, closes the windows with their drafts saved and leaves the desktop in the menu bar with the host
  (`closeClient("menu-bar")`); Quit completely asks the host to quit (`wait`, `quit`), which closes every window and
  ends the host. While agents work the quit sheet still asks, as before (`quitWithAgents`), and keeping them running
  always closes to the menu bar.
- **Quit Mako Completely**, from the menu or the note, stops the host the way Stop agents and quit does
  (`lifecycleCommandFor`): each running turn is cut as `host-quit` and the next start continues it, as after a
  restart. The desktop follows the host out once it stops answering.
- **The first quit's note** shows once (`menu-bar.json` beside the windows' storage), under the icon rather than in
  the middle of the screen: Mako is still running, agents keep working, and where to change it. It closes on a click
  elsewhere or after 14 seconds, and its Quit Completely is the menu's.
- **The Dock icon** goes with the last window and comes back with the next. A Dock icon with no window reads as an
  app still open, which is just what Quit said it wasn't; menu bar apps hide theirs the same way, and the menu bar
  item is where Mako went. Launching Mako again, or Open Mako, brings a window and the Dock icon back.
- **Leaving with no window**. The menu bar follows an orderly host shutdown, relaunching for a restart. The last
  lifecycle reply includes cancellations. A missed read while the desktop connection is still open leaves the
  desktop running. If the connection breaks and the lifecycle read fails, the menu bar can bring back the
  default host. A pending quit, restart or install takes precedence. A system quit (logging out) quits without asking.

### Reconnecting to a running host

After `npm run build:electron`, run `npx tsx --tsconfig tsconfig.scripts.json scripts/test-client-reattach.mjs`
with Claude Code installed. It uses a sealed throwaway host, a local scripted model and window-role socket clients.
It disables continuation after restart, discards the send and approval response bodies, and checks the snapshots
against the original delivery attempt, pending approval and single file append. It checks the same host instance
and provider PID across reconnects. An explicit stop of a second turn must stay interrupted. A missing window
acknowledgement must block close. Two Node processes use the desktop draft writer and reader with file-backed test
storage. This exercises the shutdown gate and draft state without launching Electron.

The replacement client reads a snapshot. A separate observer checks every live revision and feeds the batches to
the public run-event projection, checking the suffix after each cursor. This covers local projection only. It does
not test a deployed event service, a change of builds, or recovery of interrupted turns.

`scripts/prove-menu-bar.ts` runs it on a packaged scratch app: two turns at work, Quit to the menu bar, Quit Mako
Completely, and the next start continuing both. `MAKO_MENU_BAR_PROOF` names a file whose `open` or `open-alt` opens
the menu as a click would, closing itself after a few seconds, so the proof photographs the real menu without taking
the pointer.

Windows keeps its own behaviour: closing the last window closes the client and the host stays. A desktop started
with `--background` (the packaged tests, `test-packaged-startup.mjs`) has no menu bar item, and Quit ends it as before.

### Recovering the desktop host

On Windows the installed app starts hidden at sign-in unless disabled in Startup apps (see [Windows](windows.md)).
On macOS the desktop can open through the person's Login Items. Mako does not register the desktop there.
A running desktop can recover its host. After the desktop itself exits, the next launch attaches to the existing
host or starts one if absent. The independent sync service does not provide a desktop connection.

Windows on the same desktop share an overlapping host launch and key exchange. Each window then opens its own
event stream. The first attempt follows a drop by 500 ms. Repeated failed starts and hosts that answer and then
immediately die back off from 2 seconds to 30 seconds. After 30 seconds connected, the next drop again gets the
fast first attempt. **Try now** joins a pending launch or starts the next attempt immediately. The menu bar uses
the same retry policy with no windows open. Development and named profiles can stop when idle. The separate
agent views app never starts a host.

`npm run test:window-boot` includes an eight-window crash benchmark with a simulated clock. The desktop channel
test exercises interrupted and orderly closes over a socket. Neither test changes system login settings.

### Choosing an update on Windows

A **Development checkout** can serve compiled files through Electron with `MAKO_PROD=1`. It has no
installer feed. For the default profile on Windows, open Settings > Maintenance > Updates. Use **View commits**
to choose a revision you trust, then **Review and build**. Compare the full commit ID in the Windows dialog
with the one you reviewed. Cancel if it differs. This runs unsigned source. Git, Node.js 24 with npm,
network access and room for a separate checkout and its dependencies are required.

The desktop reads main from the public HTTPS URL, with redirects off. It shows the current revision and a
sample of the paths that will stay in your checkout. After approval it clones into a new private folder under
`%LOCALAPPDATA%`. It compares the commit before checkout and refuses a moved branch. It installs the locked
dependencies with install scripts off, builds, checks the Electron entry point in Node mode and records a
digest of the executable and key output files. The build environment excludes the launcher's credentials,
Git configuration and npm settings. A failed build never switches the app.

**Open build** shows the new checkout. **Switch when idle** asks again, then requests a normal restart.
Save terminal work first. **Cancel restart** withdraws a waiting restart. The host waits for work and draft
acknowledgements. The desktop checks the revision, clean tree and digest again before relaunching the new
Electron executable with the default profile and current launch environment. If that check fails, the original
checkout reopens. This checks startup files, not the health of a running replacement. If it fails to start,
reopen the old launcher yourself. No pin or login item changes. A `launch.json` beside the new checkout records
both executable paths, arguments, the profile name and the revision. It contains no environment values. The
desktop never reads launch instructions back from a file. Keep the build folder for as long as you use it.

The optional `defaultCheckout` host hint requires a compiled checkout using the default profile and data root.
Older clients ignore the hint. The new `mako:checkout-update` call stays inside one desktop build and only
accepts state, build or switch. The host, gateway and remote update actions cannot request the build. The
existing restart protocol handles the handoff, so no cross-build protocol changes.

#### Manual rebuild and rollback

On a development server or a custom profile, or if the automatic steps are unavailable, expand
**Manual rebuild and rollback**. **Open checkout** shows the current source. **Copy rebuild steps** keeps the
instructions available through quit. Run one command at a time in PowerShell and stop at any failure.

1. Save the current launcher's command, environment and folder. Check `git status` in the old checkout.
   Back up local work, including staged and untracked files. Leave this checkout and its build intact.
2. In a new empty folder outside the old checkout, run
   `git clone --branch main --single-branch https://github.com/Verbiflow/mako.git mako-next`.
   In `mako-next`, match `git rev-parse HEAD` to the revision you trust in
   [the project's history](https://github.com/Verbiflow/mako/commits/main/). If it differs, stop.
   Review any local edits you want to carry over and reconcile them in the new folder only.
3. With Node.js 24, run `npm.cmd ci --ignore-scripts` in the new folder, then `npm.cmd run build`.
   Run `node -p "require('electron')"` there and verify the Electron path before quitting the old app.
   A failed build leaves the old app running.
4. Save terminal work. In Settings use **Quit when idle**. This asks the lifecycle to wait for work and
   save drafts before ending the host and its windows. **Cancel quit** withdraws a waiting request.
   Closing a window alone can leave the Windows host running. If quit fails, resolve it before continuing.
5. After exit, use the original launch environment from `mako-next`. A compiled default-profile checkout
   can start with `.\node_modules\.bin\electron.cmd . --mako-prod`. A named profile, custom data root
   or dev server needs its original launcher pointed at the new folder. In particular, `npm run desktop`
   normally uses the separate `dev` profile. Keep any custom service configuration in your launcher.
6. Confirm the expected Threads and checkout path before updating shortcuts. If the new build fails,
   quit it completely if running, then use the original launcher in the old folder. This rolls back the
   application files only. It does not undo changes the newer build made to profile data.

#### Installers

An **Unsigned installation** needs a newer installer from the same trusted source. For the project's
[Windows x64 builds](https://github.com/Verbiflow/mako/actions/workflows/windows-release.yml?query=branch%3Amain),
sign in to GitHub and select a successful main run for the desired commit. Download and extract its
`Mako-Windows-x64-…` artifact. Check `Get-FileHash .\Mako-Setup-x64.exe -Algorithm SHA256` against
`SHA256SUMS-windows.txt` before running the installer. A matching checksum checks the download. The artifact
is still unsigned and expires. A successful build does not publish a release.

Only a signed **Release installation** uses the public desktop updater. A Mac release alone supplies no Windows
installer or `latest.yml`. A locally signed Mac has its own checkout builder.

### Local builds

Settings > Updates and the command palette share the same state actions.
Local builds use an explicitly selected trusted checkout and a private copy with
internal workspace links. Physical copies and cleanup must use
`physicalFiles()` (`packages/host/src/base/physical-files.ts`, Electron's
`original-fs` under Electron), not its ASAR-aware filesystem: dependency
archives must remain ordinary files. Exclude nested generated caches and local environment files;
do not relax dependency-link isolation to make copying pass.

When a checkout build needs fresh dependencies, it stages the filtered tree
before replacing the old one. A linked or non-directory dependency root
stops the copy. The builder removes the manifest before changing inputs and
writes it only after validation, so reverting a lockfile after a failed build
forces a fresh sync. It keeps the old install aside until link checks pass
and restores it if they fail. Cleanup only makes discarded directories writable.

On macOS one helper clones the admitted regular
files on APFS and refreshes their timestamps. Links keep their literal targets
and are checked in the final checkout. If cloning fails, the builder discards
the partial tree and uses the ordinary filtered copy. Other platforms keep
Node’s copy with reflinks where available. Unchanged dependencies skip both paths.

`npm run test:checkout-copy` exercises the real Electron filesystem with an ASAR
fixture; pass the checkout path to verify real dependencies, or `-- --app <app>`
to check signed-bundle staging. `npm run test:settings-build -- <checkout>` runs
the complete Settings build service against a private profile without installing
(`-- --from upstream|checkout` picks the source; it prints each step's time).
Manual and automatic builds from either source follow four steps in Settings.
Prepare makes the private copy and installs missing dependencies, preserving npm
security configuration. Build runs `npm run build`. Package makes the app and
Verify checks the bundle and its signing identity. Local updates never query CI
or run test suites or benchmarks. Developers can run the suites separately
with `scripts/ci-update-checks.ts`.

A failed build says
whose it is (`local-update-failures.ts`: the code, the Mac, or the checkout),
what to do next, and the failing command's last lines apart; each step's time
is logged (`build ready`, `build failed`) and carried on the ready build. Public
release updates remain separate from local builds. `package-mac.mjs` stamps the
actual packaged inputs with a build ID, timestamp and source revision, and
the uncommitted files the build took (`makoBuild.uncommitted`, below).
The local installer prepares outside the running bundle, waits for its processes
to exit, retains the previous app, and rolls back failed replacement verification.
Never install over a running app or turn Stop into an automatic prompt replay.
CLI and in-app replacement share `replacePreparedApplication`: it takes an
exclusive per-target install lock, rechecks target identity and live processes,
and restores the previous app when post-replacement verification fails. A lock
left by a crashed installer requires an operator to verify the owner stopped;
never delete it automatically. Process checks include the OS executable name,
not just the mutable process title. Desktop relaunch strips host/profile/Node
launch flags. Installation success and relaunch failure are distinct receipts.
The CLI verifies the new host's build ID before reporting startup success.
Packaged tests must check full host shutdown as well as client Quit/reopen;
`BrowserWindow.close()` is asynchronous, so final client exit belongs to the
last window's `closed` event.

A local build never takes the checkout on trust, and Settings never changes
it. Before anything is copied, `local-update-source.ts` fetches the remote's
default branch (15 s, no credential prompts; offline is said and the last
fetch is used) and reads the checkout against it. The reading's plan offers
two builds and recommends one (`UpdateSourcePlan`): the upstream's newest
commit, checked out clean in Mako's own clone (`upstream-copy.ts`,
`updates/upstream.noindex`: `clone --shared`, so no history is copied, and
`checkout --force` plus `clean -ffd` per build, so nothing untracked goes in
while `node_modules` and the compile output carry over; the recording
encoder is carried from the checkout, packaging checks its recipe), or the
checkout as it is. The upstream is recommended whenever the checkout is
behind, or has uncommitted files and no commits of its own; the checkout
when it has its own commits on top. Settings shows the recommended one as
Build and the other beside it. Nothing is stashed, no branch is switched or
moved. `update:local` builds in place, so it alone fast-forwards
(`forwardable`, `bringForward`: `fastForward` in `@mako/git`,
`merge --ff-only --no-autostash`, refused if HEAD moved since the reading),
after asking. A build that would carry the installed, clean revision doesn't
run: Settings says "You're already on <rev>". The installed revision is the
bundle's `makoBuild`; the available one is the reading's upstream. Settings ›
Updates and `npm run update:local` read it with the same words
(`contracts/update-source-text.ts`), and what a build brought
(`build-changes.json`, keyed by build id) shows under the revision once that
build runs. A checkout 21 commits behind once built and installed the
revision already running; one 35 behind, with another session's 8
uncommitted files, built that old code three times and failed on a test main
had fixed. `npm run test:update-source` covers it against scratch
repositories and a local bare remote, draws every state, and
`test-update-behind-dirty.ts` runs Settings' builder end to end on a checkout
behind and dirty, the checkout byte-for-byte untouched.

Built as it is, the checkout goes in with every uncommitted file in it, other
agents' work in progress included, and nobody should be surprised by that:
each file names who changed it, from the change journal (`writers`,
`rewindWriters`: Thread titles, "you").
`readUncommitted` (`local-update-source.ts`, `git status -z` with renames)
names each tracked change and untracked, non-ignored file (edited, added,
deleted, renamed from, untracked, conflicted; the first 200 by name, the rest
counted), and the reading carries it: Settings › Maintenance says "Includes 41
uncommitted changes" on the offer with the files behind a disclosure, and
`update:local` lists them before it builds. Each updater reads them again as
the build takes its source and hands that list to packaging
(`MAKO_BUILD_UNCOMMITTED`); `package-mac.mjs` stamps it into the bundle as
`makoBuild.uncommitted` beside `dirty` (`buildUncommitted`; packaged by hand
it reads the checkout itself). That stamp is the one record of what an app
took: Settings shows it on the ready build and under the installed revision
("Revision 9a7a5c0c with 41 uncommitted changes"), and the CLI prints it for
the build it made and the app installed. A build from an older updater has
`dirty` only and says just "with uncommitted changes". Nothing answers the
install question for the person: `update:local` takes no `--yes`.

Then the build's node_modules must hold what its package-lock.json lists
(`local-update-dependencies.ts`: each lockfile entry against npm's
`node_modules/.package-lock.json`, by version; optional and peer entries
aside). When it doesn't, as when the upstream's lockfile moved or a pull
changed the checkout's, Settings (phase `installing`, "Installing
dependencies…") runs `npm install --no-audit --no-fund --no-save` in its own
copy, never the checkout (a fresh clean copy starts from the checkout's
node_modules, cloned), and `update:local` runs it in the checkout it builds
in place, with the npm and Node the build uses:
never `npm ci` (it deletes node_modules under whatever else reads it), and
`--no-save` so package.json and package-lock.json stay as Git has them. It's
refused while any package.json or package-lock.json has uncommitted
changes, stopped with its process group after 10 minutes, and every failure
ends with the command to run by hand. Every build step, in Settings and the
CLI, runs through `runProcessGroup` (`application/process-group.ts`): its
own process group, SIGTERM to the group then SIGKILL after 5 s, and a
stopped step settles only once its group is empty, so a rerun never installs
over an install still running. No dependency install script is
approved: the build needs none of the ones npm's `allowScripts` would hold
back, and `test-local-update-dependencies.mjs` (in `test:update-source`)
names each and fails when one arrives or leaves.

### The computer-use driver ships with each Mac build

Windows, Linux and the cloud build the driver `vendor/cua-driver/release.json` pins in CI and ship it with Mako. Until
2026-12-23 a Mac got a new driver only when someone ran `scripts/install-control-driver.mjs` by hand from a checkout
holding the signed package, so a Mac sat on +24 while main pinned +33. Now every locally signed Mac build ships it
alongside the app:

1. **Prepare.** Settings' builder runs `scripts/prepare-control-driver.mjs` before packaging, as a step of its own
   allowed an hour awake (`DRIVER_STEP_MS`). It puts the pinned version under
   `~/Library/Application Support/mako/control-drivers/<version>/` without selecting it
   (`scripts/lib/mac-control-driver.mjs`, `prepareControlDriver`). In order it takes: the version already there,
   whose hash matches its `provenance.json` (or a hand install's `installation.json`) and whose signature meets the
   driver's requirement with this Mac's identity, so an unchanged pin builds and signs nothing; else the checkout's
   own `release/control-driver/<version>/` package; else it builds one. Building fetches upstream Cua at the pinned
   commit, applies `release.patch` (as CI does for Windows and Linux), compiles and signs it with
   `package-control-driver.mjs` in a scratch folder with half the Mac's cores as Cargo jobs, and removes the folder.
   A cold build took 13.5 minutes at two jobs and niceness 10 here and passed 30 on a busier Mac, with about 2.2 GB
   of scratch. It happens only when the pin moves. It needs Rust's `cargo`.
2. **Stamp.** `package-mac.mjs --local` takes what that step put in place (`MAKO_CONTROL_DRIVER_PREPARED` keeps it
   from building under packaging's 20-minute limit; `npm run package:mac:local` and `update:local` build it inline)
   and stamps its version and executable hash into the app as `makoControlDriver`, signed with the rest of the app.
   A build that couldn't prepare one, for want of `cargo` or the network, ships without the stamp and logs why; the
   update still goes in and the Mac keeps its driver.
3. **Select on first launch.** The host of the app at the install target (`localInstallTarget`, so never packaging's
   own startup checks of a new build, nor any other copy) selects the stamped version before it starts a driver
   daemon (`settleShippedDriver`, `selectShippedDriver` in `control/mac-driver-install.ts`): it checks the binary's
   hash against the stamp and the app's signature against `identifier "com.trycua.driver.local"` and this build's
   own signer, then moves `~/.local/bin/cua-driver` to it atomically and records the previous target in the
   version's `installation.json` for rollback. A daemon already running keeps its executable. An unmanaged launcher
   (a regular file, or a link Mako didn't make) is left alone and logged.
4. **Prune.** Then it removes versions nothing needs (`pruneControlDrivers`). It keeps the selected one, its rollback
   target, a newer one (an update built and waiting to install prepared it) and any a running process executes
   (`lsof`). It prunes nothing while another installer holds the lock or when the launcher isn't one of its versions.

`npm run control:driver:install` still installs the checkout's package by hand, through the same code, and prunes
the same way. `npm run test:control-driver-install` covers install, prepare, selection, refusal, the no-rebuild
path and pruning with stand-in packages.

**Signing.** Both the driver and Mako are signed with the Mac's local certificate, not a Developer ID, and nothing is
notarized. The checks above work within that: the stamp sits inside a sealed app, and the requirement names the
certificate's leaf hash. macOS keys Accessibility and Screen Recording to the designated requirement, so every version
signed by the same certificate keeps the person's grants. A Developer ID would let CI build and sign the Mac driver
once per pin, as it does for Windows. A release could carry it, inside the app or as a release asset, and a Mac with
no Rust would still get the driver. The requirement would then name the team (`anchor apple generic and certificate
leaf[subject.OU] = "<team>"`) instead of a certificate on this Mac. Notarization would let Gatekeeper accept the
driver where it now fails `spctl`. Neither changes the selection or pruning steps.

### Building and installing by itself

Shutdown stops both the lifecycle timer and automatic update checks before the
work store closes. A late idle reading cannot start an install. The menu bar can
close while recovering from a lost host, so its last refresh leaves the tray alone.

A locally signed install keeps itself current with no step of the person's (approved 2026-12-09:
"auto build + install when idle"). `application/local-auto-updates.ts` drives Settings' own builder
(`LocalUpdates`) and the lifecycle; Settings › Maintenance shows it under "Builds and installs itself when
agents are quiet", with its switch (on unless the person turns it off, kept in `updates/auto.json`).

- **What it builds.** Always the upstream (`origin/main` of the chosen checkout), at its newest commit, in
  Mako's own clean clone (`upstream-copy.ts`): never the checkout as it is, so no uncommitted file of any
  session's goes in. The fetch goes into the checkout's remote-tracking branch only; its working tree, index
  and branches are never touched. The bundle says how it was made: `makoBuild.from` (`upstream` or `checkout`)
  and `makoBuild.automatic`, from `MAKO_BUILD_FROM` and `MAKO_BUILD_AUTOMATIC` (`updateEnvironment`), shown
  under the installed revision as "built by itself". Build in Settings stays the person's explicit choice of
  either source, the checkout as it is included.
- **When.** Five minutes after the host starts, then about hourly (up to ten minutes of jitter), it fetches.
  It builds only when the running build lacks the upstream's commit (`git merge-base --is-ancestor`), so a
  build of the person's own commits on top of main isn't replaced until main moves past it. It doesn't build
  while the Mac's memory is under pressure (it looks again in 15 minutes), while a build runs, while a ready
  build the person made from their checkout waits for them, or while an install, quit or restart they asked for
  is pending.
- **A newer upstream first.** A build of its own that waits to install keeps looking about hourly. When the upstream
  has a commit it lacks (`LocalUpdates.readyHas`), the look builds the newest upstream in its place, the same clean way,
  so a change merged while the build waited, a harness bump above all, arrives in one install instead of two. On
  2026-12-11 a build of main from just before the Codex 0.177.1 bump waited for quiet; the bump would have come only
  with the build after it installed, an hour or two later, and the person built it by hand. It never replaces a build
  while it installs or an install, quit or restart is pending (read again just before it starts), never starts while a
  build runs (that one finishes, and the next look starts from the newest), and never touches a build the person made
  from their checkout.
  The replacement waits for quiet as any does, but its safe point counts from when the first of them began waiting, so
  a main that moves every hour can't keep a busy Mac from installing. A replacement that fails leaves no build waiting:
  the running app is unchanged, and the failure is retried as any is.
- **Past the person's upstream build.** A build the person made from the upstream (Build in Settings) waits for
  them only while it has the upstream's newest commit. Once the upstream moves past it, the look builds the newest in
  its place, and that one installs at quiet as any of its own; the person's build is never installed from here.
  Waiting for it for good held every update after it: a Build on 2026-12-22 that nobody installed left a Mac 254
  commits behind two days later, a Claude Code bump with a new default model among them, while every hourly look
  logged that it waited for that build. As with its own, a replacement that fails leaves no build waiting: the
  person's older build goes when the newest starts (`LocalUpdates.start`), the running app is unchanged, Settings
  shows the failure, and the failure is retried as any is. Keeping the older build through a failed replacement
  would need its copy of the upstream kept apart from the one the newest builds in.
- **How heavy.** One build at a time, as every local build. Its steps run at niceness 10
  (`AUTOMATIC_BUILD_NICENESS`, `GroupRunOptions.niceness`, inherited by everything a step starts). That is niceness 10, not 10 nicer than
  Mako (`niceIncrement`): a Mako started at a negative niceness, as CI's macOS runner starts its jobs at -10, would
  otherwise build ahead of the person's own apps. A Mako already nicer than 10 builds at its own niceness.
- **Asleep.** A Mac asleep on battery wakes for a few seconds every quarter hour (DarkWake) for macOS's own upkeep,
  and the host runs then too. It starts no build in DarkWake (`readDarkWake`: `pmset -g systemstate` lists no
  Graphics): it logs `the Mac is asleep; the automatic update builds once it's awake` and looks again in 15 minutes.
  Each build step's limit (`BUILD_STEP_MS`, 20 minutes) counts only time the Mac was awake (`AwakeClock`): the host's
  own clock, and every `setTimeout` with it, runs on through a sleep. On 2026-12-22 four builds in a row started
  while the Mac slept, each had under a minute awake across an hour, and each was stopped as "a step took longer
  than its limit… the Mac may be very busy", then backed off to eight hours. A step that does reach its limit says
  which command it was, whether it was still printing and what it printed last. A build the Mac slept through and
  that then failed for a reason sleep explains (a step or git command out of time, the network, a git or file error
  while preparing) says "the Mac went to sleep during the build". It isn't counted against the commit, and it's
  tried again 15 minutes on. A script that failed by itself is the code's, sleep or not. `build failed` logs each
  step's time, the time awake and asleep, and the failure's details.
- **When it installs.** Once built, it waits for quiet and reads it every 30 seconds: no work the lifecycle
  counts (turns, queued replies, native runs, a build) for 10 minutes, nobody at the Mac for 2 minutes (its
  HID idle time, `macIdleSeconds`, the same reading that keeps a notice from buzzing the phone beside the
  Mac), and the next release's harness builds in place (`fetchNextBuilds`, below). A turn, during the build or after it, restarts the 10 minutes, counted from the first reading that
  finds it ended (never from the last that saw it, a whole reading earlier); the build itself doesn't count.
  Then it asks the lifecycle to install once work ends
  (`wait`, `install`), the same path as Install once agents finish, so it never stops a turn; the windows save
  their drafts, the installer replaces the app and opens it again.
- **The safe point.** Fins and Apexes keep a Mac busy for hours, and on 2026-12-10 a build waited all
  evening for a quiet that never came. So an hour after it began waiting (`safePointMs`, the waiting step's
  `safeAt`), with the person still away, it installs the way a restart does: the lifecycle's `stop`,
  `install` (`installHandingOff`) cuts each running turn as `host-quit`, and the next host continues it
  (`continueRestarted`). It does this only when every piece of work is a running turn the next host would
  continue by itself (`LiveConversations.continuesAfterExit`: the restart's own rule, `continueAfterRestart`
  for an ordinary Thread, always for a Fin, an Apex or a turn another Thread waits on); a permission wait, a
  queued reply, a native run or a build holds it (`held`), and it goes on waiting. A failed stop cancels and
  continues the turns it cut. While the host closes it asks no Apex about a turn it cut (`CutTurns.watchCut`):
  a close that took eight seconds once wrote "Mako doesn't continue a turn cut that way" of turns the next host
  then continued. It writes what it installs before asking, and the next host, finding itself on
  that revision, says it once: Settings' line and a toast, "Mako updated itself to …", with how many turns
  went on (`AutoUpdateState.installed`, for a day).
- **A ready build outlives the host.** A ready build's folder and identity are kept in `ready.json`
  (`LocalUpdates.keepReady`), and the next host takes it back (`takeBackReady`) before it prunes old build
  folders, unless it is the build now running or its app is gone. Before 2026-12-10 every start pruned it, so a
  host restart dropped a built update without a word. The title bar shows Restart to update for any ready
  build, local or released, until it installs; it never expires.
- **Failures.** A failed build or install is logged (`the automatic update failed`) and tried again an hour
  later, doubling to a day for failures in a row; the count survives a restart. A build the Mac slept through is
  the exception (**Asleep**, above). A git command out of time is the Mac's, never the commit's. Settings says when it tries
  again. A refused install leaves no lifecycle error behind: the failure is the automatic update's to retry.
- **Asked by another device.** When another of the person's Macs asks for this one's update
  (`mako:place-update`, Settings › Devices or `DeviceFollow`), a locally signed Mac with this on looks at its
  upstream at once rather than at its next hour (`LocalAutoUpdates.ask`), and builds and installs it exactly as
  above: clean copy, once quiet. It answers in `PlaceUpdate`'s words (`localPlaceUpdate`): `downloading` while
  it builds and `installing` while it waits for quiet, each with the commit it builds as the version;
  `current` with the running commit when its look found the upstream already in its build; `failed` with the
  failure while its backoff holds (asking again doesn't build a broken commit again); and `unsupported` when
  it's off, has no checkout, or runs from outside the install target. `mako:place-version` says the same,
  read without starting anything, beside the build's version (a checkout's 0.0.1), build ID and revision. No
  device can order a local build's version, so `DeviceFollow` asks such a Mac once per build of its own, and the
  Mac's answer, from its own `git merge-base --is-ancestor`, decides whether it's behind.
- **Where it runs.** Only in an app running from the bundle an install replaces (`localInstallTarget`,
  `/Applications/Mako.app`), so a copy run from anywhere else, a scratch build or a release folder, never
  replaces the person's app by itself. Settings says so in place of the switch.

A proof runs it on a scratch app: `MAKO_LOCAL_INSTALL_TARGET` names the scratch `Mako.app`, so the install
stages beside it, replaces it and starts it directly with the installer's environment (its scratch home), and
skips the TCC grant reset the person's app shares by bundle id; `MAKO_AUTO_UPDATE_TIMING` (JSON of
`AutoUpdateTiming` fields) shortens the waits. `scripts/test-local-auto-updates.ts` (in `test:update-source`)
covers the schedule, each wait, the backoff and the switch, and builds a dirty checkout's upstream end to end
with Settings' builder: only the compile runs before packaging, at low priority in the clean copy. It also has one Mac's
`DeviceFollow` ask another's automatic update through `placeUpdate` and `placeUpdateState`: built now, Updating…
while it builds and waits, installed only once quiet, current after it reopens on the new build.
`scripts/prove-local-auto-update.ts` drives the scratch app end to end. It strips what the launching shell
carries (npm's variables, which point the packager at the wrong project, and sign-ins), and puts a `codesign`
shim on the scratch app's `PATH`. The shim alone reaches the login keychain, because a scratch home has no
keychains and the local signing identity lives in the person's.

`npm run test:application` covers the lifecycle state machine, draft-close
acknowledgements, source-copy isolation, replacement rollback and real Electron
private-socket clients.
Providers and installations are fixtures; these checks do not replace the user's
app or send provider prompts. `scripts/test-application-sheet.tsx` checks the
quit and install sheet's words, what each choice asks the host, cancellation
and handing off to the cloud.
`test-draft-persistence.ts` also checks failed-save exit refusal and retry routing.
