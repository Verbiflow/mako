# Git

This page holds @mako/git, worktrees, attribution, Changes and pull requests. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## The checkout on screen

Run, Changes and the composer read the repository selected in the open Session’s Git status.
Each member of a project worktree starts with the same branch name, but Git can switch or
rename one independently. The worktree record identifies the checkout for actions. Only the
selected repository’s status names its current branch or detached commit. The merge command
uses the recorded branch, so the window only offers that merge while the names agree.

The Changes header switches directly between Files and Review. Files returns from a requested turn to the working tree. The sliders menu controls folder grouping and test files. Pointing at a file or the header keeps its line totals visible alongside the actions. Review wraps the toolbar when space is tight. Each diff keeps its file extension visible and shows enough parent folders to tell repeated names apart. Narrow headers drop the line totals and keep the Viewed checkbox beside the file menu.

The composer shows no placeholder while the checkout is unknown or the local folder has no
repository. The desk shares simultaneous opens for one folder and owner. Reopening the same
local folder keeps the current selection and watcher while status refreshes. Changing folders
drops that selection and the old watch. The window asks for status after the bind, so the host
does not also start a read during the switch. Home, the disk root and the Chats container have
no automatic checkout. Elsewhere a local marker check precedes Git discovery and still follows
linked worktrees and parent repositories. A project can also contain repositories below it.

A paired Session needs the owner’s status for this opening, even when another computer has
the same folder path. A saved conversation or a failed read cannot supply a current branch.
The checkout menu on a paired desk can copy the owner’s path and branch name. The composer
for a new Thread still describes where it will start.

While a paired Session's agent works, every batch it streams says its folder may have changed,
and the window reads the owner's status again (`CloudConversations` `#noteChange`, `changed`).
It happens a second after a burst begins and then at most once a floor while the agent keeps
streaming: ten times the last status read took, between three and ten seconds (`changedFloor`).
A busy Thread streams without pause, so without the floor a window open on it asked its owner
once a second. A desktop owner keeps a read folder's repositories watched (`KeptGit`,
`docs/files.md`) and answers in tens of milliseconds, so its Changes follow within about four
seconds. An owner from before that rescans every repository for each read, half a second or
more, and a cloud machine's folder is never timed here: both keep ten seconds (`CHANGED_FLOOR_MS`).
`test-cloud-conversations.ts` streams for a minute and expects six reads.
The desk's own status waits 120 ms for its files' line counts and sends slower ones in a later push.
Another device hears no such push, so the owner's answer to a peer waits up to two seconds for them
(`PEER_COUNT_WAIT_MS`); before, a large change set reached the other desk without its added and
removed lines. `test-peer-workspace.ts` slows counting past the desk's wait.
Before it answers, each peer read checks every registered worktree in the folder against its main checkout
(`verifyReturningWorktree`). Those checks, and each one's two Git lookups, run together, so a project of several
repositories waits for its slowest check rather than one Git process after another. `test-peer-workspace.ts` slows
those lookups and expects them to overlap.
Nothing tells a viewer what changes on the owner with no agent working (the person's editor, a commit in a
terminal). So while a live peer Thread's Changes or Files panel is on screen in a shown, focused window, the desk
reads the owner's status again eight seconds after the last read ended (`followPeerWorkspace`, `PEER_REFRESH_MS`,
mounted by `PeerWorkspaceRefresh` in the stage). Every answer starts the wait over, so a busy agent's own reads leave
it nothing to ask; a read that changes nothing (a refusal, a read under way) arms nothing; the panel isn't mounted
while its owner is off; and a cloud Thread's machine tells the desk of its work, so it takes no timer. An idle panel
asks about seven times a minute, each a kept owner's tens of milliseconds. `test-peer-workspace-refresh.ts` holds the
pacing and `npm run test:peer-workspace-ui` (`?mock&app=cloud-thread&peer=1`) counts the reads on the desk.

After a checkout is removed, Mako looks up its remembered root from the session folder
upwards. This keeps a nested repository under its own project. Windows drive paths match
with either separator and regardless of case. Only whole folder names match.
The host and window share `checkoutKey` and `nearestCheckout` in `contracts/worktree-paths.ts`.
Lookup visits the path's ancestors regardless of how many checkouts are recorded.
The extended drive spelling used to group project headings stays separate from checkout
identity. Cleanup uses native containment in `base/real-folders.ts` and checks physical
folders before removal. Another drive is always outside.

Windows can report a watch error alone when Git removes a worktree. Mako reads
HEAD once more and reports any change to every folder using that checkout.
The next request establishes a new watch without background retries.

The working tree counts uncommitted files. The up arrow counts commits ahead of the branch’s
upstream and requires an upstream. Branch review counts commits and files from the comparison
base through the working tree. A clean working tree can have a large branch review, even when
a squash has put the same content on the target branch.

## Git

