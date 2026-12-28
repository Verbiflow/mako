# Detached daemons and profile hosts

This page holds the sync daemon and per-profile hosts. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Detached daemons and profile hosts

The session sync daemon (`@mako/sessions` `daemon-main.ts`, one per user,
optionally a LaunchAgent) outlives the host on purpose. It sets a process title
(`mako-syncd`) and an installer's running-process check excludes it by that
title; the title is trusted only to exclude, never to detect, so nothing that
renames itself can evade the executable-name check. The LaunchAgent carries the
build that spawned it (`MAKO_DAEMON_VERSION`, from `buildTag()` in
`build-identity.ts`, which includes the packaged build ID because every local
build reports the same version). A host from another build retires the daemon
on first contact and respawns it from its own executable, so an update never
keeps serving from the bundle it replaced. The daemon is asked to `retire`, then
sent SIGTERM if it stays (`retireForeignDaemon`); `scripts/test-daemon-vintage.ts`
starts a daemon of another protocol, one that leaves and one that doesn't, and
shows this build's daemon then takes the links the other refused.

The desktop host schedules cleanup because it knows which Threads have active
work or open Fins. The sync reader does the record checks, account transfers and
cleanup. A login reader alone cannot authorize a new retirement while the host
is closed. Two reader builds can have separate sockets for the same record
store. A nonblocking kernel lock in that store lets only one cleanup run at a
time. Foreground reads can continue. No database transaction spans a network
request. Automatic verification yields between requests for restores, recent
uploads, decoding, high machine load and memory pressure. A provider that has
already begun the local change finishes its recovery bookkeeping.

The host starts its session reader while it loads the saved account and opens
conversation journals. When it starts a shared on-demand reader, the rail can
show recent native rows from that reader’s existing cache while it connects.
The cache belongs to the same reader build, runtime and store roots. The preview
does not place new Sessions or supply rows for execution or sync. The reader’s
saved list replaces it, and only discovery marks the catalog ready.
The shared reader's 500 ms probe covers connecting and the first ping.
After that, link updates and sync status use the same three-second deadline
as the login reader. A delayed answer never triggers a replay by the client.

A detached sync reader can answer before discovery finishes. If discovery
fails, the reader retires every connection, including clients that never
requested a list. Closing just the listener let the failed reader keep
answering pings and block its replacement. A login reader still exits
cleanly so launchd won't keep starting it. An on-demand reader reports
failure so its launcher can stop waiting. Neither reader starts its own
replacement.

On macOS and Linux, Node removes the Unix socket when the listener closes.
The next claim holder clears a stale socket left by a crash before binding.
On Windows, a private pipe that finishes proving itself after the client's
deadline is closed immediately, so it cannot keep an idle reader alive.
After a socket or worker port closes, new requests fail immediately just
like pending ones. The client never resends them. These are local lifecycle
changes and the daemon's request and response frames are unchanged.

Mako once had a terminal dock, run by a per-profile terminal
daemon (`mako-terminal-daemon`) that outlived the host. It was removed: it was
little used, and every update ended its shells. A host from now on removes the
daemon's state folder (`<data root>/terminal`) when it starts; a daemon an
earlier build left running watches that folder and ends itself, and its
shells, once it's gone. The installer still excludes `mako-terminal-daemon`, so
an update from a build that had one never waits on it.

A request the sync daemon can't read is never dropped: it's logged
(`mako-syncd: refused a request it couldn't read`) and answered with an error
its sender shows at once, not at its 3 s timeout. Both say which check failed
(`refusedRequest`): an op this build doesn't know comes from another build; a
known op names the field, such as `link.authorization: Too big`, never its
value. Refusals used to put every failure down to another build, and on
2026-12-07 a host and its daemon of one build looked mismatched for over a day while
the cause was the cloud's ML-DSA-65 connection tokens (about 4.7 KB) outgrowing
an installed build's 4 KB link limit. `daemonIsForeign` keeps
builds apart, but the wire still reads an earlier build's sync words: the
sync window was 30 days before it was 7 (`SYNC_WINDOW_MS`), so a scope naming
a `month` tier reads as `week`, and the status carries an empty `month` for a
host that requires one (`syncStatusOnWire`). The daemon answers requests on
the thread that writes reading copies, reads exports and captures records, so
none of those may hold it for long: a copy is written 64 entries at a time as
the bytes its view keeps (`SessionView.json`), never parsed and drawn again,
and an export reads its batch in one query (`RecordStore.exportFor`). Before,
a 146 MB copy held the thread 1.1 to 1.5 s (5 to 7 s on a loaded Mac) and a
batch of a 342,965-row Cursor chat 1.4 s, and between them they timed out the
host's 3 s status request 31 times in a day and a half. A copy waits for its
turn by the work it costs (`MS_PER_MIB`, 100 ms a MiB: 15 s for 146 MB), and a
Session changed before its turn goes when the turn comes, not at the next look.

