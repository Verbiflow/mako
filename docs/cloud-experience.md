# The cloud, done well

Status: design, 2026-12-03, on the person's approval of eight items the same day. This page says how a Thread's work
reaches the cloud and comes back, what a cloud Thread can do on the desk, what the person sees of its machine and its
cost, and what all of it stores. Each section has a **Today** line and a **Built** line; the PRs that build it are
listed at the end and update those lines.

The hosted half (the service's storage, its environment snapshots, prices and limits) is designed in the service's own
documentation. This page names only what a device sends, keeps and shows.

## Words

- **Checkpoint**: a Thread's checkout as one Git bundle (`MoveCheckpoint`): the commits its remote lacks, a commit whose
  tree is its index and one whose tree is its files, untracked ones included and ignored ones never. It is a delta
  against what is pushed, named by its SHA-256. Moves, a cloud machine's saves and cold worktrees already make them.
- **Cloud checkpoint**: a checkpoint a device keeps in the account for one of its Threads, with a small record that
  says when it was taken and what it holds (`DeviceCheckpoint`, below).
- **Save**: a cloud machine's own checkpoint of its Thread (`MachineSave`, `@mako/protocol/saves`), kept so a lost
  machine is replaced.
- **Environment snapshot**: a machine prepared for one project, with the repository cloned and the recipe's setup
  done. A cloud Thread's machine starts from it. One per project per account; not per Thread and not per branch.
- **Machine image**: what every machine runs, one per Mako release, shared by every project and account.

## 1. Cloud checkpoints for every Thread, and Continue from them

**Today.** A Thread's work reaches the account in three cases only: while it works and "Hand off when this Mac
sleeps" is on (`CloudReadiness`, every 30 s, with a cloud Thread standing by), when it moves, and when its worktree
goes cold (`cold-worktrees.ts`). Continue in the cloud, pressed while the Mac is off, clones the branch as pushed and
refuses a Thread that was working, one in the project folder, and one whose branch isn't on GitHub. The automatic
continue after a going-away note exists in the account, behind a switch nothing shows, and only for a note the Mac
sent as it slept, shut down or quit: a dead battery, a crash or a lost network send none.

### What is kept

A Thread on a device keeps a cloud checkpoint when all of these hold:

- its checkout has uncommitted changes, untracked files Git doesn't ignore, or commits its remote lacks;
- its repository's remote is one the cloud clones (GitHub today), and the commit its changes start from is on it;
- the account has the cloud, cloud checkpoints are on, and its project isn't opted out;
- it isn't in the cloud already (a cloud Thread has its machine's saves).

A clean Thread keeps none, and a Thread whose changes are all pushed drops its checkpoint.

The record, `DeviceCheckpoint` in `@mako/protocol/device-checkpoints`:

