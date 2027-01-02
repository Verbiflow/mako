# Storage

What Mako keeps on a Mac, what it removes, and what lives in the account instead.
Open Settings › Storage to measure folders and preview what can go.
Opening Storage, following a link to one of its settings or selecting a search result opens the report.
Typing in search and visiting Updates or Diagnostics leave the disk alone. Agents use the `settings` tool.

### Reviewing historical folders

**What can go** is local to the named device. Related Threads share a row under their oldest known
ancestor. A missing link leaves the Thread separate. Items without a Thread use the project name when
available. Expand a row with Enter or Space for the store, last use when known, protection reason and
a shortcut to the folder on desktops. Show more reveals the next twelve groups or items.

Complete folder measurements show allocated blocks on macOS and Linux or logical file lengths on
Windows. **Look again** checks eligibility and can reuse folder sizes for up to 30 minutes. Cached
readings, store estimates and unknown sizes appear separately. A partial walk counts as unknown.
Shared blocks and other disk activity can affect the result. Recent removals show the observed increase
in free space only when both disk readings succeeded.

Historical scratch, data, builds and checkouts are for inspection here. A retention verdict alone
cannot prove the contents of an old folder are disposable. The host still uses its own retention
policies below. Nothing starts selected. Only a settled Rewind set selected by its active budget
can be checked here. Review the count and size, then confirm removal. Changing the preview clears
the selection. A set ID covers its exact parts. The host checks the current budget and active turns
again, and Keep all blocks removal. Only confirmed checkpoint removals count toward the estimate.
Any remaining parts stay in the review with a reason. If the selected set no longer matches,
choose **Look again** for a fresh preview. Mako never retries a confirmation automatically. Older hosts without this set identity get a read-only review.
The extra fields are optional local report metadata and leave the link, public API and daemon wires unchanged.

**Quiet period on this device** uses seven elapsed days by default. Pick 3, 7, 14 or 30 days
or enter a custom whole number from 0 to 3650. Zero allows immediate checkout eligibility
and disables cold Session record removal. The setting lives in `<shared>/worktree-retention.json`
on the host, shared by its profiles. Another device has its own file. A missing file uses the
default. Unreadable settings stop Session and worktree cleanup. Before each Session eviction, even
between two Sessions of the same Thread, Mako reads the quiet period again. A change or a
read failure blocks the next removal. A removal already handed to the catalog can finish.
If a manual cleanup stops partway through a Thread, the report counts completed removals
and keeps the remaining Sessions in the preview with the reason they stayed.
The same check protects an ended agent just before its local store is retired. The report shows the three
largest measured folders alongside disk usage. Clones can share blocks, so folder sizes
do not predict how much free space cleanup will return.

The same quiet period governs scheduled worktree and Session retirement. It changes future checks.
Increasing it does not download older history. The seven-day account sync window stays fixed.
Journals, scratch, packages, rewind snapshots and checkpoint disposal have separate rules below.

Settings sends only the choice that changed. Each host locks the shared settings file for the
read and update, then releases the lock before previewing. Changing days in another window or
profile cannot undo Keep all or drop another checkout's protection. The local Settings call
requires an edit kind, so older full settings requests fail validation. This call does not cross
the link, public API or daemon wires. If a save fails, read the policy again
before editing because the host may have saved it before the preview failed.

A second visit while a read is running shares it. A later visit reads again. The cleanup plan checks eligibility separately
and removal still checks what is safe at the time. Run `node scripts/test-storage-settings-ui.mjs`
to check the calls in a disposable Electron window with the fixture desk.

## Three kinds of bytes

- **Hot**: what the person is working with.
  - Every Thread worked in within the last *N* days (7 by default).
  - Anything at work now.
  - An Apex whose Fins are still open, and anything with a `.keep` file.
  - Hot data stays local, whole and fast.
- **Waste**: what Mako can make again.
  - It goes on every plan.
  - Some goes by itself; the rest goes once the person says yes in one click.
- **Cold**: history of Threads quiet past *N* days.
  - On the cloud plan it lives in the account.
  - Its local copy goes only once the account provably holds it whole.

Reading a journal at startup can create an empty SQLite write-ahead log. That leaves
the Thread's quiet time unchanged. A write to the journal or a nonempty log counts
as activity, and a pending request keeps the Thread local.

### Stream originals during a turn

A growing reply, thinking block or tool call can name several separate byte
ranges in its stream file. Each journal append that changes those ranges keeps
the length of their common prefix and the new suffix. Extending a line or
joining two ranges can replace the last range. Gaps between ranges still
belong to other events. The writer never copies original bytes into these rows.

Both writers leave the text or tool suffix in `block_appends` readable by
older builds. Only the first changed range creates `block_append_ranges`.
Its rows use the same block and sequence as the payload. Both commit in one
transaction, and readers join them in one snapshot. SQLite triggers retire
the associated ranges and any dependent suffixes when even an older writer
deletes or replaces a payload. A changed stream file requires a whole block.

An older reader sees the complete payload and only the ranges in the last
whole block. A newer reader can still reconstruct the ranges after that
read. If an older writer folds the appends, it only saves the ranges it
knows. Missing coordinates cannot be recovered from the text. After a
turn settles or a block folds at the append limit, its range rows are gone.
The cold journal check accepts the empty table with its exact triggers and
includes the layout in the manifest. Older builds skip manifest creation
for this unfamiliar layout.

A paged block reconstructed from appends still requires a fresh peer read.
The viewer's saved display copy receives no original references or tool inputs.

## Waste, on every plan

When the disk runs low, Mako runs its collectors and warns once if space is still low.
With automatic cleanup on, it checks what can go immediately and again every hour while
space stays low. That gives a busy checkout or a failed cloud verification another chance.
Each pass checks eligibility again and leaves anything needing approval alone.

| Store | Goes by itself | What the host can consider with separate consent |
| --- | --- | --- |
| Worktrees | A finished Fin's or archived Thread's checkout. It must be clean, quiet for the worktree days, and pushed, landed by a squash merge, or holding no commit of its own. A checkout of several repositories goes whole. | A quiet checkout whose commits are only on this Mac. A ref of Mako's (`refs/mako/retired/<thread>`) keeps those commits from branch deletion and garbage collection. |
| Installed packages | No independent retirement, including older saved package settings. | Review local changes before removing any checkout explicitly. |
| Build output | Done never removes files. | No bulk removal by status. |
| Shared installs | An install in `installs/<key>` that no checkout's links reach and nothing used for three days, and what a stopped build left. Looked at every six hours (`SharedInstalls.prune`, `docs/git.md`). | |
| Scratch | Nothing, unless the person turns it on (below). Then: registered scratch some quiet days (three unless they choose) after its Thread finishes, or once it's archived; over its budget (5% of the disk, 10–64 GiB), the roots whose Threads have been quiet longest go first, once quiet half a day, until scratch is a sixteenth under it. | Any root nothing uses and nothing keeps (a `.keep`, a live receipt): what would go by itself, and what only its quiet days keep. |
| Thread data | Nothing, unless the person turns on scratch removal. Then: a Thread's folder from before scratch had a place of its own, once the Thread is archived, or is a Fin that finished under closed Apexes and stayed quiet, and with "Remove both" a Fin's own data folder too. Looked at hourly. | Those folders, an agent-made `scratch` nothing registered, a finished personal Thread's, a Thread this Mac no longer lists, and a folder's shared app data. |
| Rewind checkpoints | The oldest past the 8 GiB budget, whatever folder or conversation they're in, except what something still needs (*What a rewind point waits for*, below). This includes checkpoints of removed worktrees and moved branches, and those a worktree took before it was made again at the same path. Those no turn will ever name go within the budget too. Looked at ten minutes after Mako starts, hourly, after turns settle and before each checkpoint; a store over its budget is brought a sixteenth under it in passes seconds apart. | |
| Update builds | A private build copy no build used for two weeks. | |

### What happens when you choose Done

Choosing Done on the desk or web sends a new request with the mark. The owning host
checks its registered checkout and disposable fixtures when it receives the request. A request
can also come from an approved review. An older client, an agent marking a Thread,
a merged pull request or a closed issue sets status alone. No job scans old Done
statuses for files to remove.

The owner gives the action a fresh ID in the same write as the mark. Reopening
or starting work clears it. Link version 46 carries the ID on Session listings.
An older link omits it. At startup and after reconnecting, the host considers
only requests from its own store for Threads whose Sessions still run here.
Review on another device goes to the owner. A checkout or scratch folder left
on a second device stays there, even after a full refresh. A listing or a reply
can arrive after Undo. Retiring those copies would require coordinating removal
with the owner through the point where the operation becomes irreversible.

A new request waives the scheduled quiet period for a checkout. A saved preview
or packages-only setting, a keep, uncertain activity, open related work, live
receipts or open files still protect it. The host compares each registered
repository with the exact bytes of its commit, checks the source object store
and refuses ignored or extra files. It keeps a ref and a restore record before
removing any files. After moving the checkout aside it checks the files, owner,
activity and request again. Undo before that check puts the checkout back. Once
removal starts, the next use restores the checkout from the saved commit.
A queued Fin holds its tree before its parent link exists. A wait still holds
the tree after firing until its message reaches the conversation.

A linked worktree has a second directory under Git’s common directory.
Private settings, refs, locks and unfamiliar entries there block retirement.
Mako checks again after the move. It keeps the registration intact under
`mako-retired-*` beside Git’s `worktrees` directory, outside Git’s pruning
path. This preserves the index, reflog and any late write. These directories
have no automatic expiry. If the original branch has moved, restoration
keeps the saved ref and record until the tip is back. Mako checks the tip
again after the checkout hook runs.