Every Git process Mako starts goes through `@mako/git` (`packages/git`, no Electron imports). Its `Git` class is the one spawner, and the package holds no state outside it: each host makes one in `createHost` (`hostGit`) and hands it to everything that runs Git, and a test makes its own. `run` strips repository variables (`REPOSITORY_VARIABLES`) and sets `GIT_TERMINAL_PROMPT=0` and `LC_MESSAGES=C`, and it applies timeouts, byte caps and allowed exit codes. A read (`read: true`) adds `--no-optional-locks` and takes one of the instance's six read slots; an idle one (`idle: true`) leaves two of them to reads someone waits on, and after `IDLE_READ_WAIT_MS` may take one of those two, one at a time and never ahead of a waiting read, so it can't starve. A `status` is always a read. `git diff` of the working tree rewrites the index whatever `--no-optional-locks` says, so one that only counts lines takes `NO_INDEX_REFRESH`. What sits in Git's own files (HEAD, a ref, the repository's `config`) is read from them (`files.ts`: `storedRef`, `parseGitConfig`), not asked of a process, and a folder Git said is in no repository isn't asked about again until a `.git` is above it (`Repositories`). `background: true` runs below agents through the `background` hook `hostGit` gives the instance. Stopping the host closes it (`git.close()`), which closes every repository it opened. A failure is a `GitError` whose `kind` (`not_repository`, `local_changes`, `conflicts`, `rejected`, `auth`, `moved`, …) is what callers branch on, never stderr text. Don't spawn `git` anywhere else; add the operation to the package. Worktree orchestration (`thread-worktrees.ts`, spares, `worktree-carry.ts` with APFS clonefile) is Mako's product logic in `packages/host/src/workspaces/`, on the package's runner. A Thread's checkout is of its project: started in a folder that holds several repositories without being one, it's a folder mirroring that project with a worktree of each repository inside, on one branch (`createProject`). Every new checkout also gets the project's instruction files Git doesn't check out, recipe or not, under the carry's grants (`INSTRUCTION_CARRY`): ignored ones at any depth (`CLAUDE.local.md`, `AGENTS.local.md`, an ignored `.cursor/rules`) and a project folder's own beside its repositories (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/rules`). A Fin started in a worktree is told in its brief which instruction files the checkout it's made from changed and didn't commit (`instructionEdits`, `instructionEditsLine`), to read there; they're never copied in, where it would commit them. The store keeps one `thread_worktrees` row per Thread and the repositories in `thread_worktree_repositories`; review, update, merge and the Git panels stay per repository, while removal and moving changes take the checkout whole. Which repositories a project folder holds is `projectRepositories` (folders with a `.git`, never one inside another repository, a second checkout of one already listed left out, at most 12); a Thread's start, its spares and the Changes panel all use that walk, so don't find repositories another way. A project's spare is one folder mirroring it with a locked worktree of each repository, claimed only when it holds exactly the repositories the folder has now, and placed by renaming the folder and `git worktree repair` in each repository. Settings › Worktrees lists checkouts (`worktreeCheckouts`), not repositories' worktrees.

For ignored files, the checkout broker matches all requests against one listing of the main checkout. Recipe carry uses the granted names directly. After borrowing, `worktree_bring` takes one fresh listing for all grants so it can skip files that became tracked. It skips that walk when nothing was granted. Git checks the selected paths together against the current ignore rules, including ancestor rules and configured excludes. If the index changes during the walk or that check, Mako repeats it once and skips that repository if the index changes again. Git lists ignored folders once, so Mako checks named children inside them individually. Only the original requests are patterns. A granted filename such as `cache/[a]` never also selects `cache/a`. Each placement uses the lease for the selected path and mode. A grant to copy a folder cannot authorize a separate request to link a child.

A move into a Thread's worktree takes only the Thread's own uncommitted changes (`workspaces/worktree-move.ts`), never a stash of the whole checkout. The attribution journal (`attribution/`, `partition`) names each changed line's last writer: the worktree gets the base plus the Thread's lines and the files it created, deleted or renamed; the main checkout keeps everyone else's. Lines that might be the Thread's (`window`, `ambiguous`, and a `window` found only after lost events, `entrySide`) and changes nobody can be named for (there before tracking, `unattributed`) stay unless the person chooses Bring these, on the move card before or on the toast after, or the Thread's agent reads them and brings them itself through the same `bringStayed`: `worktree_bring` `stayed: true` brings only the files that might be the Thread's, and a file nobody can be named for (which may be the person's own edit) comes only when the agent names it in `entries` (the plan marks each, `MovePath.unattributed`, and what came, `brought`). Put back is the agent's too (`worktree_bring` `putBack`). Every bring keeps the main checkout before it as a backup ref. An agent's adjustment is answered in its tool result, not told again on its next turn, and windows hear it (`workspace-move-adjusted`) so the card shows the move as it is. `worktree_status` in the worktree lists what's left to check (`afterMove`). An agent's move onto its own branch is its own work: it goes without a card on every tier that may write (the harness's approval of the call, where its tier asks, is the person's say) and is refused, with why, on plan, chat and deny (`WorkspaceMoves.tier`). A hunk that can't be split by line goes whole to whoever wrote most of it and is named. Without the journal nothing is attributed, so nothing moves unless brought. Sessions' records are read back to name the lines nobody is sure of only when the move's plan has some (`readBackWithin`), for every repository at once and three seconds at most, and the move is planned again with what they named; a checkout with none waits for no read-back. The move is all-or-nothing: it reads each file, checks it is what the journal holds and that the two sides add back up to it line for line, stores every version in the repository's objects, keeps the main checkout as it was before (the index, and the files the move writes there as they were on disk; nothing else is hashed, since nothing else is written) as a commit under `refs/mako/moves/<id>` for 14 days, saves its plan (`<worktrees>/moves/<id>.json`, the receipt's `moving`), writes each file by a rename after checking it is still what it read, then reads both sides back. Anything off rolls back. The main checkout going to a newer commit while the worktree is made refuses nothing: it's ordinary, since whoever works there updates it all day. The worktree is fast-forwarded to that commit and the move plans again there, up to five times (`WorktreeChangeMoves.follow`). One that can't follow, because the checkout went to a branch the worktree's commit isn't on, stays at the commit it was made from when the Thread changed nothing in the checkout, and otherwise the changes stay where they are and the receipt keeps why (`unmoved`): `worktree_bring` `stayed: true` makes that move again. A host that dies mid-move finishes it on the next start (`tidy`) when every file is as it was or as planned, and otherwise rolls back around whatever changed since. Each step is logged under `worktree-move`. `worktree_status` reports whose the main checkout's changes are; the move's result and the agent's message in the worktree say what came and what stayed. `npm run test:attribution` ends with `test-worktree-attribution-moves.ts`: three writers in one file, renames, deletes, binary and untracked files, staging, two repositories, and a process killed at each step.

When a move goes is `WorkspaceMoves`'s to decide (`workspaces/moves.ts`); the whole Thread moves, its other Sessions in the checkout following. An agent's allowed move waits until its turn and every companion's have ended and nothing else holds them (a checkpoint being saved, background tasks), the card above the composer saying what it waits for. The person's move from the composer (`choose`, through `mako:live-fork` with `move`) goes at once when nothing holds the Thread. While something does, including the answer on screen still being written, it isn't refused: it is queued as a request already allowed that the person chose (`WorkspaceMoveRequest.chosen`), carried out by the same `go` once everything has settled, and shown on the same card with Cancel move (`answer(id, "deny")`, which, the move being the person's, declines nothing the agent asked). `mako:live-fork` then answers with the conversation as it stands, still in its own folder, which the desk reads as queued; when the move runs nobody is waiting on it, so the host archives what it leaves and announces it (`workspace-moved`) as it does an agent's. The person's fork is kept with the request, and a fork point that is a run goes on from the latest answer when the move runs: the turn it waited out is the conversation's too, and forking from the answer it was chosen at would leave that turn behind (so a Session whose harness resumes elsewhere still goes as itself). An agent asking for the move the person queued makes it the agent's, so its agent hears where it goes on. A queued move, like an agent's, waits out a turn the conversation begins while its worktree is made, for as long as a turn may run (`relocateOnceIdle`, `TURN_MS`). Only a handoff to another place, which needs its result before it goes on, still moves at once or refuses after a short wait (`moveNow`, used by `CloudMoves.ownBranch`).

An agent that asks to move ends its turn on it, so it always hears how the move went, as its next message: where it is now, or that it stayed, why, and what to do (`ThreadWorktreeMoves.stays`). That holds when the person calls the move off, when a move someone else began takes its place and fails, and when the host stops first: whom Mako still owes word is kept on disk (`workspace-moves-asked.json`, `AskedMoves`), and the next host tells them once what the last one left is taken up (`WorkspaceMoves.resume`). A Fin that can't be told is reported as unfinished to the Thread that started it (`FinTurns.moveOver`). On 2026-12-21 a Fin's move was refused because the main checkout was fast-forwarded meanwhile, only the log said so, and the Fin read as done from an earlier report. `test:silent-stops` holds all of it. `thread_move` from the main checkout, which also waits for the turn's end, tells its agent the same way when the Thread stays.

A Session that goes as itself is resumed in the worktree before the move returns, to prove its harness goes on there (`resumeMoved`, `conversation-move.ts`). The worktree is the Thread's first (`attach`), so that launch gets the Thread's environment, its ports and data folder found by the worktree; then the resume runs alongside the changes' move, since neither needs the other, and the move returns once both have settled, so nothing is left running. When the changes couldn't come, an agent's move still stands: it goes on in the worktree and is told why they stayed. The person's own move fails with that reason. A refused resume forks into the same worktree only after the changes have arrived. `test-conversation-move.ts` holds both orders, and `test-workspace-moves.ts` and `test-thread-worktree-move.ts` the queue, its run at the turn's end and its cancel.

What a turn changed has one source: the attribution journal, keyed by the request the turn answers (`LiveRequest.id` is the `turn` on every activity mark and entry; the harness's own run id rides along as `run`, metadata only). When a request's turn ends, `LiveTurnChanges` marks it `pending`, counts it from the journal once every change heard is in (`settling`), and again once the journal settles them (`settled`), into `LiveRequest.changes` (`contracts/turn-changes.ts`, `queries.ts` `turnChanges`: per file, first entry's before to last entry's after, each line counted for its last writer, the Thread's own apart from what only might be its). A count reads the journal a step at a time (`countingTurn`, run in slices, one count at a time), through the newest entry when it began: read at once it held the host's loop over a second (`test:attribution-holds`). Which roots are idle is read from what the journal keeps as it writes, a row a root and a row a folder by triggers (`JournalStore.recency`); a journal from before those is read once, in slices, and the same test holds that reading. The journal keeps 14 days, the window stored content already had: the hourly collection also drops, a short transaction at a time, the entries, calls, turn counts, footprints, commits' line writers and gaps past it (`LaptopTracker.prune`), keeping every entry an uncommitted line or file needs and everything of a Thread worked in since, and notes a Thread whose records went (`pruned_threads`), so a window reads "no longer kept" rather than "changed nothing" (`test-attribution-retention.ts`). The same record is kept beside the entries (`turn_changes`). The line under an answer, its file links' "Changed in this answer" and "Changes made by the thread" (the sum of those records) all read it, so they agree, and a reopened conversation reads the stored record instead of counting again. A turn from before the record falls back to its checkpoints. The work summary counts steps ("made 2 edits"), never files. What Git put back (a checkout, pull, rebase, reset or stash no call named the file for) is journaled with `git` set, or not at all when a file holds exactly the new commit's content; no turn, "changes made", others' count, rewind writer, move or `worktree_status` share counts it, and a version Git puts back keeps the writers it had (a whole file's, too: `lastEntry`). A change found after lost events, in the system's history or by a rescan, is placed by its file's modification time: content older than the gap names nobody, and a file the journal holds as created though HEAD has it as it is (a commit took it before the journal read it) is settled as clean on the next start, catch-up or rescan (`settleCommitted`). A Fin's roster entry on its Apex is no background work of the Apex's: the Fin is a Thread of its own, and its Sessions mark their own work. A call's exact bounds from a harness's hooks (`harnesses/call-bounds.ts`) go through `LiveActivity.bounds`, under the same request-keyed turn as the call's marks, so the journal has one record of each call.

Changes in Review reads up to four files at once, as their headers come into view. A new status retires the previous reads even when the paths and line counts match. A file still on screen waits behind its old read just once, then reads the latest contents. Each mounted Review keeps the last successful text parse for up to 16 recent paths, with at most 132 × 1,024 UTF-16 units of input per path. After a fresh read it reuses a parse only for identical names and contents on both sides or an identical patch, limit flag and link. A failure retires the old parse. Writers and Viewed still follow the fresh read. The shared highlighting pool remembers up to 16 exact inputs of the same size to reuse colors across opens. It drops those keys when the workers stop. A turn’s diff is selectable as soon as the text is ready. Its writers can arrive later without moving the lines or changing what is selected. Press the writers button on a shared file to show or hide the names under their lines.

In the desk’s Review, **matching lines** in a file header jumps between an exact removal and addition in different files. If several blocks match, choose one by its range and destination. Back or Alt+Left returns to the previous position, including after Jump to file. A text field keeps its own shortcuts. Jumping leaves Viewed alone. A different comparison or status starts a new history.

A match says the lines are identical. It does not tell who moved them or why. Review compares changed runs in previews it has already loaded, in idle slices, without reading ahead. It needs at least four lines, 80 non-space characters and three distinctive lines unique on each side. A later duplicate can retire a match. It skips generated and limited previews, shows up to 64 pairs and drops the index past 512 previews, 20,000 changed lines or 1.5 million UTF-16 units.

A failed call can still own a file when the reported content or edits produce the observed version, or a hook confirms both content hashes. A path or shared lines alone cannot prove that a failed call wrote anything. A delete or rename by path needs a completed call. When the observed change disagrees with a reported write, the ordinary move leaves it in place as uncertain unless another source proves who wrote it. This also covers an agent write and a person's save heard together. Reading the Session again can identify individual lines from successful writes.

A watcher can report just the folder when a whole tree disappears. For missing paths without a cached file, the tracker looks up their descendants in one pass over the root’s stat cache per flush. It matches exact names at slash boundaries. It applies the matches in observation completion order, and within each folder in cache order. When a file also has its own event or another missing ancestor, its first observation sets its journal position and its last sets the source.

The journal pairs a missing file with a new one by a unique device and file ID when the content matches or at least half the lines survived. It then pairs unique matching bodies. Where Git supplied the old content without a file ID, edited text needs a unique best match in both directions. Ties stay separate deletions and creations.

While a change waits to settle, the writer checks new evidence in journal order. Once a call names a change or proves it by content, a competing file report or mark must name the file or a folder containing it, including either side of a rename. The writer checks both edges of the call, the old and new effects and the files a hook observed. A command can prove a write by content alone, so the writer still checks its full time span when it could write or ran a script. Timing alone can still change the owner of a change nobody named.

The journal's writer is a worker thread that needs nothing from the host's thread to record a change. Git runs in the worker. Its file events come from the watcher child over a socket of its own (`docs/files.md`), and a session's child agents from the catalog's reader over another (`catalog-port.ts`), when that reader is a process of its own; a host whose catalog runs in its own worker still relays them, as it does whenever either can't be reached. Only the sessions, which of them run, and the harnesses' stores are the host's to say: the writer holds the last answer, taken as it starts, and asks again behind it. An answer over 30 s old is waited for, but 250 ms at most; backfill, which nothing waits on, always waits for the latest. With the host's thread held for 6 s an edit is in the journal within 40 ms, where it waited for the thread before (`test-attribution-host-held.ts`).

The host sends its attribution writes through `SharedJournal`, even to its own worker. The writer processes them individually. A receipt names the last number processed and every rejected number since the previous receipt on that connection. Success means the synchronous handler returned. For a move or activity row this includes the SQLite write. Session placement and open Mako writes can be memory only. A handler that throws may already have changed memory or written some evidence. A receipt promises neither rollback nor completion of watches and rescans.

`applied()` drains through the number captured by its caller. The first rejection or lost receipt stays in that client's status and fails every drain covering it, even after later commits. The host reports incomplete evidence through `heard` and reports the error at shutdown after closing the worker. A new client starts a new sequence. The owner can keep accepting other writes and other clients. It tells every reader, including a client joining later, that evidence is incomplete. The gap follows connected hosts across handoff and ends when all those hosts close. A successful write on another client cannot certify a checkpoint or move. A mark or call report enters the tracker only after its merged activity row saves, so a refused start cannot give a later end its paths or time.

A disconnect after sending leaves the outcome uncertain. There is no durable per-message identity to check against, and writing even an identical activity row again advances the change clock. The next owner gets current session placement, confirmed starts still open and writes queued offline. A rejected or uncertain start stays out of that handoff. Startup estimates an end time for work the former owner left open. The estimate and its activity revision commit together and survive another owner restart. A confirmed start or a running call report with no end can reopen that revision, whichever reaches the owner first. A real end, even one written by an older build at the same time, replaces the revision and clears the estimate. A restore or file history import with a lost reply cannot be tried again automatically. The journal socket uses version 4 for these receipts. The existing file and lock keep their version 3 folder name so upgrading in place needs no copy. A current host keeps its writes queued in memory while a version 3 owner holds the journal, and reports the owner unavailable. Closing before it can drain reports a failure. Once the old owner leaves, queued writes reach the shared file in order. A version 3 follower can use a current owner. Its cumulative acknowledgement stops before the first rejection and the owner stops taking writes from that connection. The previous build controls its own reconnect behavior.

The writer publishes each slice’s entry numbers, file and stat changes, and evidence together after SQLite commits. If acknowledgement fails, the sole writer checks the durable sequence before publishing a numbered slice. It never replays a transaction. After a failed flush, the next settlement reads the missed paths from disk again. It can recover surviving content, not intermediate versions. Until then the checkout reports incomplete and a move or undo waiting on it cannot proceed. Other checkouts keep recording changes. `scripts/test-attribution-rollback.ts` exercises both sides of commit and a restart.

What the journal keeps besides entries is bounded by what Git keeps already. A root's stat cache holds, per path, its last stat and, only while the file differs from its base, that content's reference: a clean tracked file's content is read from HEAD (`previous`), so a file journaled back to its base, or one an earlier build pinned (let go as its root goes to sleep, `unpinCommitted`, or while it sleeps, `unpinAsleep`), holds no copy past collection; on one person's journal such copies were 155 MB of blobs. The host's thread reads only small things from the journal (a turn's settle check, `running`, `head`, a Thread's `outside` paths, a rewind's writers); a stored view reads its roots once and a root's files only when asked. Everything that grows with a Thread's history or a checkout's changes (a partition, shares, a turn's count, changes made, a move's file history) is read on the journal's reader. `scripts/bench-attribution-host-reads.ts` times each on a copy of a real journal.

A root wakes by a rescan: a look at every file's stat, which reads only those that differ. On a large checkout that takes about 2 seconds. Until 2026-12-21 it asked the system's history first, which a busy fseventsd could take a minute to answer (`docs/files.md`).

What a turn changed outside every checkout, which a move carries with its Thread (`readOutside`), is found once, as the turn ends, from the files' own times (`footprint-reader.ts`): the files its calls named, and those in a folder it named or ran in, when that folder is under the home or a temporary folder and is no cache or package store. At most 20,000 entries are looked at a turn, then the footprint says it's incomplete. Until 2026-12-21 each such folder's history was replayed every two minutes while a turn ran, and much of what it said wasn't the turn's: one that listed `/opt/homebrew` was given 21,897 files a database server wrote there.

A sleeping root's clean files take no row each (`attribution/journal-layout.ts`). The journal keeps them as lists of paths, one a folder, which every root whose folder holds the same names shares: 585 roots, nearly all worktrees of a few repositories, held 4.4 million rows that said only that a path is known. The list still says so, which is what tells a file changed while its root slept from one there before tracking. A clean file's last stat isn't kept, so as a root wakes Git says which files are as committed (`vouchFor`) and only the rest are read. A file moved and edited while its root slept has no file ID to pair by, so it's paired by the lines the two share, as Git does.

The journal's layout changes in place, never by a new format. Its folder is named for its format, so a new one would copy the whole journal, keep both for two weeks, and leave whatever an older build records meanwhile where no newer one looks. Instead `stats` and `commits` are views over smaller tables, with triggers that take an older build's writes, and `activity` is rebuilt keyed by row number behind triggers that keep both copies alike. An older build beside this one, or run again after it, reads and writes the same rows with the statements it always had. The owner moves the rows a minute after it opens the journal, in steps of one transaction each and at most half the writer's time, so a crash or a full disk loses a step and the next owner goes on. The file itself shrinks as the journal is next opened (`vacuumIfSparse`), which needs room for the smaller file twice over for that moment. On a copy of a 2,636 MB journal the steps took 18 to 36 s in all and 24 MB more disk, and left 1,317 MB. `scripts/bench-journal-layout.ts` measures it on a copy and checks that older statements read the same rows throughout; `scripts/test-journal-layout.ts` stops it at every step, fills the disk, kills it and runs older writes between steps.

Changes › Turn reviews any turn of the open conversation, live or reopened (`conversations/live-turn-review.ts`). Its files are the request's record; each diff is the turn's checkpoints when both were saved, else the journal's versions either side of the turn's entries, so Review on the turn line works without checkpoints, and a conversation nobody has open is read from its journal without loading it (`storedRequest`). Who wrote each changed line comes from the same walk the record counts with (`attribution/line-walk.ts`, `turn-lines.ts`), as runs per side (`mako:live-turn-writers`), available through “Show who changed these lines” in the file header where another writer shares a change block; "Only this thread's lines" redraws each diff with every other writer's change on both sides. "Undo this turn" (and "undo this thread") takes the scope's own lines back out of the files as they are now and puts back the lines it removed, keeping everyone else's; a stretch someone edited on top of since, or where a writer put back a line the scope removed, is left whole and named; what Git or Mako wrote is nobody's and stays. It's refused while a turn or background work runs in the checkout (the journal's open activity, on any host, and this host's own runs), and when the files changed after the preview (`token`). It writes with the move's writer (`rewriteInPlace` in `worktree-move.ts`): every version stored, the checkout kept under `refs/mako/moves/<id>` for 14 days, the plan saved in `<conversations>/undos`, each file checked and renamed into place, then read back; a failure puts every file back, and a host that dies mid-write finishes or undoes it on the next start (`resumeMove`). The index is left as it is. Rewind stays the whole-workspace restore. `scripts/test-turn-review.ts` covers it, and `scripts/turn-review-screenshots.mjs` draws it.

A note in Changes belongs to its review even when its row scrolls out of the rendered window. Unsaved notes and the active picked range keep their text and caret in window memory. Returning to the same Thread or folder, checkout, comparison, file and contents restores the field. It takes focus back only if the person hasn't moved on to another control. Save and Cancel retire that note. Adding a range to the message or letting it go retires its input. While a newer status is being read, the last diff stays visible and its draft is hidden until the new contents match. Late writer information does not change the draft or its selection. Closing the window clears unsent text. The host sees only saved comments. If a save loses its reply, the next successful read restores an absent note as a draft without repeating the write.

Line comments on a diff go both ways and are the host's (`git/diff-comments.ts`, `contracts/diff-comments.ts`): one file per owner under `<data root>/diff-comments`, a conversation's (`c-<id>.json`) on the host running it, so a cloud Thread's are on its machine and reached through the conversation's routing (`diffCommentConversation`), and a folder's (`f-<hash>.json`), the person's notes on a diff with no conversation on screen, which stay on that device and are refused to a gateway caller. Each keeps the line's anchor as the Changes pane always did (the repository root, the path in it, the line and side, its code and base) with who wrote it (`by`: the person, or an agent by its harness), `resolved` and replies. They're read when a window or an agent asks, never on a turn's way; a window's change (`mako:diff-comment-write`) is settled by the ids it names, and one that changed something is written whole through a temporary file and said as `diff-comments-changed`. A window reads the comments of the Session a review names, else the conversation on screen when it works in that checkout, beside the folder's, and again as that conversation's turn settles or the host says they changed (`useReviewComments`, `loadComments`, which follows `diff-comments-changed` from its first read, so nothing of it loads before the first paint); the notes earlier builds kept in the window's storage are adopted into their folder's list once, under their ids (`adoptKept`). An agent reads and answers them with `diff_comments` on the `mako` server: `list` (open first), `add {path, line, side, body}` on a line of a file this checkout changed, its code read from the checkout or HEAD, and `resolve {id, reply?}`. The Changes and Review panes draw an agent's comment with its harness's mark, a resolved one quieter with its replies; Add to message and the review bar still take only the person's open notes, as before. `scripts/test-diff-comments.ts` (in `test:thread-worktrees`) holds the store, the routing, the adoption and the tool, and `test-review-notes.ts` that the review bar takes only the person's open notes (`noteToSend`).

Adding a saved note to a message keeps it editable on the diff. Add it again to update its chip in place. The draft and the recovery copy keep the owner, note ID and edit ID locally. Copying a chip copies its contents without the right to retire the original note. A receipt for the message lets the host retire only the matching open notes, checked against their owner, ID, edit ID and text in the same write. A newer edit, a reply or a resolution survives. A host that cannot check the revision leaves the note in place. If a reply goes missing the desk checks the original request ID, including after reopening the window. On a phone, comments on an offline or unconfirmed message stay with its outbox entry until the conversation can confirm it or return them to the draft.

Changes steps through a conversation turn by turn. The turns are those that changed files in the open repository, numbered oldest first among themselves, so the scope menu, the turn's bar ("Turn 3 of 7" between Earlier and Later) and the phone's review (`web-client/review.tsx`) number a turn alike. `[` and `]` in the Review stream step, and the stream keeps the keys across the step; ⌥[ and ⌥] (`changes.earlier-turn`, `changes.later-turn`, Settings › Shortcuts) step from anywhere in the window but a field, where Option-[ types a quotation mark. From another scope, Earlier opens the last turn. The stream offers its steps through `offerTurnSteps` in `src/state/review-scope.ts` while it shows; the commands do nothing without one. The view menu's Test files folds test files (`src/lib/test-files.ts`, `isTestFile`: a test's name in its language's convention, or a folder kept for tests) out of the Files list and the Review stream alike, remembered as the `foldTestFiles` preference; one quiet line where they were counts them ("2 test files folded") with Show, and the headers still count every file. `scripts/test-test-files.ts` holds the rule; `scripts/test-review-turns.ts` holds the numbering, the steps stopping at either end and the folding over a seven-turn conversation (`src/state/review-turns.ts`, which the stream numbers and steps with).

In a laptop's browser the web app is the desktop app, drawn by the desktop's own pieces (`src/web-client/desk.tsx`): the title strip (`TitleStrip`, without the traffic lights), the rail (`AgentThreads`), the Session tabs (`SessionTabList` in `WorkbenchStrip`), the transcript, the composer and the palette. The rail lists the account's Sessions as a Mac's window lists another device's (`listedSummary`, `desk-listing.ts`), so a Thread's Sessions fold into one row and file under their project; what it and the tabs open goes to the Session's address (`state/window-routes.ts`), and a window that routes offers its own Thread menu and nothing that needs a host of its own. What a Mac's rail shows of a row besides its state travels on the account's list from link version 12 (`ListedRail`: the project it's filed under and what that project has checked out, its Thread worktree's branch, the agents it ran in before, the background work its ended turn waits on), read by the Mac from what it holds (`ownedSessions`, `CheckoutHeadService.known`), and a window draws it with the same components as its own rows: the branch beside the project, the earlier agent's mark, the hourglass. Projects are in the same order on both: by when the person last sent a message there, from any device, as each Session's owner says it (`promptedAt`, link version 14). `?mock&app=busy` and `scripts/web-desk.html` draw the same busy Thread on both for side-by-side checks; `scripts/test-web-client.ts` holds the rail's top rows and its marks to the desktop's.

The web app reviews turns too (`src/web-client/review*.tsx`): Review on a turn's line, and Changes in a Thread's menu, open Changes over the Thread on a phone, over its pane on a tablet, and beside the transcript on a laptop's desk. A diff's lines slide sideways under their pinned numbers, except under 640 px, where they wrap under themselves so a phone shows each change whole. Its files and every count are the request's record, read from the conversation the page already holds, so they are the line's own. Each file's diff comes from its owner through the gateway as stretches (`mako:live-turn-hunks`, `conversations/turn-hunks.ts`): the changed lines with three around each, from the journal's own line diff, bounded by `TURN_HUNK_LIMITS` (4,000 rows, 256 KB), its writers with it only where someone besides the turn wrote a line, never both versions whole. It reads the files nearest the screen first, four at once, keeps what it read by the record in memory and in IndexedDB (24 MB), and a file past 400 changed lines or 24,000 characters waits behind "Load diff". A comment on a line or range is the desk's own comment chip (`CommentDetail`): on the desk it goes into the composer, on a phone it waits over the Session's composer (`review-notes.ts`) and goes with the next message in Mako's context format, or with "Finish review", never by itself. Undo there is the desk's: the preview, then the undo with its token, refused by the Session's computer while a turn runs. `scripts/test-web-review.ts` covers it, and the phone's behaviour cases `open-review`, `comment-to-draft` and `finish-review` drive it on a real gateway and Mac.

The agent's Git tools work in a project folder of several repositories, whose Thread checkout holds one worktree per repository, initially on branches of the same name. The `worktree_*` tools (`workspaces/tools.ts`) act on every repository at once. `worktree_update` updates each one on its own: the reply names each repository with what happened (merged, already current, refused and why, or stopped on conflicts with the files and how to finish), and a repository that's refused or stops doesn't keep the others from updating. `worktree_merge` checks every repository with commits before merging any; if Git still stops one, the reply says which ones merged and which didn't. A pull request belongs to one repository. `repositoryPlace` lists the repositories the calling Session can reach: this Thread's worktrees, each with its own start branch; the repository its folder is in; or each repository of a main checkout's project folder. Each is named by its folder in the project, which is how `worktree_status` lists it. Every `pull_request_*` tool takes that name as `repository`. Without it, a tool acts on the repository the Session's folder is inside, or on the only one. From the project folder itself, `pull_request_status` reports every repository. `pull_request_open` and `pull_request_merge` act only when exactly one repository fits (has work to push or open, or has an open pull request); otherwise they list where each one stands, before pushing or merging anything. The window adds the repository its Git panel shows to every staged Git action (`gitRepositoryName` in `contracts/git-actions.ts`, applied in `src/state/git-actions.ts`), so a person's button and the agent's call act on the same repository. `npm run test:thread-worktrees` covers both families: `test-git-actions.ts` against two real repositories, and `test-workspace-moves.ts`.

A Thread whose work goes into another branch than the one new Threads start from (a release branch, a branch it's stacked on) names it once: `worktree_update {base}` keeps it as each worktree's target (`WorktreeTargets`, `<worktrees root>/targets.json`, read once and written whole), then updates from it. The target is origin's copy, fetched, else the local branch of that name, said so since GitHub may not have it (`WorktreeStarts.targetPoint`); a branch neither here nor on origin is refused, and the start point's own branch clears it. From then Update merges from it, never rebasing (`ThreadWorktreeService.behind`), the review's diff and its behind count are read from where the branch meets it (`WorktreeReview.target`, which the Changes pane's worktree review names), `worktree_status` says it, and `repositoryPlace` hands it to the pull request tools as the default base by the shared rule (`pullBaseFor`). `test-worktree-target.ts` (in `test:thread-worktrees`) holds it on real Git with a bare origin, and `scripts/prove-worktree-target-live.ts` runs it on Mako's pinned builds against the scripted model, a script standing in for `gh`.

On macOS, full read-only `git status` calls use `-c core.preloadIndex=false`. Git still checks the working tree.
It checks files as it walks the index, saving CPU when several checkouts would otherwise start teams of workers
to read file metadata. A single scan can take a little longer. Path-limited reads, writes and commands with
explicit Git options keep their existing settings. The override lasts for one command.

`git.openRepository(cwd)` returns one `Repository` per working tree (an LRU of 64 that never evicts a watched one). It keeps status in memory. `packages/host/src/git/workspace-git.ts` calls `watch()` when the repository is at or under the watched workspace and passes changed paths to `changed()`. The next `status()` then reads only those paths (`status -- :(literal)<path>`) and merges them in. Git's object store, locks, `FETCH_HEAD` and the package's own index copies are noise. Any other `.git` path, `.gitignore`, `.gitattributes`, `.gitmodules` or more than 500 paths means a full read, and so does a failed partial read. An unwatched repository (a linked worktree, or one above the workspace) is read in full every time. Entries come in Git's order: changes, then untracked files, each in byte order. Status runs with `--no-renames`: a rename reads as a deletion and an addition. Writes run one at a time per repository; `settled()` waits for them. Each repository keeps one `cat-file --batch-command` reader, closed after 30 idle seconds. Previews are cached per repository within one 64 MB budget per `Git`, least recently used first; worktree previews are cached only while watched. Commit drafting reuses piece summaries only from the `DraftSummaries` a caller passes; the host keeps one in `GitDrafting`.

A Thread can recover a missing or retired worktree from its root or any folder inside it. Windows paths match across case and separator differences. When the project moves, choosing its new repository keeps the same subfolder. A sibling with a similar name stays separate.

A worktree made from a worktree is filed under the project, not under the worktree it was made from. A Fin's is made from its Apex's: its rows and its receipt name the Apex's checkout as where it came from (`repoRoot`, `project`, `source`), which is what its branch starts at and what it merges into, and a checkout of several repositories names the project itself in `.mako-project.json` (`homeOf`), so it reads the project's recipe as a worktree of one repository does through Git. Whatever asks which project a folder is in follows those records to where they end (`projectEnd` in `contracts/worktree-paths.ts`: `projectFolder`, the window's `folderMap`, `WorktreeOrigins.of`, the Session report's `project`), eight back at most and never round a loop, and reads `worktree-origins.json` for a checkout between them that is gone; `test-rail-grouping.ts`, `test-worktree-origins.ts` and `test-account-threads.ts` hold it.

A checkout stays while another active or retired worktree needs it as a source. A nested worktree can still read its commit after its parent disappears. Its shared Git directory cannot tell Mako which ignored files the parent held. Before retirement Mako checks the actual source, shared Git directory and registration. If the parent is retired, restore that parent first. A moved project must hold the saved commit. A branch name alone cannot identify it.

For cold retirement Mako records the checkpoints before moving any repository. Git moves each registered worktree into a private sibling folder named `.mako-retiring-…`. Mako verifies the moved files and staging area against the capture, checks that the original path is still absent and removes only the verified copies. A change before removal cancels retirement. Mako moves the originals back only when their paths are free. A lost Git reply, a partial removal or an interruption can leave the private folder in place. Its presence blocks automatic retries. Inspect both locations and save any newer files before recovering the checkout. The folder is outside automatic trash cleanup.

When checking whether a fetched remote holds a commit, retirement asks Git for the first remote ref that contains it.
A single match proves reachability. A miss still checks every configured remote, and the decision is made again from
the current refs when recording how to restore the checkout.

A cold checkpoint keeps a local Git reference to its original commit until restore. A changed branch tip, including one changed while the checkpoint downloads, stops the restore and leaves the record for recovery.

A Fin can override that default. When `agents_start` gives a Fin both `workspace.branch` and `workspace.base`, each repository that needs the new branch resolves the base locally to a commit. For example, `origin/main` can name a different commit in each repository. A repository that already has the branch keeps its tip and doesn't need the base. Without a base, each new branch uses that repository's usual start point. Mako checks the requested commits and the shared branch name before it creates branches or takes a spare. A missing base names the repository to fix. A remote branch that would shorten to an unrelated local branch in another repository needs a different name.

For a project with several repositories, a Fin can't name a base alone. `worktree_move` takes a base that names a ref every repository has, such as `origin/main`, and starts each repository at its own commit for it; a repository without the ref is named in the refusal, and changes uncommitted in any of them hold the move, since they were made on another commit.

A Session already editing in its Thread's worktree that asks `worktree_move` for a new branch moves that worktree onto it where it is (`ThreadWorktreeService.switchBranch`): a Thread keeps one worktree per device, so a move out of it would make a second. Every repository of the worktree switches to the new branch from the base, or from where it is, once nothing in them is uncommitted, and the Thread's record takes the new branch and each repository's new base (`ThreadStore.rebranchWorktree`), so its status, landing and pull request follow. The old branch keeps its commits. Mako resolves each explicit base to a commit before switching and asks Git to stop if the switch would overwrite even an ignored file. If a later repository refuses, Mako tries to return earlier ones to their original branches or detached commits with the same protection. It leaves new branches in place because another writer may already be using them. The error lists those checkouts and any that need attention before switching back. Before each switch, including a return, Mako verifies the worktree registration, branch, commit, index and tracked files again. It checks every member once more before updating the Thread record. A failed Git command can still have changed the index or moved HEAD. Mako leaves that member alone and reports the original and current state so the changes can be inspected before retrying with a fresh branch name (`test-worktree-start.ts`).

A start that fails part-way (a checkout, the post-checkout hook, the carry) gives back what it made: its receipt, the `mako/` branch that held its name, and the half-made checkout (`ThreadWorktreeService.prepare`, `abandon`). A checkout still being made was never handed to a Thread, so only something running in it keeps it; one whose give-back was refused, or that a host died in, is given back by the hourly `tidy` once its receipt is half an hour old (`UNFINISHED_START_MS`), long past any start still under way in another host. A start on a branch it names makes that branch alone. A person's composer fetches the project's upstream while they write, so their send starts from it fetched within the minute; a Fin's, an automation's or an API run's start has no composer, so the start itself fetches the upstream (or the remote branch its base names, `origin/main`) when its last fetch is a minute old, and waits two seconds at most before beginning on the refs as they are, the fetch going on for the next start (`WorktreeStarts.forStart`, `fetchForStart`; `test-worktree-start.ts`). Mako's copy of the harness is put in place while a new Thread's worktree is made (`mako:live-start`), and the launch waits for both. `test-worktree-create-failure.ts` and `test-start-copy-overlap.ts` (in `test:thread-worktrees`) hold it.

Ordinary removal moves the checkout aside and lets Git delete it in the background. Callers that need to move the project itself can await `ThreadWorktreeService.settled()`. This joins background Git removals because Windows keeps the project directory open while Git runs there.

A project keeps two spares, and as many more as the most of its starts that found none ready within ten minutes of the last day (`burst`: such a start appends its time to `<pool>/spares/<project>.missed`), never below the free-disk floor: a Thread starting four Fins together found two spares and checked out the other two on the send, every time (`test-spare-bursts.ts`). Every project's first two count against six in all, and the extras against four more, so one project's bursts never take another's first two. A spare belongs to a project, whatever a start comes from: a Fin started from its Apex's worktree takes one of the real project's (`homeOf`), at the commit it asked for, and its start asks for more there. Keyed by the folder asked from, 27 of 30 starts with no spare on 2026-11-06 were these, looking for spares of a worktree, which has none. One taken is made again at once, behind the rest of that start (`fromSpare`), and a spare whose cloned install outputs were made for a lockfile the main checkout has since changed is made again when its project is next filled (`outdated`: a start there, a composer set to Worktree, or the hourly `tidy`), where it used to be handed over and its packages thrown away on the send. A start with a spare ready runs six Git processes and one without, five once its repository's start point is known (`test-worktree-start-cost.ts`): the main checkout's ignored files are listed once a start rather than once a carried entry, the hook's path is asked once per repository, and a name is reserved by making its branch, with no listing first.

A spare's tracked files are cloned from the main checkout wherever it holds the same file (`cloneTracked`), so a worktree shares their blocks rather than writing them: 59 MB of its own for `mako-backend` where a checkout wrote 694 MB, with a stale main checkout too, since only what differs is written. It's a hint for Git: the index is refreshed, which hashes every clone, and `reset --hard` writes what's missing or came out different. That costs time, 7.3 s against 3.3 s for `mako-backend` on a busy Mac, so only a spare's fill does it, in the background: a start with no spare ready writes its checkout as Git does. Node's `COPYFILE_FICLONE` copies on macOS, reporting success, and `FICLONE_FORCE` is `ENOSYS` there, so this calls `clonefile` itself.

If a restore fails, Mako keeps the retirement record and rolls back only the worktrees Git confirmed it added. It moves each one to a private sibling folder before checking the folder identity, branch, commit, index and every file against the original commit or the checkpoint it successfully applied. That includes ignored files and the checkpoint's own staged and untracked work. It removes only a verified copy, so a new file at the original path stays there. A changed checkout goes back if its path is still free. If Git's result is uncertain or another writer took that path, the failure names where to check for the files. Empty parent folders are pruned. A readable partial checkout alone never completes the retirement record.

Each file the carry or `worktree_bring` places is a lease of this device's broker (`checkout-borrowing.ts`, `base/local-borrowing.ts`), kept in `borrowing/` beside the host's data; the saved keys' leases keep a folder of their own (`docs/secrets.md`), so a launch's lend doesn't step these. The hourly `keep` pass renews every lease the device's worktrees hold in one change (`renewAll`, the protocol's `stepAll`): the state is read and written once, not once per lease. Renewed one change each, 2,851 leases held the host's thread for two and a half minutes every hour. The same pass lets go of placements in a worktree whose folder is gone: their records, manifests and leases. Ended leases leave the state a week after they end (`RETIRE_MS`), and released ones an hour after (`RELEASED_RETIRE_MS`). A grant scoped to a Thread that has ended leaves a week after the grant ends, once no kept lease, ask or wait names it: the Thread's mark stays and refuses every need the grant could reach, so no answer changes, and a grant for that Thread isn't given again. Every other ended grant stays, since its refusal is still its answer. The lease log, `events.jsonl`, is set aside as `events.1.jsonl` past 16 MB and read with it, so it stays under twice that. Every step copies the state and reads each lease and answer in place, once: over 5,060 leases a step took 4.3 ms, and 2.5 ms since spreads became copies key by key and the answers are left unread when nothing retired. `bench-checkout-borrowing.ts` times a pass, and `test-local-borrowing.ts` and `test-checkout-borrowing.ts` hold it.

Carry builds entries in the private `.carrying` folder beside the checkout. A regular file lands by hard link. For a folder or symbolic link, the kernel refuses to replace any competing name, including an empty folder or dangling link. macOS uses `renamex_np(RENAME_EXCL)`, Linux uses libc `renameat2(RENAME_NOREPLACE)` through `/usr/bin/python3`, and Windows uses `FileRenameInformation` with replacement disabled. The Windows helper must acknowledge support before it can move anything. It checks the volume and file IDs of the source and destination parent handles and renames relative to that parent. A missing or outdated helper stops the move. An uncertain result never triggers another move. On macOS and Linux the helper verifies the source and its working directory by device and inode, then publishes relative to that pinned destination directory. Each staged folder or link needs one move, regardless of how many packages it holds. Missing support or a mount boundary stops publication without a copy fallback. After an error, carry accepts a move only if the original entry is at the destination and gone from staging. Cleanup checks the staged identity before claiming the old name in a private folder and again before removal. If the entry changed during that claim it remains in the private folder outside the stale staging sweep.

On arm64 macOS, `mako-publish` handles only the exclusive move. The app signs it beside the executable in `Contents/MacOS`. The development host, Electron build and full build compile it into `build/` with clang. Older installs and checkouts without the helper use the same exclusive syscall through JavaScript for Automation. This choice happens before launch. A broken helper, truncated reply or interrupted process never triggers a second attempt. Claim capture and deletion still use the original permission and ACL checks.

When a person requests their own copy of a linked carry entry, carry claims the observed link in a private folder and checks its identity before placing the copy. An edit that took its place wins. A claimed link is outside the live lease manifest, so carry unlinks the verified link before publishing the copy. A failure can leave the checkout path absent. The source stays untouched. If a changed entry cannot be returned without replacement or cleanup fails, the error names its private recovery path under `.carry-claim-*/entry`. Before moving a marker or a link, including a dangling link whose source may return, the broker saves the private folder name and the identities of both the folder and entry with the lease. For a marker, recovery also checks the recorded size and modification time. The next holder of the broker lock, including a restarted host running `keep`, unlinks a surviving claim only if both identities still match. Recovery moves a verified entry to a fresh name in the same private folder. For final deletion the helper verifies both identities again. Windows deletes by handle. macOS and Linux unlink a relative name in the pinned folder. On POSIX a process running as the same user could still tamper with that private name between the native identity check and unlink.

The broker creates a random `.carry-claim-*` folder beside the checkout and records its identity while holding the lease lock. On POSIX the broker and native helper require the current UID and mode 0700. Linux enforces the access ACL mask through the group mode bits. On macOS the helper also refuses extended ACLs. On Windows the helper creates the folder with a protected ACL granting access to the user and SYSTEM. It never edits permissions on an existing path. The helper verifies ownership and a protected ACL restricted to those accounts on the open directory handle. Recovery leaves widened permissions alone and retains the claim until access is restored. A blocked claim prevents access to its own checkout. Background cleanup continues revoking unaffected leases. An unreadable placement index still stops all edits. A substituted parent cannot redirect the final delete. The lock serializes brokers, not arbitrary programs running as the user or administrators. A failed unlink or a matching link arriving during folder cleanup keeps the record for retry. Only a missing journal starts empty. A read error or malformed placement index stops the operation without replacing the index. Cleanup checks the recorded folder identity again before removing the empty directory. A detected replacement stays for inspection outside the stale staging sweep. The final check and empty directory removal are separate operations, so a process able to rename sibling folders could substitute another empty folder in that interval. Recovery never follows a link or retries publication. The same identity check protects expired links and the linked folder marker. Each copy remains revocable even if a competing edit prevents conversion of a later link or marker.

Carry lists nested repositories with Git’s slash-separated paths on every platform. A parent folder containing a repository stays separate from ignored files, and carry refuses a destination through a directory link outside the checkout.

Install outputs use a separate copy-on-write check. On Linux a linked checkout can supply its Git file for the probe, and a project with several repositories can use its checkout marker on the same volume. If cloning fails, the install runs in full. When npm lockfiles differ, Mako removes stale packages only from the unpublished clone. It leaves an existing install alone and never prunes through a workspace link. Package links into the project stay relative so a moved spare and a checkout taking ownership both use their own workspace code.

On Linux, a shared install stages each seed output in a fresh directory under the build lock. It copies up to eight entries at once within one directory and finishes them before descending. Each regular file gets an exclusive copy with a per-file clone request, a fresh timestamp and its original mode. Symbolic links keep their text. A collision or unsupported entry stops the build after outstanding writes settle, so cleanup can remove the partial stage safely. This path never publishes into a checkout.

A worktree's linked install outputs reach a shared install of its own inputs, never the main checkout's (`workspaces/shared-installs.ts`). The main checkout holds whatever was last installed there: on 2026-12-22 one pulled forward without an install had a Claude Agent SDK and a Cursor SDK two weeks behind its lockfile, so every new worktree linked them and every Fin saw false type and lint failures. Each linked step has a key (`installKey`): the step's command and outputs, the platform, its inputs, and for a package lockfile the install fields of every manifest it covers (root and workspaces, not `description` or `exports`) and the files their install scripts run, since a `postinstall` patch is part of what's installed. The device keeps one install per key in `installs/<key>` beside the worktrees, on their volume. The first checkout that needs a key builds it: its tracked files are cloned in, the nearest install's outputs (the one it linked, the main checkout's, the newest built) are cloned beside them with the packages its npm lockfile changed taken out, and the step's own command runs there to catch up; then only the outputs and inputs stay, and the install is stamped (`.mako-install.json`). It's built at its final path, since an install can write its own path into what it makes, and nothing changes in it after the stamp. A checkout links each package into it (`linkEntry`), the new linked folder made beside the old and renamed in, its caches (`.vite`) moved over; the old install is untouched, so a build that had its files open keeps reading them. One host builds a key at a time (`<key>.lock`, taken over once its holder is gone or two hours old), and checkouts asking for the same key share the build. A step is due exactly when the checkout's links don't reach its own key's install (`installsDue` with `installs`); app_start, app_check, recipe_publish and spares link it instead of running the step over the links, and a step that takes longer than the call waits keeps going while the agent is told so. A checkout whose packages are its own (`app_own_packages`) runs its step as before, and so does one whose shared install can't be built, which a new worktree meets as the old carry. Every six hours the host removes installs no checkout links to that have gone three days unused, and what stopped builds left (`prune`); each install lists the checkouts that linked it in `.users`, each checked against its links before it counts. recipe_publish's proof that nothing writes through the links watches the shared install as well as the main checkout. On this Mac the first build for a two-week-old lockfile change (226 packages) took 31 s, cloned from the stale main checkout's; with a main checkout already matching, a build (clone and a no-op `npm install`, 52,000 files, 1.6 GB logical) took 18 s and used no measurable disk, and the next checkout linked it in under 0.3 s (`scripts/bench-shared-installs.ts`). Only outputs whose folder the checkout's own tree has are taken from a seed, so a folder set aside beside its packages (`node_modules.old`) isn't. A build copies and removes through the disk's own file system (`physicalFiles`): the host runs on Electron's Node, whose `node:fs` reads an `.asar` as a folder and can't remove a tree holding one, as every `node_modules/electron` does. APFS, Btrfs and XFS share a clone's blocks with its seed; where the volume can't (ext4, NTFS) the seed is copied in full, once per key rather than once per worktree. `scripts/test-shared-installs.ts` holds detection, the build, the swap, locks, a failed build and cleanup.

Every spawn holds the host's thread for a moment, so a worktree's summary is asked of Git only where what it was read at moved. A window asking (`mako:worktree-summaries`) is answered at once with what's held (`heldNow`), marked with what is still being read, and never waits for a pass; each summary follows as it's read, in an event that carries only those that changed (`worktree-summary-changes`), and the whole list (`worktree-summaries`) is said only while a window that knows no other form may listen. The list of worktrees a pass and each window ask for stands while what it was read from stands: the store's worktrees revision, the receipts' folder, and each folder a worktree sits in, whose stamp moves as one inside is made or removed by anyone (`ThreadWorktreeService.list`); it was a stat of every worktree and receipt each time. One pass runs at a time (`readListed`), and reads each worktree's `.git` and `HEAD` and finds each repository's shared folder once, whichever of its steps asks (`PassReads`): the main checkout's branch and each branch's commit are read from Git's files (`storedFacts`), the start point once per change of what it depends on (`WorktreeStarts.pointKey`: HEAD, the branch's and upstream's commits, the configuration files), and a summary stands while those commits and its index's time are as they were. A worktree's `status` is read on what says its files may have changed: its index or HEAD moving, a turn in it ending, a tool call reporting a write there (`mako:tool-effects`, `wrote`), and a file changing in it while a window shows its row or has it open (`filesHeard`). File events come from the tree watches the host already keeps, through the one backend they all use (`WatchedTrees`): the folder a tab has open, each checkout attribution follows while a Thread works in it, a conversation's files, an automation's folder. The summaries start no watch of their own and walk no tree. Writes are waited out (`FILES_SETTLE_MS`, 3 s after the last, the wait between reads doubling to 30 s while they keep coming), so a turn editing two hundred files is a handful of reads; a file event in a worktree nobody shows only marks it (`unseen`), read once a window shows it. A window coming to focus says so, and the worktrees it shows that no tree watch covers are read then, each at most once a minute. A worktree a delivering tree watch covers, with nothing heard, is never read on a timer; one nothing covers is read again past an hour (`STATUS_BACKSTOP_MS`), since nothing would say an editor changed a file there. A shared ref moving reads no status. `ahead` and `behind` for every worktree of a repository are one `for-each-ref` (`ahead-behind`, `countBranches`), and a landing only a merge in memory can tell is an idle read, made first for the worktrees a window shows or a conversation works in and one at a time for the rest (`laterLandings`), whose `behind` and `ahead` are current meanwhile and whose landing follows. Landings, counts, each worktree's summary with its index time, each repository's pull requests and start point are kept in `<worktrees>/summaries.json` (`WorktreeSummaryCache`, the store-format rule), so the first pass after a start with nothing moved starts no Git process; cold, 107 worktrees were about 700 processes four at a time, and one ask stayed open 12 to 31 minutes. A caller says how it wants a checkout's `status` (`checkoutStatuses`, `StatusAsk`): one that decides on it (a review, a merge, what a removal would meet, an agent's `worktree_status`, opening a pull request) asks for `fresh` and gets a read made after it asked, shared with others asking the same then; one that only shows it takes the status held since the checkout's last signal, and where a tab has the checkout open, the one its watcher keeps (`Repository.status`) when that lists the same files. An agent's `worktree_status` reads the uncommitted count once per repository in scope. It reads checks only for pull requests matching its branch or fetched pull number. This shares GitHub's cached reads with the dashboard and leaves its repository snapshot intact. A dashboard refresh admits up to three check reads per repository at a time so a foreground read can take a turn. Looking up the Thread's branches needs only commit and pull request data, even when the Session is in a different checkout. A removal reads its own. Settings › Worktrees is drawn from what's held and asks Git nothing: a worktree with no count that still stands is listed with its last one and `refreshing`, read behind the answer as sizes are measured behind it (kept until the checkout's HEAD or index moves), and `worktree-sizes` says when either is in. What the list shows never decides a removal. `test-worktree-summary-passes.ts` counts the processes of each of these. When a repository's remote refs move, windows are told once for the repository, whatever checkouts its Threads started from, at once and then at most once a second while a fetch goes on (`invalidatePulls`): told for each root and each batch of ref files, one fetch had a window ask for every summary 40 times in a second.

Debug Git through host.log: with `MAKO_GIT_TRACE=1` (`HostConfig.gitTrace`) every Git process is logged under `git` with its arguments, folder, queued and running time, exit code and bytes. Without it, only processes slower than two seconds or stopped for time are logged. A failed probe alone isn't logged, since probes such as `rev-parse --verify` fail by design.

Drafting lives in the package too: `draftCommit`, `draftPullRequest` and `commitDraft` take a `DraftingModel`. `packages/host/src/git/drafting.ts` supplies that model from `UtilityWork.resolve("commit")`, which picks one of the person's API connections, never a harness. A chunked draft makes up to 80 model calls, and a harness would start its CLI process for each one and spend the person's subscription, so harnesses don't draft; a saved `agent:` choice from older builds reads as Automatic. `draftPullRequest` reads what the branch's commits change since `merge-base` with `origin/<base>`, never uncommitted files; the app doesn't call it. A pull request is written by the Thread's harness with its `pull_request_open` tool, by `PULL_REQUEST_WRITING`, in the session on screen or a new session of the Thread (`handGitAction` in `src/state/git-actions.ts`); the Changes form is the hand-written override. The `@` menu and the pull request's row attach it as a snapshot (`pull-request-context.ts`), as Git conflicts are. The commit prompt is the fixed `COMMIT_RULES` plus the person's style, or `COMMIT_STYLE` when they haven't written one; Settings shows `COMMIT_STYLE` as the default, so what is shown is what is sent. Structured output goes through `completeUtilityText` with the AI SDK's native structured output (`Output.object`, so Gemini gets `responseSchema`, OpenAI a non-strict `json_schema`, Anthropic `output_format` or a JSON tool, OpenAI-compatible `json_schema`) plus `extractJsonMiddleware`; a prompt-only "return JSON" request fails because Gemini wraps plain-text replies in ```json fences. A failed draft is logged under `git-drafting`, never with the model's text. `npm run test:git` checks the package against real temporary repositories and a fake model, including 120 random edits compared against full status reads.

`ChangesPanel` stages, commits, and pushes. The commit editor mounts its animated border only while drafting and fading out. The border registers CSS properties across the document, so mounting it on every visit slows Thread switches. Commit drafting uses the host-only
AI SDK connections in `utility-models.ts`, configured in Settings › Git ›
Commit messages, never a coding-agent session. API keys are sealed in the host's secret
store (Secrets, above); no key is returned in a settings snapshot. Connections are per
user, not per profile: they live in `~/.mako/utility-models` beside the other
per-user state, so the installed app, `npm run dev`, and every review or
sandbox profile read the same files (`utility-model-location.ts`; the data key
that seals them was always shared). A host whose data root
lies outside the platform's application-data directory (a temporary fixture
root) keeps them inside that root so a test never reads or disconnects the
user's real connections. The rule is the root's location, never whether
`MAKO_DATA_ROOT` is set: the launcher hands every host, the installed app's
included, its directory in that variable, and while the store keyed on the
variable no real host ever reached `~/.mako` and the one-time move was a
no-op onto itself. A profile's older `<data root>/utility-models` copies
move into the user store on its first start, newest copy per provider
winning whichever host starts first. `test-utility-model-location.ts` covers
the location and the move. A key keeps its model's name beside the id
(`UtilityConnection.name`, from the catalog or provider list the dialog
showed), so Settings and the Generate tooltip read "Gemini 3.8 Flash", not
`gemini-3.8-flash`. A key saved before names were kept is named from the
models.dev catalog once per run (`savedModelNamer`); a custom id no list
names shows as the id. Which model drafts commits is the host's
(`UtilityWork`), read by every view through one snapshot in
`src/state/commit-model.ts`; with no key Generate becomes Connect API key,
and a chosen key that's gone becomes Reconnect key, both opening
`git#commit-messages`. Settings › Git › Commit messages holds it all: the
connected keys as one radio group (the checked key writes, Automatic being
the first), the Fast/Deep depth (the `commitAnalysis` preference), and the
instructions. Settings › Models keeps only Your models (with when a model runs
out), and the commit card only Generate and Commit. The button is
Commit, or Commit all when nothing is staged; the count is the Changes
header's to show.
`test-commit-model-status.ts` covers the resolution.
On macOS with a local certificate, every new build is a new keychain partition
(`cdhash:`, since only Apple-issued certificates carry a Team ID), so the first
keychain access after an install asks once for Always Allow; that is macOS,
not a lost connection.