| Field | What |
| --- | --- |
| `thread`, `device` | Whose it is |
| `at` | When its checkout was read, by the device's clock, and `heardAt` by the account's |
| `folder`, `repository` | The folder the Thread works in and its remote and branch, as a continue makes it |
| `base` | The pushed commit its delta starts from, and a ref on the remote that holds it |
| `checkpoint` | The first repository's bundle (`MoveCheckpoint`) |
| `others` | A project folder's other repositories (`QuietRepository`), as a going-away note names them |
| `project`, `projectFrom` | The enclosing worktree on the machine and the project or worktree it mirrors on the device. A Thread whose folder no machine can make always has both, and its `folder` and `others` are the machine's too ([A folder with another path in the cloud](device-network.md#a-folder-with-another-path-in-the-cloud)) |
| `changed`, `unpushed` | How many files and commits it holds, for the words |
| `left` | What stayed on the device and why (`MoveLeft`: too large, a secret's name, not pushed with LFS) |
| `sessions` | Each Session at its generation, the folder the machine opens it in when it can't make the device's, and the turn that was running, if one was (`SavedConversation.turn`) |

A project-folder Thread's checkpoint holds only its own changes, read from the attribution journal
(`captureThreadCheckpoint`), as its going-away note does today; it never carries another Thread's edits.

For a Thread already in a linked project worktree, a change in any repository needs the complete group.
The host checks the registered folders against both project layouts and verifies each Git worktree and origin.
When a parent is itself a linked project, the host follows its registered slots back to the original project.
Each level must agree on the parent, relative paths, project marker, Git backlinks and origins. If all slots
are in subfolders, the marker names the immediate parent. Otherwise it names the original project. Ambiguous
or missing parents, cycles and chains beyond 16 linked parents stop capture. Opting out at any level applies
to the whole group, including a repeat of its record when a turn starts.
It screens each index, working tree and unpushed history under the same checkpoint policy. Even a clean sibling
supplies its exact HEAD and branch. Each bundle has its own temporary folder. The host publishes the record only
after all bundles are acknowledged. A project opt-out or a secret in any unpushed commit holds the whole group back.

Before sending a new group the host checks each repository again after the last bundle is packed. It compares
the branch, HEAD, remote tips, exclusions and both screened trees. In a shared project it checks the Thread's
attribution journal and Git history again. A mismatch stops publication and keeps the previous record for
the next sweep. These checks do not lock out editors or provide an atomic filesystem snapshot.

The host remembers acknowledged trees for up to 50 Threads. A clean sibling at the same commit can reuse
its bundle. A dirty sibling must match both trees before reuse. Equal hashes within a group upload once.
A missing bundle forces a fresh capture while retaining the prior record and its Session holds.

Recovery checks the full ordered list prepared by the machine and validates every bundle before changing a checkout.
A missing repository, a changed sibling origin or local edits stop recovery. Retries identify the whole group.
The existing cloud project format needs absolute POSIX paths and supports at most 32 repositories. A Thread in
several linked worktrees stays on its device at sleep or shutdown because the single-checkout standby cannot
represent it. An explicit move still takes all repositories. These checks add no checkpoint trigger or permission.

### When

- **After a turn's writes**: 5 s after the last tool call that wrote (`CAPTURE_AFTER_WRITE_MS`), so a burst of edits
  makes one; at most every 30 s while the turn runs; at once when the turn ends.
- **After a change from outside a turn** (the person's editor, a `git commit` in a terminal): every 15 minutes,
  check up to 50 eligible Threads active in the last seven days. The newest reported activity goes first.
  Queued turn starts, turn ends and shutdown requests take priority. Threads sharing a folder keep separate records.
- **On sleep, shutdown and quit**: inside the sleep hold (`SLEEP_HOLD_MS`, 25 s), what is pending is captured and sent
  first, newest change first, before the going-away note. A Thread already sent at its current fingerprint costs
  nothing there.
- **Never for nothing**: the same checkout makes the same bundle, and the account answers `HEAD` for a hash it has,
  so an unchanged Thread uploads nothing and a repeat costs one small request.

An idle Thread gets no standby machine. Standbys stay for Threads at work, as today: a standby is a running machine.

### What it costs the Mac

One uploader per Mac (`CloudCheckpoints`), beside the readiness rounds:

- **One upload at a time**, newest change first. A Thread's queued checkpoint is replaced by its newer one, never sent
  twice; twenty projects changing at once is twenty small uploads in turn, not twenty at once.
- **Captures at background priority**: Git runs under `taskpolicy -b` and reads the copied index, as a turn's local
  checkpoint does (`WorkspaceSnapshots`), so the agent's own Git never waits on it.
- **Spacing grows with size**: a Thread's next upload waits at least 30 s, and at least as long as its last one would
  take at 32 KB/s, so a 1 MB delta goes at most every 30 s and a 15 MB one every 8 minutes. A turn's end always sends.
- **Increments for large deltas** (second step, built if staging's numbers ask for it): a delta over 4 MB is sent as a
  thin bundle against the Thread's previous checkpoint, a chain of at most 8 on one whole bundle, sent whole again
  once the increments pass half its size.
- **A budget per Mac** of 200 MiB an hour for background uploads. A group must fit before the first upload.
  Bytes sent still count if publication stops. Turn boundaries and shutdown can exceed this allowance.
- **Paused** in Low Power Mode, on battery under 20% (`base/power.ts`), and on a network macOS marks expensive or
  constrained (a phone's hotspot, Low Data Mode). The sleep flush still sends on battery; a metered network still
  doesn't.
- **Caps**: a checkpoint is at most 64 MiB; past it, the Thread keeps its older one and the record says
  `too-large`. An untracked file over 8 MiB stays behind and is named in `left`.

### Continue from the newest checkpoint

Continue in the cloud reads the Thread's newest cloud checkpoint and continues from it. The offer
(`ContinueOffer`) carries it: `checkpoint: { at, changed, unpushed, left }`. The arrival applies it as a move's does
(`applyArrivalCheckout`), and the way back weighs the device's worktree against it, so nothing the device changed
after it is written over.

Three refusals of `continueRefusal` become continues when a checkpoint is there:

| Refusal today | With a checkpoint |
| --- | --- |
| `no-repository`: its branch isn't on GitHub | The machine clones the remote at the checkpoint's `base` and lays the bundle on; the unpushed commits ride in it, on a branch of the same name. |
| `working`: it was working when the device went quiet | It continues, and its running turn goes on as a lost machine's does (`machine-lost` continuation), marked uncertain: the agent is told the last step may not have finished. |
| `no-worktree`: it works in the project folder | It continues on its own branch, made from the checkpoint at the worktree name its move would use. When the device is back, the Thread's own changes leave the project folder as after a going-away note (`cloudHasAll`). |

Without a checkpoint each refusal stands as today. `waiting` stays a refusal: only the device can answer the question
it shows.

**The words** state the checkpoint's age against when the device went quiet:

- "From its checkpoint 40 s before *Mac* went quiet · 3 changed files and 2 commits not pushed."
- Older than the device's last activity by more than a minute: "From its checkpoint 12 min before *Mac* went quiet.
  What changed after that stays on *Mac* and is kept when it's back."
- Working: "It was working when *Mac* went quiet. It goes on from its checkpoint 8 s before, and its agent checks the
  last step, which may not have finished."
- Left behind: "2 files stay on *Mac*: one over 8 MB, one named like a secret."

One function says them (`continueCheckpointWords` in `contracts/cloud-continues.ts`), for the desk's notice and the
web client's sheet alike.

### Move my Threads to the cloud when this Mac goes offline

A switch under Settings › Devices & sync › Handing off, below "Hand off when this Mac sleeps": **"Move my Threads to the
cloud when this Mac goes offline"**, "If it loses power, crashes or drops off the network while agents work, they go
on in the cloud from their last checkpoint." It is the account's `handoff-auto` switch, now shown, and it covers a
device that went quiet without a note: two minutes after the account marks it quiet (its link down past the quiet
limit), each Thread that was working, and each that a message is waiting for, continues from its newest checkpoint as
if pressed. A device back before then cancels it. Off by default: it moves work without a press.

**Built:** the protocol (`@mako/protocol/device-checkpoints`, `ListedSession.checkpoint`, the offer's checkpoint, link 39 for a lost turn), the Mac's uploader (`conversations/cloud-checkpoints.ts`: triggers, spacing, budget, power, secrets and large files left), the continue words on the desk and the web (`continueFromWords`), and the switches in Settings › Devices & sync › Handing off and each project's Cloud part. The account's half (records, sealing, collection, limits, continue and offline continue from a record, `CHECKPOINTS_DEFAULT`) is in the service. Differences from the design: the per-account key is derived from the environment's sealing key, not a new secret; increments are not built. Since then: a metered network is read through the sleep watch helper's `NWPathMonitor`; a turn's start reaches the account as the record alone; a Mac back from a crash holds every Thread it kept a checkpoint of until the account says whose it is; and the account collects its older move checkpoints too (machines' saves but each Thread's newest, after a day), cold worktrees' never.

## 2. A cloud start says what stays behind, and can bring it

**Today.** A cloud start clones the folder's upstream branch (`folderRepository`), and the person's uncommitted and
unpushed work stays on the Mac with nothing said. A folder whose origin isn't on GitHub still shows the Cloud choice
and fails on send.

- When Cloud is chosen on a folder with changes, one line under the chip says what the cloud starts from and what
  stays: "Starts from origin/main · 3 uncommitted files and 2 commits stay here", with **Bring them**. The counts are
  the session's watched `GitStatus` (`files`, `ahead`); with no upstream on the remote, the base is the remote's
  default branch and the commits are counted against it.
- **Bring them** is a local start in a worktree of its own made from the folder's state (the changes come along, as a
  project-folder move's own branch does), then a move of it to the cloud as its first turn starts, with a handoff, so
  the turn runs in the cloud. It reuses the move's carry (`move-carry.ts`) and takes the standby made while the
  message was typed. The step line says "Bringing 3 files and 2 commits".
- **Other remotes.** Cloud stays offered only where a machine can clone: a GitHub remote. A folder with another
  remote, or none, shows the chip with the reason and its one action: "This project's remote isn't on GitHub, so a
  cloud machine can't clone it." and **Move it after starting here** (a local start, then a move, which carries the
  checkout as a bundle on top of a clone, so it needs no clone of its own once the cloud takes whole-history
  bundles; until then, the action is hidden and the sentence alone stands, with no button).

**Built:** the line beside the Cloud choice, read from the host (`mako:cloud-start-plan`, `CloudStartPlans`):
"From origin/main · 3 uncommitted files and 2 commits stay here" with Bring them, or "From origin/main" alone. Bring
them is better than a local start and a move: the cloud start captures the folder's checkout as a cloud checkpoint
does and its machine lays it on the clone (`mako:move-stage` with no sessions) before the harness starts, so nothing
runs on this Mac first and nothing waits on a hand-over; the folder keeps its own. What never leaves a checkpoint
never leaves here either: ignored files, secrets, dependency and build folders, files over 8 MB stay, in the
checkpoint's words; an unpushed commit that holds a secret keeps everything here (Can't bring them, its file named). A folder whose remote isn't on GitHub keeps the
choice on this Mac with the reason on the chip; there is no Move it after starting here until the cloud takes
whole-history bundles. A machine image with this Mako is needed before Bring them works in a cloud.

When a machine links while its agent is placing carried files, reads and move readiness can proceed. Both staging
and arrival wait for the agent to finish. Otherwise Git could remove a newly linked file during cleanup or count it
as an unexpected file during verification. If placement misses the existing deadline, the host refuses the checkout
before touching the clone. Every checkout still has to match its checkpoint.

**While writing a new Thread.** Choosing Cloud or opening a tab makes nothing. At eight trimmed characters the
composer asks for a machine without sending the draft. The explicit Start button during setup also asks. Each draft
gets its own clock. Continued writing renews the request every 30 seconds, subject to the host's limit on unused
preparations.

Send checks the repository, signed-in account and device, and the revision of the files to carry. If the machine is
still reporting its folder, Send takes that read over and starts the harness with the message. If the harness has
already started with the same settings, Send supplies the message under the same conversation ID. Changed settings,
a one-time account, a separate launch mode or **Bring them** require a fresh conversation on the same machine.
The first message always goes through the ordinary outbox.

**Cloud Fins from a project folder of several repositories** start from every repository in it, each at its committed, pushed tip (`CommittedFinSource.project`): the machine makes the folder at its own path when it's in a home folder (`/Users/<name>`, `/home/<name>`), and otherwise, a Windows folder, a share's or one on another disk, where its first repository's name says (`/home/mako/projects/<owner>/<repository>`, `cloudRootOf`), then clones each repository at its place as a project folder's move does (`mako:move-ready`), verifies every one, and the Fin works in the folder; uncommitted or unpushed work in any of them refuses the start, naming which, and nothing uncommitted is carried. A `cwd` inside one repository starts it in that one alone.

**A cloud Fin with a workspace branch** (`workspace: { branch }`) starts from that branch's pushed tip in each repository (`captureFinSource` with a branch, `branchTip`), not from the lead's checkout: its machine clones each at the branch, so the lead's own work on other branches, or someone else's untracked files in a sibling repository, doesn't hold it back, and its checkouts are left as they are. What the Fin's branch would need still refuses it, naming the repository: a branch its remote lacks, a branch here with commits its remote lacks, or a checkout with the branch checked out that has uncommitted work. **A base and no branch** (`workspace: { base }`) is never ignored: as a local start makes the Fin's worktree from base's commits, a cloud Fin starts from the pushed tip of the branch base names in each repository (`origin/main` and `refs/heads/main` name `main`), and uncommitted work in a checkout on base isn't the Fin's either way, so it doesn't refuse it. Commits on base its remote lacks do, since a Fin started here would have them, and so does a base that isn't a pushed branch (a tag or a commit): its machine clones a branch. With both, the branch is what it starts from. The host passes the start to the capture whole (`accountCloudFins`), which `test-fin-source.ts` checks through that wiring. With no workspace, the folder's own checkouts are the source, as above, and a dirty or unpushed one refuses it.

**A cloud start the account doesn't answer** keeps its row, asked again under the same op (`makeCloud`). It's asked again at once the first time, then after 2 s, doubling to a minute (`StartQueue.lostAgain`), until the account answers or the start is stopped. A device's lost start waits for that device to say what it offers again; the cloud has no such word, so every drain of the queue asked it again: on 2026-12-22 one start the account kept failing was asked 665 times in 7 minutes, and an account that fails at once was asked about 29,000 times in 44 s, starving the host's loop. `scripts/test-fins-cloud.ts` ("lost answers again") holds it.

**A Fin starts a cloud Fin as its lead does.** The account holds the Apex a placement names (`CloudFinPlace.apex`) to a Thread the placing device lists, and a Fin listed inside its lead's Thread has no row of its own, so its start names the Thread whose row it is (`listedThreadOf`), the one a standing grant for the Apex covers; the new Fin is still the Fin's own, reporting to it. `scripts/test-fins-cloud.ts` and `scripts/test-fin-source.ts` cover both.

## 3. A cloud Thread on the desk does what a local one does

**Today.** Files, Changes and Git are routed to the machine (`ELSEWHERE_CALLS`). Pull requests run `gh` on this Mac;
Open in editor and the drafted commit message are refused with a notice.

- **Pull requests**: `mako:pull-request`, `create-pull`, `merge-pull`, `github-status` and `git-generate-message` are
  routed the same way and run on the machine, with the person's GitHub access there (`actingAs`). The Pull requests
  tab lists a cloud Thread's repository (`pulls-offered.ts` by repository, not by folder).
- **Open in editor** opens the local follow worktree when one follows the Thread and the person hasn't edited it,
  and says it is this Mac's copy as of the last turn. Otherwise the action reads **Bring back to edit**.
- **Until each piece is routed it says where it runs**: no Open in editor where it would fail. No surface acts on this Mac for a cloud Thread without saying so.

**Built:** mako#1622, mako#1674. Pull requests, the Pull requests tab's board and commit drafts run on the machine
(the board by folder, routed there, rather than by repository); Open in editor opens the followed copy or offers Bring
back to edit; a machine from before them says so beside Bring back to this Mac. Machines answer them once their image
runs this Mako. Then: a command running in a cloud shell, silent or not, keeps its machine awake and its tab says so; a
restarted host finds the machine's running shells again; a pull request opened from a cloud folder's board is read on
its machine; Reveal in Finder follows Open in editor; and a commit message is drafted by this Mac's model from the
machine's changes, kept there so Commit commits exactly what it says.

## 4. Machine controls in the Local/Cloud chip

**Today.** The chip's popover for a cloud Thread says "Where this thread runs" and offers Bring back. The host knows
when the machine is asleep, waking or awake. When the machine answers again, the desk also retries a pending
read of the visible conversation or its changes that failed while waiting for it.

The host loads its HTTP client on the first cloud request, checkpoint transfer or handoff. A host
that stays local needs no connection pool. A wake discards pooled connections so the next request
cannot reuse a connection lost during sleep.

The cloud says nothing of how long it keeps an idle connection (no `Keep-Alive: timeout=`) and keeps one for minutes,
so undici's own four idle seconds are what end a pooled connection, and the cloud never closes one under a call on a
slow link. The scorecard's test cloud does the same (`scripts/lib/sync-bench-cloud.ts`). A connection can still be
lost under a call: a server restarting, a proxy on the way. A read that went out on a kept connection and heard nothing
before it closed goes once more on a new connection, once, as browsers do (RFC 9110, section 9.2.2). Its deadline runs
from its first send: a read sent twice waits no longer for its answer than one sent once. A read is a GET
or HEAD, or a POST whose body only asks (`Question` in `usage/cloud-account.ts`: history pages and heads, the desktop's
archive, the Thread index's search). A write is never sent twice, a PUT included: it may have been done before the
connection closed, and only its caller knows whether doing it again is safe.

A failed call says how it failed (`CloudFailure` in `usage/cloud-failure.ts`): `unreachable` when no answer came, or
none in time (a timeout here, or a 408, 504, 522 or 524 there); `busy` when the cloud said to try later (425, 429,
503); `failed` for any other 5xx, the cloud's own failure; `refused` for any other 4xx; and `unreadable` for an answer
this build can't read. HTTP alone would call that last one a success, so it gets its own `cloud request` line at
`stage: answer`. Each kind has its own words when the cloud's answer gives none, so a server's failure isn't called a
refusal. A busy answer's `Retry-After` is kept with it, for a caller that waits on it, read only as HTTP writes one (seconds or a date); any other value is none. How long a wait to hold to is the caller's to say. An answer whose headers came but
whose body then stopped arriving, or that nobody read in time, is `unreachable` too: its words say only that it stopped,
and what it stalled on is in the call's line and its `cloud.answer` event. A sign-out or a switch of account under a
call, or before it, is no failure of the cloud's (`SignedOut`), and isn't reported as a call that failed. A sign-out
counts from the moment it begins, not once it has forgotten the account: it asks the cloud to remove this Mac first,
so a read sent again meanwhile doesn't go, and a 401 the cloud gives a call after that removal is the sign-out's own
answer, not a refusal. A caller decides by the kind when asking again can help (`docs/device-network.md`).

A gateway can answer heartbeats while one read waits for a wake that never answers. The host gives the read one
minute across all attempts, including connection setup. At that point the socket forgets just that waiter. Other
calls and subscriptions continue, and a late reply cannot answer a fresh read. If the reader closes its
subscription or session before the socket opens, cleanup leaves a failed opening to the connection's
existing error handler. This changes no wire fields.
Giving up on a reply never establishes whether the operation ran.

The host can repeat an active read once within this budget. A passive look makes one attempt. Overlapping Git
status, pull request and live reads share a pending answer only for the same owner, request, history format and wake
permission. A write, a batch, a wake or a different connection ends sharing. Focus renewals and releases each reach
the gateway as passive calls. They neither wake a machine nor start a conversation capture.

Viewing a cloud Thread never leaves anything waiting in its queue, where it would keep the Thread from being archived
("A message is on its way"). What a window asks by itself as it shows the Thread goes passive: the files its
transcript names, the place a limit moved it from, and the machine's last setup, as well as the app tab and focus.
The transcript and changes still wake the machine. They go as reads that won't wait out a failed start
(`whenUnstarted: "refuse"`), so a machine that can't start answers them as soon as its wake fails, and the desk asks
again when it answers. Before this, opening a Thread whose machine couldn't start kept each of those calls queued for
up to half an hour. `WINDOW_LOOKS` in `CloudConversations` lists them, and `test:cloud-conversations` holds it.

An unavailable device can use its saved copy only after a definite refusal. A cloud disconnect stays a cloud
disconnect even if it names a conversation. The host preserves the existing conversation and delivery fields when
forwarding it. Desktop main returns a structured failure to its own preload so Electron cannot add an exception
class to the words a person reads. A failed read never suggests a lost action.

Stop targets the dispatch visible when pressed. The desk joins presses for the same turn
or background work and sends Stop once. A definite refusal offers **Try Stop again**. A lost reply or acknowledged
request offers **Check status**, which only reads. The owner determines when the turn ends. A later turn has
independent controls even if the previous Stop has yet to answer.

A cloud owner held for explicit recovery answers `owner-unavailable` with status 409. This ends a read or a
write immediately, including a passive lookup. Status 503 still means a temporary outage. The desk and browser
keep the conversation and draft available, remember the hold across reloads and stop automatic reads, sends and
typing wakes for that conversation. **Check status** asks for a fresh snapshot. A successful read lets work
resume, but only a receipt can confirm an earlier action. A failed check leaves the hold in place.

A move can also meet a recovery hold when the gateway answers a hand-over, a refusal or a status read.
After release the source keeps the move in transit and stores the hold with its plan. Both outcomes stop
automatic checks, including after restart. Even an unapplied request says nothing about who now owns the
Thread. The move notice asks the person to contact Mako support. **Check status** reads that move once,
without repeating the hand-over or asking for a refusal. Only a matching claim or refusal settles ownership.
A reply for another move leaves the Thread in transit even on the first read after release.
Before release the Thread stays here. A hold ends automatic cleanup of an unused destination, even if
cleanup was already running. A lost reply leaves one cleanup request to retry after restart.

Opening a cloud folder leaves the initial Git read to the desk. If the read times out, Changes and History offer
**Refresh changes**. The conversation offers **Try again** in its own pane. Both keep any content already shown.
Git answers and retries belong to the tab and opening that requested them, even when two machines use the same path.

The popover gains a machine section, in this order:

- **State**: "Asleep · wakes when you send", "Waking…", "Awake", from a per-conversation store of the
  `cloud-machine` event.
- **Keep awake 1 h**: the Thread's machine stays up through its idle rule until then, and the line says "Awake until
  4:10 PM". It counts as machine time.
- **Size**: "2 CPUs · 4 GB", read-only until sizes are offered.
- **Setup**: "Set up" with the recipe version, or when the machine's setup failed or ran degraded, "Setup didn't
  finish" with **Show log** and **Run setup again** (the recipe's setup on that machine, routed like the app tab's
  calls).

**Built:** the section, read as the popover opens from the cloud's word (`GET /v1/threads/<t>/machine`, which wakes
nothing) and kept current by the host's `cloud-machine` event; Keep awake 1 h (`PUT …/machine/keep-awake`, one more
signal in the Thread's idle rule, built like an open SSH stream); the size read-only from the service; the recipe's
refresh on the machine (`mako:checkout-refresh*`, the same `CheckoutRefreshes` path the machine runs on open and wake)
with its log and Run setup again, said only where the machine's Mako can say it. `test:cloud-machine-ui`.

## 5. What it costs

**Today.** Machine time is metered per Thread in the account and shown to nobody; Settings › Usage › Across your
account lists token spend by device and folds every machine into one row.

- The chip's popover says the Thread's machine time: "Machine time: 1 h 12 min this week".
- Settings › Usage › Across your account gains "Cloud machines": the week's machine time, its Threads by time, and
  how many machines the account may run at once, with how many run now. That limit is the one that says "Mako Cloud
  is full", so the person sees it before they meet it.
- One route answers both (`GET /v1/usage/machines`), read from the meters the service already writes.

**Built:** the popover's "1 h 12 min this week", and Settings › Usage › Across your account's "Cloud machines this
week" with its Threads by time and how many run now. The service keeps each machine's metered time by day and Thread in
the account's workload ledger, with a running machine's time since its last hourly meter. No account has a running
limit of its own yet, so no ceiling is shown; the answer's `limit` carries one once a plan sets it, and the line then
says "2 of 8 running now; past 8, Mako Cloud is full until one finishes". `test:cloud-machine-ui`.

## 6. One-tap environment setup

**Today.** A project without a recipe runs in the cloud with no setup; the recipe is written by an agent from
Settings › Projects & Git › Environment ("Set up in a new Thread"), and the cloud snapshot is rebuilt by its own button.

When Cloud is chosen for a project with no recipe, or with a snapshot older than its published recipe, or whose last
build failed, the line under the chip says so with **Let an agent set it up**. One press starts the recipe Thread
(`startProjectSetup`) and, once it publishes, runs Test setup and rebuilds the snapshot (`environmentSetupRebuild`),
with no second press. The line then reads "Setting up · in *Thread*" and links to it.

**Built:** Let an agent set it up beside the Cloud choice for no recipe, one that doesn't read, or a last build
that failed (its reason in the tooltip); one press starts the setup Thread. The account builds the snapshot again as
soon as a version is published, which is the Test setup and the rebuild in one, so no second press follows. A snapshot
behind its published version offers Build setup v*N*. Snapshots are one per repository, made only where cloud Threads
start, at most 25 an account.

## 7. Honest loss words

**Today.** A machine lost after a save says "Changes after 2:41 PM weren't kept".

The notice names the save's age against the interruption and what didn't survive it, in the person's terms and never
naming a machine (the person's rule of 2026-10-28): "Changes in its last 40 s weren't kept · Back from its save of
2:41 PM · npm test didn't finish". `ThreadMachineNotice` gains `lostAt` (the account's last word from the machine) and
`running` (the saved turn's call), both optional so older readers say what they said before.

**Built:** the words, and the notice goes by itself once the Thread's next turn has run and ended (its agent went on
from the save), so it never waits on a "Got it". `test:machine-notice-ui`.

**A save that can't be restored.** A new machine restores its Thread's save before it connects, and tries
`MACHINE_RESTORE_TRIES` (5) times, 1, 2, 5 and 10 s apart. If every try fails, it never connects, since a machine that
spoke without the save would work on a checkout that isn't the Thread's. It says so once (`PUT machineRestorePath`,
`MachineRestoreFailure`), with the last error, which names the step that failed: reading the save, laying down the
checkout, opening the sessions or continuing a cut turn. Another machine would restore the same save the same way, so
the move fails there: the person gets the `failed` notice, and no machine is made until their next message. Before
this, a machine kept trying and never spoke, and one Thread's machines were replaced every two minutes for four days
(2026-12-13 to 12-17). `scripts/test-machine-runtime.ts`, and `scripts/test-machine-saves.ts` for a save in an older
format.

**Archiving a Thread whose machine can't start** (2026-12-24). Archiving asks the machine to pack the checkout, so a
machine that can't start used to leave one way out, "Archive anyway", which kept nothing of the checkout. Now the
cloud's refusal says what its newest save of the Thread holds. When that save holds all its work, the device archives
from it at once and asks nothing. Otherwise the toast says exactly what archiving anyway leaves out (what changed after
the save, and why its newest changes weren't saved, or that no save reached the cloud), with "Try again" first and
"Archive anyway" beside it. An archive from a save can be restored on a Mac like any other. `CloudArchiver` in
`packages/host/src/contracts/cloud-archive.ts`; `scripts/test-cloud-archive.ts`.

## 8. Private repositories, and the wake

**Private repositories without the App.** Every "can't read it" ends in an action: **Give access** with the App's
install link when the service has one, and otherwise **Use your GitHub sign-in**, which lends this Mac's GitHub token
to the account as one device sign-in (the borrowing that exists for one GitHub token), so cloud Threads clone and push
as the person. The turn-on card never says only that it stays on this Mac. The composer checks access when Cloud is
chosen (`githubAccess`), not after the send.

**Built (private repositories):** checked as Cloud is chosen: Give access where Mako's GitHub App is what's missing,
Run on this Mac where the person's own GitHub account can't read it, and on the turn-on card Open on GitHub (read again
on coming back). An account whose person didn't sign in with GitHub (`no-github`) is offered **Connect GitHub**
everywhere that's said (beside the Cloud choice, a cloud Thread's Pull requests, Settings › Projects & Git › GitHub for cloud
Threads, and a start that failed on the web or a phone): Mako's GitHub App's device flow, a code entered on
github.com/login/device, or on a Mac whose `gh` is signed in already, that sign-in checked once. The account keeps
only who the person is on GitHub, never a token, and the App's installation tokens follow as for a sign-in with
GitHub: one repository, an hour. The App's installation alone gives no account a repository. Not built: Use your
GitHub sign-in. Machines clone only with the App's token on purpose (reads go
through the one gate of what a Thread may read); cloning with the person's own token is a change of that rule for the
person to decide.

**The wake.** A send to a paused machine was answered in 1.3 to 4.7 s against a 3 s target. Measured on the service's
staging: the Thread hears the prompt in about 20 ms, the machine resumes in 0.3 to 0.6 s, and the machine's runtime
re-links and is handed the prompt at 1.4 to 1.7 s. The re-link is the cut:

1. The machine's host learns of the wake and probes its link, waiting up to 1.5 s (`RESUME_PROBE_MS`) before it
   replaces a socket the pause killed. After a pause it replaces it at once.
2. Its credential is renewed on the wake's path when it lapsed during the pause; it is renewed before the pause
   instead, so the wake reuses it.
3. The wake's housekeeping (sign-ins, keys, cloud access, GitHub, the recipe's refresh) waits until the woken prompt
   is delivered.