The desk can preview up to 50 named Threads at a time with `mako:done-preview`.
Each preview checks the local files again without recording consent. The device
keeps each claim under `done-retirement/<request>/`. A missing or unreadable
`result.json` means the outcome is uncertain. Inspect the checkout and any
`.mako-retiring-*` hold before intervening. The host never retries a claim.
The receipt records available bytes before and after on the same volume. Other
writes and shared blocks can affect both readings. Checkout allocation is an
estimate and is unknown when the walk is incomplete or only lengths are available.

### Disposable benchmark inputs on Done

With scratch removal enabled, a fresh human Done also checks the Thread and its
locally finished, closed Fins for disposable inputs. A direct request for a child
cannot clear its parent or siblings. Preview mode (the default), a kept Thread,
a .keep file, unresolved activity or an unknown open-file reading stops removal.
The scratch result in the preview is independent of the checkout. A fresh Done or
approved review checks again. A previous Done gives no permission for a new attempt.

In the desktop app, open Settings → Storage. Under
**Benchmark copies in Done Threads**, choose a local Done Thread and select
**Preview copies**. The preview shows the allocation of verified synthetic
index copies for that Thread and its closed Fins. Free space may change by
less. **Remove copies** applies only to that preview, even with automatic
cleanup off. If the result is unconfirmed, **Refresh** reads it again without
repeating the removal.
`mako:done-scratch-approve` binds that choice to the exact mark, owner activity,
retention settings, registered roots and file identities in the preview. It
checks them again and claims the generation once before removing anything.
Only a local window with an active stream may approve. Calls from a Session,
the gateway or an unknown client cannot authorize removal. This choice never
changes a mark or retention setting. The call never replays after a disconnect.
Before removal, Mako atomically records which fixture claim belongs to the
latest manual approval for that Thread and Done mark. Refresh follows that
claim even after the fixture disappears. A missing result stays unconfirmed.
A new fixture needs its own approval, and a new Done has its own history.

Mako checks each related Session’s local generation, pending work, keeps and
move receipts before each unlink. A change leaves the remainder for review.

The index copy benchmark registers its synthetic input with the creating process,
Thread, generation and both folder identities. If interrupted, the benchmark may
leave copies behind. Mako reproduces the input and compares every byte in every
copy before and after moving the fixture aside. It checks at most 32 Threads,
128 names per folder, eight fixtures and 128 MiB of sample data per Thread family.
An incomplete check keeps the files. Unregistered roots, test homes, builds,
tool answers and legacy outputs stay outside this action.

Mako locks scratch settings and the owner during removal. It unlinks individual
verified files and removes only an empty fixture directory. A missing or torn
`scratch.json` in a claimed request means an unconfirmed outcome. A remaining
`.scratch-retiring-*` folder stays for inspection, including during regular retention.

### Build output of Done Threads

Done organizes the rail. A person, an agent, a merge or a closed issue can set it.
A status alone never clears scratch, installs or ignored build outputs. A package patch may
exist only in an ignored install. A tagged directory may contain work the next build
cannot reproduce. Even after a rename a process can write through an open handle.

The host reads historical totals from `done-builds.json`. It runs no Done sweep and
returns zero freed bytes to older bulk Remove calls. Leave `done-builds-aside.json`
and any `.<name>.mako-removing-<uuid>` folders in place for recovery. Compare their
contents before restoring any files. Never overwrite a replacement folder.

Older hosts can still sweep, even with scratch cleanup disabled or a .keep file.
Before running an older host, back up unique files outside managed storage, including
any folders moved aside. Update every host sharing the storage. Reopening a Thread
alone cannot stop an in-flight removal or a replay. Separate retention policies
for whole scratch roots, checkouts and shared installs still apply.

Scratch and Thread data are off until the person turns removal on in Settings › Storage ("Thread scratch and
Fins' data"). On 2026-12-23 they chose never to have scratch cleared by itself: Threads doing important work keep
renders, frames and builds there, and a PC's 640 GiB of it was mostly finished Fins' outputs that a Thread still
working might read. Off covers every path: the hourly pass, the budget, and the low-disk pass, which takes only what
can go `now`; off, a root that could go is offered as needing their OK instead (`OFF_REASON` in
`workspaces/thread-scratch.ts`). A profile that never saved these settings is off, older ones included; one the person
saved keeps their choice. Settings › Storage shows the size and reason for review. It never approves a scratch path.

For registered scratch and Fin data, Maintenance binds the choice to the registration generation,
last use, names, file identities, change times and contents. A worker reads the files for review.
The host repeats that check under the settings and ownership locks. A changed or incomplete review
leaves the root in place. A review covers up to 32,768 entries per root to fit the shared
worker. Automatic retirement can check 500,000 entries. Each check covers up to 4 GiB of file
contents per root, counting each hard link. Automatic passes check bytes only for linked files.

A linked file can go only when every name is accounted for inside that root. Removing one name
changes the file's change time. Mako keeps the file open across each unlink and accepts the new
time only after checking that exactly one name went and the bytes and identity still match.
An unverified link, a recovery folder or a `.keep` in the tree or at its parent holds the root.
Mako checks the tree before recording intent and again after the move. Removal is not atomic.
If a check fails after intent, the record stays for review and Mako never resumes that removal.

**Keep all** stops automatic checkout removal for every Thread, including archived Threads,
open and finished Fins and personal work. It also stops the hourly checkpoint job before
capture and upload. Changing the quiet period alone leaves this choice alone. The separate
keep flag wins even if a save stopped before it could update the mode. Both retirement
paths check the current settings again with the checkout set aside. A change to Keep all
at that check puts it back. Once deletion starts, the existing restore record applies.
An earlier preview cannot approve a checkout under Keep all. A fresh manual review can
still approve a clean checkout unless the person kept its path.

Maintenance counts each checkout once, including under disk pressure. Its ordinary Git
inspection determines the action. A checkpoint probe cannot override a blocker or turn
a manual review into automatic removal. The hourly job can separately save a quiet
checkout with uncommitted work when Keep all is off and the checkpoint verifies.

The worktree plan checks the quiet days before asking Git. A recent Thread, checkout or file
can already explain why a checkout stays. Installed packages keep a checkout.
On Unix the plan shares one open-file list when needed. Windows [checks each tree separately](windows.md#storage-retirement). Each removal checks open files again,
and checkout removal repeats the Git and quiet-day checks.

The passes keep the host's main thread free (`docs/hot-path.md`). On 2026-12-19 they took about 31 s of its CPU in
425 s of profiles, each hourly app-data pass running 45–153 s. Every walk of a tree (a checkout's files, a folder's
newest write, what a removal frees) runs on a worker (`workspaces/tree-walks.ts`), and the host only reads what it
found; the Thread data pass asks it for all its folders' facts in one answer. That pass sorts one open-file list per look and asks it whether anything under a folder is open with
two binary searches (`OpenFileIndex`), instead of scanning all 57,582 paths for each of 3,700 folders. It reads which
apps run once per look, instead of every app's records for each folder. A pass reuses a folder's newest write while the
folder's own entry is unchanged and the reading is under a day old. What it shows can be that late, but a removal reads
the newest write again, and removals share an open-file list at most five seconds old.
`scripts/bench-retention-passes.ts` measures the passes on a world of that size: the Thread data pass went from minutes
of the main thread to under half a second, and a 30,000-file checkout's walk from about half a second to 10 ms.

A retired worktree comes back by itself: the next message to its Thread makes it again at its path.
It returns on its branch, or at its commit if the branch was deleted.
A checkout of several repositories comes back all or nothing.

A retirement without a checkpoint refuses every ignored entry. Cold retirement also refuses
if the checkpoint would omit an ignored install, build output or recipe output. This applies
at capture and at verification after moving a checkout aside. Names alone cannot prove
that rebuilding would recover the same files. Older saved worktrees may still list omissions.

A Thread's quiet time is when work last moved in its conversations, as their journals record it (`journalActivity`),
never a journal file's time: hosts rewrite journals as they open, checkpoint and migrate them. On 2026-12-18, 509 of one
Mac's ~650 journals had been rewritten within two days, so only 27 of ~141 quiet checkouts were candidates and no
registered scratch aged out. Worktrees and scratch read the same quiet time. A failed Session or a latest
failed or interrupted turn keeps the files until the Session recovers and work succeeds. A canceled request or
notification does not settle an earlier failure. Any uncertain delivery still needs its own resolution.

A registered folder is told from one put in its place by its inode and when it was made. An inode alone isn't enough:
ext4 gives the next folder made the inode of one just removed, so a folder removed and made again in place has the
registered one's number, and with removal on it could have gone as scratch. The time it was made comes from the disk
(APFS, NTFS, ext4 through statx), and a record names it once its Thread uses the folder; the two hold whatever the
disk's number, which a computer can change after a restart (on 2026-12-19 a Mac's restart had 516 folders refused under
the old inode-and-number check: agents started without a scratch folder, and no scratch was removed). A record from
before has no time, and a folder made after the record was last written is a replacement; one made before is still the
Thread's, so a root waiting for the person's OK keeps waiting. Where the disk keeps no such time, nothing tells the two
apart, so a root there is used but never removed, and Settings says why.

Automatic checkout retirement, scratch and Thread data use the physical disk APIs in `base/physical-files.ts`. The host runs under
Electron's Node, whose `node:fs` takes an `.asar` file for a folder: its `rm` stopped with ENOTEMPTY in every
`node_modules/electron` and every packaged app an agent built in scratch. On 2026-12-23 one Mac had 34 checkouts with
a half-removed `.retired-packages-*` beside them and three scratch generations (1 GiB) held "unconfirmed" for good.
Interrupted scratch and data retirements stay held for review. Even the registered folder can gain new files after a rename.

Before a move, `workspaces/retirement-tree.ts` records each name, identity, size, mode and write time. Unknown
file types, another volume, nested recovery folders and trees over 500,000 entries keep the tree. After the move
the host checks that inventory and checks each entry again before unlinking it. A new name keeps its parent
because only empty directories can go. This costs extra disk reads. The filesystem has no atomic compare and
unlink here. An existing file can still change between its last check and unlink, including through an open handle.

Both ordinary and checkpointed checkout retirement move into a private sibling named `.mako-retiring-…`,
outside spare trash. Git rewrites the registration as it moves. Mako verifies it against the source and
checks the moved files against Git or the checkpoint. If verification fails before deletion, Mako tries to
put the checkout back. A lost move reply, failed rollback or partial removal keeps the hold and blocks restore.
Inspect both paths before recovery. Never sweep a held tree just because the moving process exited.

The walks, measures and reads of other folders (checkouts, scratch, caches, artifacts, carries and checkpoints) read
the disk the same way (`disk` and `diskFiles`), and `scripts/check-repo-rules.mjs` keeps each of those modules off
`node:fs`. Electron's `node:fs` opens every `.asar` that a read meets, even a single `lstat`, and keeps the handle for
the rest of the process's life, worker threads included. On 2026-12-26 the host had
`node_modules/electron/.../default_app.asar` open in 38 checkouts because it had measured their installs. Its own
open-file check then held 31 Done Threads' build output (71 GB) "in use" on every pass, and worktree retirement and the
cold pass read the same list. The open-file check (`workspaces/open-files.ts`) still counts the host's own handles,
archives included. lsof can't tell a handle Electron keeps from a read the host is making that moment (a transfer of
scratch, an artifact it uploads), so leaving them out would let a pass remove a folder in use.
`scripts/test-asar-walks.ts` runs under Electron's binary and fails if any of these reads leaves an archive open.