Settings › Models opens on Your models (`contracts/model-order.ts`,
`src/state/model-order.ts`): one ordered list, filled by default with each
signed-in harness's default model (Settings › Models' choice, else Mako's
recommendation), and any model the person pins from the composer's picker or
Pin a model on the desk, a second of the same harness included. Its order is the harness
order: a harness counts at its first row for the harness Mako picks and the
next one work moves to when a model runs out, and the first five rows the
person can use are ⌃⌘1–5 and the first rows in Harnesses and model settings. A harness that isn't
signed in keeps its rows, out of sight. One signed in whose models didn't load
(`HarnessProfile.listingFailed`: the host found a sign-in when its listing
failed) stays in sight with why and Try again, and the composer's harness row
says Couldn't load · Retry rather than Set up: setting it up again wouldn't
help, and once said OpenCode on Windows wasn't set up while its sign-in worked. It's kept as `harnessOrder`, which every
build reads, and `models.order`, the whole list, only while a row is pinned;
every writer writes both (`savedModelOrder`), and where an older build changed
the harness order alone, the list is read regrouped by it (`modelOrder`).
The desk labels each row Automatic default, Your default or Pinned. A pin is
another choice for the composer and leaves the agent’s default alone. The
agent’s name opens its accounts. Routing jumps to the limit choice and
device approvals. Order, pins and defaults follow the signed-in Mako
account. The models available on a device depend on its logins and connections.