The target is the prompt delivered within 1 s of the send, and the first output within 3 s on every harness.

**Measured again, 2026-12-05** (the wake bench on the service's staging, a harness answering from a stand-in model,
times from the Thread hearing the prompt). Before: the resume was asked at about 100 ms, the host heard of the wake
130 to 350 ms after the resume, its old link's probe failed 40 to 140 ms later, and only then did a new link open,
in 440 to 600 ms; the prompt was delivered at 1.06 to 1.39 s. Since then:

- The Thread wakes its machine as the call arrives, beside the call's admission rather than after it: the resume is
  asked at 17 to 33 ms.
- The machine's agent tells the host of the wake before anything else it does on the wake.
- The host opens its new link at the wake, beside the probe of the old one (`CloudLink.reconnect`), and runs nothing on
  it until the old one is known gone, so a link that survived a pause is still never replaced.
- A woken link whose first try fails, as one can while the machine's network comes back, tries again a quarter second
  later rather than a second.

After those: the prompt was delivered at 0.98 to 1.30 s (median 1.03 s, five sends). What was left was the new link
itself, 410 to 500 ms from the wake, about 200 ms of which the cloud's edge takes for any WebSocket upgrade.

**The prompt no longer waits for the link.** The machine's agent is up as soon as the machine runs, so the Thread hands
it what waits, and the agent hands it to the host on its own channel (`carried`, machine agent protocol 16). The host
runs it as it runs one from the link, behind the same generation fence, and once by its operation id, so the link's
delivery of the same operation joins that run (`CarriedOperations`). Only an operation whose repeat reaches the same
end (`repeatable`) is carried, the queue's first ones in order; nothing passes them on the link until each is
answered, and one the agent didn't answer goes on the link. The link comes back beside it, for the answer's stream.