A Thread held because a file is open in it is looked at again, without walking it, when a later automatic pass sees
its starting Thread working. It stays "in use" while something still has it open, and becomes "starter working" once
nothing does. Otherwise Storage would offer, under Remove, bytes that the person's Remove can't free, or keep a
hold that's over.

A Fin made from another Thread's worktree records that worktree as its source. Once that one is gone, the Fin's
checkout couldn't retire ("Restore the original project before retiring this checkout."). The cold pass points it at
its repository's own main checkout first (`reanchorStranded`): only when that checkout holds its commit, and no other
checkout or retirement still names the gone folder; its receipts move with it.

A running turn reserves space for its checkpoint while capturing the files.
Reading other journals and retiring old checkpoints can proceed independently,
so a handoff waits only for its own saves. Even after Stop, the journal must record
both checkpoint results before departure. A failed write keeps the Thread here
until the journal retry succeeds. A checkpoint about to
go is checked again for work that has taken it since the pass read what the
conversations need.

### What a rewind point waits for

A rewind point is a checkpoint, or for a project of several repositories a group of one checkpoint of each. Once saved,
a checkpoint holds every object it adds to its commit, so no point needs another and any can go alone. Its age is that
of the newest turn that uses it. The oldest goes first, and it stays only while one of these is true:

| Kept | Why |
|---|---|
| A running turn's own checkpoint | Its end is compared with it, and no journal may name it yet. |
| What a rewind goes to and from, in every repository, until it finishes, a crash included | Recovery reads both. |
| What a preview shows, for half an hour | The person is deciding. |
| The checkpoint a capture reads objects from, until the capture is sealed | Until then the new one isn't whole. |
| Those of a request that runs, or that nobody can say arrived | Its files may still have to be put back. |
| The last turn's of a conversation that is open here, asks something, recovers, or goes on elsewhere | It goes on from there. |
| Every one in the folder of a conversation whose journal can't be read | Which are its own isn't known. |
| One no turn names, unless every conversation was read and it's from before this host started or its turn gave it up | A turn may be about to name it. |
| Old ones kept by a ref in the repository itself | Only its folder's own pruning removes those. |

So an open question, a request of unknown end or a conversation in the home folder holds its own points and no others:
until 2026-12-21 each held every point of its conversation or of every folder under it, and one Mac's store stood at
twice its budget with nothing it could free.

A group goes whole or stays whole, and its row goes with its last checkpoint. A checkpoint two points share stays while
either does.

A checkpoint that no turn will name says so as it's known (`WorkspaceSnapshots.unname`): the agent wrote before it held
the workspace, the next turn may have, its message went back to wait, one repository of its project couldn't be taken,
or it was the current state a preview compared with. The next hourly look removes it.
A conversation's journal never leaves this device, so the journals here speak for conversations that go on elsewhere
too. The store remembers which conversations named a point in it (`witnesses`), and one whose journal is missing keeps
every point that no other names.

A pass that finds nothing to free isn't tried again by turns or captures for an hour. The log says when the store goes
over its budget and when it's back within it, not at each checkpoint. Rewinding to a point that is gone says so and
offers nothing to retry; Changes draws that turn from its journal. `npm run test:workspace-snapshots` covers each row
above, and `npm run bench:rewind-eviction` times a pass.

## Cold

Built so far: **worktrees** (`workspaces/cold-worktrees.ts`), on every plan, and **records** (`usage/cold-records.ts`,
below), on the cloud plan.
Journals are backed up to the account but stay on disk (`docs/cold-journal-safety.md`). Settings › Diagnostics › Sync
says where each part stands (`docs/tracing.md`): `journal-backups` counts journals backed up, current, behind and
failing; `session-uploads` counts the Sessions held back by why (`unowned`, `fin`); `cold-records` counts the quiet
Sessions' last round by reason; `worktree-retirement` counts worktrees live, retired and blocked.

Each hour Mako reads the worktree registry once to find quiet checkouts and yields
between groups of age checks. It considers up to 16 candidates. A checkout that
another live or retired Thread needs as its source counts toward those 16, but
takes no process scan or capture slot. Mako checks for dependencies again before
capture and removal. It stops at four attempts. The next pass continues
with the remaining candidates. An explicit storage review still shows all checkouts.

The storage log counts holds by reason, including preliminary checks. An ignored
entry that a checkpoint would omit keeps the checkout. The pass distinguishes
that hold from a failed repository check, a dependency and a late activity or
open-file check. The counts contain no filenames. Tidy shows the last automatic
check on this host that inspected or deferred worktrees. Only completed
retirements count as saved and removed. Unexpected failures stay unconfirmed.
A checkout’s measured size can include
shared blocks and says nothing about the increase in free space.

An oversized checkpoint, unresolved Git conflict, unavailable source or a failure
nothing explains can keep failing without any new work. Automatic checks for that
checkout back off from one hour to two, four, eight, sixteen and then at most 24
hours. A new owner, changed registration or changed Thread activity clears the
delay; a host restart doesn't, so the oldest failing checkouts don't take every
pass's four turns again after each start. The next automatic pass still checks
eligibility from scratch. An explicit cleanup attempt bypasses the delay and
repeats every safety check immediately. The host keeps up to 256 delays, in
`cold-worktree-retries.json`, and schedules no extra timers; an unreadable file
is no delay. A reason Mako keeps a checkout for, such as the person's keep or
work since, is read again on each pass rather than waited out.

Records have a separate queue. On external power the host schedules a slice
every two minutes while a round has work. A batch checks up to 24 Threads
and 24 Sessions. Each slice attempts at most three Session removals, even
when many Sessions belong to one Thread. Only identifiers wait in the queue.
The host checks current placement and activity again before the sync daemon
verifies recovery. Each Session lookup reads one path from the latest activity
map, including after a slow recovery. A recent sibling keeps the entire Thread
local, even if it has no native ID yet. Failed checks leave the records in place and let the rest
of the queue proceed.

The round's place, each Session's last answer and the round's reasons are kept in `<dataRoot>/cold-records.json`, so a
restart goes on with the round it was in. A Session kept for a lasting reason (no backup owner yet, the account not
holding its history, active, no recoverable listing) comes with a stamp of what that reason was read from: its
newest capture, what the account holds of it, its listing, its activity on the quiet line and the backup owner. The
next round sends the stamp back, and the catalog answers `unchanged` while it holds, without looking again. A passing
reason ("The session changed", other work first) has no stamp and is asked again. Each round ends with a log line of
its reasons counted; a Thread whose reason changed is said with its own line, up to 40 a round. An eviction logs each
step's time (verify, reading copy, prepare, harness, evict, scope, tidy), and yields to queued uploads before tidying.

A session retired under an older mark (no recovery index) comes back on its own: the sync daemon's sweep tries one such
mark every ten minutes when its harness's file is gone. A mark whose recovery fails logs why and waits twice as long
after each failure, up to a day (`ColdRetries`), and the sweep tries the next mark meanwhile, so one session the
account can't give back neither repeats its reads every ten minutes nor holds the others. Opening the session still
tries at once; a daemon restart tries each mark once again.

A worktree retires when its Thread is quiet past *N* days, nothing has it open, and it leads no open Fins. Each repository is captured as a moves checkpoint: unpushed commits, the index, untracked files, and all its ignored files. A repository's checkpoint holds at most 96 MB and 20,000 ignored files; a larger one keeps the checkout. A checkout with excluded files stays in place.