A window’s old loadout has no recorded account, so it stays in the old window
storage and is never added to the signed-in person’s list. Agents read and
change it, and when a model runs out, with the `settings` tool (`models`,
`run-out`). The web's and phone's Settings › Models show the same list.

The [Settings map](product-surface.md#settings) lists the four groups. Git has its own page next to Projects.
A page that took in what were pages of their own is composed from them
(`sections/pages.ts`, `composeSection`): each old page a part under its own heading, its words and rows kept so
search and the palette find each setting where it is now, and its id an alias, so `mako:settings` links, notices and
agents' links land there; a link to a setting that moved off the page its id names lands where that setting is
drawn (`sectionForLink`). Settings that were pairs are one control: the Mac awake while agents work (sleeps, awake,
lid closed too), Tell me when, Interface sounds with its volume, Send Mako (usage analytics and error reports),
Thread scratch and Fins' data, Worktrees when work is done, commit messages' Depth in their heading, and what
happens when the Mac sleeps or quits while agents work. A browser's Settings has the same groups, and the phone's one
screen lists them in that order. `scripts/test-settings-rows.ts` holds the pages, every old id and the app's links.

Every sign-in lives on one page, Settings › Accounts (section id `agents`,
`agents-section.tsx`). At its top the person's own two (`you-tiles.tsx`): the
Mako account and GitHub on this Mac, whose device code shows in its tile
(`useGitHubSignIn`). Then a block a harness (`provider-table.tsx`): its name,
its version quietly with its update beside it (`RuntimeVersion`), and one state
or action on the right (`harnessSlot`: Ready, Signing in, Choose an account,
Sign in); under it every account in view, never behind an accordion
(`account-rows.tsx`): a dot on the one new Threads use, who it is and where it
came from, its plan, a meter a window ("% left"), and one end (`rowEnd`: out
until its reset, the one in use's next reset, Sign in again, Choose another, or
Use for new Threads, filled only while the one in use is out, near its limit
or gone). Switching is that press, or ↑↓ along the page's rows and Return
(`accountRowKeys`); Mako never switches by itself. The ways to add another
(its own sign-in, its other kinds, an API key) are one line under the
accounts, and a sign-in under way is a line in the block (`SignInCard`). A key
whose provider lists models (`keyModels` on the harness's account capability,
`AccountProviderInfo.keyCheck`) is checked before it's kept: Check access lists
what it reaches through `mako:account-check-key`, nothing saved and no prompt
sent. Set up all (`set-up-all.tsx`), on the agents' header while two or more
harnesses need a step, installs each missing one and runs each one's sign-in in
turn, stopping where the person cancels. A browser and the phone draw the same
rows (`web-client/agents-settings.tsx`) from each Mac's `mako:place-harnesses`
and the account's latest readings, and use an account there with
`mako:place-sign-in`'s `use`. Usage's plan limits are meters only, each harness
with Manage accounts, and Your models, the composer and Usage open the block
with `openAccountRow` (`src/state/account-row.ts`, deep link
`agents#account-<harness>`). Under the harnesses, Gateways and local models
lists what the person kept, and Add a
connection lists every way to pay for models in four groups
(`MODEL_CONNECTION_PROVIDERS` in `contracts/model-connections.ts`). A
subscription there is a harness's own sign-in, never listed again as a row:
choosing one starts that harness's account sign-in (`accounts.signIn`), or, for
GitHub Copilot and ChatGPT through OpenCode, names `opencode auth login` and
reads OpenCode's login back. Mako never asks for, reads or keeps a
subscription's token; Claude connects only through the `claude` CLI's own
sign-in. A gateway, a local server or a custom endpoint is a
`ModelConnection` (`harnesses/model-connections.ts`, `ProviderHost.modelConnections`):
what it is in `<user root>/model-connections.json`, with no secret in it, and
its key the saved key `connection/<id>` its `credential` names. Check access
lists `/models` before anything is saved; a gateway's key goes only to its
own host, a local server is only ever on loopback.

An agent that accepts model routes has Add provider beside its accounts.
The search lists providers it can use. Check access previews the catalog
before saving, and View models searches the saved list on this device.
Changing connections refreshes workspace catalogs without choosing a model
or switching accounts. OpenCode’s separate Zen key profile sees Zen models
only. For a terminal subscription, Refresh models reads the account and
catalog again after the provider’s own sign-in.

What a launch receives of them is the model-route part of the layering
contract (`contracts/model-routes.ts`), the same for every harness: a
`ModelRoute` per model, with its connection, kind, wire (`anthropic`,
`openai-chat`, `openai-responses`), base URL, model and credential
reference, never the key. Each driver declares `modelRoutes` beside
`nativeRouting`: `accepts` (the wires and kinds it takes, and an adapter
that turns routes into its own configuration), `planned` (its way in, which
no adapter uses yet) or `absent` with why. `HarnessAccounts.launch` applies
them last for whichever harness launches (`routeLaunches`, wired in
`createProviderHost`), so every start and discovery gets them and nothing
outside an adapter names a harness; Settings lists a connection under every
harness whose declaration takes its wire and kind. OpenCode's adapter
(`opencode/connections.ts`) is the one built: each connection is the provider
`mako-<id>` in `OPENCODE_CONFIG_CONTENT`, an `@ai-sdk/openai-compatible`
endpoint with the models kept, its key in `MAKO_CONNECTION_KEY_<ID>`, which
the provider names in `env`, never in the config's text; OpenCode's own
discovery lists the models. Claude (`ANTHROPIC_BASE_URL` and a key per
launch) and Codex (`config.model_providers` and `modelProvider`) are
`planned`; Cursor, Grok and Devin are `absent`. A key that won't open (the
keychain locked) leaves its connection out of the launch and says so on its
row. `npm run test:model-connections` covers the store and the providers;
`npm run test:model-connections-live` adds connections, finds their models in
the installed OpenCode's catalog and runs a turn on one against a stand-in
endpoint in a scratch home; `scripts/test-model-connection-rows.tsx` checks the
list's and the dialog's words and steps.
Changing a custom endpoint requires re-entering its key. Non-sensitive text diffs,
including lockfiles and generated files, are captured completely. Working-tree
captures use private Git objects and a private index without modifying the real
index or object database. Reviewed worktree commits capture the files again and
compare tree ids, and check HEAD, branch, and index state before staging. Model request size bounds do not
truncate captured evidence. Small captures use one synthesis call; larger captures
use parallel chunks and recursive reduction with original-source inspection.
Provider token counters validate candidate requests where available. A typed
context rejection re-chunks the same immutable capture under one shared call
budget; authentication errors do not trigger that recovery. Every part must finish
before final synthesis. Request, time, or output limits fail the draft instead of dropping parts.
Sensitive-file exclusions remain explicit; filename filtering is not a secret scanner.
Git index writes are queued per repository across workspace instances, and commit
diff collection waits for admitted writes. Git uses `--no-optional-locks` so background
status refreshes cannot contend with staging; mandatory write locks remain intact.
Readers of one working tree that ask together share a status scan. The scan takes its change
version at the start of the next microtask. A change reported after that point still requires
a fresh scan. Readers of the same status object can also share a line count until it starts.
An unwatched tree still gets a fresh read on the next request after either operation starts.

