# Files and file watching

This page holds the Files view, its index, and watching. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## File watching

Everything the host watches goes through one watcher child
(`workspaces/watch-backend.ts`): one FSEvents stream per distinct folder and
ignore list, plus the child's canary. So a person with
300 worktrees has one child, not 300. On a Mac the child hears its folders
through a helper of its own, `mako-file-events`
(`native/file-events-macos/main.c`, `workspaces/mac-file-events.ts`): the
system hands a process its events in a buffer and drops them ("client") when
the process empties it too slowly, and @parcel/watcher did its work on the
thread that empties it, two regular expressions a path, a look at the disk, and
for a deleted folder a walk of everything heard. The helper's reader only
notes each path once; another queue looks at the disk and sends. Six worktrees
checking out 8,000 files twice at once dropped events 185 times and left all six
to rescan before it; after, none, with four times the paths heard for a third of
the CPU (`scripts/bench-watch-drops.ts`). A dependency or build folder is left
out by the system itself where one of its eight places is free, before it
exists too, so a new worktree's first install is never delivered. Parcel still
watches everywhere else, and in a checkout whose helper isn't built (`npm run
build:electron` builds it). The host's probes (`ps`, `lsof`, the
process table: `childProcessReader`) run in the same child
(`SharedWatcherChild`), which runs while either holds it: they had a child of
their own, 30 to 60 MB on a Mac. A probe that runs out of time fails alone
and leaves the child to the watches, whose canary restarts one that's stuck.
On a Mac the child also answers the attribution writer itself
(`workspaces/writer-port-server.ts`, `attribution/watcher-port.ts`). The
writer runs off the host's thread, but its watches were relayed over it, and a
busy host held them back. The writer now listens on a socket in a private temporary folder; the
host passes the child its address and a token (`ChildWatchBackend.serve`) while
the writer has a watch there, and the child connects. With none, the writer lets
the child go, so an idle host keeps no watcher child for it. The host is told only which trees are watched there
(`WatchedTrees` still covers them) and never hears their events. A child that
ends is started again by the host, connects again, and the writer looks at
its checkouts for what it missed. If none connects in 30 s, the watches go through
the host as before. With the host's thread held 2 s at a time, an edit is
heard in 14 ms (`scripts/bench-writer-port.ts`). Elsewhere checkpoints follow
what the host's own watches heard (`LiveHistory`), so everything stays with the
host.
Every watcher child starts with a 2 MB young generation
(`HELPER_YOUNG_GENERATION`): a probe's output is a third of a megabyte of
garbage, and at V8's own sizes the child kept 160 MB of it.
The canary calls
delivery silent only after 30 s with nothing heard, and reports how late beats
arrive otherwise: a degraded fseventsd delivers in batches, seconds apart,
with nothing lost. That is a fault, not a busy Mac. One a month up held 24 GB
(10.5 GB resident) and delivered every app's events 2.6 s late at the median;
`sudo killall fseventsd` brought it back to 11.5 ms and a few megabytes, and
it stayed there through three times the traffic. A silence makes every watch poll
(`pollTree`) and restarts the child, at most once every 10 minutes. The
tracker catches a root up on lost events at once after a quiet while, then 2 s
after the last, doubling to 10 minutes while losses keep coming; roots take
turns, and each next rescan rests 19 times as long as the last ran. Catching up
is a look at every file's stat, which reads only the changed ones: 386 ms at the
median over three days of one person's checkouts. A watch
polling because delivery went silent is caught up once, when it listens
again. A canary later than 5 s tells every watch it's `late`, and each also
polls every 15 s (`CALM_POLL_MS`): an fseventsd that far behind was seen
holding one stream's events back for minutes. A change heard as late as the
canary measures is still dated by its
modification time, and calls are kept that much longer for it to reach
(`TrackerOptions.deliveryLagMs`).

Mako never asks macOS what changed in the past. FSEvents can replay a folder's history since a position, but its price
has nothing to do with what is asked for: it keeps the whole disk's changes in compressed logs, and fseventsd unpacks
every one since the position for each folder asked about, a core for 3 s per 20 million events, which a Mac at work makes
in half an hour to two hours. Mako did that until 2026-12-21, for the journal, turns' checkpoints, moves, and every two
minutes about ten folders for each running app. That was 58 to 78 reads in 15 minutes on one person's Mac, 80% of which
found nothing, and on the day it was removed they had taken 81 minutes. Other agent apps and editors only listen for
live changes, and nothing here needed more:

- the journal looks at a checkout's files when its watch lost events or its root wakes;
- a checkpoint on a Mac reads the working tree with Git each time. In 16 turns in a clone of this repository, following
  the history saved 90 ms at a turn's start and cost 170 ms at its end, and a history that didn't answer in half a second
  had been waited for by one checkpoint in six;
- `app_status` with `probe` compares modification times and adds what the app holds open. Nothing looks at an app's folders unless it's
  asked (`TraceRefresh`);
- what an app writes through a worktree's links is heard by a live watch of each linked folder while it runs
  (`workspaces/link-writes.ts`);
- a move captures the checkout again at its hand-over, which reads the index and the files' stat when nothing changed.

A cost like this doesn't show in Mako's own processes: it's fseventsd's CPU, and every program's file events wait behind it.
`LiveHistory`, on Linux and Windows, isn't this: it's a list of what live watches heard, and reading it costs nothing.

`WatchReadings` counts all of it and logs each change of
state under `watch`; Settings › Maintenance shows it as Mako's footprint
(`mako:mako-footprint`, `FootprintReadout`), with Mako's own processes apart
from the agents it started. Once a 5 s canary deadline on such a Mac muted
every watch, restarted the child and rescanned every root about once a
minute, all day: 45 million files stat-ed in two days. `npm run
bench:mako-footprint` runs a scripted stretch of work against budgets
(`--drops <s>`, `--slow-delivery`).

The daemon's own health is read apart from any watch
(`workspaces/file-events-service.ts`, `contracts/file-events-service.ts`),
without root: every canary beat goes to the host (`beat`), and fseventsd is
degraded when two readings a minute apart of its resident memory (`ps -o
rss=`) are past 1 GB, or when the median beat of the last five minutes (three
at least) is past 1 s, or the canary is unheard for three. Lag counts only on
a Mac not busy with other work (`busySinceLastAsk`: half the cores, or heat)
and not in the ten minutes after fseventsd starts over, when only memory is
judged. Healthy, a beat takes 13 to 60 ms on a quiet Mac and a few hundred on
a busy one: a first cut at 250 ms told a person with a healthy 11 MB daemon
it was degraded at 257 ms, two seconds after they had restarted it. The
degraded daemon this is for was 2.6 s late for days at 10.5 GB. The 5 s
`SLOW_DELIVERY_MS` is only when watches start polling around it. The host
decides whether the desk says it (`notice`): once an episode, which only half
an hour healthy ends; "Not now" (`mako:file-events-dismiss`) holds until
midnight, kept in `<data root>/file-events/notice.json` for every window and
the next host, and only a reading twice as bad, or degraded for a new reason,
says it again. A restart answers its episode the same way. A sample every 15 minutes, and at each change of
state or daemon, keeps memory, lag and what Mako did since (watches and
streams, watcher starts, turns running, wakes) in
`<data root>/file-events/fseventsd.jsonl` for a week. Degraded, the desk says
so in a card floating under the title bar (`FileEventsNotice`, with the host's
link and update notices in `app-shell.tsx`'s `data-window-notices`: in the
column, arriving after the first paint, it pushed the whole desk down) with the
numbers, and Settings ›
Diagnostics shows the readings and the day's samples (`FileEventsReadout`).
"Restart it" (`mako:file-events-restart`) runs one privileged step through
macOS's administrator password dialog (`osascript … with administrator
privileges`): into a folder root makes itself, a 5 s `sample`, `vmmap
--summary`, `footprint` and two hours of fseventsd's `log show`, then `killall
fseventsd`, which launchd answers by starting it again, then the folder handed
to the person. Mako copies it into its crash-report folder as
`fseventsd-<time>/` with `clients.txt` (the sample's
`com.apple.fseventsd.client.<pid>` threads: who subscribed, gone or not) and
`summary.json` (the zones' allocation counts, before and after, the day's
samples). Both name the client fseventsd was stuck on (`stuckClients`: its
thread sat sending for nine tenths of the sample, where an idle one waits on
a condition), and the summary and the host log's `fseventsd restarted` line
also name the five clients its log says it dropped events for most often
(`droppedClients`). A process that stops reading its stream makes fseventsd hold
everything that stream would have delivered: in one person's 2.1 GB
capture, 11 million allocations, every client thread was idle but the one
sending to an old sync daemon. Mako then starts the watcher child over (`recover`: every watch hears
`dropped` and rescans), and measures
delivery again with a probe (`probeDelivery`, five beats in a child of its
own). A new fseventsd pid, from Mako's restart or anyone's, is a restart: every
watch starts over, and an app proof under way says links weren't checked rather
than passing.
`scripts/test-file-events-service.ts` covers it against fakes, and
`test-watch-backend.ts` through a real child whose canary is held 400 ms
late. Tests that start apps reap them in `finally` and on a signal
(`scripts/lib/reap-apps.ts`): they're detached, so they outlived failed runs.

## Files

The Files view (the right sidebar's Files, the web app's Files over a Thread or beside its transcript, and the
composer's `@` list and the palette's Open file) reads one index per folder on the host that has the folder
(`workspaces/file-index.ts`, its pure core `contracts/file-index.ts`). It's built once: what Git tracks from its
index alone, so a 100,000-file repository is browsable in milliseconds, then the untracked files, which take a walk
of every folder, join it. A folder that isn't a repository is a bounded walk that asks each repository inside it for
its own files. After that every path the tab's watcher hears is asked of Git again at that path (`listFileStates`,
`ls-files -t` with the path as a literal pathspec), so ignore rules and new folders come out as Git says and the
index adds or removes what differs; only a lost event, a burst of more than 500 paths or an index nobody watches and
nobody read for five seconds reads the folder again. A conversation's folder browsed from another device has an index
of its own with a watch of its own, dropped three minutes after the last look (`ConversationFiles.index`). A file a
reply card names is read through a short-lived reader of its folder, let go by a timer five seconds after its last
read finishes (`ConversationFiles.read`): a name found by its suffix lists the folder, and readers dropped only by a
later read kept that listing for good. Its
repositories are kept watched for as long (`ConversationFiles.keepGit`, `workspaces/kept-git.ts`): every peer read
builds a new `WorkspaceGit`, and the `Repository` it opens is shared, so a watched one answers a Changes refresh, a
diff or the index's changed marks from its kept status and rereads only the paths the watch reported. Unkept, each
read ran a full `git status` and counted every changed file's lines in every repository of the folder: 280 to 390 ms
a call on a two-repository project, 12 ms kept. A repository is marked watched only once the folder's watch and its
outside Git folder's are listening, a lost watch forgets the folder, and a read keeps it only after its access check.
The index and the kept Git share one tree watch per folder (`sharedWatches`): two recursive watches of one folder
cost two directory handles and buffers on a Windows owner, and two polls wherever events go quiet.
`scripts/test-kept-git.ts` and `scripts/test-peer-workspace.ts` count the Git processes a repeated read runs.

On a personal computer, signing in lets another device read the shared transcript, including
its retained prompt attachments, gallery copies and verified outputs. A file name in the
transcript grants no access to the current file. The owner answers `mako:read-live-file`
without searching the checkout, Git root or Thread data folder. A remote attachment preview
covers only that file. A saved gallery page can also load the assets kept in its own folder.

On a phone, a standalone HTML link in an answer waits for Preview before it reads or runs.
Hide closes that document. A collection already waits for a tap on its file. Page controls sit
outside the content so they leave its own buttons usable. Portrait previews take at most 40%
of the small viewport height. Inline videos wait for play before requesting metadata and
video tiles without a poster show a play control instead of decoding a frame. Small sets of
captioned photos pair thumbnails with their own captions. Pictures stay on their side of an
intervening document, and a group heading stays with the group. When a phone browser lacks
`moveBefore`, a standalone page goes full screen in a native dialog around the same sandboxed
frame. Closing the dialog returns to the running page.

A page in an answer keeps its running document when opened full screen or in a tab in the same pane
on browsers with `moveBefore`. Its inline box holds the reading position. The tab still asks the owner
for the file and only reuses the frame when both the complete page and its grant match. A fresh grant
can serve different assets even when the HTML is identical, so it reloads the page. A truncated
read, a retired inline frame, another pane or a browser without that operation uses the tab's own
preview. Re-read from disk reloads the page even when only an asset beside it changed. Returning the
frame leaves its sandbox and original grant intact. No page state is copied between devices.

Opening a picture or video in a tab dismisses its full-screen preview. Withdrawing the
selected item also dismisses the preview even when the answer has other pictures.

A visible answer waits for its owner's media check before asking for the linked image. An
answer without a completion time cannot grant its copy yet. Its check stays pending until
the answer lands. If a preview misses, the window drops the result and asks again when
the owner comes back or the conversation finishes a newer revision. A retry checks the
answer again. A missed image in an open tab can recover by preview under the same published
placement. Only an explicit open or retry of the tab can ask for workspace access.

A window shares four slots across peer previews, media checks and link checks. A queued file
read with no remaining readers skips the host. Readers of the same revision share one read,
including retries. The window charges inline image URLs against the same four million
characters as text. A retained PNG, JPEG, GIF or WebP from a show above 256 KiB goes by the
existing signed single-file URL after verification. Its bytes move only on demand, outside
the reading database. This uses the existing preview, pending and withheld replies and adds
no fields to the wire.

The reading host passes an answer on only while the reading it was asked for still holds: a refusal,
a withdrawal or another owner retires it. A batch or a relist of the same reading doesn't, so a
picture read while a watcher catches up after its link came back still loads
(`DesktopPeerReading.beginOutput`). While the account's list is read again after it missed an update,
a read of another device's conversation, a file or a page of history, waits for that list read and
is judged by what it left: refused as changed if the Session is gone, refused saying so if the list
couldn't be read again. It waits for one read of the list, the first begun since the link last came
back: a link that keeps dropping begins another each time, and a read doesn't join those. When the
last read of the list ended with the repair still incomplete and none is under way (the repair
stalled: the account's devices couldn't be read, say), a read begins one, since nothing else would
read the list again until the account or the network changes. A page
read from this computer's copy of an owner that's off is judged the same way, after the copy is read
as well as before, so a relist of the same Session or a repair begun meanwhile doesn't refuse it.
A read refused because the list couldn't be read again fixes itself: the host remembers the
conversation, and once a read of the list completes it names it to its windows with the owners that
came back (`live-listed` with `ownerBack`), once, and forgets it. An owner whose link comes back
while the list is still being read is named then too, not before: its windows' reads would only be
refused again. What another account or device was refused is never named: the first list read for
this one forgets it. The window asks again what it was refused that way (`UNREPAIRED_READ`), including
a picture or file the transcript shows, the rest of a long tool output and a turn it let go
of (`whenReadAgain`), the prompt index once it holds the view again (the same naming reads that view
again), and an earlier page asked for as the reader reached the top (`readAgain`), with the reader
still where they were. Until then each says the computer is catching up and that it loads once it
has (`CATCHING_UP`), with nothing to press and no sign that it broke, rather than the host's words,
which ask the person to open it again; a view of the conversation refused meanwhile raises no notice,
since the same naming reads it again. Once the host says the repair stalled (`live-repair`), each
says instead that the computer couldn't catch up with the account (`CATCH_UP_STALLED`) and offers to
try again: the view in the pane, a picture, page or file and the rest of a long output, and a turn
it let go of offers to load again. Trying again reads again, which reads the list again; once that
completes the repair, the naming asks again for everything else that waited, and a read of the list
the account or network begins clears the stall the same way. A host this window reaches again, which may be a new one that
never refused it, or an account change, which the host forgets refusals at, counts as that naming for
every conversation, so nothing waits on a naming that won't come. A read that
joins one already in flight is asked again past the naming that read began before
(`readBeganAt`), not the one it joined after: the refusal it shares came after it. A refusal that
arrives after the window was told is asked again all the same. A view's read sent while the window
waits for its naming (Try again) is the one that naming asks for, as the host answers it once repaired,
so the naming leaves it be and the view is read once; a later naming while it's out (an owner back
again) reads it again, and so does a refusal of it heard after the naming. Nothing asks on a timer, and a link
that keeps dropping refuses again until a read of the list completes, then asks once more. The
host logs that a read waits on the list once for each read of the list it waits on, and that the
repair stalled once for each time it does. A conversation closed while it waits stops waiting: the
host forgets a closed reader's refusal and never names it. An owner's refusal answered while the list
is read again is kept all the same, for the reading this desktop holds (`refusable`): it only hides what
it names, and dropped, the copy would be served once the owner is off. Turns refused together are logged once for
each naming of their conversation (`firstRefusalSince`). An earlier page waits for a read of the conversation already in flight (the one an owner
coming back starts), which draws over the window it began with and would take a page put before it
meanwhile away.

The URLs the owner signs for such a read are signed again by the reading host for that owner
(`ownerFileRead`, `ownedFilePreviewUrl`), and its windows load them from it (`OwnedFiles`). Nothing
moves until a window loads one, and then only what it reads. A file of one block (1 MiB) or less,
or one the owner answers whole (a page it fitted to its frame), is fetched and kept whole. A larger
one is fetched a block at a time as it's read, streamed on as each arrives, and kept as those
blocks, each fetched once however many windows read it: a video's poster frame needs its first
block or two, not the whole recording, and a seek fetches the blocks it lands on. A reader that
keeps reading is asked ahead of, twice as far each block, up to eight. A fetch cut off loses only
its unfinished block, and blocks kept before a restart are read from disk. Once every block is
there, a file up to 128 MiB is put together whole. A content-addressed copy (`<sha256>.<ext>`)
is kept by its digest and checked against it once whole; bytes that don't match are dropped. The
copies stay within 512 MiB, the least recently loaded going first, never one being read.
`scripts/test-owned-files.ts` counts what moves.

The receiving host resolves links before checking workspace roots. It excludes the home
folder and its ancestors, filesystem roots, Windows drive roots and network share roots.
An ordinary project folder below one of these roots can still be shared.

Opening a link first asks for the exact bytes the Thread shared. A retained attachment,
a gallery copy, a complete recorded write or a verified report can answer without a
workspace grant. A Fin report needs the original digest, the exact file under that Fin’s
data folder, its current place in the parent and both shared journals.

When the person opens a file with no saved copy, the desktop requests a signed
`mako:peer-workspace` read for that Thread. An absolute path in the listed checkout names
one file there, even when another folder has a file of the same name. So does a file in
the data or scratch folder of the Thread, or of a Fin it started at any depth, that the
Thread's records name anywhere: a link, prose, a Fin's brief, a call's input or output.
That is the Thread's own work, so it opens without a report. The owner checks the folder,
each Fin's place on its parent's roster and both shared journals, and that the records name
the file, again under the signed request. A path written with `/` on Windows names the same
file. It rejects directory links, file links, hidden or sensitive paths and changed
descriptors. A document opens up to 256 KiB. A picture, PDF or recording past that goes by
a single-file URL of its own, fetched as it's read (`OwnedFiles`), never one that grants its
neighbours. These live bytes stay out of the offline transcript cache. The shared app data
folder is not an evidence root, and a file anywhere else outside the checkout still needs a
show, a whole write or a Fin's report of its bytes.

Inline loads, tab refreshes and link detection never ask for a desktop file grant.
The viewer distinguishes a missing file, an unsupported path, a copy that was never
saved and an offline owner. Only a refusal from the file access check calls for Settings.
An older owner can return the same Settings sentence on a successful transcript miss,
so the reader treats that reply as a miss. The owner and reader use the existing file
arguments and withheld replies. No link version change is needed.

Folder listings, name searches and text searches use the same
[verified desktop access](device-network.md). A desktop refuses direct gateway requests
for the live index or journal file references before routing them. A cloud machine still
answers these requests for its own workspace.

A window asks for folders a few at a time (`mako:files-folders`, `mako:live-files-folders` for a conversation's),
each listed folders first and to 2,000 entries, a chain of lone folders folded into one row, and says which version
it holds, so a refresh with nothing changed is one small answer; Git's changed marks follow a step behind and never
hold a listing up. A name is found at every keystroke (`mako:files-find`): a character mask rules most paths out, a
query that only grew searches only the last one's matches, a match in the file name outweighs one across folders,
and letters strewn far from the best are dropped. Text inside files (`mako:files-grep`) waits for a pause, runs
`git grep` over what each repository tracks without `--untracked` (which walks every folder before its first match:
5.4 s against 76 ms on 100,000 files), reads the untracked files the index already knows itself, and stops at its
limit; a newer search in the same folder stops the last. A host older than these calls is answered in the window by
the same core over `listFiles`. Highlighting runs in Pierre's worker pool (`lib/highlight-pool.tsx`; its workers end 30 s after the last view
lets go, `lib/idle-pool.ts`, which `scripts/test-idle-pool.ts` holds to that) with one theme, `lib/syntax-theme.ts`, onto the `--syntax-*` tokens; each file wears its kind's mark (`lib/file-kinds.ts`,
`components/ui/file-icon.tsx`), drawn in one stroke on one grid and told apart by shape, never hue.
`scripts/test-file-index.ts` holds it to that, and `scripts/bench-file-search.ts` (CI's `file-search`) times it against
the old way in turns in the same run on this checkout and 100,000 generated files. `node scripts/files-ui.mjs` serves the real
panel and viewer over a folder's index, and `scripts/files-ui-shots.mjs` draws them, `--phone` as the web app does.

A cloud Thread's folder is its machine's, and the desk acts on it there (`workspaces/elsewhere.ts`): its files, Git
and pull requests go to its machine through the conversation's route (`ELSEWHERE_CALLS`), its Pull requests tab's
board when it asks of that folder alone (a machine with no GitHub access for its repository says so,
`GitHubStatus.cloud`, and the pull request surface offers Give access and Use your GitHub sign-in, never `gh auth
login`), and a pull request opened from that board when the board named its
repository (`ElsewhereBoards`). A commit message is drafted by this Mac's model, since machines hold none of the
person's model connections: the machine reads the changes' evidence (`mako:git-draft-evidence`) and keeps the written
draft (`mako:git-draft-keep`) only if nothing moved meanwhile, so its Commit commits exactly what the message says
(`GitDrafting.commitMessageFrom`; `readCommitEvidence` and `writeCommitMessage` in `@mako/git`, `draftCommit` made of
both). Open in editor and Reveal in Finder open this Mac's copy of a Thread moved from here (its followed worktree)
and say so; with none they offer Bring back to edit. `scripts/test-commit-draft-elsewhere.ts` runs a draft, and
`scripts/test-cloud-desk-ui.mjs` (`?mock&app=cloud-thread`) the desk.

## Desktop composer references

Opening `@` reads up to 36 root entries and reserves up to three of the nine context rows for them. Typing a path asks the Files index for up to 36 hits.
The desk includes their parent folders and ranks the shortlist alongside other context.
A matching folder comes before its descendants on a tie. Changing the query, workspace or
owner retires the previous request. Reopening the menu makes a fresh request even after failure.
Older local hosts use the Files view's compatibility index. Peer reads never fall back to listing the workspace.

Choose **Add to message → Mention a model or harness** on desktop, or **@** on web.
Type `@model:` to browse both, `@harness:` for harnesses alone, or `@` and two characters
of a name, ID or alias for up to eight suggestions. Harness names are references even
when the harness is offline. Model suggestions use ready catalogs already known here,
so a web Thread can list fewer models than a new Thread on the same device.

The chip names the harness and, for a model, its display name. Copying, saving and
sending keep the exact text, such as `harness:example` or `model:example/family%2Fsmall`.
Each ID is encoded separately. Unknown references and code stay literal. Use the
responder picker to change who replies. Mentioning leaves the recipient, runner,
account and access alone. Desktop **Send to** rows require a click or arrow selection
before confirmation.
