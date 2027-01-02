# Mako on Windows

Mako's host, its desktop app and its installer run on Windows x64. This page
says what works there, how each claim is checked, and what doesn't work yet.
Every check named here runs on GitHub's `windows-latest` (Windows Server 2025,
one 1024×768 display, no GPU), so "checked" means on that machine: nothing here
has been run on a person's Windows 10 or 11 PC by these workflows.

Builds are unsigned until signing is set up (the release workflow signs only a
version tag's build), so Windows can show a SmartScreen warning. The
[desktop signing checklist](desktop-signing.md) covers enrollment, the
publisher name, required signing and how the installer is verified.

## Reading processes and ports

With the Windows job helper installed, the host asks its watcher child to
start the fixed PowerShell queries for processes and listening ports. A
slow process launch can then delay the watcher while the host keeps
answering requests. The watcher accepts only those exact queries through
the system executable, with its own environment and working directory.
It starts the query in a job tied to its lifetime. If the watcher is lost
the read fails without repeating the launch on the host. Without the
helper or probe reader, the host still owns the command directly.

## Reopening a Session

Before sending a follow-up, the host checks whether another process owns
the Session. Claude Code and Grok locate that registry from the saved file
path, including when an account has its own folder. The check accepts native
Windows separators and older paths with mixed separators. Only a holder the
check sees keeps the message waiting; an unknown location or an incomplete
registry is no evidence of one, and the message goes
([delivery-queue.md](delivery-queue.md), "Who has a session open").

Grok can also hold a Session without registering it. For a follow-up with
no matching registry row, the host checks Windows for running Grok CLI
processes. A Grok process whose Session can't be placed, or a failed process
query, doesn't hold the message. This check runs only when resuming a
specific Session.

Codex, Cursor and Antigravity keep a Session in a file they hold open while
they use it, and OpenCode keeps its Sessions in a database it holds open. On
a Mac the host asks `lsof` who has that file open. Windows has no `lsof`, so
`mako-windows holders <path>` asks the Restart Manager instead, the API that
tells an installer which programs hold a file. The host leaves its own
process out of the answer, and waits for its own provider to exit before it
asks. Codex was seen holding its session file during a turn and letting go
after it, and refuses a second writer itself. Until the helper could
answer, every one of these Sessions waited for good on Windows and a move
into a worktree forked the Thread. Processes are found by name with one CIM
query (`windowsProcessesNamed`), which OpenCode and Grok use. Windows reads
no process's list of open files, so activity in Sessions Mako didn't start
isn't shown there.

Devin's lock files haven't been seen on Windows. With no `devin.exe`
running, nothing can hold a Devin Session and it reopens. While one runs,
the Session reopens too: a lock Mako can't find isn't a holder, and Devin
takes its own lock as it opens a Session.

A check that can't finish yet doesn't fork a Thread moving into its
worktree: the conversation stays moved, asleep, and its next message checks
again.

## A checkout from Mac to Windows and back

`device-roundtrip.yml` passes a synthetic Git checkpoint and Thread handoff
between separate macOS, Windows and macOS runners. The Windows runner edits
the checkout and sends it back. The last Mac reopens the first Mac's store
and checks that a lost receipt cannot create a second owner. Both receivers
reject a truncated bundle before accepting the full one. The jobs exchange
artifacts, so they check file fidelity and ownership across operating systems.
Live [device connections](device-network.md) and provider resume need separate checks.

## What works, and where it's checked

| | macOS | Linux | Windows x64 | Checked on Windows by |
| --- | --- | --- | --- | --- |
| The host, headless | Yes | Yes | Yes | `host-windows.yml`: `/health`, both clients, a Thread on a stand-in harness run, stopped and closed |
| The host's transport | Unix socket in a private folder | Unix socket | A named pipe drawn for each start, both ends proving a shared secret before any request (`@mako/lazy/private-pipe`) | `test-windows-pipes.ts`: a program holding the name is sent only nonces |
| One host forwarding a conversation to another profile's host | The owner's socket and its folder private to the user | Same | Only a profile's pipe as published now, reached by its proof (`isPublishedHostPipe`) | `test-windows-pipes.ts`; `test-live-history-transport.ts` forwards through a published pipe |
| Harness CLIs found and started | PATH and the harnesses' folders | Same | PATHEXT, npm `.cmd` shims run as Node, other batch files through `cmd.exe`; only from folders no other account can write | `test-windows-launch.ts`, `test-windows-pipes.ts` |
| A harness's whole tree ended | Process group | Process group | A job object per provider (`mako-windows run-in-job`); `taskkill /T` where a pid is held. The spawned child is the helper, so a harness that names its own pid (OpenCode's server) is matched as the helper's child (`isLaunchedProgram`) | `prove.mjs`: closing a Thread, and killing the host outright, leave no process; `test-windows-launch.ts`: a program under the helper known by the pid it names |
| Stopping the host | SIGTERM | SIGTERM | `mako-host stop` (Windows has no SIGTERM), Ctrl-Break | `prove.mjs`, the installer smoke |
| Sign-in flows that need a terminal | `script` | `script` | A ConPTY bridge | `test-windows-launch.ts` (the bridge, not a real sign-in) |
| Projects by typed path | `/…`, `~/…` | Same | Also `C:\…`, `C:/…`, `~\…`; shares are opened only when asked, device paths never | `test-host-paths.ts` |
| A harness's folder in the extended spelling | — | — | Codex reports `\\?\C:\…`. The host takes it in as `C:\…` (`drivePath`) wherever it arrives: the catalog's listed rows, Codex's thread replies, saved journals and the thread index. The window converts what's on screen too, for a device on an older build | `test-harness-folder-spelling.ts`, `test-codex-protocol.ts`, `test-stage-layout.ts`, `test-outside-worktrees.tsx` |
| A Thread's app (`thread-processes`) | `ps` | `ps`, `/proc` | One CIM query, kept 1.5 s; ports by `Get-NetTCPConnection` | `prove-thread-app.ts` |
| Local Control (`mako-control`) | Unix socket | Unix socket | `mako-control.cmd`, proven pipes, a relay to the task's worker | `prove.mjs`, the installer smoke |
| Computer use | cua-driver (AX) | cua-driver (AT-SPI, X11) | cua-driver for Windows (UI Automation), shipped beside `Mako.exe`, proving itself to the host | `windows-control.yml`, the installer smoke |
| Browser control | Yes | Yes | Chrome and Edge: discovery, native host, tab video | `windows-browser.yml` |
| Window and display video | ScreenCaptureKit | PipeWire or X11 | Windows Graphics Capture into AMF H.264 on an AMD GPU, else Media Foundation (`mako-video.exe`); no FFmpeg | `windows-video.yml`, the installer smoke |
| The desktop app | Yes | Yes | Yes: per-user installer, login item, `mako:` links, updates feed | `windows-release.yml`'s smoke, which also drives the window |
| Arm64 | Apple silicon | x64 and arm64 hosts | Not built by CI | Nothing: GitHub's hosted Windows runners used here are x64 |