The UI projects pending checkbox intent
immediately and clears it only after all writes and the latest reconciliation finish.
Superseded Git pushes and explicit refresh results are discarded.
Staging controls keep a stationary 24px hit target around their 14px mark.
`test-git-staging.ts` covers rapid toggles, parallel clients, reader cancellation,
root capture, literal filenames, failed writes, and commits queued after staging.
Commit generation has explicit Fast/Deep modes in the shared input contract, saved once as `commitAnalysis`. Fast uses complete evidence with direct synthesis and low requested reasoning; Deep adds bounded inspections and higher requested reasoning. Changing this policy must not truncate source or alter Git safeguards. Commit errors must not offer automatic mutation replay; refresh the observed Git state instead.

`commit-drafts.ts` keeps per-workspace edits and offers late results as suggestions
rather than overwriting a message. `npm run test:commit-generation` exercises model resolution, AI SDK calls,
cancellation, and encrypted storage on top of the package's drafting.
`node scripts/test-commit-ui.mjs <isolated-dev-url>` runs the real-host connection
and drafting flow with trusted UI input and a local model endpoint. It requires
a host started with a temporary `MAKO_DATA_ROOT` (a `MAKO_PROFILE` host shares
the user's connections) and no existing model connections, and prints screenshots.
It also checks commit-footer geometry and the computed Shadow DOM colors of sidebar
diffs, center diffs, and source files across light, dark, and system-theme changes.
Pierre's `diffs-container` inherits Mako's color scheme and token bindings from
`src/index.css`; component-level dark/light overrides are unnecessary.

Git browsing is metadata-first. Line totals are deferred; unknown totals are `null`, never fabricated zeros. Concurrent readers share
status work, and index-only events do not reload open file contents. History lists
read commit metadata without `--shortstat`; per-commit files are paged in the UI.
`ChangeList` windows fixed 24px rows instead of mounting an entire changeset.
Each status push still sends the whole list, so the panel keeps what the paths alone decide: while the same paths
are listed, the tree's folders keep their order and nesting from the last push and only their counts are read again
(`FileTree`), and the Review layout builds an item again only for a file whose diff, counts, notes or viewed mark
changed. At 13,000 changed files a push redraws the Files tree in about 4 ms and Review in about 9 ms, against 15 and
33 before; `npm run test:inspector-scale-budget` holds each layout to its budget (`scripts/bench-inspector-scale.mjs`).
`@mako/git`'s previews limit interactive full-text comparison to 64 KiB/2,000 lines;
larger files use Git-generated previews capped at 128 KiB/1,000 lines, with a clear
notice. Files above the 32 MiB interactive source budget stay available for staging
and external-editor review. None of these display limits alter staged content or
commit generation. Project transitions clear Git views immediately and history
requests are scoped by project/HEAD. Push feedback is branch/project-owned in
`git-push.ts`; the Commits header (`Commits on <branch>`) carries the only Push
control, and only while there is something to say — commits waiting, a branch
without an upstream, a push in flight, its receipt or its failure. An
up-to-date branch shows no button: the old "Up to date" row under the commit
box was a status bar in disguise.
`npm run test:git-ui` checks 13,000 rows, staging, project loading, Push feedback,
and reduced motion using production components and a delayed fixture transport.
`test:host` includes real temporary-repository preview checks and publishing to a
local bare remote, never a network remote.

Commit model names and limits come from models.dev or an explicit provider API
lookup, not a version list in the renderer. Only the public catalog is cached;
account lists stay scoped to the submitted or saved key and endpoint. Discovery
bounds response bytes, pages, and rows, and never sends keys to models.dev.
`npx tsx scripts/test-utility-model-catalog.ts --live` checks the current public
catalogs without credentials. The UI check covers current model selection, custom
IDs, keyboard navigation, and ignoring responses after credentials change.

Two things to preserve: a repository with **no commits has no HEAD**, so
`diff HEAD` fails in exactly the state where a first commit message is most
wanted — the package compares against the empty tree there. And
push publishes work off the machine, so it stays a separately-labelled
deliberate action and never rides along with a commit.

The Pull requests page and panel (`src/components/pulls/`) list open pull
requests by their next step, in one order from `PULL_SECTIONS`
(`contracts/project-pulls.ts`): Ready to merge, Needs attention (a failing
check, changes requested, a conflict with its base or a base it must catch up
with, a review asked of the person), Waiting on checks, Waiting on review
(green but held by branch rules), Draft, then the week's Merged and Closed,
folded. Empty sections hide; each counts its rows; a row says its reason in
words, in the attention hue only when it waits on the person (`needsYou`, what
the tab's reading and the Needs you view count). `j`/`k` walk, `[`/`]` step
between sections and open a folded one as they enter it. Everything comes from
`ProjectBoard`'s REST reads, each a conditional GET (`If-None-Match`; a 304
costs no rate limit; the answers `GitHubReads` keeps to send them with are held
to `VALIDATOR_CHARS`, least recently answered going first, and an answer past
its time is dropped from the readings: a commit's check runs are a quarter of a
megabyte, and held by count the person's host kept 27 MB of them for heads
nobody asked about again) and never GraphQL: whether one merges is GitHub's
`mergeable_state` of the pull request itself, asked only of one nothing else
holds back, when its head or `updated_at` moves and every ten minutes after
(`MERGE_FRESH_MS`); opening one answers it too. `test:project-board` holds the
sections and the polling budget; `test:pulls-ui` the page's and panel's order,
counts, words and keys. The page and the panel's list are code of their own
(`pulls-code.ts`), read as either first draws or on idle after the desk's first
paint, their surface and the list's skeleton standing in until then; the
panel's tab reading, its controls and its watch of the board load with the
desk.

Issues link to Threads (`contracts/thread-issues.ts`, the store's
`thread_issues`). A person's message whose `#` chip names an issue links its
Thread as its turn starts and ends (`IssueLinks.requests`; the first message as
where it started, a later one as a mention); an agent's text links nothing, and
an agent links or unlinks with `issue_link` (`git/issue-tools.ts`; it reads
issues with `gh`). An issue row counts its Threads; its preview
(`mako:board-issue`, one conditional GET when opened) shows its description and
lists them; Start a Thread (T) opens a new Thread in the issue's project with
the issue's chip and description in its composer (`startThreadFromIssue`).
Closing marks a Thread Done like a merge does: once every issue linked to it is
closed, once per closing (`done_for`), never by a closing it was started after
(`ThreadStore.issueRead`, `by: "issue"`), until work starts in it again
(`doneEndsAtWork`). The watch reads only issues linked to
a Thread that isn't Done, each a conditional `repos/o/n/issues/N` GET from two
minutes, doubling while it doesn't change to thirty, waiting out a rate limit,
and only while a window watches. `test:issue-links` covers it.

A worktree's row says its pull request and one word for its checks. While a
window watches, the summaries' pass asks once a minute a repository
(`pullsIn`), through the one reader every `gh` read of the host shares
(`GitHubReads`: one at a time, one answer for every checkout of a repository,
a rate limit stopping every call of the pool it spent; see below). What can't have changed at rest isn't asked
again: who a checkout's repository is on GitHub stands half an hour
(`REPOSITORY_FRESH_MS`), the recent list five minutes, a pull request's checks
a minute while one runs and a quarter of an hour once every one ended
(`ENDED_CHECKS_FRESH_MS`), and a push or a write forgets them. A checkout `gh`
refused before asking GitHub (no remote on a GitHub host) is asked again in
ten minutes, and a folder that's gone (a Thread's worktree whose checkout was
deleted) starts no `gh` at all (`GitHubFolderGone`). The host's log says
`github request` for every `gh` it ran for GitHub: on 2026-12-06 the person's
said 14 a minute, of which about 8 were checkouts that were gone, failing in
a millisecond, and under one a minute at rest reached GitHub.
`test-github-idle.ts` holds a minute at rest over such a world.