Measured on the service's staging, five sends to a paused machine: the prompt delivered and answered at 0.56 to 0.79 s
(it was 0.98 to 1.30 s), the first output at 1.3 to 1.7 s (it was 2.0 to 2.3 s); each ran once. What is left is the
resume, about 0.3 s, and the machine's first moments after it. A person who types first waits on neither: the
composer's first keystroke resumes the machine (`mako:live-prewarm`), so a message written for a second or more reaches
a machine already awake.

## 9. What a run made outlives its machine

A machine's save keeps the files Git sees, each up to 8 MiB. A screenshot an agent left in `/tmp`, a recording, an
ignored folder's output or an LFS object goes with a machine that's replaced, and a device's files can't be reached
while it sleeps. So a Thread that keeps its artifacts copies what each turn made to the account as the turn ends:

- **What**: the images a call returned (a browser's or computer use's screenshots), the files a call showed, made or
  wrote, images the answer attached or embedded, files its Fin reports name, and, for a branch with commits of its own,
  its diff against the default branch (cut at 1 MiB). Read from the turn's records the same way for every harness.
- **Shown HTML pages** keep their usual single-file behavior. In a live conversation, choose **Review files for ZIP**
  under a shown page to see the captured relative names and total size. **Save with run** adds exactly that version
  as a folder artifact. Anyone with access to the run’s artifacts, including through existing or future Thread shares,
  can download its ZIP or individual files. It creates no link and turns on neither sharing nor artifact storage.
  The host checks the captured copy again before sending anything. A changed or missing member rejects the whole
  bundle. A change to only a stylesheet gives a new version. Identical files use the account’s existing objects.
  Extract the ZIP and open the HTML file named in the label. External resources still need their original servers.