## Staying responsive under load

What agents run can fill a PC, and Mako has to keep answering while it does.

**Priority.** A Windows process passes a class below normal on to everything it
starts. One host started low passed it to its desk, to the host it restarted as
and to every agent, so Mako shared a class with the builds it has to stay ahead
of. The host and the desk now put themselves at normal as they start
(`atNormalPriority`), whatever started them. A provider and all it runs go a
class below, set by `mako-windows run-in-job` before the provider runs, along
with a lower memory priority, so Windows takes a build's pages back before
Mako's. Commands that Mako's own tools run for an agent go below too
(`belowMako`). On a 16-thread PC with every core busy at below normal, a 10 ms
timer came back 51 ms late at the median (101 ms at p99) in a process at that
class, and 5.5 ms late (6.8 ms) in one at normal, the same as on an idle
machine. A Mac and Linux keep one priority for both:
measured there, a lower one for agents gained nothing
(`base/background-priority.ts`).

**Memory.** Windows refuses an allocation once the commit charge (memory and
page files together) reaches its limit, however much memory is free, so both
are read. `mako-windows machine` stays up while the host reads the
machine, and for 45 s after, and answers a line for a line: a memory reading takes under 0.1 ms and the whole
process list about 15 ms (`base/windows-machine.ts`). Memory reads short with
less than a sixth of either left and critically short with less than a twelfth
(`windowsMemoryPressure`). With that, fewer Fins start, idle providers are let
go, no second build starts, and while it's critical new commands wait ([the
build lane](providers.md#the-build-lane)). Without the helper, Node's reading of
physical memory stands in.

**Codex's gate.** Codex runs a session's hook in the session's shell, which is
PowerShell here, and trusts it by a path that starts at `C:\`. The hook's line
and its trust are written for both (`codexCallsConfig`).
`npm run test:codex-gate:live` runs a real Codex against a scripted model,
holds one call and refuses two, one of which then runs with the override the
refusal gave. Until 2026-12-21 no Codex call on Windows
reached Mako's gate.

**What a look starts.** Which sessions other programs hold open is looked at
every few seconds while any is, and each look checks that the process a session
names is still the one that opened it. That reads the same `mako-windows machine`,
once for every session (`processStartedAt`, `windowsProcessesNamed`). Until
2026-12-21 it started a PowerShell for each session at each look: 20 a minute
on a host nobody was using, with three sessions open, at a third of a second of
processor time each. A PowerShell still answers what is read once for an event,
never on a timer: an OpenCode server's launch, Antigravity's running
folders, what holds a control registration, the port an app listens on and an
app's processes.

`npm run test:windows-machine`, `npm run test:windows-starts` and
`npm run test:windows-priority` ask the real helper when run on Windows.

## Session files

Mako keeps the native Windows path when it watches, captures or opens a Session.
The part below a known store root uses forward slashes for matching and for saved
record keys. A restore reads paths in the source system's format and places them
under the destination's own roots. A similarly named folder is a separate store.
Older readers sometimes listed transcripts with both kinds of separator. The next
scan refreshes those entries. Saved references still find the same transcript
and its reading copy under the native name.

Before sending Session originals or reading copies, Mako flushes the record store’s SQLite write-ahead log.
Windows requires write access for that flush. Mako opens the existing log without truncating it and stops the
push if the flush fails.

A cached Session view is a completed SQLite database. On Windows each reader opens it through a private hard
link. On volumes without hard links it makes a private copy instead, at the cost of extra disk space and I/O.
Mako can then replace the published file while the reader finishes paging its previous version. Closing the
reader removes its link or copy. A later sweep retries cleanup if the file is still locked or the process exits.
Because no reader holds the published file itself open, the file that replaces it can get the same file number:
a FAT volume's file IDs are a place in the folder, and its creation times tunnel to a file renamed into a name
just freed. So on Windows a view held under a file's number that isn't the one asked for is read from the file
again, and kept only if the file is still the one it was read from. On macOS and Linux a reader holds the file
itself, so its number can't be given to another file while the view is open.
The cross-platform workflow checks uploads, view replacement and cleanup with synthetic Sessions in
`packages/sessions/test/session-files.mjs`.

Windows can report repeated writes to a file whose writer holds it open. Codex's rollout and Mako's own driver stream each
write many times a turn. macOS reports such a write only when the file is closed. Each write heard moved the Session's
row, asked for a capture, and pushed that capture to the account. A Windows owner did that about seven times as often
as a Mac for the same turns, because the Mac picked these files up at its 15 s look at active Sessions. The catalog
now paces a write to a listed Session that nothing follows, and to a driver stream (`WRITE_PACE_MS`). A file quiet
for a pace is looked at at once. Later writes in that pace are folded into one look at its end.

A harness that opens and closes its file at each write (Claude Code's transcript) is reported at every write on every
platform. Windows and Linux name that a `change`; macOS names it a `rename`, as it names a file that appears or goes.
The catalog tells them apart by the file itself: a `rename` whose path still holds the same file (its device, inode and
birth time), no smaller than when one was last heard there, is a write and is paced. A file that appeared, went, was
replaced by another or shrank is looked at at once. So the same work moves a row and captures as often on every
platform.

A new Session, a sidecar and a shared store are still read at each write. So is the Session open in the viewer, which
follows it. An agent run doesn't follow its Session: it watches each of its files (`watchWrites`), is told when they
change, and reads its own tail. A file watch uses kqueue on macOS, inotify on Linux and directory notifications
on Windows. On Windows an append can change the size reported by stat without a notification while the writer
stays open. Each watched file there shares the viewer's 500 ms stat check, even across multiple runs. A change
wakes the run without requesting a viewer refresh. A quiet file costs one stat per interval and no tail read.
The last viewer or run releases the check. The row, capture and push keep their ordinary pace. The watch stays on the file that's there: a file replaced, gone or back is watched again when its watch or the
root's hears it and at the 15 s active look. A file whose watch couldn't be made (out of file handles, inotify's watches
used up) has no watch to hear it: the root's renames, each 15 s look and another run's watch of it try again. Its runs
are told once the watch is made, or when the file moved (its size or modification time) since they were last told: a
refusal goes on from that telling, so a write is never taken as told by a look that didn't tell it. A watch that fails
is made again and its runs told once, for a write it may have missed before it failed. The refusal is logged once a
streak, which a made watch ends, as does every run of the file stopping. A file is also looked at once after its watch
is made, as macOS registers it only when the event loop next waits: a file replaced before that left the watch on one
nobody writes, and a write before that, even one at the same size, went unheard. When file stamps stand in for a watch, a rewrite at the same size within one tick of the clock the
system stamps files with moves neither. That tick is the file system's on FAT (2 s), HFS+ (1 s) and exFAT (10 ms), and
the kernel's elsewhere: about 15.6 ms on Windows, 1 to 10 ms on Linux before 6.13, about a microsecond on APFS. Its
change time comes from the same clock and an in-place rewrite keeps its inode, so neither would close it; the run reads
that write at its next one. A run watches only the files its entries are written to (`entryPaths`): Codex's state
database, where every Codex thread's name is kept, changes about ten times a turn, and each change told every watched
Codex run to read its tail. A harness that keeps every session's entries in one database (OpenCode, Devin CLI, Cursor's
desktop store and its SDK index) can't be narrowed that way, so a write to one of those files is checked first: the
watched sessions' stamps are read in one query by key (`statShared`) and only the runs whose stamp moved are told
(`docs/providers.md`, `packages/sessions/test/shared-store-moves.mjs`). Before that query a look reads SQLite's index
header in `-shm` with ReadFile, for a commit written but not yet indexed. SQLite writes that header through a mapped
view, and Windows doesn't promise a ReadFile of the file agrees with the view, so a read that isn't consistent (the two
header copies differing, the index not built, salts other than the WAL's, a WAL shorter than its header) counts as a
commit pending: it's checked again, less often each time, until the read changes, then looked at. A torn read costs a
check more. The cross-platform Session file suite exercises these header states (`packages/sessions/test/pending-commit.mjs`)
and appends before close on both sides of a file replacement.
`packages/sessions/test/held-writes.mjs` feeds the catalog the sequences a Windows watch and a macOS watch report,
`packages/sessions/test/write-watches.mjs` drives the watch through replaced, missing and failed files, and
`scripts/test-followed-run-writes.ts` drives a run's watch end to end.

## Joining an account from Windows

Sign in to the same Mako account on both computers. With cloud access and sign-in sharing enabled, a fresh
Windows profile can receive [supported agent logins](device-network.md) and follow refreshes. Codex supports
its default file store here. Mako cannot import a Windows Codex login configured for keyring or auto storage.
An existing CLI key stays in place. MCP server definitions can follow the account, but their secret values
and OAuth sessions stay on the computer where they were added. Browser sessions stay in that browser.

For commands on Windows, Local Control uses cmd.exe with delayed expansion off. Quoted paths with spaces
work as one argument. The home shortcut accepts either slash. A pull from Windows uses the last part of the
Windows path as its default name even when the requesting Thread runs on a Mac. Give a drive root an explicit
local destination.

The Windows host workflow runs `scripts/windows-host/prove-device.ts`. The caller and receiver share a
process and a temporary filesystem. On Windows the proof pulls by absolute path and again by a home
shortcut, then pushes the file back. Elsewhere it maps Windows names to a local fixture. The command
uses the runner’s shell, with spaces in the executable, script and working folder. The proof follows
output through exit and checks that only the originating Thread can stop a running command. Generated
data exercises the Codex file store. The fixture supplies a device list and bypasses the account link
and trust exchange. It cannot establish real sign-in, cross-device consent or handoff performance.

## A Windows Thread in the cloud

A cloud machine runs Linux and can't make a `C:\` folder or a network share's. So a Windows Thread's checkout
goes where its repository's name says, `/home/mako/repos/<owner>/<repository>`, or
`/home/mako/projects/<owner>/<first repository>` around a project's repositories, each at its place in the project
(`cloudRootOf` in `contracts/cloud-folder.ts`). The same holds for a Mac folder on another disk and a Linux folder
outside home. Only the Windows device knows both folders: it sends the machine's, and reads what comes back into its
own. [A folder with another path in the cloud](device-network.md#a-folder-with-another-path-in-the-cloud) has the
details; this is what a Windows Thread can do.

- **Kept ready.** A Thread kept ready in the cloud has its cloud Thread made at the machine's folder, and nothing
  sent for it names a Windows path.
- **Moved.** Every call of a move names the machine's folders: the operation, the carry and the file history in it.
  A Session in a subfolder opens in that subfolder there, spelled as the disk spells it, since Windows opens `SRC`
  for `src` and the machine doesn't. Files outside the Thread's folder stay on the PC, and the move names them.
  While it's there, a window's calls that name its folder (its app, its checkout's refresh, its Pull requests
  board) go with the machine's folder, from the move's plan (`argsThere`, `CloudFollow.there`).
- **Continued while the PC is off.** A going-away's note and a cloud checkpoint name the machine's folder and the
  PC's (`project`, `projectFrom`), and each Session's folder there, so the account can go on with the Thread at the
  machine's folder. They go only to an account that says it continues from them; to any other the Thread waits for
  the PC.
- **Brought back.** A return, or a follow, asks the machine for its folder and lays each repository in the `C:\`
  worktree the Thread left, or the one its branch would have. A project that moved meanwhile comes back once the
  person chooses its new folder.
- **Each harness.** The cloud opens a Session recorded in a Windows folder only for the harnesses its machine image
  says it can (`foreignFolder`). Claude Code, Codex, Cursor, Devin, Grok, OpenCode and Antigravity each say they can,
  each from a Windows recording (`resume.elsewhere.fromWindows`). A Thread with a harness the image doesn't list
  stays on the PC: it isn't put on its own branch, nothing is made or kept ready for it, and the popover says why.
- **Fins in the cloud.** A Fin started with `place: cloud` from a Windows Thread starts from the committed, pushed
  tip of each repository and sends no Windows path. From one repository its machine clones it at the folder its
  name gives. From a project folder of several, the machine makes the project's folder at
  `/home/mako/projects/<owner>/<first repository>` and clones each repository at its place in it, so
  `C:\work\shop` holding `app` and `web` gives `/home/mako/projects/acme/app/app` and
  `/home/mako/projects/acme/app/web`. A Fin's Session is new on its machine, so the image's harness list doesn't
  apply to it. Its reports come back to the Thread that started it, and its work as the branch it pushes.
  `scripts/test-fins-cloud.ts` covers `C:\`, `c:/`, a share and a folder outside home.

Some things keep a Thread in the cloud, or on the PC, rather than write what Windows can't hold:

- **Names NTFS can't hold.** A return or follow writes no name the cloud added that the Windows disk can't hold: one
  that differs from another only by case (`Readme` beside `README`), a reserved one (`aux.ts`), one ending in a dot
  or space, or one with a character Windows refuses (`newNames` in `workspaces/shared-names.ts`). It's checked before
  anything is written, so nothing is, and the Thread stays in the cloud. The window offers to ask the agent there to
  rename the file, then to bring the Thread back.
- **Two texts of one name.** Git on Windows keeps `A.txt` and `a.txt` in its index and one of them on disk. When
  both have changes the cloud made, nothing is written, and the window offers to ask the agent there to commit them.
- **A repository not on GitHub.** The machine's folder comes from the repository's GitHub name, so a Thread whose
  origin isn't on GitHub doesn't move, and a Fin from it isn't placed in the cloud.

What's checked runs on a Mac with Windows paths, since a path's style is read from the string: the folder rules
(`test-cloud-place.ts`), every call of a move (`test-cloud-moves.ts`) and of a return (`test-cloud-returns.ts`), the names NTFS can't hold
(`test-move-checkpoint.ts`) and a Fin's start (`test-fins-cloud.ts`). None of it runs on Windows in CI, and nothing
here has run a Windows PC against a real cloud machine.

## The taskbar

Only a desk created with the Windows caption overlay listens for theme changes
to its caption buttons. Hidden agent views have no caption overlay.

The Windows desktop build makes `dist-electron/Mako.ico` from the current
`public/icons/app-icon.png`. The installed app shares `dev.mako.app` with its
Start shortcut and uses the fin embedded in `Mako.exe`.

In a checkout, Electron creates `Electron.lnk` for notifications using the
process's app ID. Explorer can use the shortcut's icon for the whole group.
Checkout windows therefore use a separate group ID and point at the built
icon. The default profile running the built desk (`MAKO_PROD=1`) supplies a
relaunch command with the checkout path and `--mako-prod` so a pin can reopen
the same desk without a dev server. Vite and isolated profiles omit that
command. Neither the installed app nor the checkout replays a sign-in
switch or link when launched from a pin.

On a Windows test machine with taskbar buttons combined, check a built checkout
with the notification shortcut present. Verify the group says Mako and shows
the fin with one and two windows and with a badge added and cleared. Reopen
from a pin and check the default profile. Repeat the icon check with
`npm run desktop` and the installed app. Check the installed app's existing
pin after an upgrade and the first window brought forward after sign-in.

## Starting at sign-in

The installed desktop registers `Mako.exe --at-login` on an ordinary launch if the executable has no login
entry. A disabled entry in Windows Startup apps stays disabled. A development build, isolated profile or
`--background` proof skips registration. A registration failure goes to the log so the desktop can still start.

At sign-in the first window stays hidden with a live connection to the profile host. The singleton ignores a
duplicate sign-in launch. Opening the app yourself brings the window forward, even during startup, and an explicit
restart drops the sign-in switch and the original link. If an unattended launch fails, the desktop records
the failure and exits so a later launch can take the singleton lock. Closing the last window ends the desktop.
The host can stay running, but after the desktop exits it takes another launch to restore desktop features.

## The installed app, end to end

`scripts/smoke-windows-install.mjs` installs the release workflow's installer
on the runner and uses the app as a person and an agent would:

- The window shows, its host answers, and the helpers sit beside `Mako.exe`:
  `mako-windows.exe`, `mako-video.exe`, `cua-driver.exe`.
- A Thread on a stand-in for a harness's CLI (a `grok.cmd` on `PATH`) runs. The
  agent's own `mako-control.cmd` reaches Local Control; through the shipped
  driver, which must prove itself to the host, it observes a fixture window,
  sets its field, clicks its button, records the window to an MP4 with no
  FFmpeg on `PATH`, and takes an Appshot. Closing the Thread ends everything
  the harness started.
- In the window itself, over its DevTools protocol: a Thread's row is clicked
  with the mouse, its reply read on screen, a message typed into the composer
  and sent with the Send button, and that reply read on screen.
- `mako-host stop` ends the host through its own stop, nothing of Mako's is
  left running, and the app launched again reads back the Thread it wrote.
- The app is uninstalled with it running: no process, login item, scheme or
  native-messaging registration is left, and the person's data stays.

## Limits

- **Unsigned builds.** See above. The trust check on programs the host finds,
  and the DLL-planting check on the installer, don't replace a signature.
- **Elevated windows.** The driver runs at the person's integrity level and
  refuses, in words, a window of a program run as administrator (UIPI drops the
  input and reports success). Driving one needs an elevated or uiAccess driver,
  which Mako doesn't ship. See [Local Control on Windows](local-control-windows.md#elevated-windows-uipi).
- **Background keyboard.** Keys addressed to a background window by process
  aren't offered: focusing the element through UI Automation brought the window
  forward in some runs. Background pointer and element actions are offered;
  typing needs the window in front.
- **Menus** (`invoke_menu`) aren't verified, so that route stays unavailable.
- **Held input after a crash** isn't journaled and released, as it is on a Mac.
- **Which Thread changed which file.** The host's record of changes works on
  Windows: it keeps a Windows path as Windows writes it (`C:\Users\ana\site`),
  whichever way a harness, Git or the system wrote it, and a turn's edit is
  attributed to it on a Windows host (`prove.mjs`). Its suites run on
  `windows-latest` (`host-windows.yml`, the `attribution` job). Open there: one
  case of the writer's recovery (a worker that never answers) doesn't finish,
  and one suite's process doesn't end after its cases pass; both are named
  where they are skipped. A folder named by an 8.3 short name
  (`C:\Users\RUNNER~1\…`) and by its full name is two folders to the record. A
  path a shell command names as Git Bash writes it (`/c/Users/…`) isn't read
  as a Windows path. Files changed outside a project aren't followed on
  Windows or Linux (the system's own history of changes is read on a Mac only).
- **More than one display.** The runner has one. Scaling is checked at 125%
  (below); a second display, or displays at different scales, never were.
- **Video posters.** A video's poster frame isn't made on Windows; a player
  draws the video's own first frame.
- **Words written for a Mac.** The window and the host say "this computer"
  on Windows and Linux where a Mac says "this Mac" (`computer-words.ts`). The
  phone and browser client and the shared setup steps still say "Mac": they
  name another computer, whose system the page doesn't know.
- **Hardware video encoding.** The helper takes a hardware H.264 encoder where
  one enumerates and Windows' software encoder otherwise. The runner has no
  GPU: the software path, the fallback from `auto`, and the refusal when a
  hardware encoder is asked for outright are checked; a hardware encoder
  itself has never run in CI.
- **Pausing a Thread's app** while its files move (SIGSTOP elsewhere) is
  skipped on Windows, and a process that left its run's tree can't be told by
  its environment there.
- **What a process has open**, its working folder and its connections are
  unknown on Windows rather than guessed; listening ports are read.
- **A console's close** gives a host a few seconds before Windows ends it. The
  host stops on it as on Ctrl-Break (both are checked, on a host with nothing
  running); a stop that takes longer than Windows allows is cut short.
- **Arm64.** `package-windows.mjs` accepts `--arch=arm64`, and nothing builds or
  runs it in CI.

## Newly checked, and not checked

- **Display scaling.** `scripts/windows-host/display-scale.ps1` raises the
  runner's display one step, as Settings > Display > Scale does (a program that
  isn't DPI-aware then sees 819×614 where it saw 1024×768, which is 125%). The
  driver's 37 checks and computer use from a Thread pass again at that scale
  (`windows-control.yml`, run 44932409151). Higher scales don't fit a 1024×768
  display, and there is one display, so mixed scales and a second monitor are
  not checked.
- **An older driver.** A driver that says `+mako.30` is started without the
  proof, the log says so, and it lists windows and takes an Appshot. It is
  today's driver behind a shim that changes only what `--version` prints, not
  a build of an older release.
- **Encoder choice.** `auto` fell back to Windows' software encoder and
  encoded; `software` encoded; `hardware`, asked for outright, sent nothing
  and said no hardware encoder could start. No hardware encoder has run.
- **Ctrl-Break and a console's close** on a host with a console of its own:
  both ran the host's own stop and it exited (`host-windows.yml`).
- **Not run anywhere:** Windows on Arm, Windows 10 or 11 on a PC, a GPU, a
  second display, a signed build, a real harness CLI signed in.

## Idle cost

The installed app on the runner, measured by the smoke 30 s after its checks
(`idle` in `smoke.json`, run 44933737038), after two Threads had run and been
closed: 10 processes of `Mako.exe`, 926 MB working set, 708 MB private, 0.3%
of one core.

| Process | Working set | Private | Why it is there |
| --- | --- | --- | --- |
| Desktop (Electron main) | 147 MB | 103 MB | The window's process |
| Renderer | 186 MB | 104 MB | The window's page |
| GPU process | 69 MB | 27 MB | Electron's, software rendering on the runner |
| Network utility | 25 MB | 11 MB | Electron's |
| Crash reports | 16 MB | 9 MB | Electron's |
| Host | 183 MB | 196 MB | `Mako.exe` as Node; outlives the window |
| Host: session catalog reader | 92 MB | 79 MB | Reads the harnesses' session files off the host's thread |
| Host: file watcher | 66 MB | 70 MB | Watches open projects |
| Host: Git helper | 61 MB | 34 MB | Runs Git reads off the host's thread |
| Host: Local Control worker | 80 MB | 76 MB | A loaded spare, kept ten quiet minutes after a task used control |
| `cua-driver.exe` | 33 MB | 11 MB | Started at the first use of the computer; stays while the host runs |

The pool now retires its spare when the last active session or last waiting session closes. The Windows numbers above predate that change.

The Windows host workflow runs `scripts/test-control-activation.mjs` against the built runtime. It calls the
batch launcher from a shell with delayed expansion enabled, checks that the CLI and host share one worker
and times the first status call with a cold worker and a preloaded one. The memory sample is for one
serving worker at rest. It excludes the app and native driver. Closing during native startup refuses queued
requests before dispatch, releases the worker and listener and skips browser setup even if native access
arrives later. This test uses deferred grants and never drives a desktop.

A grant belongs to one launch. Closing a launch cancels pending access before the host releases its grants.
A worker that fails during startup releases its listener even if access is still loading. A provider that
hibernates keeps a running worker and its existing tabs and program state. Pending access is cancelled.
An unbound launch closes and the provider gets a fresh one on wake. If the previous session expired,
the next launch waits for its browser leases to be released. Stopping the wake cancels that launch.
Reusing the same binding name cannot
revive old requests or let an earlier failed launch revoke the new worker’s access. The broker also
rechecks a grant when the driver finishes opening a lease.

Before any Thread has used the computer there is no worker and no driver: 9
processes, about 860 MB (run 44915311620). Electron's five processes are
about 420 MB of that and the host's four about 440 MB. Each of the host's children is `Mako.exe`
started again as Node, so each pays for a runtime (60–90 MB) before it does
anything; that, not their work, is most of the host's share. The watcher and
the Git helper exiting when idle is separate work in progress. The catalog
reader, and Electron's own processes, would remain.

## Storage retirement

For each checkout, scratch or app data folder, the host runs `mako-windows tree-use <folder>`.
On a fixed NTFS drive the helper opens each directory and file for inspection and asks
`NtQueryInformationFile` for `FileProcessIdsUsingFileInformation`. A sharing violation or
another process, including the host, keeps the tree. The helper must see its own process on
each object. It neither changes paths nor closes anyone else's handles.

A missing or older helper, an incomplete reply, a timeout, an unsupported volume, an unreadable
entry, a reparse point, an alternate data stream or a structural change leaves the tree unverified.
NTFS can report a delayed last write on a newly created file. For that signal alone the helper
checks the entire pinned tree once more. Every entry must match the first walk by identity,
size and timestamps, and the second walk must see no further change. Only a complete
`clear` followed by `done` passes. A result covers one tree at inspection time. It cannot prevent
a later open. Retirement checks the holding path afresh and keeps the existing ownership, activity
and file identity checks.

Run `node scripts/build-windows-helper.mjs --require` then `node scripts/test-windows-tree-use.mjs`
on Windows. `npx tsx scripts/test-open-tree.ts` checks the reply and preview rules on any platform.