For a numbered pull request, job or run, `pull_request_status` needs one
repository. If the project folder leaves that choice open, it lists the folder
names before contacting GitHub. A number can accompany either a job or a run.
Supplying both log IDs is refused before a repository is selected. A log that GitHub says is still in progress
returns `state: running`. With a pull request number, its running checks name
the `wait` to use until checks settle. A running check linked to the requested
job or run already answers the question, so Mako skips that log request.
Read the log with the same repository and ID once the job or run finishes.

When GitHub cannot answer, read `reason` and `next` alongside `github` in the
YAML report or error text. The reasons are `setup`, `auth`, `missing-reference`,
`rate-limited` and `unavailable`. A missing reference can also be hidden by
permissions. Check the repository and IDs before trying again. When present,
`retryAt` is the earliest retry time in Unix milliseconds. An individual
failed log can carry these fields while the rest of the report remains usable.
A failed lookup never establishes that a branch has no pull request.

When a base uses GitHub's merge queue, the full pull request query reads the
node ID and head commit alongside the checks. The Git sidebar and
`pull_request_merge` send that same pair to `enqueuePullRequest` even if a
push invalidates the cached answer while they wait. GitHub checks
`expectedHeadOid` against the current head. If either field is missing, Mako
stops before sending the mutation. A queue entry in the reply confirms the
submission. Otherwise a read can confirm it only for the same head. Issue
events lack that head, so only merge waits use them as a fallback. After a
confirmed refusal Mako names the blockers it can read. Check
`pull_request_status` for a change in eligibility or use `wait` for running
checks. A lost reply leaves the outcome uncertain. An open pull request
alone cannot resolve it, and Mako never repeats the write.