- **Which Threads**: API runs, by default. A shared Thread, from the moment it's shared (section 10). Any other Thread
  its person turns it on for. A Fin of either keeps its own,
  copied by the host that runs it as its turns end, so a Fin on another machine or a device keeps them too, and its
  lead's run lists them marked with the Fin. Every other Thread keeps nothing and is never read for it.
- **Caps**: 64 MiB a file, 512 MiB and 200 files a Thread, each file counted once however often it's made. What
  doesn't fit is named in the run as skipped, with why.
- **Before a pause**: a cloud machine counts the copies as its work, so it goes idle, and pauses, only once they're
  kept. A device copies them in the background; one that's signed out or offline at the turn's end keeps them where
  they are, said in its log.
- **Reading them**: each artifact has a URL on the user-content domain that lasts an hour; reading the run again gives
  a fresh one.
- **Retention**: they live as long as their Thread and are deleted with it. Copies are content-addressed per account,
  so a file two Threads made is stored once, and the account counts what it holds.

## 10. Sharing a Thread

A Thread link lets viewers follow messages, steps and saved results live until the owner stops sharing
(`@mako/protocol/shares`). It gives no control over the Thread or the [device screen](screen-view.md).

- **Share Thread…** opens the same panel from the Thread menu on desktop, web and phone. The signed-in desktop
  also offers Share in the live Thread header. In a browser, Copy private link copies the account's own Thread
  address without changing access.