Checkpoints are kept on this Mac (`workspaces/cold-checkpoint-store.ts`, `<shared>/cold-checkpoints/held/<sha256>.bundle`), written whole and renamed into place, and read back by hash before the checkout goes. On the cloud plan each is also sent to the account; a restore reads the local copy first and the account's when it's gone. When kept checkpoints pass 20 GiB, no more checkouts retire until some come back. One that no retired worktree names any more is deleted after seven days.

On Unix the preview shares one list of open files. Before capture and again after upload, each checkout gets a fresh check of
open files and retention settings. Explicitly kept checkouts stay local, including when you choose to keep finished Fins.

For a project folder, each checkpoint covers one repository. Mako checks the directories leading to those repositories
before capture and after the uploads. A file beside them, a link in the way or an unreadable folder keeps the entire
checkout local. Only Mako’s exact project marker is disposable, whichever checkout it names: a Fin's checkout made from
another Thread's names that one. Loose files are never added to the upload.

After upload Mako compares the original branch, commit, staging area and working files with the checkout again, including
new files and private ignored files. It checks Git settings, repository identity and the registered members too. A change
or incomplete comparison keeps the checkout. Verification uses temporary Git objects and the original capture’s in-memory
proof. It doesn’t send a second bundle. A lost reply doesn’t count as confirmation.

Each repository is verified twice, after upload and again once Git has moved it aside, and each look stages the whole
checkout on a private copy of its index, which Git writes whole every time it changes it. The capture keeps its own
staged index beside the bundle (`KeptIndex` in `workspaces/move-checkpoint.ts`), and a verification starts from it
while the live index is byte for byte the one captured, every path staging added is still not ignored, and every
tracked file it found deleted is still gone. Git's `add` then leaves an index it doesn't change alone, so a checkout
that hasn't changed writes no index and its bytes name the captured trees without `write-tree`. Anything else, an
index Git only refreshed included, is verified from the live index as before. `npm run bench:worktree-retire` counts
what each of Git's processes writes; on an 8,000-file repository staging went from 15.7 times the index to 5.2 (to
disk, 8.4 MB to 2.9 MB), and `--budget` fails past 6. Git's removal writes too: the file system's bookkeeping for
each file it deletes, about 560 bytes a file on APFS, which no retirement can skip.

On the cloud plan the checkpoint is also sent to `/v1/devices/<device>/originals/checkpoints/<sha256>`. The held size for that hash is read back, and only then is the checkout retired, kept on record with the checkpoint. The next message, or Bring back in Settings › Storage › Saved worktrees, makes the checkout again from its branch, lays the checkpoint back and links installs from the main checkout as a new worktree's are. If no copy can be read, nothing is made and the record waits.

Restoring a fixture worktree with staged, unstaged, untracked and ignored work, and its `node_modules` linked again, took 0.5–1.2 s on this Mac (`scripts/test-worktree-retire-local.ts`, which fails past 5 s). `scripts/worktree-retire-dry-run.ts` shows what a pass would retire, keep and free, and which scratch and Thread data would go, without changing anything.

Measured on staging (2026-12-01; a test account with the cloud, a device joined to it, real uploads and downloads):

| What the worktree held | Checkpoint | To the account | Back with the next message |
| --- | --- | --- | --- |
| A small change | 66 KB | 0.9–1.0 s | 0.5–0.7 s |
| 20 MB of new files | 21 MB | 3.3–4.4 s | 1.4–1.6 s |
| 80 MB of new files | 84 MB | 8.7–8.9 s | 3.9–4.2 s |

Conversation journals stay on the original computer. See [the journal recovery requirements](cold-journal-safety.md).

**Which Sessions follow an account.** A fresh local launch records the service origin and signed-in account alongside the journal, Session and Thread. The owner survives a restart, working offline and signing back in on a new enrollment. A fork requires a proven parent. A native ID must come from a journal binding with consistent ownership. Discovery, opening an older transcript, matching a folder or seeing a previous upload cannot establish ownership.

A new local Fin started while signed in can have a parent that has no account yet. The device
keeps the account, service origin, local device, launch operation, journal and exact child and
parent identities together. The Fin stays local until that parent Session belongs to the same
account. The host checks each link again when deciding what can sync. Only that new Fin qualifies,
with its original local relationship, a single unmerged journal and no disputed native identities.
A nested Fin needs its own launch evidence at every step. A move, replacement parent Session or
loss of the parent's eligibility withholds the affected branch, including its native records.
The pending record survives a restart and working offline while signed in. Older builds see a
reserved journal they cannot publish or reassign. Signing in later, replaying a start and reviewing
the parent cannot supply missing creation evidence for an older or signed-out Fin.

A desktop `+` tab reserves an empty Session before the first send. Mako records the account at reservation
only when the source Thread already belongs to it and runs here. The reservation survives a restart. The first
fresh launch must still use that account and the same empty local Session in its original Thread. A replay,
a native resume or a later sign-in cannot grant that proof. Empty reservations publish nothing and leave
proven siblings available to their account, even when another tab sends first. A successful first send
replaces the reservation with journal ownership. A mismatched journal still withholds the whole group.
When a split gives that Session its own Thread, the exact receipt moves with it in the same transaction.
That also applies to an empty reservation, ending an Apex and undoing a split. Regrouping Sessions
belonging to different accounts withholds the group from both accounts.

Work from before ownership was recorded, work started signed out, conflicting identities and unverified imports stay on disk pending review, except the launches a sign-in proves (below). Each Session held back is logged once, with its Thread and why: its Thread has no owner recorded here, or it's a Fin under such a Thread. The counts by reason are logged whenever they change.

One Session held back never stops the device from sending its full list. Every real device has harness Sessions Mako only found, which no launch speaks for, so a list that waited for all of them would never go, and the account would keep every row the device had ever listed, whatever became of its Session. The publication names the Sessions this host can't vouch for (`SessionPublication.unvouched`: without an owner, another account's, a Fin still pending, or in a Thread one of those shares). The full list (`owned`) names every Session the host reports and, beside them, each row the account already lists for this device for an unvouched Session at rest (`standingRows`), so that row stays exactly as it was, neither listed again nor erased. Every other row the account holds for this device follows the list. This needs no gateway change: the gateway already keeps the rows a full list names and leaves rows it isn't sent untouched, so older gateways and older hosts work as before. Only while the account's list isn't known here, or the two together are more than one list may name, does the host fall back to sending changes alone and withholding the full list; it goes once it can, without every row again. Either way an earlier entry the account still shows at work, working or waiting on the person, that this host no longer reports is withdrawn: nothing reports that work any more, so every other device would show it running, with a Stop. The host withdraws it, once per connection, at the generation the account holds; it comes back once the person confirms it in review. Settling it at rest instead would announce a finished turn that never happened. None of this assigns old work to anyone or removes existing backups.

Launches from before ownership was recorded are owned once per sign-in, when the desk is idle, where the sign-in proves them (`ThreadStore.ownLaunches`, `threads/journal-owners.ts`). Mako minted the Session for a launch (a new Thread, a `+` tab or a fork) at least ten minutes after the account says this computer's current enrollment began, so the host was signed in to this account when it started; each sign-in is a new enrollment. Its journal is in this host's own folder: the installed app and `dev` share the store, and either may be signed in to another account. It has run only here. A Fin's parent Thread, and a fork's source, are already this account's. Nothing ties it to another account: an owner or reservation of another account on its Session, Thread, a child or the Thread it was opened from, a native record another Session or journal claims, or a record from another device. A Thread is owned whole or not at all. Everything else stays unowned and is logged by why (`discovered`, `before-enrollment`, `not-here`, `merged`, `conflict`, `not-a-launch`, `parent`, `shared`). The pass is remembered in `store_meta` by its proof version, owner and enrollment, and runs again after the person confirms Sessions in review, so the Fins of a Thread they add follow it. There is no import of a harness Session Mako didn't start without the person's confirmation.

On a connected desktop, Settings › Devices & sync › Sessions on this computer opens the review ("These look like yours"). Nothing starts selected.
An inactive local launch needs one journal and no existing owner. A Thread or Fin started here needs
an undisputed local catalog identity and journal path for each native record. Review follows accepted
transfers in order from the original launch to the active binding, including reconnects and returns.
Some switches queue their own transcript for the next turn. A consumed merge marker on a local
start must match that transfer's request, source and complete manifest. Pending or unrelated merges
stay local. A separate Thread started with `+` can qualify once its original Thread belongs to this
account. Adding the original leaves earlier tabs for separate review.

Older builds kept tabs together before splitting them into Threads. A fresh tab beside an imported
Session or a local start with one journal can have its own receipt even when the original Session
has no account. Review verifies the person's original allocation, the migration's exact source and
resulting Thread, and the first launch.
A local Fin attached to the original Session stays with it and does not block review of the separate
tab. An attachment that names the wrong Session or a conflicting account still blocks review.
Taking a worktree of its own can remove a tab's shared place. The split record still identifies it.
Every additional native record must match a distinct binding reached by an accepted transfer in the
same journal. A resume from another source, incomplete handoff, unanswered or secret question blocks
review. Dismissing a question alone is insufficient. The journal must record its retirement or all answers.

An ended run discovered in a shell can stay separate from its parent's review. It must be closed,
identify the exact local parent Session and have its own matching catalog record with no journal,
owner, move or children. The run stays unshared.

Confirmation permanently assigns only the selected Session to the displayed account. The original Session
and all Fins keep their own permissions. A placed Fin without a local Session cannot supply ownership
or receive it from its parent. Peer history omits unshared Fins and retired questions. Review an eligible
older local Fin separately after its exact parent Session belongs to this account. A change to a direct
relationship invalidates the selection.