Without a merge queue a merge is pinned the same way (`gh pr merge
--match-head-commit`), so a commit pushed after the checks were read, while the
merge waits its turn at the base, is refused and named, never merged unread.

`landPullRequest` lands a pull request by its number for a Thread that said to
([Landing without a turn](access-and-steering.md#landing-without-a-turn)). It
runs in any open checkout of the repository, by the same rules, and refuses a
head other than the one named. The base's lease then asks whether that head,
not the checkout's branch, holds what landed before it. `unqueuePull` leaves a
merge queue, and reads the pull request afterwards to say what came of it.

### Keeping Fins' pull requests current

With several Fins landing in one repository, each land moves the base under the others. Mako takes that up itself
(`PullUpkeep`, `conversations/pull-upkeep.ts`), so no Thread has to tell its Fins to update. Reading 43 such
messages showed what was needed: about a third were real conflicts, a fifth were branches stacked on one that had been
squashed, and hardly any were clean updates. So most of this is about telling the right Fin of a conflict.

**Which pull requests.** The open ones a Fin of this device opened or pushed with `pull_request_open`, and those it
reported or waits on whose branch is the one its checkout has out. A person's own, a fork's, and a closed or merged one
are never kept. A draft is kept but left alone. The set is in the Thread store (`fin_pulls`).

**A base that merges cleanly** is merged in by Mako, as an ordinary merge commit and a plain push, only when the pull
request can't merge without it: GitHub says it's `BEHIND`, which it says only where the repository requires branches to
be up to date, or it's landing. Where nobody asks for that, a moving base costs no commit and no CI run. Before
anyone has said to land it, it must also be green with nothing asked of it, its Fin at rest with nothing left to
push, and the base unmoved for three minutes (15 at most, if it never rests). Further updates in a row are 15 minutes
apart and then twice as far each time, since each is a CI run.

**A conflict** goes to the Fin whose branch it is, once its turn is over: the files, the last six commits or pull
requests that changed them on the base, and what to do. It's said once however often the base moves, until the branch
has merged cleanly again; a later conflict is said at least four hours after the last one unless somebody waits on the
pull request. The Thread that started the Fin isn't woken, not even by its own `wait` on that pull request, which goes
on. It hears instead, once, when the Fin was stopped, closed or archived, may not push, or has no room on its harness.
Mako never settles a conflict and never rebases. A stacked branch whose base was squashed shows up as a conflict, with
the squash named.

**Git does it on commits** (`PullBases`, `git/pull-base.ts`): `merge-tree` says whether the base merges and what
conflicts, `commit-tree` makes the merge. No checkout is read or written, so uncommitted work, a Fin mid-turn and a
deleted worktree make no difference. A repository's merge drivers run as they do in a checkout. The Fin's checkout is
then moved on by a fast-forward while the Fin rests; Git refuses one that would touch an uncommitted change, and the
Fin's next turn says to pull before it pushes. Both branches are fetched before every push, so a host that takes over
from one that stopped as it pushed finds the merge on GitHub and pushes nothing.

**GitHub is read no more often.** A watched pull request's reading carries whether it conflicts or is behind in the
same request, and that doesn't make it be read sooner. The rest goes by the refs that other work fetches, read from
Git's files each minute. GitHub is read once more, and the two branches fetched, only right before something is pushed
or said. In two hours with the base moving six times, a Fin's watched pull request is read 17 times, as one Mako
doesn't keep.

**Where it works.** The device a Fin runs on keeps that Fin's pull requests, whichever device started it: this
computer, the person's other device, or a cloud machine while it's awake (a sleeping one takes up what moved when it
next wakes). When a Fin that can't take a conflict was started from another device, nobody there is told, and the log
says so; that Thread still sees the conflict in `pull_request_status` and its waits. A Git too old for `merge-tree
--write-tree` (before 2.38) keeps nothing current. `npm run test:pull-landings` runs all of it on real repositories.

### Rate limits

GitHub keeps a login's budget in separate pools, named in each answer's
`x-ratelimit-resource`: REST spends `core` (searches `search` and
`code_search`), and every `gh pr`, `gh issue` and `gh repo` command spends
`graphql`. `GitHubReads` holds a block per login and pool (`githubResource`
says which pool a call spends), so a spent GraphQL budget stops GraphQL calls
and nothing else. The deadline is the one GitHub gave: `Retry-After` when it
sends one, otherwise the spent pool's `x-ratelimit-reset`, and only when it
says neither a minute, doubling (to sixteen) while a secondary limit keeps
refusing, as GitHub's documentation asks. Nothing extends it.

While a primary limit holds, a call of its pool checks `GET /rate_limit`,
which costs nothing, at most once a minute (`LIMIT_CHECK_EVERY_MS`): when the
pool has budget again the block lifts and the call goes out, and when it's
still spent the block follows GitHub's reset, never later than it was. A
secondary limit, and any answer with `Retry-After`, isn't checked:
`/rate_limit` can't see one. Nobody asking means nothing is checked. Pull
request waits ask again each minute rather than sleeping to the deadline, and
the desk asks the host's status each minute; both are answered from the block
without reaching GitHub between checks. The Git panel doesn't ask for its pull
request while the status says limited: a refusal it hadn't heard of yet reads
the status again (`githubStatus` says a block on `core` or `graphql` even
when its readings are kept), and ref events wait.

A request that reached GitHub with no token isn't this login's limit. `gh`
sends one when it can't read its token (its token is in the login Keychain,
and a locked Keychain gives it none); GitHub answers GraphQL with 403,
`x-ratelimit-limit: 0` and a reset an hour out, and REST with the address's
limit ("API rate limit exceeded for 192.0.2.7 … Authenticated requests get a
higher rate limit"). `githubAnonymous` reads both as the failure they are, and
the log says `github anonymous`.

Ordinary local GitHub operations go through `gh` and its one sign-in:
the desk, the pull request tools, pull waits, the board and landing. Mako
keeps no GitHub token of its own there (a cloud machine uses Mako's GitHub
App or the person's token for cloud pull requests instead). So a locked
Keychain also reaches the sign-in check: `gh api user` comes back 401
"Requires authentication", where a token GitHub refused says "Bad
credentials". `githubStatus` reads the first as `locked`
(`GitHubSignInLocked`, `GITHUB_SIGN_IN_LOCKED`). The words say to unlock the
Mac. The Changes card, the identity badge and the Accounts tile offer no
sign-in, and the desk asks again each minute. Only a refused token, or `gh`
with no sign-in at all (exit 4), asks for `gh auth login`. On 2026-12-11 at 08:05:57 one such answer,
read as the login's limit, held every pull request until 09:05:57 while
GitHub said the login had 4,998 of 5,000 REST and 4,935 of 5,000 GraphQL
left, and the desk asked for the refused pull request about 100 times a
minute. `github limited` and `github lifted` carry the pool, why, and how
long, never a request's arguments. `test-github-reads.ts` replays that
answer, a per-pool limit, a secondary limit with and without `Retry-After`,
and an early lift; `test-identity-ui.tsx` and `test-pull-wait-delays.ts` hold
the desk and the waits to them.

## One GitHub read for a desktop checkout

Signing in to Mako identifies the account. GitHub sign-in can supply a verified
GitHub identity directly. A linked GitHub identity also works. Neither an email
address nor a remote URL authorizes a clone.

For a verified project sync, explicit start or move, the destination can use
`CloudAccount.desktopGitRead` after its own Git cannot clone a selected repository.
The desktop signs a single request for that repository. This works on Free.
Listing and opening Threads and placing agents grant no such permission.

A listed signing key uses `/github-access/desktop-read`. A fresh synced project on a
computer without a listed key can use `/github-access/project-read` when the account
confirms GitHub approval on this exact desktop enrollment. Each request includes a
single signed grant and the public key that proves possession. The service must
independently check the enrollment, current numeric GitHub identity and read access
to that repository. The key never joins the trusted list. Moves, control and
permission management keep their existing trust requirements.

The desktop chooses one route before dispatch. An older service that omits
`projectRead` cannot enable the new route. A denial, malformed reply or lost
response ends the attempt. No other route gets the request.

For recent paired projects, `prepareSyncedProject` uses the same source preview and destination
checks as **Open here**. An existing exact project can be reused as it stands. A background clone
requires a current owner reply for the published Session, its exact project and all repository
slots, with project sync enabled on both desktops. The scheduled first checkout needs no previous
manual opening. It tries public GitHub reads without desktop credentials. For private repositories
the linked account must already have access and each read still needs a fresh repository grant.
The host checks the selection again between repositories and before publishing. The automatic
mapping cannot stand in for a manual approval. A changed repository list or identity cannot
reuse an earlier approval. A preview alone never authorizes a first clone.

Background lookup checks up to 1,024 candidates in order. It defers a longer search to the person.
Only a matching main checkout can supply a slot. A linked source project uses its verified common
repository. A new multi-repository folder can use Git objects from matching slots of one incomplete
project. It never fills a gap inside an existing folder. Local edits stay in their original checkout.

Clones run serially in a private folder without inherited Git settings or interactive credentials.
The remote cannot quote its pack size. The host checks for 1 GiB of headroom before cloning, then
weighs the files in HEAD before writing them. It discards its staging directory on failure or
cancellation. Reopening a complete project checks local origins and commits without fetching.
Work in progress and branch changes travel separately through Move.

The host runs the clone in a new private folder through a dedicated `@mako/git`
runner so neither the Git helper nor its trace receives the temporary read
credential. It asks GitHub to revoke it when Git exits. Losing the connection
can leave that credential valid until expiry. The clone keeps an ordinary HTTPS
origin. Git identity, credential helpers and `gh` sign-in stay as they were.
Publishing and choosing who authors a commit are separate decisions.

On a paired desktop without a cloud plan, open **Settings → Git →
GitHub for project sync** to connect GitHub. Enter the code on GitHub’s own
approval page. Mako keeps the verified identity on your account for your
trusted desktops. Connecting leaves the GitHub CLI, commit author and push
permissions alone. A GitHub sign-in already identifying you needs no second
connection. Cancel stops the pending link. An older service or a desktop
without a live pairing cannot start this flow.

To switch a linked GitHub identity, choose **Disconnect** and confirm
**Disconnect everywhere**. This removes the link for all devices on the
Mako account. It leaves local copies, the GitHub CLI and Mako sign-in alone.
Choose **Connect GitHub** again and approve the intended account on GitHub.
A GitHub identity used to sign in to Mako has no disconnect action here.
The service checks the link again at removal. Older services cannot remove
it this way, so the desktop never sends an unconditional deletion.