- **Create link** copies the link too. Anyone with the link can watch without signing in unless the owner chooses
  Only people you add. Send those people the link yourself. Each conversation has one live link. While editing
  its audience, Save replaces Copy link until the change is saved or undone. If Mako cannot check the audience,
  Try again reads the list without creating a share. A known link can still be stopped.
- **What the viewer sees** (`web-client/share`, its own page and entry, `/s/<token>`): the desktop's transcript, as
  `AcpPanel` draws it, in a laptop's browser, and the phone's look on a phone, with new messages, steps and results as
  they come; what its turns made beside it (pictures and recordings shown, pages, files and the diff summary opened or
  saved); and Copy as Markdown, the host's own transcript (`mako:transcript-document`, full). Nothing in it acts:
  `ViewOnlyContext` takes edit, rewind, fork, undo, version switches and originals out of the transcript, and the
  page's bridge refuses every call but the reads a viewer makes (`SHARED_READS`), which the gateway also holds to.
- **Every place is equal**: the account reads a shared conversation of whichever place runs it now, a Mac, another
  device or a cloud machine, and relays its live updates; the viewer never reaches a device, and a Thread that moves
  stays shared. A place that's off shows the conversation as it stood when last read there, and goes on live once
  it's back, by itself. A sleeping cloud machine is never woken for a viewer.