A fork that an older build split from a local start needs two independent decisions. Review can
offer the original first if it has just one fork and both placements, local creators and native
identities are unambiguous. An archived original remains excluded. The fork becomes a candidate
only on a later review with the exact original already linked to this account. A continuation
marked as a move inside the journal can qualify. A change of execution device cannot.

The host checks the original again and matches the fork's initial host log to its saved ancestry.
It reconstructs a completed answer from the original journal and compares every inherited entry
through that answer with the fork's retained history. The first local prompt must establish where
new work begins if the saved history continues. A native-only source, incomplete or rewritten
prefix, missing log, non-transcript first transfer or unretired question leaves the fork unlinked.
Only review reads that history, in slices before the write transaction. Both journals and their
write logs must still match at confirmation. No other tab or Fin receives a receipt.

Grouped Sessions, other forks, linked or remote Fins, moved, archived, imported, incomplete and conflicting work stay
local. Review checks the existing catalog beyond the rail limit, the Thread store and the journal metadata.
It asks the harness reader for the current record when review opens and again for the selected records
on confirmation. A database entry needs its own identity and revision. Review also checks the physical files
the reader follows, including write logs. A missing or ambiguous record stays local.

A local start can retain two paths for one native record. Review still requires a single current
catalog entry that matches the journal binding exactly. Both paths must belong to this device,
Session and native identity, with at least one recorded by the journal. A directory alias must
resolve to the same physical file under the same harness root. For a Codex rollout, the other path
can instead be its absent plain or compressed name when the index proves the current file.
Review checks both paths again on confirmation. Competing files, unrelated missing paths and
additional locators stay ineligible. This exception does not cover imports, forks or their originals.

Each pass checks identities across the whole catalog, including other devices. The host looks up
locators by Session and batches the checks for discoveries, tab allocations, parent membership and
execution. It repeats the checks under the Thread store write lock on confirmation. A new conflict
on a nested Fin can still invalidate an ancestor's selection. Run `npx tsx scripts/test-session-review-load.ts`
to measure both passes and the longest event loop delay with a large synthetic catalog.

Codex can update other Sessions in its shared index while the reader checks a rollout. When the
primary key identifies one row naming that rollout, review reads the whole row before the provider
reads the file and again at the final check. The rollout stamp, index and write log identities and
selected row must all match. The shared files must stay stable across the final indexed lookup.
Without a matching row, or when the database itself holds the conversation, the full file stamps
must still match. One stale choice cancels the whole batch. Closing review before confirmation
changes nothing.

A Fin reporting progress, a wait indicator or an unsent suggestion can advance an idle Session's
revision. The host remembers the revision before an uninterrupted run of those display changes
while provider work stays unchanged. If it frees memory, it carries that information only across
the exact journal revision it released. Restarting the host clears it. Loading a journal that needs
recovery can change its saved state and require a fresh review.

An idle Session can also reload its history into memory during review. Filling an empty view
from the complete native record already named by its only binding preserves the choice when
the journal stores that history by reference. The host still verifies the record itself at
confirmation. Replacing a loaded view, reading only part of the record or changing what the
journal keeps breaks this chain.

Before taking the write lock, review waits for revisions already queued on the journal writer.
The journal must still be current with the live summary. A parent edit, even a queued message
or streaming update before its next flush, invalidates the selection. No permission or exception
is stored on disk. If confirmation fails, reopen Review and check the selection again.
The host log distinguishes a missing candidate, eligibility, revision, launch, provider, primary
file and shared file failures. For up to five minutes it can also identify which signed checks
changed, such as the window, journal or native record. This comparison keeps only
keyed digests for at most 256 choices in memory. It grants no access. Neither the digests nor
the account or Session details enter the log.

The person confirms the selected Sessions for the named account, including future updates. This permanently
attributes them on this computer. The normal account and sync checks still govern metadata, reading copies,
captures and original records. Confirmation makes no network request and removes no remote data. Earlier
listings remain protected while ownership is unresolved. Approval is specific to the window, host lifetime,
enrollment, account scope and local revisions. The host checks every choice again inside one transaction.
A catalog alias must still resolve to the recorded path when confirmed.
A lost answer is never replayed. Reopen Review to see which Sessions remain eligible.

**Whole history to the account.** On the cloud plan every eligible captured Session goes to the device's originals.
The owner also requests a reading copy for each eligible Session it can still locate, including older work.
Both forms require the same native Session claim and the matching destination. An original without a
readable path can still go. Settings › Storage shows progress for originals.

A journal can have several native bindings. Its history listing names the current one.
The owner also queues earlier bindings by their own last activity when the catalog
confirms the same Session, Thread and parent. The current account must claim each
identity separately. An archive, a move, a changed path or a retired record cannot
supply an earlier binding for upload. A display file without a captured version is
drawn again. The writer checks each page against the number of entries it requested
before publishing a new copy.

Live work goes first, then the rest of the window. Older work follows in activity order, newest first.
Capturing an old transcript today leaves its place unchanged. Originals without activity evidence follow
dated work. A new capture during a background push lets the rest of that pass go before it goes again.
Both forms share one background slot, 2 MiB/s and 20 starts a minute. They wait on battery, in Low Power
Mode, during a decode or heavy CPU use and for the account's Retry-After. Each form resumes from its own
confirmed captures after a restart.

**Cursor SDK, on every plan.** Each agent keeps only its newest saved conversation (`cursor-sdk-collect.ts`). The space that frees stays in the agent's file for its next steps; once the agent has been idle a day, the file is compacted. An ended Thread's agent goes once Mako's records hold it, read back identically, and comes back with the next message (`restoreKept`).


Mako keeps its own records of captured Sessions. The first upload pass reads the
latest committed capture for each Session. It looks up the last row in the
Session index when present. A large reading-copy store without that index
reads one committed snapshot in pages, newest first, yielding between groups
of pages. It waits for the full result before deciding which copies need a
redraw. Later passes read only the changes since that snapshot.

When a reading copy goes cold, Mako finds its capture rows in pages before
taking the SQLite writer lock. If the store changed during the search, cleanup
leaves the copy in place. Removing the newest capture can let SQLite reuse its
number, so the uploader forgets the local receipt and checks where to resume.

After the configured number of quiet days, records and worktrees qualify for
separate checks. The records pass checks each Session independently. Its newest
capture must have an upload receipt. Before removing the local copy Mako also
asks the account to verify the units and chunks and checks the native files again.
One Session can stay local while another in the same Thread goes cold. Conversation
journals and Thread rows stay on the original device. Journal compaction reclaims
unused pages without applying an age limit to messages.

A device lists a Thread through exactly 168 elapsed hours after its latest
eligible Session activity (`SYNC_WINDOW_MS`). The next millisecond is outside
the window, even across daylight saving changes. The owner compares its wall
clock to `activityAt`. A timestamp ahead of that clock counts as recent until
the clock catches up and the week passes. A native Session uses the catalog's
`updatedAt`, which may come from a file timestamp when the harness has no
better record. A journal takes precedence over its native capture. An archive
takes effect even while the catalog refreshes. A journal or native edit
checks all eligible Sessions in the Thread together, including older siblings of a Thread that had aged out.
A Session working, waiting or moving stays eligible on its own. A deliberate
Apex stays listed. Busy Sessions go first, then the most recent Threads.
The limit of 2,000 Sessions per owner can split a Thread. Paired devices
share this list without a cloud plan.

While connected, one timer covers the next expiry and a five-minute
reconciliation. Nearby expiries share a one-second reporting budget.
Foreground work, sleep, a busy owner or a lost connection can delay delivery.
A new link and the hourly reconciliation declare the current inventory again.
During ownership review the device only withdraws previously announced rows
it can still attribute to this enrollment. After a restart that partial
inventory cannot identify every previous announcement. Leaving the list
does not delete a journal, queued message or native history.

For a Mako conversation, the owner uses the latest of creation, the person's
last message or steer, and work recorded in its journal. Live output can move
that time without moving the person's last message. A checkpoint, file stamp,
history import, restore or revision change alone leaves the time alone. For
older journals the owner looks back from the log tail for a host work event.
Output without a recorded time cannot be dated retrospectively.

A local Fin working now or active this week qualifies for the sync window even if its parent is older or
lacks a readable path. The owner checks the whole roster before selecting
up to 100 entries to show. Details supporting a queued state stay with the
owner. It uses the Fin's own start, journal activity,
observed work and recorded result, leaving the parent's own time unchanged.
A pending decision for the person keeps the parent listed. That decision alone
does not qualify a copy. A Fin whose parent runs elsewhere has its own row.
A Fin placed on this device by an Apex on another (`mako:agents-place`) belongs to exactly the account that owns the
Apex that placed it, and only when this device took the call signed in to that same account. The Apex's device says
whose its Apex is (`AgentsPlaceInput.owner`): the account its Apex's Session is on that device's list for, which is
that device's own. It places nothing from an Apex another account owns or none does yet (adopted and waiting for the
person's review), which would put that Session's brief and work on this account's list from another device. An Apex
that moved here from another of the account's devices, or came back from the cloud, is the account's here as it was
there, so it places as it did: a move's handoff carries the one account all the Thread's journals were launched for
where it left, none still being vouched for (`Handoff.account`), and a device signed in to that same account owns those
it doesn't hold yet as it claims the Thread (`ThreadStore.claim`): each journal that sits, once its Sessions are laid
in, under the Session the handoff names it under, in the Thread it claims, those new here and one whose Session moved
into it while it was away. A journal this device files under a Session the handoff doesn't name it under stays as it
was. A journal that already has a row of the signed-in account's follows its Session: the row is pointed at where it is
now, since publication reads a row only where it names the journal's Session and Thread, and a stale one would withhold
the whole Thread. A row of another account's, or of a Fin still being vouched for, stays as it is. Rows a claim from
before left stale are pointed the same way by the owner pass at sign-in (`followArrivedOwners`), from the handoffs this
store recorded as it took each move; that pass owns nothing new. From a cloud machine, which no account signs in to,
it's the device's own record of the Thread's departure there, never the machine's word. A Thread that left held for no
one account, or arrives where another account is signed in, is owned by none there, as before. Here the
Fin is the account's from its start, as a Thread the person starts here is (`startFin`), when the account the call
named is the one this device was signed in to as the call arrived, read before its grant is checked (which can wait on
the person). A call that names another account, or none (a device from before), starts a Fin that is nobody's, as
every placed Fin was before. `place` marks the start with both accounts (`placed_admissions`,
`ThreadStore.markPlacedStart`) until the start has launched or been refused, and that mark is what owns it: an edge of
the same shape, which `mako:live-start` takes from any of its callers, owns nothing, then or later, and a live start
never says whose a placement is: only the host writes `Placed.owner` (`keepPlacedEdge`, `keepReturningFin`), so one a
start names is dropped, and the start isn't named among any Apex's Fins. A placement
admitted under one account never starts under another. If the person switches this device's account while its grant is
asked or its checkout is being made, the start is refused with why, and one that reaches its launch under another
account fails there before anything is written. A mark left by a host that stopped between it and its start goes at
the next open, as does any whose start has an edge, and one a day old.