For busy Sessions, the first refresh after creating a copy has a different
cost from creating it. Building the view and capturing every chunk can take
tens of seconds. Charging that time again at a twentieth of a core delayed
the first new lines by minutes. For this one refresh, the scheduler caps
the wait per busy Session at 100 ms per MiB with a one-second minimum,
then multiplies by the number of busy Sessions. A cheaper measured cost
still wins, subject to the normal size and one-second floors.

After that, busy refreshes target a twentieth of a core between them
(`COPIES_SHARE`). Each waits its last refresh's CPU time multiplied by
the number of busy Sessions and divided by that share. The daemon counts
both user and system CPU across the process, including worker threads
and any concurrent work. Time spent waiting for disk or a turn to run
doesn't use that budget. The size floor charges the bytes the busy writer actually read on the last refresh. A restart retains
the header time and size on disk. The next successful refresh supplies
a new measurement.

A Fin's transcript is one long turn, and a view's decode
started again only where a turn began, so each copy cost the whole decode, about
4.6 ms a MiB. Paced by size alone each Session at work took a twentieth of a core:
ten Fins at work on 20 MiB transcripts held the daemon at 33 to 46% of a core,
reading 7 to 11 MB/s (`npm run bench:syncd-steady -- --busy-mib 20 --account`);
sharing the budget, 13% and 0.5 MB/s. A harness's decoder now also marks where a
decode can start again inside a turn (`SessionProvider.readFrom`): Claude Code's,
Codex's and Grok's where a reply opens once every call before it has settled, a
Cursor child's plain transcript at any line. A Grok turn's points stop at its
first plan, since every later plan rewrites that one where it stands. Devin.app's journal still starts
again only at a prompt (its turns are assembled whole before they reach the sink),
and stores kept in databases (Cursor's, OpenCode's, Devin's) are read whole. So a
copy's view is brought up to date from the lines since the last copy: on a 20 MiB Claude Code
Fin, about 6 KB and 17 ms of CPU a step instead of 21 MB and 720 ms (`npm run
bench:view-continue`; `test/<harness>-resume.mjs` check the result is a whole
decode's at every cut). A Codex history replayed as messages alone may have
neither turns nor message IDs. Its final text block is read again with the
reply's original timestamp so subsequent usage can still attach to it.
Continuation assumes append-only records. A changed stamp without growth
requires a full decode because an edit can precede the sealed tail.
On growth the decoder checks file identity and the last 4 KiB before the
old newline. Like capture of append-only JSONL originals, this cannot
detect a writer changing earlier bytes in the same file and appending
before the next observation while preserving that tail.

A continued view can keep its first SQLite file as an immutable part. Its
optional `firstFile` ID survives only while that part does. The copy writer
remembers one entry count and byte offset up to the earlier of the part's
end and the decoder's resume point. A later write skips those rows only
when the same first file covers them, the destination's file identity,
size and timestamps still match, and the padded header still fits.
After an interrupted write, on a restart, with an older view or when
redacting held values, it compares the body from the beginning. The
saved copy format and the capture of originals are unchanged. A device
that's online is read live.
Captures of Sessions outside the scope (the backfill's) look at nothing, and
captures during a look are looked at together after it, one look at a time.

On refresh the receiver shares unchanged chunks with the previous in-memory view of the
same Session. Each byte range must match the new manifest
by position and hash. The new view reads its own header and indexes only the tail on
open. A window paging back through the previous view keeps its original lines.
After downloading, the reader checks whether the old manifest survived. If eviction
took it, the reader writes back the bytes it holds before publishing. Other Sessions can publish
while those writes run. The reader tracks chunks removed by intervening evictions
and rewrites any it holds before committing the manifest, with eviction excluded
during that final step. Each save takes its place before yielding to another open,
so a slow restore finishing last cannot displace a newer open. A scan records its order
and read time when it receives the head, then waits for any save of the same Session. Network reads remain concurrent. A newer demand supersedes an outstanding
background check, including one that falls back to its old copy offline.
Even when several opens
share a timestamp, the reader holds at most three views in memory and keeps
at most eight manifests, reserving space for the latest open first.

When another device pages back through a saved copy, `HeldCopy` indexes line
starts from the end. A page and a background fill can finish in either order.
Each adds only the chunks that now connect to the ones already indexed. The
reader joins a line across chunk boundaries before decoding it. It needs the
whole text only for a lookup by ID. To measure paging with the chunks already
on the device, run `npm run bench:copy-reader -- --entries 80000 --mb 80 --runs 3 --page-back`.

A reading copy keeps its SQLite snapshot open between slices. The cache can
evict the view immediately and closes its reader when the copy releases it.
If a Session becomes active during a history read, both paths share one draw
for the same stamp. The window checks the account, path and power state before
drawing. A revoked claim stops the draw and releases the snapshot.
The daemon logs each hold of its thread of a second or more (`loop held
ms=… during=…`, `loop-watch.ts`) with the work under way by name (`copy`,
`push`, `capture`, `request <op>`). `test/daemon.mjs`,
`test/reading-copies.mjs` and `test/loop-watch.mjs` cover these, and `npm run
bench:sync-pipeline` measures write-to-account latency on the real daemon
(`--daemon <daemon-main.js>` for another build's).

Sync protocol 36 binds the upload scope to both records destinations and names the native Sessions the account can receive. The daemon checks that selection again for background history, reconciliation and cold records. A replacement link cannot reuse another destination’s scope. A host sends no unrestricted history switch alongside this selection, so an older reader cannot mistake it for a request to upload everything.

The hold is the loop's, not only the work the log names: a log names what is
under way, and a page or a push waiting its turn is named beside what held
it. Nothing the size of a Session runs on that loop in one stretch. A write to
the record store takes its lock with SQLite's own wait off and lets the loop
turn between tries (`beginWriting`): the backfill's process keeps the lock
until its capture's next commit (`SLICE_MS`, 2 s), and SQLite waited for it on
the loop, so six of the seven holds of a second or more the daemon logged on
2026-11-01 fell inside a backfill pass. A capture's read of a harness's database ends
within `READ_MS` (25 ms). A Cursor chat's fold, a view's write, and a fold's
comparison with what its listeners hold run as `Steps` `inSlices`, and a
follow replaces from the first entry that changed, not from the start of its
exchange: a headless agent's chat is one exchange, so each step it wrote sent
the whole conversation again. A Cursor SDK agent's run, which a Fin's
checkpoints fold again from its prompt, replays as `Steps` too: its events
read from `index.db` a page at a time and projected and reduced between
yields (`cursorSdkRunEventSteps`, `cursorRunEntrySteps`); one replay in a
step held the daemon 8 to 14 s on a loaded Mac. A push's export reads 500
rows and passes at most 2,000 units a read (`RecordStore.exportSteps`), and
what the account holds after it is noted 500 units a turn (`remoteHolds`).
What a part's units held before it (`RecordSync.#heldBefore`, a lookup a
unit) and the sizing of its chunks (`#fits`) go as `Steps` too, each unit
found by its key (`RecordStore.versionFor`): found from its session's side,
each lookup read every unit of the session, 8.9 ms in a 645,856-row Cursor
chat, and pushes of chats whose rows the account held at earlier versions
(a push cut short, rows written again) held the daemon's loop up to 101 s.
A push of a Session the account held whole at an earlier change count reads
only the units changed since: the store's own triggers count each Session's
changes (`session_changes`) and log the count each unit last changed at
(`session_unit_changes`), whichever build wrote it, and `RecordSync.push`
passes `RecordStore.changedUnits` to the export. A push of a turn of the
645,856-row chat read every row, 340 ms of CPU; it reads the turn's rows, 1 ms
(`test/push-changed-units.mjs`).
A push sends each byte of a Session once. A turn's chunks go with its bundle in
one request; when that request got no answer (a dropped connection, a busy
account, a route that isn't there), the remote may hold them or not, so the
Session's next push asks which of the chunks it would carry the remote
lacks, and carries only those, until a part is answered
(`PushMemory.unanswered`, shared by a device's upload lanes). Carried again at each try, a scorecard whose
stand-in answered the records routes 404 counted 1.12 MB of the owner's
originals in 30 turns, each try the whole record. A push also leaves out the
session's layout and marks where this process saw the remote take the same
ones (`PushMemory.headsTaken`, the last 256 Sessions pushed): the account keeps the
layout a session first came with and the marks it holds, and a store extends
its own, so sent again they bought 1.8 KB of each 10 KB push of a busy
Session's turn. They go whole where they changed, after a restart, where a
unit begins, and after a gap, which is how a remote that lost the session says
so (`test/push-retry-lean.mjs`).
A device's reading copies are written again whole, with a new first line, at
each write of a busy Session, so the copies' store cuts them as copies
(`RecordStoreOptions.copyLayout`). The head is a chunk of its own, the body is
cut as any file is, and the body's bytes past its last 16 KiB-average cut,
which grow at every write, are cut finely, 3 to 4 KiB a chunk. A rewrite's
capture reads again only the bytes from that last cut and hashes only what's
new. Cut with the body, the new head made the copy's first chunk new at every
write, and the copy's last chunk was cut again as it grew. The version a push
carries is also kept while its push waits, a pin to each push
(`RecordStoreCore.pushing`). A capture while the push waited used to drop it,
and then the next push didn't know what the account held and carried every
chunk again. However the push ends, it lets go of its own pin (`pushEnded`),
and a version it carried that the account didn't take goes once a capture
superseded it; one another push still carries stays. So a device offline for a
day keeps two versions of a copy, the account's and the newest, not one for
each push that failed. Pins live in memory: a version a quit or crash
mid-push left goes at the copy's next capture, which judges the few versions
before it. The versions a build before kept go once, a turn of the store at a
time with the loop turning between (`supersedeBacklog`), and a store swept to
its end, or made by this build, is never walked again (`test/copy-chunks.mjs`).
Two things outlive that mark, both bounded: what an older build, keeping
every version, writes to the store after it, of which each copy's next
capture here judges the newest four, dropping each no account holds and no
push carries; and the pinned versions a crash with several pushes under way
leaves, one a push, past the four a capture judges.
`records supersede` drops the backlog from a terminal. What a running Mako's
pushes carry is only in its memory, so the store's owner holds its lock from
its first push or stored chunk until it closes (`pushPin`), and the script
refuses while another owner's lock is held, or can't be asked about
(`heldByAnother`). It asks again before each turn of its sweep, which stops
there, and before its repack and `--vacuum`. Asking the kernel can't be done
in the turn's transaction, and a host's capture holding the write lock can
keep the turn waiting seconds after the answer, so the turn also lists the
owners' lock files in its transaction and stops on one named since
(`OwnersWatch`): an owner's lock file exists before its first pin, and the
capture that supersedes a pinned version commits before the turn begins
(`supersedeOutside`). A push whose store can't hold the lock still pins: a
sweep from outside can't see that push either way, and the pin keeps what it
carries from the store's own captures meanwhile. One that only reads its
store pins nothing, as it drops nothing. On Linux, where the lock is an
abstract socket, the owner also leaves a file of the lock's name to be found
by, and lets go of a lock whose file it can't make. Asking never makes an
owner's take fail. On Linux the probe connects to the socket rather than
binding it: a refused connection means free, and a connection or a full
backlog means held. On macOS a probe opens the file with its lock, so the owner
makes and takes its lock under a name no probe asks about,
`<owner>.<pid>.taking`, and only then renames it to its lock's name
(`test/record-locks.mjs`). The repack clears a taking file whose process is
gone, by that pid (`test/copy-chunks.mjs`). On Windows the owner
makes its lock file and holds it in one open (`exclusiveFileLock`), and a
probe opens without creating it (`exclusiveFileLockHeld`), so before an
owner id's first take the probe finds no file. That holds by the code in
`packages/lazy/src/private-pipe.ts`, not by a test run on Windows, and only
for the first take: the file stays when the owner lets go, and an owner never
takes its id again. In a burst of 180
captures, a copy's 90 posts cost 1,483,302 bytes on main, 699,081 of them
chunks the account held. They now cost 227,627, under twice what the
original's posts cost for the same writes (`test/burst-cost.mjs`). Any build
reads such a copy, as every version is its chunks laid end to end. A copy a
build before cut is read whole once (`test/copy-chunks.mjs`).
`test/loop-holds.mjs` times each on a 25MB Cursor chat, a push of 30,000
versions, a push of 4,000 units past their first versions and an SDK run of
23,400 events against a 50 ms budget of the
thread's own CPU time, which a runner taking the CPU away doesn't stretch
(a push once read 117 ms on the clock on CI, unchanged), and a write
waiting on another's lock by the loop turning all through the wait. `npm run
bench:syncd-loop` runs the real daemon on a large chat as it goes on
(`--store <store.db>` for a copy of a real one, `--sdk <dir>` for copies of an
SDK agent's `store.db` and of an `index.db` of its rows, `--writer-holds-ms`
to play a backfill pass's lock), with a window
reading it and the host asking its status, and fails when a ping waited past
50 ms or a status read failed. A status read that fails changes nothing the
rail shows: `SessionUploads` keeps the status the daemon last answered.

A Session is never out of the account without saying so. A pack the account
refuses is sent again in sixteen smaller ones, and so on down to the chunks it
refuses alone (`RecordSync.#isolate`); every other chunk goes, each unit's
versions go up to the first that names a refused chunk, and the failure names
it ("The account refused one chunk of this Session (8fd50237a1c4, 40,960
bytes) and took the rest: …", `RecordChunksRefusedError`), tried again alone
at a refusal's pace. A capture that fails every retry counts the Session out
of the cloud and is a failure in the status until one is taken. Every 30
minutes, and when a link is given, `ScopedUploads` sets the account's list of
its sessions (`GET …/sessions`) against what the store believes it holds
(`RecordStore.remoteVersionCounts`); a Session it holds less of is caught up
from its holdings. Whether a Session is not synced is the daemon's word, never
a clock read in a window: `ScopedUploads.status` says a failure only once the
Session's pushes have failed for `LASTING_MS` (2 minutes) and been tried again,
whatever each try said, keeps it while the Session is behind, and drops it the
moment a push goes; a failure not yet lasting is only counted (`retrying`). A
refusal the next try heals is never said, and a healed one is never said again
when the Session falls behind at its next capture (it was, so the rail's line
came and went at every capture of a live Session). Each failure carries its
`kind` (refused, unreachable, conflict, unread), which the rail ("2 Sessions not
synced · The account turned down part of it · since 5:20 AM", `SyncRailLine`),
Settings › Devices & sync and Diagnostics say in the same words (`syncFailureWords`,
`describeSending` in `contracts/sync-status.ts`), the account's own words and
correlation ID one disclosure away. A refusal carries the gateway's `detail`
(`GatewayHttpError.detail`: which chunk, and why). `test/record-refused-chunks.mjs`,
`test/sync-not-synced.mjs`, `test/record-reconcile.mjs` and
`scripts/test-sync-status-lines.tsx` cover these.

A Session is never "not synced" on a token of Mako's own that ran out. Only
the host can renew the connection token the daemon's links carry, so a link
says when its token is due (`renewAt`, the host's `renewAtMs`) and the
daemon's `LinkCredential` asks the host for a fresh one (a `link-due` event,
`ThreadCatalog.onLinkDue`) before a call goes on a due one; a call the gateway
refuses with a 401 renews once and goes again (`GatewayHttpOptions.renew`).
A wait for the host's answer ends at its own 10 s timer or when a later call
finds it older than that by the clock, never left unanswered: a Mac that slept
just after a push asked, and woke to an earlier timer's call, left that push
waiting forever and its Session's reading copy hours behind.
After the first scope the host gives its links before the scope and each on
its own (`SessionUploads.#give`): a scope the held daemon didn't answer in 3 s
once kept every renewed token from it, and six Fins' Sessions went "not
synced" on "The connection token has expired". `test/link-renewal.mjs` and
`test-account-threads.ts` cover these.

The sync daemon and the backfill's process write one record store, the same
newest pack in turn under its write lock. A process's buffer of pack entries
waiting for its transaction answers reads only for those entries (`written` to
`size`, `Packs.copyWaiting`); a chunk the other process appended since is read
from the pack, and a rollback drops what waited (`Packs.abandon`). The buffer
once answered every read past where its own process last wrote, so the daemon
sent chunks the backfill had just captured with stale bytes and the account
refused each (`test/record-pack-reads.mjs`).
Which packs there are is listed again only when the store's folder changed (its inode and
change times, `Packs.packs`): each capture asked, and listing it was about a tenth of the sync daemon's capture time while
Fins worked.

A capture's commit goes to the store's log and is left to the system (`PRAGMA synchronous = NORMAL`), and the log is
synced once a second when anything was committed (`SETTLE_MS`, `RecordStoreCore.settle`) and as the store closes.
With `FULL` each capture waited for the drive twice, the packs' sync and the commit's, several times a second while
Fins worked, and the commit's wait held the daemon's thread. The trade: a crash of the daemon or the app loses
nothing, since the system holds every commit made; a power cut can take back about the last second of captures. Those
come back at the next start: the store's stamp of each session went back with its captures, so the backfill finds
the harness's own files past it and takes the tail again. What a capture writes to the packs is still synced before
its commit (`Packs.sync`), so no commit that survives a cut names a chunk that didn't, and a push still puts what it
sends on the disk first (`durable`). `test/record-durability.mjs` kills a capturing process and drops a store's last
commits as a cut would, and checks both. The catalog's cache of every file's row (`catalog-cache.json`, a few
megabytes) is saved half a minute after a change, and on stop, rather than two seconds after, and not at all when a
sweep changed nothing (`CACHE_SAVE_MS`): one older than the files costs the next start a peek of those files, never
a row (`test/catalog-cache-saves.mjs`).

When the sync daemon is not enabled, the host still never reads a store on
its main thread: `packages/host/src/threads/catalog-worker.ts` runs the catalog on a
`worker_threads` Worker that serves the daemon's own frame protocol
(`serveCatalogOnPort`) over a `MessageChannel` port transferred in with the
worker data, and `threads/catalog.ts` adopts it exactly as it adopts the daemon
(`adoptClient`, `connectDaemonPort`). The protocol is transport-neutral
(`DaemonLink`): the detached daemon speaks it over its Unix socket, the
worker over the port. The port matters: a Unix socket delivered a 7 MB
thread to Electron's Chromium-integrated loop as some nine hundred 8 KiB
reads and the host spent 200 ms draining it, while the port posts the frame
whole. Every NDJSON reader (`LineAssembler` in `daemon-wire.ts`: the daemon,
the Codex app-server, the runtime event stream, the web bridge) assembles a
line from chunks without rescanning what it already holds; the old
`buffer += chunk` loops were quadratic in the line's size. The worker's
heap is bounded by `resourceLimits` rather than the daemon's RSS guard
(which would read the host's RSS), a lost worker is restarted once before
the host falls back to reading in-process, `daemonStatus` reports only the
detached daemon, and an `open` through the worker is never raced against a
read on the host thread. Before this a 38 MB Cursor store or a locked
SQLite database stalled every RPC while it was read.

`SessionCatalog.open` keeps translated threads warm within count and native-byte
budgets defined in `catalog.ts`, and a
write invalidates only what it can have changed: a per-file store drops its
own path, a shared database (`rescanRoot`) drops that provider's threads and
no other's. Before this the cache was one entry that any rescan cleared, so
Cursor Desktop writing `state.vscdb` on every keystroke made every open of
the Codex thread on screen re-read a 3.7 GB tail (135 ms, on every reopen and
every preview). `packages/sessions/test/streaming-correctness.mjs` covers the
scoping and the bound; `test/daemon.mjs` covers the port transport, including
a port transferred into a real worker.

Directory notifications can silently stop arriving. Followed sessions therefore
share file-stat subscriptions, with provider-owned `observationPaths` for WALs,
metadata and synthetic database locators. Keep these subscriptions scoped to
viewers, release them with the last viewer, and drain in-flight observation
before closing provider resources. `test/observation-lifecycle.mjs` exercises
delivery without directory events and cleanup; the native provider tests
verify their source mappings. Periodic discovery also runs every 30 seconds,
shares overlapping sweeps and refreshes missing/configured root subscriptions;
`test/discovery-lifecycle.mjs` verifies new sessions without directory events.
A rejected discovery must preserve known sessions, not declare an empty store.

launchd is consulted through `launchctl print`, never through the exit code
of `bootstrap` or `bootout`: a bootstrap that loads the job has returned an
I/O error, and deleting the plist on that verdict once left a job running for
three days with no definition and no host able to see it. A loaded job with no
plist is booted out by the installed app.

A profile host (dev, sandbox, test, a throwaway `npm run dev:host`) stops itself 15 seconds after nothing
holds it: no client (a desk window, or a script or the CLI following it; an observer such as another host doesn't count), no lifecycle work and no launcher lease (`host-idle.ts`;
the dev launcher holds a pid-keyed lease beside the host socket). Its
`host.log` records what holds it each time that changes (`lifecycle idle
watch holds=…`). The installed
app's default-profile host never does. Every host takes its own things out of
its runtime directory on exit, and the directory when it is its own and empty
(`removeRuntimeDirectory`), but the leases a live launcher holds there, which hold the
profile's next host after a restart, and a new host removes driver sockets whose owner is dead.
Retained previous applications are pruned after a verified, launched install:
only the newest backup survives, and only staging directories holding nothing
but a backup and its installer script are removed, under the install lock.
`updates/build-*` directories are removed when `LocalUpdates` loads: the
prepared build is copied into `/Applications` before the host quits and its
state lives only in that host, so every one an earlier host left is dead
weight (four held 3.4 GB). `test-host-idle.ts`, `test-local-update-install.ts`
and `test-local-build-source.ts` cover these.

The sync reader keeps its own log at `~/.mako/logs/syncd.log`, with the
user's shared state rather than in a profile's data root, because one reader
serves every host that shares it; Node's
fatal-error reports go to `~/.mako/logs/syncd-reports` (newest five kept). It
records its start (pid, role, build, socket, identity), each client, each
backfill pass's process and how it ended, its memory when it moves 64 MB, what
it prints, and why it exits: retired (`no clients`, `memory` with the guard's
samples, `asked`), another reader holding the claim, discovery failed, a
signal, or an uncaught exception or rejection with its stack, written
synchronously. Its writer is `@mako/sessions/process-log`, the same format,
rotation and scrub `host-log.ts` uses. A reader can't log its own SIGKILL or
out-of-memory abort, so the host that spawned it logs its exit code or signal
(`catalog-connection.ts`), and every host keeps the last 50 adoptions and
losses of its reader with the reason it saw (`threads/reader-history.ts`),
shown in Settings › Maintenance with the reader's log. Once a reader restarted
every 20 to 60 s for an hour and nothing said why. `test/syncd-log.mjs` and
`test-reader-history.ts` cover these.

### Refreshing a selected display

Sync daemon version 38 accepts an optional placement binding in the upload scope and a minimum
version on a newest-page read. The binding goes into the display header and the file version's
detail at capture. Queued uploads keep their original binding. A previous writer's unbound
display still opens on demand. A changed placement on a tagged copy forces a redraw even
when the records and translator match, including after restart.

A focused window reading records subscribes through its host while the owner is off. Multiple
windows share the watch. The last window to leave, a refused reading, a move or an owner
return releases it. When a focus lease lapses, the next heartbeat can resume from the last
read if the source still matches. A focused display beyond the four on one account socket
waits for a slot and leaves the queue on blur. A reconnect asks from the version read, so a lost notification can catch up.
The desk rereads through the usual route, giving live and peer history their usual priority.
Only if the read reaches records does the minimum bypass a younger cache entry. A head taken
before the commit can be followed by one shared demand. A kept answer waits for another
notification or a real read. Paging still checks the original stamp.