- **What it made**: sharing turns artifact keeping on for the Thread (section 9), and asks the host that runs it to
  copy what its earlier turns made too (`mako:live-keep-made`, `RunArtifacts.keepEarlier`), while their files are where
  they left them; a turn under way is copied at its own end. A file the transcript draws is read from its artifact,
  found by the hash its host confirmed, and a page `show` showed is drawn from its own text in a sandboxed frame.
- **Privacy**: everything a viewer reads is redacted before it leaves the account (`sharedRedacted`): the owner's home
  folder in a path reads `~`, and whatever looks like a credential (keys, tokens, a URL's password, a secret-named
  variable's value) is masked. The person's variables are hidden already by the host, in everything it records or
  shows. A shared page is never indexed and names nothing of its link to a site it links to.
- **Who may watch** (`ShareAudience`, one primitive): anyone with the link, or only the people the person names, each
  of whom signs in to Mako as that address to watch (a viewer who isn't signed in is offered sign-in; one signed in as
  someone else is told it's shared with other people, never who). A team's audience is in the type and the API, and is
  refused as not available yet until Teams opens it; the panel doesn't offer it. The audience changes in place, from the
  Thread's Share panel, and its link stays the same.
- **The owner's look**: the page wears the person's theme and palette as their account keeps them, painted on that
  page alone. `?share-mock` on the dev server draws a shared Thread's page on fixtures (`dev/mock-share.ts`).
- **Stopping**: Stop sharing in the panel, or Settings › Devices & sync › Shared links, which lists the account's
  links with Copy and Stop and those stopped in the last week. A stopped link's page says "This share was stopped" and
  nothing more; its live view ends at once, and its artifacts' URLs stop working.
- **Copy transcript** on the web and the phone: the desk's Copy concise and full transcript, read of the host that runs
  the conversation (`mako:transcript-document` with the conversation as its source, which another device may ask; a
  record's path is a Mac's own windows' to name).

## Scale: many projects, many Threads

The person asked: "if we're keeping backups for everything, how does that affect things if a user has many projects,
like what will keep different docker images per project?"

**No image per project.** Every machine runs one machine image per Mako release, shared by every project and every
account. What is per project is an **environment snapshot**: the repository cloned and the recipe's setup run, a few
hundred MB. And what is per Thread is its **checkpoint**: only its delta against what's pushed, usually kilobytes.

### Environment snapshots

- **One per project per account.** Every Thread, worktree and branch of a repository starts from it; a Thread on
  another branch fetches its branch on top (a few seconds), and the recipe's `refresh` brings dependencies up to date.
  Today the service keys one per branch; it moves to one per repository.
- **Made lazily**: when the person first chooses Cloud for the project (while the first message is typed), never for
  every project at once. Turning the cloud on makes one, for the project it opens with, not five.
- **Rebuilt** when the published recipe changes, when the machine image changes and the project was used in the last
  week, and when a used snapshot is a day old (its fetch grows as the repository moves).
- **Expired** after 14 days unused; a later start clones as a first start does and makes it again.
- **A committed recipe only as approved.** With no published recipe, a machine falls back to the clone's
  `.mako/recipe.json` only where the person approved that text (the account's `recipes.approved`, which machines read
  and never write). Until then the snapshot is built as if the project had no recipe, and the machine's Threads run
  nothing of it; the card above the Thread's composer on the person's Mac approves it, and the machine reads the
  approval within seconds.
- **Bounded**: at most 25 per account, the least recently used going first.

So a person with 100 projects who used the cloud on 6 of them in the last two weeks has 6 snapshots, whatever they
did with the other 94.

### Checkpoint storage

Measured on 2026-12-03 on the Mac of a person who runs many agents: 151 checkouts of two repositories (Mako's own
worktrees and Git worktrees). 97 were clean or fully pushed and keep nothing. The other 54 held, compressed (changes
against the pushed base, untracked files up to 8 MiB, unpushed commits):

| | Size |
| --- | --- |
| Quarter | 18 KB or less |
| Median | 64 KB |
| Three quarters | 0.9 MB or less |
| Nine in ten | 15 MB or less: commits with screenshots in them |
| Largest | 63 MB: 47 untracked screenshots |
| Mean | 3.5 MB |
| All 54 | 189 MB |

So 36% of checkouts hold work, most hold kilobytes, and images make the tail. A Thread keeps its two newest
checkpoints. Estimates, counting the Threads touched in the last 30 days, 36% of them holding work, at the median
(typical) and the mean (heavy):

| Projects | Threads touched in 30 days | Holding work | Kept, typical | Kept, heavy |
| --- | --- | --- | --- | --- |
| 1 | 3 | 1 | 0.1 MB | 7 MB |
| 20 | 60 | 22 | 3 MB | 150 MB |
| 100 | 200 | 72 | 9 MB | 500 MB |
| The measured Mac, 2 projects | 151 | 54 | 7 MB | 380 MB |

Uploads follow work, not projects. An idle Thread uploads nothing, whatever its project count. A Thread at work
uploads at most one checkpoint every 30 s and at least one a turn: 20 to 60 an hour, about 1.3 to 3.8 MB an hour at
the median, and for a 15 MB delta, one every 8 minutes, about 110 MB an hour until increments are built. Five
Threads at work at the median send under 20 MB an hour; the 200 MB budget per Mac bounds the heavy tail.

### Retention and collection

- A Thread's two newest checkpoints are kept (the newest, and the one before in case the newest holds what the person
  didn't mean to keep); an older bundle no record names is collected after a day.
- A Thread's checkpoints go when it's archived or deleted, when its work is all pushed, and after 30 days with no
  newer one.
- An account keeps at most 2 GiB of cloud checkpoints. Past it, the Threads idle longest lose theirs first, never
  one active in the last 7 days; Settings says which.
- Bundles are content-addressed per account, so two Threads in the same state, a Fin's fork and its parent, or a
  checkpoint sent again, are stored once.

### Restoring at continue time

A continue starts a machine from the project's snapshot (about 1 s), fetches the checkpoint's `base` (3 to 5 s), lays
the bundle on (under a second for a few MB), opens each Session, and sends what waited. About 6 to 10 s to the first
output, against 15 to 26 s for a clone.

## Privacy

Automatic checkpoints screen both the staged and working versions of a file.
When either looks sensitive, both copies stay here. Git supplies up to 8 MiB
of content at a time. A missing, truncated or oversized blob that still
needs screening stops that capture. The uploader checks the project and
device switches again before sending a bundle or publishing its record.
Only a confirmed record makes a bundle reusable.

- **What leaves**: tracked changes, untracked files Git doesn't ignore up to 8 MiB each, and unpushed commits.
- **What never leaves**: anything Git ignores (`.env`, `node_modules`, builds); files named like secrets even when
  not ignored (`.env*`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `.npmrc`, `.netrc`, `credentials*.json`); files whose
  text looks like a secret (a private key, a bearer token, a provider's key by its shape, `api_key = …`), checked once
  per Git blob with the same check the instruction files use (`looksSecret`); dependency and build folders even when
  not ignored (`node_modules`, `.venv`, `venv`, `__pycache__`, `dist`, `build`, `target`, `.next`, `.gradle`, `Pods`)
  and any folder of more than 2,000 untracked files, which Git never reads; untracked files over 8 MiB; LFS objects
  that aren't pushed. Each is named in `left`. A Thread whose unpushed commits add a secret keeps no checkpoint at all,
  since a commit goes whole: the composer says which file and offers the project's switch. Gitignored files the recipe
  carries go only by the existing encrypted path, and only after the person said Bring them for the project.
- **At rest**: each bundle is sealed under a key of the person's account (AES-256-GCM) beside the storage's own
  encryption, and read only by the account's devices and its machines.
- **Per project**: Settings › Projects & Git › *project* › "Cloud checkpoints" turns it off for that project; its
  checkpoints are deleted at once.
- **Seeing and deleting**: Settings › Devices & sync › Handing off › In the cloud lists each Thread's checkpoint as the account
  holds it (age, size, what it holds, what stayed here) with Delete and Delete all; turning cloud checkpoints off
  deletes this Mac's; archiving a Thread deletes its own.
- **Told once**: the first time this Mac keeps one, a line above the composer (never while the person writes) says
  what it is, with Keep on and Turn off.

## Defaults

Uploading an idle Thread's unpushed work is new data going to the cloud, so it ships behind a switch that the account
sets:

- **Staging and development**: on.
- **Production**: off, until the person approves it. The Mac's switch, Settings › Devices & sync › Handing off › "Keep a
  cloud checkpoint of unpushed work", follows the account's default until the person sets it.
- **Working Threads**: unchanged. They already send their checkout while they work, as "Hand off when this Mac
  sleeps" (on by default) has since it shipped.
- **Move my Threads to the cloud when this Mac goes offline**: off everywhere.

## Order of work

1. This page, and the service's half.
2. Cloud checkpoints for every Thread, Continue from them, and the offline switch (protocol, host, service).
3. Desk parity: pull requests, editor.
4. The chip's machine controls and the cost line.
5. A cloud start that brings what stays, one-tap setup, private repositories.
6. Loss words, and the wake.

## PRs

None yet.