The owner pass at sign-in (`followArrivedOwners`) reads each arrival once per account. Where it stopped is kept in
`store_meta`, one mark per account (`arrived-owners <account>`), so a start with nothing new since reads two rows. Only
an account it hasn't read for, or a copy of the store that numbered its rows again, reads every arrival again. The mark
of an account no longer signed in stays, one small row, so signing in to it again reads only what arrived since.

It reads the arrivals 250 at a time, each batch in a write transaction of its own that moves the mark past it, with a
turn of the event loop between. A store with many arrivals doesn't hold the host, and a pass the host quit part way
through goes on from the mark at the next start. Each batch reads the store as it is then, and a row is only ever
pointed at where its journal is now, so a claim between batches stands. A Session that came back inside another Thread
is split into a Thread of its own at the next open of a store with one conversation per Thread (`splitThreads`); its row
is followed there, from the move that laid it into the Thread it was split from (`thread_splits`). A recorded handoff
that can't be read is left as it is and said once in the log; the rest are followed.

A store runs one pass at a time. A second call for the account of the pass under way waits for it. A call for another
account (the person signed in to it) stops the pass under way at its next batch and begins once that pass has ended, and
so does a call for an account whose pass was stopped that way: signed in to A, then B, then A again, A's pass follows
from its mark what the stopped one left. After the pass, launches are owned (`ownLaunches`) for the sign-in it was for,
even if following failed (which is tried again at the next start), but only if this device is still signed in to it. If
it was signed out of, or in to another account, while the desk was busy or while rows were followed, nothing is
followed or owned for it then. Signing in again enrolls the device anew, a sign-in of its own that is looked at; should
the same sign-in come back (it only blinked), the next ask looks again.

Only a placement starts a Fin here for an Apex on another device, and only the calls its grant holds reach those Fins:
`mako:agents-start`, `mako:agents-link`, `mako:agents-report`, `mako:agents-settle`,
`mako:agents-status` and `mako:turn-wait` refuse a caller that says it's another device's Apex, since nothing holds
such a caller to the Thread it names. Another device's Apex places, cancels, lists, reads, messages, answers, stops and
moves only from that device (`gateway:desktop:`) and under the grant this device gave it, checked against the
account's key list (`held` in `agent-tools.ts`). A call that says it's such an Apex from anywhere else, a browser or a
phone signed in to the account or this computer's own socket, is refused: nothing holds it to the Apex it names. A
cloud machine keeps no grants, and a desktop's calls to it carry none, so it holds such a call to its account instead
(`machineAgentCallTrust`, installed by `hostAgentCallTrust`). The gateway that brought the call is the account's, and
it vouches for the device ID in the caller's stamp alone, which it took from the token the caller connected with; the
`desktop` before it is the caller's own word, which every host says and a browser could too, so nothing trusts it. The
machine reads the account's own list of its devices on its own credential (`machineDevicesPath`), which holds only
those enrolled to run Mako's host: a Mac with its app (`desktop`) or a machine of the person's own with no window
(`runtime`), never a browser, a terminal or a cloud machine. The call goes on only from a device on that list, for an
Apex on that device. Another account's device isn't on it, and a machine that can't read the list refuses with why.
The list is read again once 30 s old (by a monotonic clock), so a device taken off it is refused from then on. A host with neither (a fixture desk, a proof host) refuses every such call.
Nothing places on a device for a cloud Apex: a machine's runtime can't call `mako:agents-place` (`runtimeAllows`), and
the account relays a cloud Apex's start only to a cloud machine (`relayedCloud`), calling it directly. Without an owner
a placed Fin's row never left its device, and its Apex's device listed it with nothing to open.

Its Apex's row names it among its Fins (`SessionPublication.placed`, `namesFin`) for the account it was placed for,
which its edge keeps (`Placed.owner`, the account its start said), and only while that account still owns the Apex's
Session: a Session the person assigns to an account later brings none of the Fins it placed before, and a placed Fin
isn't handed to another Apex. The edge carries that account when its Apex moves (`MoveTree`), so where the Apex
arrives the Fin is named only for the account it was placed for, while that account owns the Apex there. A Fin that
followed its Apex to another device and stayed there as its Apex came back is placed from then on
(`keepReturningFin`). No placement admitted it, so its own launch record here says whose it is: every journal of it
here is that account's, none still being vouched for, as it would be listed had it stayed (`test-device-moves.ts`, the
partial group move). On the device it runs on, that row names it too, and it opens there as its own conversation
(`finOpening`), never read through the Apex's device, which may be quiet.

A Fin an older build placed stays as it was before: nobody's where it runs, and named under no Apex where its Apex runs.
Its edge has no mark there and no account here, and its shape can't say whose its Apex was: an Apex of another account,
or of none yet, places one of the same shape, so taking the shape as proof would list another account's work under this
one. The owner pass (`ThreadStore.ownLaunches`) never owns a placement. It is still its own Thread on the device it runs
on, and opens from its Apex's device by its index row. An older build that writes a placed edge again (the installed
app and `dev` share one store) drops `Placed.owner`, which its schema doesn't know, so that Fin is named under no Apex
from then on: it fails closed, never toward another account.
`test-fins-placed.ts` (`found`, `found-account`, `forged-placements`, `cloud-machine`, `placement-account`,
`placement-owner`, `placement-rows`, `older-placements`, `carried-placements`, `placed-by-pending-lead`, `placed-hand`),
`test-journal-owners.ts`, `test-device-moves.ts` (the group moves) and `test-cloud-returns.ts` hold this.
The device still checks catalog paths, archives and account ownership.
Working in the parent alone never gives a quiet Fin live priority. Its reading copy follows its own activity.
A Thread about to go cold is pushed first, whatever its age.

**Finding older work.** The original desktop can still read its journals and
native files. Search → Cloud history lists saved reading copies separately.
Show older loads more results. Filtering matches the headings and metadata
already loaded. Opening a saved conversation reads display pages. This requires
a published reading copy, and does not restore an executable Session or prove
that the account holds its original files.

Without the cloud plan nothing is cold: Mako never deletes the only copy of history.

### Cleaning up quiet Sessions

The desktop host considers every known placement, including those beyond the
sidebar limit. The default cutoff is seven elapsed days. Activity exactly at the
cutoff stays local. Open Fins, live work, unknown activity and changed bindings
can keep a Thread local longer. An enrolled desktop checks every two minutes
while a round has more candidates. A new round starts at most once per hour
while the host stays up. Automatic checks pause on battery or in low power mode.

The [sync daemon](daemons.md) verifies the enrolled account's original records
and reading copy again before retirement. It checks versions and downloads the
chunks to verify their contents. An upload receipt alone cannot authorize
removal. A pending recovery record commits before any provider changes. The
same transaction that removes a Session from the live catalog preserves its
recovery record, paths and a cleanup job. The next routine repack collects
detached records in small transactions. It checks for other Sessions using each
record before releasing it and resumes interrupted work after a restart.

A provider can remove its own original only if it supports restoring the same
Session. The Cursor SDK path checks the installed runtime against recorded
writer evidence and compares an isolated reconstruction with the live store
under locks. A worker compares checkpoints and updates the shared index in
one transaction, including large event histories. The daemon rechecks the
recovery proof before the worker can commit and again before it can remove
the original file. Busy, ambiguous or
unsupported stores stay in place. Shared Devin databases and Mako's own
conversation journals stay local.

Large Sessions can span many cleanup batches. Cleanup defers if any one unit
has more than 4,096 versions or 2,048 chunk references, or if a Session has
more than 128 path and child bindings combined. Recovery can still read them.

The local listing keeps the Session identity after cleanup. Reading a saved
Session can pull verified records on demand. Continuing it first restores the
native Session when required. If the account, authorization, contents or runtime
cannot be verified, continuation waits. An uncertain write keeps its recovery
record so another pass cannot repeat it blindly.

### Restoring transcripts from earlier backups

Some older backups list only the folders known at the first upload. A later
launch may have added a stream, a transcript and its attachments. When the
receiving device cannot match a transcript to a local context folder, it
keeps the files under `carried-files` in its private records folder, separated
by the original folder identifier. The text of old prompts stays unchanged.

An older device could record a deletion simply because it lacked that folder.
For these transcript files, recovery reads the last saved content and preserves
the version history. Without that content, recovery stops before writing the
Session. See [restoring older record bundles](../packages/sessions/README.md#restoring-older-record-bundles).

## Each Thread's footprint

Mako measures what each Thread keeps on this device (`workspaces/thread-footprints.ts`): its registered scratch, its
own data folder, and the worktree Mako made for it without Git's metadata (its builds, installs and untracked files).
Each Thread counts only its own roots: a Fin's scratch is the Fin's, never added to the Thread that started it. A
Thread working in the main checkout has no worktree of its own, so nothing of that checkout counts.

Every ten minutes Mako walks Threads at work and those working at the previous pass. It also checks metadata for
up to 64 Threads in rotation, comparing each root and the three largest direct entries with the previous walk.
A changed or missing root, a changed entry or an explicit removal invalidates the estimate. A pass takes up to
12 quiet Threads needing a walk, including first measurements, invalidations and retries. Partial estimates retry
after an hour. All estimates expire after 24 hours because changes deeper in a tree can leave its root untouched.
Reading the list or starting a turn never walks a tree. An absent estimate means the size is unknown.

The tree-walk worker streams the roots together. It keeps the three biggest entries and counts a
hard-linked file once across the roots, at the first name seen, using exact device and inode numbers. It skips links
to other paths and the worktree's top-level `.git`. It records file lengths by name separately from the block estimate.
A sparse file with zero blocks adds zero on Unix. Windows uses file lengths because Node has no allocation count there.
A pass reads up to 500,000 entries through 96 levels and tracks up to 32,768 multiply linked files. Unreadable entries
and work past a limit leave a partial estimate. A partial count cannot rearm a warning by appearing to shrink.
`thread-footprints.json` keeps the result beside the scratch registries. Old records without metadata retain warning steps
but need a fresh walk. An absent directory contributes zero. An unreadable or replaced non-directory root leaves
a partial result. A Thread with no registered roots left here is forgotten. A registry that has yet to be
created contributes no owners. Other registry errors or a failed checkout query stop the pass, preserving
the last measurements until they expire. A missing registration alone says nothing about disk space freed.

Two Threads can count the same hard-linked file. Block counts can include the same data in several clones.
For a Mac estimate of 20 GB or more the worker can ask
`mako-file-events --private-sizes` about the first 128 single-link files of at least 1 MiB each, in one batch with
a one-second timeout. It reads only metadata. The helper asks for private size, identity, change time and link count
together. Missing fields, changed files and unsupported systems contribute nothing to the sample or its coverage.
Only the agent gets the sample breakdown, with no extrapolation. External links, snapshots, open files and blocks
shared within the selection all affect actual recovery. Neither these estimates nor the folder sizes in Storage
predict the space a removal will free. They have no say in retention, scratch budgets, restore limits or removal.

A Thread's footprint is told of in steps: 20 GB, then each doubling (40, 80, 160 GB…), as the person asked on
2026-12-25, after a PC was down to 21 GB free with most of it in Threads' scratch. A Thread that reaches a step is a
crossing once: the step is kept with its footprint before anyone is told, so more writes, more files and a restart
say nothing until the next step. Doubling bounds the words: a Thread growing without end hears a handful of lines,
never one per file or write. A Thread that cleans up to under three quarters of its step can be told of it again when
it grows back, and one merely hovering around the step isn't. A big, quiet Thread first measured (a first start after
this update) is taken as it stands, so the person isn't told of every big Thread at once.

The agent told is the one that wrote the files: the Thread or Fin whose root crossed, while it was at work and isn't
finished. The Thread that started it, its siblings, an idle Thread and a closed or archived Fin hear nothing; only the
person's notice names them. It hears one line on its next turn, through Mako's note (`makoNote`'s notices), which
every harness's prompt carries the same way:

> Storage: this Thread's own files on this computer reached about 21.4 GB (scratch 18.2 GB, worktree 3.2 GB). Shared blocks
> count toward this estimate. Removing files may free less. Largest:
> …/scratch/target (12.1 GB), …/scratch/models (4.0 GB). Delete with your shell what your work no longer needs (old
> builds, downloaded models, renders) and keep what it still uses. You'll hear this again only past 40.0 GB.

The line survives a restart until heard, invalidated, expired or superseded by a measurement below its step.
`scripts/test-footprint-delivery.ts` sends it through LiveConversations and each harness's own input serializer.

The person hears of the same crossings once per pass, in one calm notice on the desk, however many Threads crossed:
"Estimated storage on this Mac: Render the trailer 21.4 GB (scratch 18.2 GB, worktree 3.2 GB). Removing shared files
may free less." Several are named in the same sentence, three at most. Its one button, Review storage, opens Settings ›
Storage, which lists each Thread's roots and removes what the person picks; nothing goes by itself (*Waste*, above).
A notice reaches the windows open then; one that missed it still finds the sizes in Settings.

Free space gets the same once-per-step treatment (`MakoStorage.watch`, every ten minutes). Under its line (50 GB, or 5%
of a disk over a TB, at most 100 GB: `diskNoticeBytes`) the person hears once that space is getting low, with the
three Threads keeping the most by their own footprint: "This Mac has 93.0 GB free. Largest Threads by estimated size: Render
the trailer 41.0 GB, Rust port 17.2 GB, Audio stems 9.8 GB." Each halving below the line is a step of its own, down to
the low line, where the low-disk pass's own notice speaks, naming the same Threads. The step is kept in
`storage-notices.json`, so a restart says nothing again; free space climbing a quarter back over the step lets it be
said again.

## What Mako writes

macOS keeps a count of what each app writes and files a "disk writes" report past 2, 8, 34 and 137 GB in a day
(`/Library/Logs/DiagnosticReports`). Two things about them mislead. The count is of file-backed memory dirtied, so
a temporary file counts though it is removed before it reaches the disk. And it is the app's whole process group's
(`Resource Coalition`): the host, its session reader, and every agent, build and test a Thread runs. The report names
whichever process happened to write as the line was passed. Its own share is in the samples (`Steps`, each 10 MB).

A write is right when it is in proportion to what changed. What wasn't, and what holds it now:

- **The sweep for chunks no version names** (`record-orphans.ts`) listed eleven million names in a temporary table.
  Hashes come in no order, so nearly each one wrote a page: about 45 GB a look. A version added meanwhile made it
  look again and then leave the sweep to the next pass, ten minutes later, so a busy Mac swept for hours. The names
  are kept in a fixed amount of memory (`NameFilter`), and a version added since only matters to a page that drops
  something, because it can only name more chunks.
- **A growing session's view** (`view-cache.ts`) was copied whole for each addition: a clone on APFS, Btrfs and XFS,
  but every byte on NTFS and ext4, 126 MB a time for a view that size (Windows and Linux, `bench:view-continuation`).
  A continuation now writes only the entries from the first one that changed, into a file of its own, and keeps the
  files before it as they are (`ViewMeta.parts`): the view's file it replaces stays under a part's name by a hard
  link, which writes nothing. It folds in the newest parts that hold no more than it does, so a view is a handful of
  files, at most eight, and what a part holds is written again only about as many times as the parts double. 30
  continuations of a 126 MB view wrote 3.8 GB on NTFS and ext4 and now 2 MB; on APFS 18 MB and now 9 MB.
- **Independent copies.** `@mako/lazy/clone-file` asks for a new file for each source and destination.
  Linux tries FICLONE and falls back to copying bytes. Windows uses the system copy through CopyFileW, so
  sharing on ReFS is up to Windows. Budget for a full copy on NTFS and across volumes. A successful copy
  alone never proves shared blocks. There is no cached verdict for a failed pair.
  On macOS, Node writes the bytes, so from 256 KiB up we use `cp -c` and publish the completed temporary
  file exclusively. Windows also refreshes the time on a private file before publication. If the
  volume cannot link that completed copy into place, we copy it exclusively. Folder copies use
  a private sibling stage in the Mac updater. Only macOS implements this exclusive folder
  publication with renamex_np and RENAME_EXCL. Other platforms reject it before staging.
  Even a no-clobber mv on Linux can fall back to ordinary rename and replace an empty
  directory. Cross-platform copies into caller-owned stages use copyTree instead.
  Only the private stage is cleaned. The source and copy always have
  separate identities. A write through either leaves
  the other alone. Checkpoint bundles still have to hash correctly on readback. Attachment retention
  still hashes the bytes actually staged. Each caller keeps its own rename, verification and rollback rules.
  For private trees, `copyTree` preserves link text and accepts the caller's filter and disk implementation.
  Worktree carries and shared installs try whole-tree Mac clones first. The filtered Mac updater batches
  selected inputs. Git spare seeding remains clone-only because Git fills any gaps itself.
- **The borrowing record** (`borrowing-snapshot.ts`) is written only when it changed. What a device says of itself, its
  room above all, is in `devices.json`, which names the very `state.json` it was said over and counts over no other.
  A lease's answer is written as the lease's ID alone (`slimAnswers`): whole, every lease was in the record twice, and
  a working Mac's 6.9 MB record is 4.4 MB without the copies. Every build since need keys took their `v2` form reads
  a lease's answer by that ID and takes the lease from the record's leases, and a build from before never looks up a
  `v2` key, so no version or transition was needed. An older build writes the answers whole again, and they read
  here as before (`test-local-borrowing.ts`).
- **The remembered cloud conversations** keep Fin routes in `cloud/fin-routes.json`. `conversations.json` says so
  (`finRoutesApart`): without that, an older build wrote it since, and the routes it holds are the ones that count.
- **A checkpoint's copy of the Git index** (`index-copy.ts`) is a clone where the volume makes one: each turn's
  checkpoint copies the checkout's index into a folder of its own, 1.3 MB written whole each time, 4 to 7 MB a minute
  on a Mac with a few Threads at work (`bench:git-index-copy`). Git writes an index it changes anew, by rename.
- **The session catalog's cache** (`catalog.ts`, `CACHE_SAVE_MS`) is saved five minutes after the first change since the
  last save and as the catalog stops: a session reader's 2.7 MB cache saved every 30 seconds was 5 to 9 MB a minute.
- **The worktree summaries** (`worktree-summary-cache.ts`) only spare a new host some reading, so they are saved every
  five minutes and as the host stops.

None of these gives up durability: what was written before a caller was answered still is, by the same rename or commit.

`npm run test:disk-writes` holds it: each stretch does what a Mac does all day over stores as large as a person's, then
a real host runs with its windows open, and each fails past what its changes are worth by the system's own count for the
process. To see which code writes, load the recorder into any host:

```sh
npm run bench:host-load -- --scale tiny-person --working 3 --account \
  --node-arg=--import="$PWD/scripts/lib/disk-writes-recorder.mjs" --host-env MAKO_DISK_WRITES_OUT=<folder>
```

It leaves one JSON file a thread, with bytes by file, by kind (`file`, `copy`, SQLite's `log` and `checkpoint`) and by
call site. The bench itself says what the host and its session reader wrote in all, and `--max-writes-mb` fails past it.

## Tidy storage review

Tidy finished work and Maintenance use the same local readings. The scheduled pass groups the
footprint index by Thread and Fin ancestry, even when only Fins have files. It shows up to 100
members, keeping representatives from the largest 50 families visible. A local cursor in
`tidy-storage-position` advances through twelve members per pass and survives restarts. The order
can change as new estimates arrive. Each pass checks the roots and largest direct children of
those members against saved stamps. Missing or changed readings queue for remeasurement.
A family with at least 1 GiB cached and closed Fins or over 32 measured members can surface
for review even without a Done mark. The 32-member scratch verification limit still applies.
An active ancestor or a pending follow-up protects the group. A deep write may leave a stamp unchanged. Estimates never prove
ownership or that files can go. Missing, expired and invalidated readings wait for the next footprint
pass. Settings can still inspect registered folders and historical Done Threads independently.

The local review lists project copies for closed Fins, including those outside the 100 detail rows.
Search by Fin, parent Thread or project. Sizes come from the last measurement. **Check files** runs Maintenance’s quiet-period and Git
inspection on that checkout and Done’s ownership, family, recovery and file checks. An open ancestor,
unfinished sibling, pending action, offline owner, keep, ignored file or uncommitted work can block
the preview. Related Threads contribute safety checks only. The scratch limit still applies to scratch.

**Remove local copy** consumes a five-minute preview in the same local window. The host checks again,
including a fetch, and compares the checkout identity, saved commits, receipts, owner generations,
activity and allocation. A failed inspection before the claim keeps the checkout and asks the person to check access.
A lost reply remains unconfirmed. A device-wide claim survives an interrupted removal. Unknown outcomes
block another attempt. On the owning desktop, an interrupted checkout’s receipt and refreshed
preview can show the recovery folder. The host checks the local restore record and the holding
folder each time. A closed Fin with both a checkout registration and a matching restore record stays
in the list even if the move erased its measured footprint. A missing or redirected folder gives no location. The path stays out of the
stored receipt and shared Done previews. After successful retirement, a message can restore the checkout from the saved record and pinned commits.
This action never changes status, scratch, shared caches or retention settings. Use the separate
Tidy finished work suggestions to review Done decisions. No scheduled run requests checkout removal.

Each pass measures at most one project in the build cache on the tree worker. It considers up to
256 top-level entries and stops at 100,000 entries per project. A capped result is partial. The host
reuses the reading for a day. Rust incremental folders beneath Cargo targets are part of the cache
total. Launch bindings count distinct known consumers since startup. An idle or offline checkout can
still depend on the cache, so even an unassigned cache stays. Windows reports file lengths.
Shared blocks and links across separate walks can count more than once. These are overlapping views
of the same storage. Do not add the Maintenance inventory to the Tidy estimates.

The scheduled review checks one historical Done family at a time for verified index benchmark
copies, rotating among the listed families. The person must preview the current copies and confirm
removal on this device. That choice never marks work Done or changes retention settings. It uses the
existing single-use generation check and the same ownership, contents, use and late-write checks
as Maintenance. A family relationship grants no permission. Undo can reopen a Thread and cannot
restore deleted files. Receipts distinguish reviewed allocation, the removal outcome and observed
volume free space. Other writers can affect both readings.

Maintenance matches Rewind scopes to unique registered checkouts for display only. Ambiguous
scopes stay grouped by project. Its separate checkpoint selection still checks settlement and budget.
The new local report and receipt fields are optional. Older desks can ignore them and no link,
daemon or public API operation changes.

After building the workspace, `npx tsx scripts/tidy-storage-dry-run.ts USER_ROOT` reads the immutable
Threads checkpoint and cached footprint index. It prints the twenty largest families without titles,
paths or IDs. It excludes uncheckpointed database changes and does no live verification or removal.

## Safety

- Nothing in use, uncommitted, or kept on purpose goes.
- Nothing unpushed goes, unless a ref of Mako's keeps it (with the person's OK) or the account holds a checkpoint of it.
- Every store looks at an item again just before removing it. Removal moves the folder aside first, then deletes it.
- Every removal is logged, and the last ones are listed in Settings › Storage.
- A cold eviction is reversible from the account.
- `npx tsx scripts/storage-dry-run.ts` reads a Mac's real stores and prints what each kind holds and what would go. It writes nothing. It judges a Thread's last work by its journals, as the host does, not by when its records were last captured.

Session records take one trade of durability for speed: a power cut can take back about the last second of
captures, which the next start takes again from the harnesses' own files; a crash takes back nothing
(`docs/daemons.md`).

## Where each store's rules live

- `workspaces/worktree-retention.ts`, `thread-worktrees.ts`, `worktree-rebuildable.ts`: worktrees.
- `workspaces/thread-scratch.ts`, `app-data-retention.ts`: scratch and Thread data.
- `workspaces/thread-footprints.ts`: each Thread's own footprint.
- `workspaces/snapshot-budget.ts`: rewind checkpoints; `conversations/live-journal.ts` (`SnapshotSettlementReader`): what the conversations say of them.
- `application/local-updates.ts` (`pruneIdleCopies`): update builds.
- `usage/storage.ts`: Settings › Storage, the low-disk pass, and the collectors.
  Folders are measured by `du` in a low-priority process: Mako lists the top of each folder itself and passes every
  entry to one `du -sk`, because macOS 26's `du` refuses `-a` with `-d 1`. Windows has no `du`, so there `usage/storage-measure-worker.ts`
  walks each folder on a worker thread with lstat. It counts each file's length, never follows a symlink or a
  junction, and counts a file with several hard links once per walk, as `du` does. It leaves out what vanished or
  couldn't be read, and after five minutes it answers with what it has counted.
- `usage/cold-records.ts`, `SessionCatalog.evictCold`: cold Threads' records.

## Saved lessons

Use `memory_recall` for the paths in the current Thread. The active account's rules folder holds
`memory/you/MEMORY.md` and one `memory/<scope>/<folder hash>/MEMORY.md` per project scope
(`you-folder` or `folder`). They stay outside the checkout. Standing rules stay separate.
Each topic has one section, for example

```md
## Release notes

Keep changes in chronological order.
```

Append a section, edit its body, or remove the whole section. Leave an empty file to clear it.
Use unique headings of up to 80 characters and bodies of up to 600 characters.
For legacy multiline topics the host escapes carriage returns as `\r` and line feeds as `\n`
so distinct titles keep their original identity. Escape a literal
second-level heading in the body with `\## `. Use `memory_save` to create the first section.
A missing, linked or malformed file blocks memory writes. A save based on a stale read fails
so the caller can reread the file and apply the edit again.

The host upgrades local and active account profiles when it opens them, even offline.
Version 2 of `rule-layers.json` keeps rules, topic IDs, fingerprints, provenance, undo
history and detached projects. Only Markdown holds active lessons. The importer compares
both sides of a mixed version 1 profile against its last published digest. If they changed
differently, it keeps both intact and pauses sync. Publication uses the same lock and
recovery journal as a save. Back up and restore the folder and index together.

Account sync continues to exchange individual lessons through the existing rules service.
The local version 2 agreement in `rules-account.json` uses separate fingerprints for the
words and the full revision. This distinguishes a confirmation from a change and preserves
the previous project binding. Older builds reject both new file versions. Update a device
before reopening an upgraded profile there. Manual edits are visible on the next read.

A signed-in host keeps private fingerprints for the original device and latest editor.
The account identifies the desktop from its connection when an observed save wins sync.
Older clients and manual changes supply no editor. Confirming unchanged words keeps the
previous editor. Restoring earlier words through a new edit credits the device that restored them.
Device IDs travel separately from lesson values and stay out of Markdown and machine snapshots.

Only explicit `memory_recall` looks up the current names for `devices.original` and
`devices.editor`. A rename follows the device. A missing device or an unobserved writer
reads as `unknown`. Without a directory, a matching local fingerprint reads as `this-device`.
A lesson's
scope says where it applies. Verify any local paths it mentions on the current device.

While updating documents the host keeps a temporary private journal. If interrupted, it checks
the index and restores only the exact unfinished writes before the next local sync read.
A conflicting edit pauses recovery. Editors that ignore the host lock can still race a rename.
