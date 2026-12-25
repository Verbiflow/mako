# Reading a personal device's recent conversations

`PeerReadingWindow` keeps local display pages for the rolling seven days since the owner's
last activity, including the instant exactly seven days later. Personal desktops can read each
other's Threads and Fins without a compute plan.
The owner index decides which device, Sessions and Fin routes this account may read. The cache
cannot grant access. It has no machine route, archive client, provider, credential or file reader.

## What the desktop supplies

- Open one window per profile and call `account(id)` when the account is known. Restore the owner's
  verified rows with `update(row)`, including offline rows. Use the owner device ID, placement
  generation, Thread, Session, conversation, harness and native ID when known. A same-device
  Fin also names its parent Thread, Session and conversation. Each tuple has its own disk key.
- After a fully authoritative restore of the account, devices and Fin routes, call `retain(keys)`
  once with every retained identity, including offline ones. Omit withdrawn and opted-out rows.
  An empty set retires everything. Skip this step if any part of the listing is uncertain or
  incomplete. The store compares hashes in one transaction, bounded by the existing disk index.
  Missing reads are cancelled and their copies become inaccessible before incremental reclamation.
  Use the individual removal methods for subsequent changes.
- Supply the latest authoritative activity in milliseconds and an opaque content revision.
  Carry live epoch and revision when known. A changed revision queues one newest read. A repaired
  stream gap that invalidates a previously complete revision sets `repair` instead: it queues the
  same read, but it is the desktop's own mark, not the owner's word, so saved files stay valid.
  The mark holds until the owner's revision moves: a listing that only says the owner woke or slept
  keeps it, so the copy is still checked once the owner answers. (A Session's state is part of the
  revision, so one that starts work again, or whose state becomes `moving`, is a new revision and its
  copy is read again anyway. Only a Thread with a move under way, the listing's `move`, counts as busy
  without a new revision, and keeps the mark as a wake does.)
  Set `online` false for a disconnected owner. Call `reconnect(device)` on a new link to resume
  interrupted reads. Reserve `read = beginRead()` just before a foreground newest request and
  pass `observe(row, snapshot, read)` the same number and the original row on completion.
  Background reads use the same local counter. It stays off the wire. A Fin withdrawal can
  share the previous transcript revision, so only a later issued read at that revision can
  replace it. Background synchronization never holds up a foreground answer.
- Set `busy: true` only for an owner-confirmed working or waiting row. Keep its actual activity
  timestamp through restarts and clear the flag on settlement. The ordinary seven-day limit then
  applies immediately, including the usual hold for an open reader.
- For a still-listed expired parent needed to locate recent Fins, set `rosterOnly: true`.
  This permits one bounded newest-page validation per revision while listed. It cannot open,
  store or backfill a parent body. Switching to this scope invalidates existing parent reads.
  Release the corresponding `CopyHistory` view and remove the row when the need or permission ends.
  Supply a new revision when the parent's Fin evidence changes.
- The injected reader sends only passive `mako:live-read` requests to the specified device. Use
  the supplied abort signal. The caller's `authorized` check must cover current membership, device
  trust, opt-outs, ownership and verified parentage. Never supply a local, machine or unverified row.
- A matching newest page may prove the parent's same-device Fin roster in one read. Only a
  complete explicit roster can yield an empty set. The index receives its epoch and revision
  before the body is written, even if the page is too large for the store.
  Absent, limited, stale, ambiguous or unparseable
  evidence has no authority. The index reconciles the result against current withdrawals and
  independently listed rows, persists accepted routes and submits their deltas. A compact Fin name
  alone cannot identify a Session. An older owner without a matching paged view needs the ordinary
  foreground route.
- `capture(key, conversation)` returns a local `CopyCapture` or a miss. Only the contiguous part
  already saved is offered. While earlier owner entries remain, `copy.partial` stays true even at
  the oldest local page. Backfill and restart preserve `copy.at`, the time the newest page was saved.
  Waiting messages come from the caller each time. Gate every copy call,
  including part and detail reads, and release the corresponding `CopyHistory` view when access
  ends. Call `release(key)` when the last window stops reading. An active reader delays ordinary
  expiry. Call `remove(key)` for withdrawal, opt-out or ownership change, including affected children,
  and `revoke(device)` for a lost device grant. Confirmed sign-out uses `account(undefined)`.
  These retire copies immediately even for active readers. Shutdown uses `close()` to preserve them.

## Bounds and failure behavior

The scheduler admits 8,192 rows. A foreground request goes directly to the owner.
The viewer consumes an observed foreground answer before dispatching another passive page.
For passive newest pages it first serves readers holding a local copy when the owner
returns, then working or waiting Sessions, then the rest. A preview doesn't hold a copy.
Within each group the most recently active Thread goes first. Updates can change
the order. Every 32nd head start uses the oldest ready request so that a constant
flow of busy heads cannot shut out quieter Fins. Halfway through the rotation
the oldest request also gets a turn if it has already waited a full refresh
interval. When a compact listing suspends an idle Fin waiting for a first page,
the viewer removes the job. Only a fresh authorized roster at the same placement
and revision can restore that wait time. This carries no route or permission.

The scheduler starts at most four pages per second with two reads in flight and
at most one per device. The shared 512 KiB/s payload budget runs alongside the
250 ms start interval. Each frame adds its charge to a single running deadline
across devices. At most one start interval of transfer time can count toward
it. Idle time before dispatch earns nothing. A page can burst up to eight frames
and 2 MiB of accepted JSON. A changing conversation gets a newest read at most
every ten seconds, and one whose Session is at work at most once a minute
(`BUSY_REFRESH_MS`), then within ten seconds of its turn ending: each newest read
of a busy Fin parsed and stored a page of 130–200 KB again, 943 pages and 151 MB
in half an hour on one desktop, its heap swinging 530 to 1,271 MB. After 32
newest reads an older page gets a turn.
A disconnected device waits for a link event. After explicit owner expiry the
viewer can reacquire the newest page once. Only a successful older write extending
the very same stored generation earns a new recovery. Another expiry before
that, a replacement generation or a lost multipart head ends that allowance.
An expired cursor can never read a page. The viewer can still name the old
mark when asking the owner for a new head. Only a fresh owner proof covering
the saved span permits continuity across revisions.

The next older turn after renewal gets priority to avoid another eviction
before useful progress. Each renewal gets up to four ordinary page starts
at that priority. Large payloads spend the allowance faster, at the same
byte rate. After four renewed starts across the window the next ready
ordinary or missed turn goes first. Long copies then rotate alongside the
rest of the backlog.

When storage pressure blocks a page, the viewer drops the cursor and keeps
the job off the queue. On a prune that frees space, it checks availability
for newest and earlier pages separately. It checks the current space owed
to each copy, rotating past up to eight blocked copies per turn so smaller
copies can still advance. Eligible jobs rejoin through a
fresh newest read at the usual pace. A blocked write cannot trigger itself.
Withdrawal, sign-out and revocation remove waiting jobs too.

A listing can replace an older cursor before its turn. Only its place survives.
The replacement needs its own validated head, token and local generation.
Missed turns alternate with ordinary backfill. A busy direct Thread can also
advance between competing heads when it has a verified first page, a refreshed head
that confirms the previous span, or a successful continuation in the same owner
view. Each such cursor joins the end of a shared queue and remains eligible
for ordinary rotation. The viewer checks the local boundary, current access,
mask and enrollment again at dispatch. A relist still drops the waiting cursor.
A live stamp alone grants nothing. A due head for the same Thread or a foreground
read takes precedence. An earlier read can only extend its original saved version.

The cost of each page is the larger of the start interval and its payload time.
After one expedited older page, other work must earn the next opportunity.
For equal-sized pages, this takes one ordinary page, three busy heads or six
busy heads that waited at least one refresh interval. Their contributions add
together and never accumulate past a single opportunity. Expediting a page
leaves the regular older turn after 32 heads intact. The scheduler still serves
ordinary work, including that same cursor, whenever no head needs the slot.
This shares available capacity without a separate timer or extra request.

Listings can also interrupt the newest read at the same point on every pass.
After two consecutive listing interruptions of a busy direct Thread,
the next eligible head lets one other ready page go first. If none can run,
the same turn serves the head. This changes the order of existing work without
a retry or timer. An interrupted read still cannot supply a page. If every
head is overtaken or earlier content keeps changing, depth can stay at one page.

Restart resumes a partial copy only when the epoch, revision and newest page still match.

Losing an older view or multipart record leaves an authorized, revision-matched newest page
available for a draft-only preview while the window checks with the owner. It cannot confirm
a live view. A changed native history, a failed newest read or an access refusal still blocks
the preview.

A background snapshot or earlier request carries the optional `passive: "peer"` hint. The
owner frames one bounded page after applying publication rules. It sends the entries and
cursor coordinates the copy needs, plus identity and Fin standing on the newest page.
A large queue, completed requests or detailed reports cannot crowd out that page. If
the entries themselves exceed the limit, the same reply can carry a complete roster
alone. It must pass the same identity, freshness and membership checks. It cannot replace
a transcript, restore access to a refused page or supply files. An empty end frame means
neither answer fit. Older readers accept the reduced page and discard a standalone roster
that lacks a transcript. Project history uses `passive: "project"` for its four smaller frames. The hint
confers no access. Each part still needs the same conversation and the usual owner checks.
Older owners ignore the hint, so readers enforce their limits on every reply.

The viewer masks display text both when saving it and when reading a saved
page. A device can learn a variable after the page was saved. Changing the
viewer’s mask gives the offline view a new epoch so the next refresh reads
the newest page again. Earlier pages are masked as requested, without
rewriting the database or contacting the owner.

The owner reserves capacity before opening a journal. Of 32 concurrent reads, the last
four are available to local windows even when older peers leave reads unfinished.
A bounded page releases its reservation before the first reply. Only unsent frames
remain, consumed once in order. At most eight such tails use spare capacity, each under
2 MiB of JSON. Pressure drops the least recently used tail first. A disconnect therefore
cannot hold a read slot or displace a foreground stream. A missing tail follows the usual
expired-read path. A window can still request its own parts ahead and repeat them.
A speculative request can reach the end while earlier parts are still in flight. After
keeping the newest answer, the bounded replay cache favors those missing parts over replies
already served. Passive pages share history views with windows but never count toward the
four conversations kept resident because a window recently read them.

The separate SQLite file is capped at 512 MiB. It uses a write-ahead log so an independent
reader can hold a snapshot without blocking withdrawal. If that reader pins the log, the
cache stops admitting write batches at 16 MiB until SQLite can recycle the log without waiting.
The last batch can take it over that threshold. Older reads leave half the file for
newest pages. Before admitting another older page, the store also reserves room in the
older half for a second copy of comparable size. It counts the current copy's display
bytes plus 512 bytes per page for indexing and leaves 1 MiB for the next writes.
A page still has to fit in 512 KiB. No unexpired copy is evicted to make space.

A copy follows the owner's cursor until there are no earlier entries. If the shared
budget runs out, its saved suffix stays readable and partial. Space returning can
let that same boundary advance. An oversized page stops that revision across restarts.
Copies that stopped at the former 64-page or 4 MiB limit keep their saved pages.
Opening them offline requires no owner contact. Online, a fresh owner head must
match the epoch, revision, display bytes and coordinates before the new token can
continue at the saved cursor. A changed history without a current prefix proof
starts again at the newest page.

The store retains message text, plans and display markers. Original records, raw tool
inputs and outputs, attachment bytes and source paths, queued requests, controls and
routing proofs stay out of display pages. The reader asks for its pages with each call
already as it keeps them (`lean`, `leanEntry`): what names it, its state and the images
it made, without its input, output, effects or stream, which were 84% of a busy Thread's
newest page (64 KB as 19 KB). It asks so except where it also asks what the page's calls
wrote. An owner from before ignores the field and sends the calls whole, which the reader
reduces itself, so the stored page is the same either way. Reading an earlier page seeks to its saved
position without accumulating previous pages in memory. A reader keeps the newest
page and up to 2,048 recent entry positions for detail reads. A single range answer
fits within 16,777,216 UTF-16 code units and 65,536 entries. A larger refresh leaves
an earlier cursor. These limits do not restrict how far a reader can page back.

Replacement gives the new history a separate span of page positions in the same
transaction that invalidates old readers. Pruning frees up to eight discarded,
retired or expired pages per turn, including after a restart.

Removing a copy clears its refusal and retires its pages in one transaction. A competing
writer can prevent that commit. A reader already holding an older database open can also
prevent the switch to a write-ahead log. In either case, a separate SQLite file records
pending withdrawals by hashed identity, including any owner refusal. It holds no pages
or grants. The desktop checks it even on existing page handles and after restart. Rejoining
with the same identity cannot bring back the old copy.

The cache retires up to 64 pending identities per turn and clears each batch only after
the retirement commits. A persistent lock gets five spaced maintenance retries, then
recovery waits for another cache event or restart. This never repeats an owner request.

Run `npx tsx scripts/test-peer-reading-window.ts` for the synthetic history reader, scheduler,
disk restart and offline paging checks.

## Desktop integration

Each personal desktop host opens one window under its profile. After a restart it waits for the
account’s device list and current Session placements. A sleeping owner can stay offline. An unknown
device, a signed-out profile or a compact Fin name on its own cannot authorize a page. Before and
after a desktop history read, the owner checks that the journal still belongs to the current
account, stays published at the same placement and remains visible. This includes parts and
details of an open view. An explicit Fin lookup checks both journal placements and their
publication before returning the Session identity. A device removed from the account loses
its copies, and changing compute entitlement leaves device access alone.

An offline copy keeps the parent, Session order and current compact Fin listing so Overview
can show it without a project checkout. When the account lists 100 Fins, a complete parent
page can also prove additional members up to the native roster limit. The desktop keeps only
their masked names and basic standing beside their routes. It checks the original compact
membership, listing time, exact owner, grant and seven-day route lifetime before adding them
to the local Overview. A lookup of one Fin cannot extend this proof. If an older owner omits
a name or standing, the verified member still counts but gets no invented row. Without a full
proof the compact listing stands alone.
If open Fins keep the Thread on its device, the notice
uses the verified roster to count them and omits the number when details are incomplete.
Only the live owner can supply actions. Without a
readable page, a listed Session can still show its account queue. A Fin known only from the
parent can keep a draft. Both have a null history base until the owner supplies a page.
Neither waiting messages nor a missing history page can authorize a new route.

A nested Fin opens through its immediate parent. The owner marks a branch on its published
page only when the selected journal has a local edge and a published child. A passive
request through that branch names the path from the listed Session to the exact destination.
Before and after each part the owner checks publication, execution generation, harness,
native identity and each parent Thread and Session. The viewer requires an acknowledgement
on every part. The path and acknowledgement are optional additions to the existing read.
Older peers still exchange direct pages and cannot prove nested ones. This needs no link
version change. A desktop upgrading from before these proofs refreshes the saved heads
of parents with listed Fins once.

A path includes at most eight Sessions, counting the listed root. Discovery uses the
existing background schedule and 2,048-route budget. An expired branch can supply a
roster without storing its transcript. Each descendant keeps its own activity clock.
Opening a nested copy reads only local display pages. It gives no access to sends, live
subscriptions, files or controls. Offline restore requires the same account, verified
device, exact root listing and every intervening grant. The disk key includes the whole
path. An independent listing, withdrawal, move, conflict or refusal retires dependent
routes and their open copies. A refusal during a nested read can concern any hop, so
the viewer retires that direct branch.

A listing holds at most a hundred Fins. Any change to a full one suspends the Fins beyond them:
the listing time, the parent’s display revision, its activity or state, or a listed Fin that
starts or settles. The desktop immediately closes their views, cancels pending reads and withholds
their history and outputs, even across restart. An unexpired copy waits on disk. A fresh complete
parent roster must confirm the same placement and unchanged idle work for that Fin before the
desktop can reuse its copy. An older or incomplete answer cannot release it. A withdrawal,
conflicting placement, changed work or lost grant retires the old copy. A listing with fewer than
a hundred names every Fin, so one it omits is withdrawn at once. Reconfirmation never extends the
original activity time.

Before this, only a change to the listing time or display revision kept the copies. A working
parent also sends a new activity time each minute, so every listing deleted them. One Thread with
186 Fins had its 86 finished ones read again from the start each minute, about 26 MB a time.

No listing names a nested Fin, and its route holds only for the exact root listing it was proven
under. A new root listing suspends it the same way, along with everything beneath it, and so does
suspending any Fin above it. The desktop then reads each parent in the chain once more, and that
parent's complete roster confirms its own Fins with the same checks. A Fin that worked meanwhile
starts a fresh copy, and one its parent no longer names is withdrawn. Losing an ancestor still
retires everything beneath it. Before this, each root listing deleted every nested copy.

While suspended, an idle Fin with no children can keep its next page cursor in memory, off
the read queue. After confirmation it keeps its place in the rotation and can continue from
the same saved page without reading the head again. A restart loses the cursor. A branch
must prove its children again.

The desktop compares the newest activity in a Thread with the current time. Listing, opening,
and pinning the Thread never renew its history. A working or waiting Session keeps its own
exception until it settles. If several old Sessions list the same Fins, the desktop uses a
busy Session for discovery or checks the newest listed Session with a roster once. A change
to roster evidence can trigger another check. The Fin's own activity and work state determine
whether it has a readable copy. When a parent becomes eligible only for roster discovery,
the desktop releases its open history handles as well.

On restart, confirmed rows can resume before the catalog finishes checking other Sessions.
The desktop retires absent disk pages once a complete device list, uncapped Session listing and
the local catalog agree. It checks every confirmed identity before applying the job limit.
While the catalog checks a placement, the desktop keeps its unchanged Fin routes dormant.
Withdrawal, revocation, a new owner or a conflicting placement still invalidates them.

The account stream updates placements and the latest activity across sibling Sessions. A gap
pauses access while a full read reconciles the list with newer changes. A new link resumes
interrupted work. A foreground newest read goes directly to the owner even during backfill.
Callers sharing that request and its parts share one issue number. While it runs, the scheduler
skips that queued head and can serve another Session. A failed read releases its slot. A passive
read already on the wire never holds up the window. A validated response can fill
the local copy while the foreground reader continues. Closing the last reader releases its
history handles. A returning device refreshes the selected conversation, including a Fin whose
parent has never been opened.

When only activity or the journal revision changes, the owner groups updates for a minute from
the last reported activity. Its existing report timer sends the final change even if
the Session falls quiet. Settlement and withdrawal bypass that delay.
A reconnect skips complete copies whose listings are unchanged. From link version 42 the
owner includes the journal's persisted revision. Two edits can share the same millisecond,
so a changed revision invalidates a saved page even after an owner restart. Activity time
still sets the seven-day cutoff. Older links omit this field and a same-time edit may wait
for another listing change or a foreground read.

An owner desktop checks delivery against the account stream it already follows. When the
account still shows an older revision for the same device, Thread, Session and generation,
the owner rebuilds just the affected rows from current permissions and placement. It sends
at most one frame per check, after 5 seconds and then after another 15 and 45 seconds if
needed. A matching revision stops the checks. A gap or missing authority cannot authorize
a repair. First publication, removal and older links still have the usual full report on
a new owner link or the hourly resend.

Reading another device's Thread needs no local harness, model or provider login. Its
history comes from the owner or an authorized saved page. A matching path or native ID
in the viewer's catalog cannot bind that Thread. Setup notices apply to local work.
Until the owner returns history, a first open keeps the draft here. If a listed Session
has no readable page, Try again asks its owner for history. A status update alone does
not unlock the composer. An explicit refusal still closes the view.

On an online first open the desktop can show a matching local page while the owner answers.
The same applies after the desktop releases the transcript to save memory. It keeps the
owner's epoch to order updates, but needs a new first page because it has no view to resume.
The page must fit in one history part and match the current placement and published version.
The composer identifies the saved copy and keeps the draft on this desktop. The copy never
advances the live cursor or grants permission to send. After a restart the first open still
checks with the owner, even if a matching page was prefetched.

While a first read is in flight, a change to the list of Fins alone can update the
sidebar without restarting that read. The owner, placement and live version must still
match. A reconnect requires confirmation again.

Returning to a loaded Thread can skip that check when its live view token, epoch and revision
match a confirmed answer on the same uninterrupted numbered subscription. A Fin also needs
its original parent and roster evidence. This is a desktop selection hint, stripped before
forwarding. Older desks and unversioned listings keep the ordinary owner read. A change to
membership, placement, listing, stream, connection or access ends reuse. Explicit refresh
still asks the owner. Live batches advance the view as they arrive. A missed range triggers
a fresh read. The desktop compares restarts of the same
owner data root by generation before comparing revisions, so a restart can replace an older
copy even if the new revision number is lower.

Disk updates run separately from the live view. If text arrives faster than a passive read
can finish, the desktop may save the verified page it just received while the next read
stays scheduled. That page cannot restore access, change the Fin roster or supply files.

If the first live update follows a passive read, the viewer keeps the previous
token for the next owner check only when both have the same epoch. The update
alone cannot confirm any saved pages.

While the same listing streams updates from the same owner epoch, one older page can
finish against that saved view before its next refresh. It needs the original owner token
and the saved generation and cursor must still match at dispatch and at the disk write.
This also stops two windows from appending the same page twice. The ordinary queue,
byte budget and refresh schedule still apply.

A changed listing cancels that work unless a single report catches up to a
revision the direct owner already confirmed for a busy Thread. With a live
stream the revision and epoch must match that stream. Without one, the verified
head must itself have supplied that exact revision, epoch and token for the
saved generation. In both cases only a dispatched older frame can finish. The
viewer checks access again before saving it to the original view. It asks for
no further parts or pages of that view. A report ahead of that evidence, a
second change, a quiet device, a gap, a withdrawal or a replacement cancels the read.
A suspended Fin has to reacquire its newest page if live updates overtook its cursor.

Within one revision the same epoch and newest display page let the viewer resume
at its saved cursor. Across revisions a Thread can keep earlier live pages only
with fresh evidence from its owner. Each resident journal commit already identifies
the first changed block. For up to four marked heads, the owner tracks the earliest
change across every consecutive commit. This takes constant work without reading
the old pages. A direct passive snapshot can ask for evidence with the optional
`prefix` field. A fixed boundary uses the existing reply. When the newest page
moves forward, the single frame can instead carry `shift`, the prior token and
the number of displaced entries. The new token is in that same page. Neither
field grants a read. Older builds can ignore the evidence and exchange ordinary pages.

The owner needs a fresh resident view, the same desktop grant and enrollment,
an unexpired journal mark, matching identity and epoch, and the same base. Every live block before
the new boundary must have stayed unchanged, including entries displaced from the
old head. The viewer checks its own contiguous span, the exact displacement of at
most one full page and the current owner cursor. Both ends check that their masking
rules still match. Normal access and roster checks still apply.

A head page can hold fewer than 80 entries when long messages fill its 192 KiB
character budget first. The store does its boundary arithmetic with the saved
head's real entry count, so a short old head, a short new head or both keep the
certified span. Displaced entries come from the old head and merge into the
page behind it when they fit, or form a page of their own. Before this, the store
required both heads to hold exactly 80 entries. A Thread of long answers reset on
nearly every append: one Thread re-read 381 earlier pages of a 36-page copy,
about 116 MB in under three hours.

A busy same-device Fin asks for the same evidence. The viewer reads it by its
own conversation, so the owner checks it like a Thread. Its listing has no display
revision, so the viewer relies on the store's own check that the new head is
newer in the same epoch. Before this, a Fin never asked. Each new head of a working
Fin started a fresh copy and read every earlier page again, about every ten
seconds while it worked. Fins were most of that traffic: on one viewer they made
88% of passive heads and 81% of resets. A nested Fin is still read through its
parent with `via`, and the owner certifies no path, so it still starts again.

The evidence outlasts the turn it was given in. A head that settles a turn asks for it
beside the files its page may bring, and the owner answers both, so the next turn
appends to the same copy. A listing that moved without new text keeps it as well.
When only the Fins of a Thread change, the owner names its view anew and says which
view it replaced: the history is the same, and the page itself brings the new roster.
Before this, a copy went back to one page when a turn ended, when the next began, and
whenever a Thread's Fins moved between two messages. A 146-page copy, about 28 MB, was
read again each time. An owner from before this answers a settled head with the files
alone, and the copy starts again as it did. Evidence still ends after ten idle minutes,
with a new owner epoch and on restart.

A Fin's listing also changes whenever its parent's roster is seen again, usually
with the same transcript. Its head used to come back in full only to be reused.
The viewer now remembers, in memory, the owner view its saved head came from. A
direct Fin that isn't a branch and isn't asking for prefix evidence names that view
with `epoch` and `ifCurrent`. If the owner still holds the view at the same epoch,
revision and roster, it answers just `unchanged` and the token. The viewer then
takes the new listing revision without a body and continues an unfinished copy at
its saved cursor with that view's token. A different answer is an ordinary page.
Older owners drop the field and send the page, as before.
Threads and branches don't ask, because their head also carries the roster the
index confirms on each listing, which `unchanged` omits. A busy head asking for
prefix evidence doesn't either: an older owner gives no evidence to a changed head
whose request also names a current view. An idle head, which seldom changed, asks both. After a restart, or once
the owner lets the view go, the next head is read in full.

A page can finish the visible live blocks and start the saved native history.
The live cursor then stops at the number of blocks covered by native history,
which can be greater than zero. The native cursor counts down separately.
Only the end of both histories clears the saved cursor. Adding the two cursor
coordinates to the display count can double-count covered blocks.

On a single verified head the owner can add `resident` to the prefix or shift
reply. It gives the covered block count and the first resident native position.
The owner requires the same immutable base, entry array, source and mapping
throughout the marked revisions. A catalog read that prepends entries rules
out this evidence, even if the file reports the same revision or the view
leaves memory during the read. Older readers ignore the optional field.
A live proof without it can still keep the verified live entries. The viewer
splits the mixed page once, hides the unverified native rows immediately and
resumes at the native boundary once pruning frees the old positions.

### Following a head over the native base

A resumed Thread can have fewer visible live blocks than one page holds. Its
newest page then ends inside the native base, and every older page is a base
row. The owner gives the same `prefix` evidence for such a head, always with
`resident`. It refuses it when a catalog read extended either view or the base
changed between the two marks, and it never proves a head without a base.
The viewer remembers the cursor of each head it saved alongside the proof.
When both heads end in the base, the proof covers the resident base below them
and the saved rows end exactly where the old head began, the store replaces
just the head. Base rows the new head no longer shows move below it and join
the next page when they fit. The older pages stay, and the backfill continues
from the saved cursor. Before this, the owner refused evidence for any head
over the base. Each new head started a fresh copy, so a busy resumed Thread
re-read the same older pages every ten seconds until its live part outgrew a page.

A fresh copy is still required, and still costs one re-read, when the base
changed, a catalog page sits below the resident base, the new head shows more
base rows than the old one, or the head moves from the base onto live blocks
alone. Each of these can change a row the viewer already holds, or would need
coordinates the proof doesn't carry. `test-peer-history-progress.ts` ("live
head over a native base") counts the older-page reads across five head changes.

When foreground captures or shared memory pressure evict a view, its cursor
expires immediately. The reader can still check that view's mark on a fresh
head. Its existing index of the last 256 lost tokens keeps only the binding,
with weak references to the base and masking version. This keeps no entries,
journal or roster alive. It starts no new lease. Losing the index entry, a
required reference or any intervening journal evidence prevents reuse. So do
a reader restart, a release or reload, and an earlier edit even if later undone.
A sampled owner read with `proofFrom` reports which eviction the mark survived.

A memory sweep can replace long fields with journal-backed getters without
losing that mark. The owner requires the same committed snapshot and journal
write stamp through every slice, including the final yield. Blocks must come
from ordinary rows written from the immutable entries. The journal checks
stored base rows by entry identity. The sweep still releases warm entries
from older views. It reads no rows to check the mark. A tool's detail version
can change when the object changes. That version and tool payloads are absent
from the passive copy.

A pending row, append reconstruction, temporary base spill, storage fault or
untracked snapshot cannot certify the conversion. If a slice makes an uncertain
replacement, the owner fences existing marks before yielding. A commit during
the sweep also prevents certification. An inline or already paged entry that
stays in place needs no evidence. The next passive head must still pass every
journal, access and display check. A successful sampled owner read reports
`storageOnly=true` when it used a mark preserved through a verified sweep.

When a listing catches up to a revision the viewer has already saved,
the viewer can keep its own proof only if the owner confirms the same token and
the saved generation and page count still match. A disk hit alone cannot do this.

A single transaction replaces the newest page, saves any displaced entries and
retires all file references and open readers. Older bodies keep their physical
positions. A writable SQLite view translates them to end-relative offsets for
older builds after a table rename. The viewer can combine a short adjacent page
with displaced entries or drop one oldest page to stay within the existing limits.
The viewer tracks the mixed row and native totals with the in-memory proof.
Dropping a row restores each cursor by the entries of its own kind, starting
at the covered block count even for a previously complete copy.
Only the new token can continue from the resulting cursor. The same checks apply
when a live history has reached the beginning. A certified edit of the newest
page or an append preserves completion if no older page was dropped. A newly
visible native base requires a fresh copy. A restart across revisions, gap,
hidden live edit, missing commit, cold view or another writer advancing the
cursor costs a fresh first page. Identical newest text alone
cannot prove that older messages stayed the same.

Once updates settle, ordinary backfill can finish the copy if space permits. An offline open
shows the last saved view and may trail the last text seen live. Devices
that never overlap online cannot exchange new text through this local cache.

A device can answer before the account clears its quiet notice. One passive Session check per
unreachable owner can resume reads for that connection and that notice. Only a fresh foreground
page from the authorized owner restores live delivery for the Session it identifies. A sibling,
a focus renewal or the check alone cannot do that. A new link checks open readers again even
when the listing did not change. A newer quiet notice or a route change retires the answer.
Desktops refuse focus and history lookups that come back to their sender when their listings disagree.

Text composed for the account queue keeps that intent through the outbox and the local host
call. Edits to a waiting message also stay with the account. A refresh in another window
cannot turn either into a live request. When the queue is no longer available, an unsent
message waits for the person to choose Send now. A missing reply still requires a receipt.
The queue intent stays local and never goes to the owner.

Leaving the window releases its copy handles. Returning to a copy reads the selected Session
once. While the owner is back but its transcript has yet to arrive, Refresh retries the read
and the composer keeps a draft. A confirmed outage still offers the usual account queue where
the Session supports it.

A lost connection or read timeout can interrupt an open even though the owner is awake. The
viewer checks the exact account, device, placement, generation and sharing grant again. Only
an authorized local page may fill in while it reconnects. Its history handles stay local, it
cannot send or edit a queued message, and other Threads on the same device remain live. A new
link asks windows holding interrupted Sessions to refresh. It does not start a foreground read
for every row.

A sharing refusal or conflicting placement closes that Session's transcript, handles and
workspace in every window. The viewer keeps its draft. A passive read or another window can
learn this first, so the local host sends a `live-listed` access change for an opened Session.
It carries no transcript and asks for no read. Old replies and stream gaps cannot bring the
page back. A status frame can arrive before the first page. It cannot prove access, dismiss a
refusal or replace the missing transcript. The open window offers Refresh and keeps following
the same Session. The notice over the composer and the side panel say the same thing: a lock for a
sharing refusal, a missing place for conflicting placement and the refresh mark only while waiting
for an answer. Each carries Refresh, because a narrow window shows the panel alone. A new link or a changed listing can prompt a fresh check. If the owner
restores access silently, Refresh asks for history without sending a message.

A verified new head, even at the same revision, clears the refusal. A window still
showing the refusal reads the selected Session once. Unopened rows stay quiet. After the
seven-day cutoff a verified foreground head still clears the refusal without storing its body.

The reading database keeps one reason per hashed placement inside its existing size limit.
Repeated refusals replace the same record. Restarting offline cannot turn a stale listing into
a queue. A withdrawal, device removal, sign-out or authoritative restore that omits the
placement removes the record. An incomplete list cannot establish withdrawal.

Open the Thread on its current device to check access. Older eligible
Sessions can be reviewed in Settings › Devices & sync › Sessions on this computer there. Once sharing is
confirmed, Refresh asks for a fresh page. The normal seven-day window applies to that page.
A saved copy cannot grant access.

Run `npx tsx --tsconfig tsconfig.scripts.json scripts/test-desktop-peer-reading.ts` after building the
workspace packages. The test connects two desktop routers to a synthetic gateway, counts passive
calls and reply bytes, restarts the reader while the owner is away, and measures foreground switches.

### Why a window read a page again

A window that reads another device's newest page says why, as `why` on the snapshot read (`LiveReadCause` in
`src/state/live-history.ts`): `open`, `reconnect` or `retry` for the person or the link, and for a batch the window
couldn't merge, what it said: `revision-gap`, `epoch`, `history-changed`, `before-window`, `base-changed`,
`released-turns`, `preview-tool` or `unread-form`. A missed event on the device's stream is `gap`; a reply the window
couldn't place is `unplaced`. The viewing host writes one `live-read` `read newest page` line for each, with that cause
as `reason`, the answer's `chars`, `durationMs` and whether it was asked only if changed (`conditional`); the owner's
`owner history` line carries `why` as well. `grep 'read newest page' host.log | grep -o 'reason=[a-z-]*' | sort | uniq -c`
says which causes cost the most. An owner older than the window ignores `why`; one newer takes any short slug.
`base-changed` is now only a page change the window couldn't take into what it holds (`splicedBase`, `docs/hot-path.md`):
a page of another history, one that begins past what it holds, a window that doesn't hold every live block from the
page's covered point on, or a change under a turn it let go of. A page patch it couldn't read against its page is
`unread-form`. `history-changed` is a page too large to go whole whose change a window couldn't hear as a patch: one
that reads form 3 or less, one that hears the gateway's link, or a change that reaches back into paged entries
(`docs/hot-path.md`). The offline copy here reads another device's newest page within 10 s of its turn ending; that
read of an idle conversation moves its page by the turn its record gained, which a window of form 4 now hears as that
turn's entries.

### Diagnosing a shallow offline copy

In the viewing host’s log, filter on `peer-reading`. Start with a foreground `Viewer page`
and follow its random `trace` for the lifetime of that local job. A fresh job gets a fresh
trace, including after withdrawal or restart. `attempt` counts pages for that job. Use
`correlationId` to join a passive page to its first `host.live-read` operation, or a
foreground observation to the original call when it supplied a valid UUIDv4. Multipart
transfers report total frames and bytes once. Subsequent parts keep their own call IDs.

- `Viewer dispatch` shows which queue supplied a Thread, the time spent waiting in
  `queueMs`, the number of heads since the last older turn and the remaining queue sizes.
  Dispatch is the viewer handing work to the reader. The reader then picks a direct link
  or the gateway, and its own operation line under the same `correlationId` names that
  `route`. The operation still needs a connection and current access. A `missed` transition means a refresh replaced a waiting
  older cursor before dispatch.
- `Viewer page` gives the furthest stage reached and the outcome. `received` with
  `superseded` means the viewer had a reply but could no longer use it. An expired page
  shows whether the reader scheduled a recheck or exhausted it. A write can fail after
  acceptance. A stored page gives the previous and current depth, entry count and whether
  the copy is complete or bounded. `next` shows the pending queue, with a head taking
  precedence when both are present.
- For a copy that keeps showing 80 entries, look for an earlier page saved at depth two,
  followed by a new head at depth one. An earlier page saved with reason `overtaken`
  finished on its original view despite a newer listing. `sameHead` compares the newest
  display page and boundary. `revisionChanged` covers a change of epoch or revision.
  A `reused` head with `revisionChanged` and depth above one means the owner
  certified the earlier messages for that new revision.

`Viewer totals` counts work across the window, including Fins, dropped observations,
missed and renewed turns, cancellations, replacements and depth resets. A summary runs
on the first event after a minute and at close, without a timer. Each interval reserves
up to 24 lines each for active Threads, other work and problems. Fin dispatches
contribute to counters only. `suppressed` counts detail lines omitted by these budgets.

Use the window totals to distinguish a queue problem from a lost view.

- Compare `pendingHeads`, `pendingEarlier`, `pendingRenewed` and `waitingDisk`
  with `oldestHeadMs` and `oldestEarlierMs`. These are queue snapshots at
  summary time. A quiet interval with no dispatch can still have old work.
  An empty queue at close can reflect teardown. `maxBusyHeadWaitMs`,
  `maxFinWaitMs` and `maxRenewedWaitMs` measure waits at actual dispatch.
  `restoredWait` counts first-page waits restored by a fresh roster.
- `expiredView`, `expiredRead` and `expiredOther` separate owner view loss,
  multipart expiry and other recognized history invalidations. `expiredFin`
  is a subset. `maxExpiredWaitMs` measures queue time before failed reads.
  Use matching owner evidence to distinguish memory eviction from release
  or idle expiry. Queue age alone cannot establish a cause.
- Compare `renewed` with `renewalAdvanced` (first durable advance in the
  same generation), `expiredAgain` (allowance spent), `completed` (newly
  finished copies), `diskBlocked` and `diskResumed`. Each interval can
  begin or end in the middle of recovery.
- `unchanged` counts Fin heads the owner answered without a body.
- `priorAsked` counts heads that named a saved view for the owner to
  certify, and `priorCovered` the ones whose evidence matched. `priorCoveredFin`
  is the Fin subset, since Fins get no progress line.
- The four reset causes below are also counted across all copies, even
  when the page detail was suppressed. `resetFin`, `resetForeground`
  and `resetRenewal` are overlapping subsets. A renewal means that the
  request followed an expiry. This does not prove that the expiry caused
  the reset.
- A refresh can keep the live pages and still need older entries again.
  `nativeRetained` counts refreshes that verified the saved native span.
  `nativeClipped` counts refreshes that removed that span for a fresh read.
  Both appear in viewer totals and sampled progress. These count decisions,
  not entries. A live cursor can include blocks already covered by native
  history, so adding the two cursors can overstate what remains to download.

Run the backlog replay with workspace dependencies built to exercise the
owner view budget, interrupted recovery, roster rotation and pruning.

```sh
TSX_TSCONFIG_PATH=tsconfig.scripts.json node --import tsx --test --test-reporter=spec scripts/test-peer-reading-backlog.ts
```

Use `--test-name-pattern='pressure 1'` before the path for one eviction.
The test advances five minutes in 250 ms turns, with an active parent,
12 long and 84 short Fins. A separate capture puts pressure on the real
owner view budget. The `backlog` lines give minute depths and completions.
`longest` measures the longest observed lack of progress on an incomplete
Fin, including a stopped recovery. `maxWaitMs` measures only jobs actually
dispatched. `beforeRefresh` gives the oldest unfinished wait just before
another authorized listing at minute four. A zero indicates no measured
wait. This replay uses a synthetic link and does not estimate network latency.

Four active lines are reserved for depth resets. A sampled busy Thread also
counts each `resetCause` in its progress line. `resetUnrequested` means no
prior was requested. `resetViewer` means evidence came back but the viewer
could not use it. For `resetStore` the viewer supplied evidence to the store
but the saved span could not be reused, for example after another writer advanced it.

For `resetUnconfirmed`, join the page to the owner's `owner.read` by
`correlationId`. Four of the twelve routine owner lines per reader per minute
are reserved for `proofMiss`. Check for an uncertified sweep (`paged`), a changed
earlier block (`changed`), a break in journal tracking (`untracked`), loss
of a mark (`mark-lost`), loss of a view (`replaced`, `memory`, `released`,
`idle`), or a different scope, mask, identity or base. The owner checks the
current head first. A missing sample or a nearby expiry on another call
cannot establish why the copy reset.

For `resetUnrequested` on a busy Thread, the head before it asked to start a
proof and got none. The owner logs why on that head as `headMiss`, with the same
reasons. Without one, the viewer asks again with nothing to name, so every head
starts a fresh copy.

Six of the active lines are reserved for `Viewer progress`, one per sampled busy
direct Thread. Match only on the random local `trace` across consecutive windows.
For an unopened Thread, compare the timing and depth with the read-only
observations. Leave attribution open when multiple traces fit or sampling missed it.
`streamSeen` means the viewer had a live revision during the sample. It does
not establish whether a window was open.

- `queuedEarlier` and `missed` with no `dispatchedEarlier` indicate waiting
  work replaced before a turn. A listing can arrive sooner than the next turn.
- Compare `supersededEarlier`, `expired` and `savedEarlier` with dispatches.
  `finishedEarlier` counts saves that finished across a listing update.
- Compare `priorAsked` and `priorCovered` for evidence requested and matched
  before a write. A match by itself does not establish a save.
- `replaced` includes one-page replacements. Only `reset` counts a drop from
  multiple pages to one. `peakPages`, `pages` and `entries` measure the peak
  and last successful write in that interval. Zero means no recorded write.

The following counters share those same six progress lines. An omitted event
counter means zero in that interval. A decision and its outcome can fall into
different windows.

- `decisions` counts heads that queued an earlier turn. `liveDecisions` counts
  those carrying a live stamp at that moment. The desktop preserves a stamp
  across listings for the same placement, even without a foreground request.
- `ordinaryTurn` means normal rotation and `noProof` means the saved turn
  lacked matching evidence for priority. `overtakenHead` counts heads that
  queued an earlier page on their own version after a stream update.
- `selected` counts eligible turns after heads, including `selectedLive` with
  a stamp. `continued` counts eligible turns after older saves. `shareWait`
  means some service was still owed to other work when a cursor joined.
  `priorityDispatch` used the opportunity, `normalSelection` ran in regular
  rotation, `selectionBlocked` failed a dispatch check and `selectionLost`
  lost the whole turn. `headBehindSelection` means a new head joined the
  queue while the earlier turn was waiting.
- `maxHeadWaitMs` and `maxEarlierWaitMs` measure dispatch delay including
  cooldowns. `serviceMs` sums elapsed passive reads, including processing.
  Different devices can overlap. `bytes` counts charged payload and `byteMs`
  its budget cost. These overlap service time. High service time and low
  byte cost suggest checking device serialization and round trips first.
  The window totals also give `frames`, `finHeads`, `arrivalHeads` and
  `overdueHeads` (busy heads queued for at least ten seconds).
  `complete` and `bounded` describe saved coverage when observed. Missing
  fields are unknown. A refused older write at the copy limit also sets
  `bounded` on the progress line.
- `lostListing`, `lostHead` and `lostForeground` divide misses by what replaced
  the cursor. Overlapping details show if the original page or byte wait had
  yet to end (`beforeBudget`), another newest read started while waiting
  (`afterOtherHead`), or a foreground request was pending (`pendingForeground`).
  `followupHeld` counts saved pages with more history that stopped for a pending
  head. `headYield` counts offers to let other work run after interruptions.

For a matched check, keep the Thread unopened. Compare authorized read-only
metadata for the same active copy and epoch at fixed intervals. Track the saved
revision and total entries alongside the outstanding live blocks and base entries.
A rising total alone can reflect appends. Look for both rising depth and a
shrinking outstanding span across fresh revisions. Check for earlier saves
on the matching trace. A trimmed source can also reduce the outstanding span.
Record these states separately.

- With both `complete` and `bounded` clear, the copy is partial.
- With `bounded` set and `complete` clear, an oversized page stopped this revision.
  For temporary storage pressure, check `diskBlocked`, `waitingDisk` and
  `diskResumed`. A partial copy can continue when space returns.
- With `complete` set, `bounded` clear and no outstanding entries, the saved
  revision is complete. Check its freshness separately.

Treat a missing, retired, refused or uncertain copy as unavailable. Restart
the comparison after an epoch or scope change. Compare `supersededHead` with
`dispatchedHead` to distinguish interrupted reads from missed earlier turns.
A dispatch and its outcome can fall in different intervals.
Missing detail alone cannot establish that a request never ran. No reading key, owner
identifier, cursor, revision value, page content or exception text is needed.

## Opening files generated on another desktop

A transcript link names a file on the owner. On any viewing desktop, drive-letter links,
backticked paths and plain media paths accept either slash. A local file URL such as
`file:///D:/Review/report.md` addresses `D:\Review\report.md`. The viewer passes the
drive path to the usual file checks. It never substitutes its own project root.

An absolute link can point outside a project, including to a temporary file the owner has removed.
A personal desktop first checks the usual folder and attachment permissions. If those fail, the
owner can answer from an exact `show` copy or a completed whole-document write in the conversation.
It checks publication and placement again after the read. Commands, prose, observed edits and
ambiguous versions grant nothing. A later partial edit, deletion or rename rules out a previous
whole-document write. Up to two reads run together. The owner lets up to 16 opens and four previews
wait and serves opens first. A reply from before a live batch cannot replace a newer copy or refusal.
The displayed content can be the original output even when the path now contains something else.
A page opens in a sandbox with only inline assets. A Markdown report cannot open local files or
load images beside it.

A completed tool call can return an inline JPEG, PNG, GIF or WebP. The owner saves those bytes
under their SHA-256 in the conversation asset store. The file may have no extension. For a peer
preview or open, the owner matches the exact local path and stored name to the tool attachment
in this conversation’s journal, checks the file type from its bytes and verifies the hash on the same
open descriptor. A tool naming a file, an input or output string, and a link alone grant no access.
The owner rejects links on disk and files over 256 KiB. The same publication and placement checks
run before and after the read.

Once the native record covers live blocks, the merge puts the journal's image in place of the
record's inline copy of the same bytes (`mergedBaseSteps`, `retainedPreview`). The completed call
ID, attachment position, MIME type and content hash must agree, and the file must be here at the
record's size: a journal moved or restored without its assets keeps the record's copy. A call the
merge leaves unpaired, as a later page does with what it holds before the first item that differs,
takes the image from the live call with the same ID all the same, so the whole history and each of
its pages hold the same source. A journal
that keeps its own copy of the history writes each such call to its rows as the record holds it,
read back from the file (`recordCopy`), so its copy stays whole wherever its assets go; read in, the
call takes the file again, its row isn't written again for that, and it isn't paged from that row. It does this once, so every reading
of the history holds one source for an image: a batch, a page another of the person's devices reads,
and this computer's windows. Memory holds no base64 the journal keeps as a file. The native record
and its full detail stay intact. The merge keeps the matched row of every such call with the
in-memory history: a watcher that drew an image from a batch and never paged it loads it from that row.
Once the owner has let the conversation go from memory, such a load reads it in again to find the row
(`retainedToolImage`), however old the row is. Each image is hashed once: the call's live attachment remembers
where the record holds the copy that matched, with its length and ends, so a merge of the record read again
finds it there, and a reread file that is still the one checked is served without hashing it again.
A caller through the gateway that is none of the person's devices (a shared page's viewer, a machine)
reads no file here, so its pages and whole snapshots carry the record's bytes back inline, read from
the journal's file and checked against its hash (`inlinedPreview`). Only the file the merged live
block holds is read; one that reads otherwise stays a reference. A whole snapshot, published or not,
reads its files one at a time off the loop (`readInlinedBase`), and so does the whole earlier history
(`mako:live-earlier`). The gateway relays a batch's line to every watcher of the conversation alike: the
person's other devices, which read the file, and a shared page's viewer or a machine, which can't. No
one copy of a page that holds such an image suits both, so the gateway's line says the history changed
instead (`SessionPublisher`, `holdsRetainedImage`), and each watcher reads the page again with the
source its kind reads. The batch's roster line, which carries the page too, gives way to the notice
as well. A reader of page patches (form 4) hears a patch as it is where the entries it
carries hold no such image: it holds the page it read, and the patch names the entries before it by id
alone. So only a change the image is in costs it a page read; a reader of whole pages reads the page
again for each batch whose page holds a covered image. Direct routes carry the file: their watchers are
the person's own devices. What only direct watchers were sent is never sent to the gateway's: a gateway
that watches the conversation again from an earlier update (a host that started again, a conversation
published again) is told to read it again instead (`KeptUpdate.direct`).

A conversation the gateway says another device watches, which this host doesn't publish yet (a launch
whose owner isn't recorded yet, a Fin still pending), is withheld from the gateway and kept aside
(`SessionPublisher.watch`). Its publication is read again only for it, at each of its updates: once it's
published it's watched as the gateway said, and its next batch goes to the gateway's watchers as the
numbered notice to read the conversation again, as they were sent nothing meanwhile and the gateway's
numbering doesn't show it (`#admitPublished`). Before, it stayed silent to them until the gateway next
said what it watches, which it does only when a watcher comes or goes or the link changes.

Nothing of a conversation this host doesn't publish goes to the gateway or to the device's direct
watchers, whenever it stopped being published: not a batch, a move's step, a running call's steps, an
app's hint, what a new link sends again, or what a direct watcher resuming is sent of what it missed.
Each of these is sent to the gateway only through the one check of whether it watches the conversation
and this host publishes it at that moment (`#watched`). To direct watchers, batches and a move's steps
stop at the same check of publication in `SessionPublisher.event`; a running call's steps and an app's
hints go only while this host publishes it (`#directWatching`); and a watcher resuming is sent nothing
kept of a conversation unpublished now, but told to read it again, which asks whether it's published, as
a direct tail through the gateway (`mako:direct-tail`) is. Before, only batches were
checked: a conversation unpublished between the gateway's watches still sent it the rest, and its direct
watchers, devices of the same account, still heard its calls' steps and its app's hints. An update that
isn't sent is still numbered. A conversation that missed a batch while unpublished, between the gateway's
watches or across a new link, sends its next batch as the notice to read it again (`#rereadOwed`), once:
a new link's notice settles it too. One that missed only a move's step doesn't, as a new link sends no
notice for steps alone: the move's next step says where it stands. Before, its watchers missed the batches
in between, and nothing told them. A conversation published after its last batch waits for its next one.

For older journals the owner remembers up to 512 block positions from the pages it served.
Each read checks the current row again. Without a position it checks only the last 80 blocks,
with a 2 MiB budget on disk. No migration or background scan is needed.

A reading page can hold up to 16 opaque image references per call. The viewer recognizes both
Windows and Mac separators and hashes the exact path as the owner spelled it. A visible preview
can fill a reference with verified bytes under the passive limits below. The gallery reuses the
preview while the same owner serves it. A copy shows only references with a matching local
grant. Opening one checks the grant and bytes again without contacting the owner. These reads use
the existing file response and add no fields to the wire.

A parent can also open a local Fin’s reported document, screenshot or PDF when both conversations
are still shared. The recorded notice must match the Session in the parent’s current roster.
The file must be in the Fin’s own evidence directory and match the notice’s SHA-256. A link or a
hash alone cannot read a file. The owner refuses symlinks and hard links for this read.

An explicit open can keep a document, raster image or PDF up to 256 KiB in the desktop’s existing
reading database. It protects up to 64 explicit opens. All opened and passive files together use at most
16 MiB of distinct bodies within the overall database limit. One account and SHA-256 pair stores the verified bytes once across filenames and
Threads. Each reference requires its own enrollment, device, placement, conversation and exact
path hash. A Fin report also requires its producer’s current route and reading copy. Losing either
page removes the reference. Deleting the last reference frees the bytes. Both the activity window
and the copy’s own age limit offline use to seven days. A local hit checks the digest again.

A saved file and the images on older saved pages follow what the owner last said about the
conversation, not this desktop's repairs. When the desktop misses an account update and reads the
listing again, it marks each copy to be checked again with its owner. An owner that's off can't
answer that check, and nothing it said has changed, so its files and older page images still open.
Once the listing says the conversation changed, they wait for the owner again. Each copy keeps the
owner's revision as one short digest beside its own. An older build saves copies without that
digest, so after a rollback and an upgrade a copy can hold none, or a past one. One with none takes
its own revision as the owner's each time the desktop opens its copies, which is what it was outside
a repair. An index of only such copies, which any build keeps up, finds them without reading the
others, so a large or damaged store opens as fast as it did. Once the store has the owner's revision,
if it can't be written to (another connection holds it or pins its log, the file is read-only, the
disk is full or a page is damaged), the desktop logs why and opens its copies anyway, leaving those to
the next open; meanwhile one counts only by its own revision. A past one can't be told from the
owner's: a copy current by its own revision still counts, so its files open as before, but a repair
while its owner is off withholds them until the owner reads it again. The line is `held`, at information
level, while the file waits (busy, read-only), and `failed`, a warning, when it broke (full,
damaged), and it comes again on each open until the copies are given their revision. Only the file's
own state counts as the store refusing: a statement's own error is a fault and is thrown.

A body file that waits keeps serving what it holds. Its maintenance waits for the file as it does
for another connection, and withdrawals (an account change, a device's revocation, a refusal, an
owner's head confirming access) go to the withdrawals file beside it, which hides those copies from
every read. A withdrawal with nothing to withdraw (no other account's copy at a launch, a listing that
keeps every copy, an owner's head with no refusal to lift) writes nothing, so it never closes a store that waits. A withdrawal that file can't
take either, as a damaged page or both files held can make
it, closes the cache for that launch ("Disabled the local reading cache"): the account's listing goes
on without it, and nothing is read from the saved copies. The listing's refusal marks alone only
read, so a moment's hold on the withdrawals file leaves them off until the next listing instead.

An owner's refusal that neither file takes, or that comes while the cache is closed, is kept beside
them in a database of its own (`peer-refusals-held.db`, digests only, like a pending withdrawal), and
the views are told at once. A fault in the withdrawal itself (an error that isn't the file's state)
fails closed the same way: the cache closes, the refusal is kept, and the fault is logged where it
happens, never thrown into the read the owner refused.
Every open reads those refusals first and leaves their copies out of every read (`readable`), so
honouring one needs no write: the cache opens and serves everything else, and the listing marks the
copy refused. It then records them as any other, in one transaction, and takes them from the file;
ones the store can't take yet (both files busy, read-only, damaged) stay held for a later open. An
owner's head that confirms access lifts a hold of its copy that this open couldn't record, so a store
neither of whose files can be written still serves the copy once the owner grants it again. A reason a
later build added retires its copy as any refusal does but marks nothing, and stays in the file for
the build that knows it until the owner's head confirms access, which would lift it there too. SQLite
keeps each hold whole and durable (`synchronous=EXTRA`), two hosts on one folder add theirs in turn,
and the file is capped at 1 MiB, thousands of refusals. A statement on it waits at most 100 ms for
another host's: theirs is one row or one batch, committed in milliseconds, and a holder that's stuck
stops the host for that long, not seconds.

A held file no launch will read may have named any copy and won't mend, so that open lets go of every
saved copy (it's only a cache) and then the file: SQLite says it's malformed or not a database, a row
isn't four strings, its table lacks any of this build's four columns (a later build renamed one), a
directory sits at its path, or another user's mode keeps this one from opening it. One this user's own
mode keeps it from (a restore or a sudo run can leave it so) has its mode changed, and is read again;
still refused, something the mode doesn't show refuses it (an ACL, a Windows DACL), and it goes too. A
held file another host holds past those 100 ms is never damage, whatever its mode: it's kept, journal and
all. One that can't be read for now (that, an I/O error, no memory) is kept, and that launch reads no
saved copy, since any could be refused; the next launch that reads it serves the rest. A store that
can't let the copies go yet reads none of them that launch, and one whose file can't be removed yet
(Windows refuses while another program has it open) lets go of them again at the next open. None of
these closes the cache or drops the desktop's reading. A held file this desktop can't write (a restore
or a sudo run can leave one read-only) has its mode changed, which on Windows clears the read-only
attribute a rename over it would be refused for; one whose mode it can't change (another user's), in a
folder it can write, is written again beside itself and renamed over it. Either way new holds are still
kept and recorded ones still go, except on Windows for a read-only file whose attribute this user can't
clear, over which the rename is refused: the new hold is lost and logged, and a recorded one stays, to be
recorded again by the next open.

What still loses a refusal: a folder this desktop can't write at all and a full held file, each logged
where it happens, and a crash before the hold is written and a rollback to a build before this one,
which doesn't read the file, neither of which can log. A held refusal also isn't tied to a store or a
time: a copied or reset data folder still applies it, and one held while the cache was closed and then
lifted by the owner in the same launch is applied again at the next open until the owner's head
confirms access, as is a recorded one in a folder this desktop can't write. Both err toward hiding.

The first open after an upgrade from a build that kept no owner's revision adds that column, and
every read needs it, so a store that can't be written then (and any store that can't open) leaves
the desktop's cache closed that launch, with a line saying why. The desktop's reading stays, so the
account's membership still gates what it reads.

The compact listing alone cannot prove a file. A settled Thread’s existing passive newest-page
read can also keep up to two recent outputs totaling 16 KiB. Up to 512 additional lightweight references
are kept in activity order. A newer page can replace older passive references. A first local
open can fill a free protected slot without displacing another open file or renewing the
grant. Previews never promote a reference. An already scheduled recheck after a Thread
settles can fill missing files on the same page without renewing or replacing existing grants.
A Fin outside the compact roster needs complete parent evidence.
The owner can confirm a complete, unambiguous Markdown, text or HTML
write already in a full page. For an explicit `show` it matches a completed media entry to the
conversation’s retained digest and includes verified HTML, raster or PDF bytes. After committing the bytes, the reader
can acknowledge up to two recent digests to that same owner for one minute. A repeat can
then carry proof alone. A lost reply, failed insertion or restart supplies no acknowledgement. The recipient checks the page,
length and digest for each reference. It never looks up a file named in prose.

The optional snapshot flag and optional reply field are additive. Older readers omit the flag
and older owners ignore it. No version change is needed. No extra request, backfill or foreground
read fetches these copies. Only a single frame of up to 131,072 UTF-16 code units can carry them. Their
wire size counts against the same background rate. A busy owner, missed delivery, full cache or
expired copy can still require an explicit online open. Larger retained binaries use the existing
signed media route on demand. No signed URL is saved in the reading database. Older owners can
answer ordinary file reads without an output identity. Those reads cannot seed an offline copy.

## When the two desktops never overlap

In Settings → Devices & sync → **Offline reading**, computers that are online together
sync recent shared messages directly. Each computer can read the pages it already received
while the other sleeps. A listed title alone does not guarantee a saved page or file.

**Save recent messages on Mako’s servers** is off by default. This separate option
helps trusted computers catch up when they were never online together.
Turn it on separately on each publishing desktop. It works without a compute plan.
The account service can read the message text and encrypts it at rest. It saves up to
four contiguous pages of 80 entries each, at most 96 KiB per settled, individually
listed Session. Only masked user and assistant text travels. A placeholder preserves
the position of a tool call, attachment or other entry. A Session available only
through a parent, one in transit or an external terminal session still needs its owner.

Check the saved count before putting the owner to sleep. Only acknowledged copies count.
The desktop reconciles a lost reply against the service's receipts. A cutoff at exactly
168 hours since the Session's activity still permits a read. One millisecond later it
doesn't. Reading a copy never renews it. The account holds up to 128 Sessions and 8 MiB
of encrypted bodies. A full account keeps its existing copies until they expire or the
owner deletes them. Turning the setting off deletes this desktop's server copies.
It leaves direct sync and the other computers’ local reading caches alone.

Opening a quiet owner's Session can request a saved tail from a trusted desktop on
the same account. Each answer belongs to one current listing and placement generation.
When the owner publishes its journal revision, the saved text must match it. This
lets a reader detect an edit even when the listing and activity times stay the same.
A refusal closes saved views and blocks new reads until the owner confirms access.
The window reads a single version, marks a truncated tail partial and keeps it only
in the open view. A retained answer grants no action, file access or Fin route. The
existing direct reading cache has its own lifecycle. Without an upload, a current
grant or a compatible service, the window can still show that earlier local copy
or the waiting queue. A sleeping computer cannot supply an unseen edit.

The optional HTTP resource at `/v1/sessions/retained` uses the schemas in
`@mako/protocol/retained-history`. Older desktops send no requests to it and a
404 leaves the existing path intact. No existing link frame or daemon wire changed.
Run `npx tsx scripts/test-retained-history.ts` for disjoint desktop schedules.

## Cloud history beyond the recent window

A paired desktop can ask for an account page of up to 20 backed Sessions in descending
activity order. Ties use the Session ID. Use the returned cursor even for an empty page,
because a withdrawal can hide the last candidates. A second query can name a parent Thread
and Session to page through its local Fins, including the next level of a nested tree.
Recent Sessions can also have a copy. Match them by Session when combining the two lists.
Neither the recent list nor the desktop cache grows with the account's history.

A Cloud desktop reports eligible coordinates on its full inventory, including recent work
so a copy can be found after the desktop sleeps. It sends no title, prompt or local path
to this index. Without a corresponding reading copy, a Session is a gap. The owner checks
up to 32 gaps again after successful sync or on a slow sweep. Discovery needs both a
completed copy and an acknowledged inventory entry. An owner that went offline before
either step must finish when it returns. Earlier versions can still publish quiet project
rows. The optional desktop HTTP resource at `/v1/sessions/history/desktop` and a capability
header on the heads response leave the runtime link and older readers unchanged.

After a restart the owner has no record of what it sent last. While some of its Sessions
are still under review, it adds to what the account holds and withdraws nothing, because the
inventory leaves those Sessions out. The heads response says whether the account's last
inventory from this device finished (`mako-history-complete`). If it didn't, the owner
replaces it whole. Each publication is one line in the `history-inventory` sync area
(`docs/tracing.md`), with rows sent, held, missing and any error. Before this, a restarted
owner with Sessions under review published nothing and logged nothing.

A journal row names the active harness record. A standalone native row names that record
directly. Both read the display entries drawn from the backed record. Only those entries
are available, so a journal can have additional local content. A Mako Thread whose
harness has removed its own file (harnesses clean up old Sessions) is copied from its
journal instead (`packages/sessions/src/journal-copies.ts`): the journal's base, then
its blocks after the base, with any text streamed into each, masked like every copy.
That copy goes only through the history lane, never to originals, so it can't be restored
or resumed. Older Mako Threads are in the history lane too: from their harness file while
it exists, then from the journal.

A closed journal's own backup sits in the device's originals under the record name
`mako-journal`, keyed by its conversation (`packages/sessions/src/journal-records.ts`). It's a
record of Mako's, not a harness's Session. It stays in the originals' scope so it isn't pruned,
but the inventory never lists it, it never gets a reading copy, and the Thread index never names
it. A reader skips one another device listed, and never reads it as a Session. Originals support restoration
and have a separate upload policy. The short-lived copies described above keep their own
consent and expiry.

The host checks the selected Session before and after each slice. It reads the first chunk
and up to two tail chunks, then up to two earlier chunks per request. The continuation
stays in the host with the same enrollment, placement, inventory revision and copy version.
A change ends that read. There is no background download or execution permission.

Run `npx tsx scripts/test-archive-history.ts` for the inventory and bounded read cases.

The owner reuses the report window’s path index when finding older Sessions.
Only missing, published identities require a catalog lookup. An older standalone
Session or nested Fin may need a reading copy even when its parent has no rail
row. Those extra copies share the paced history queue. The owner checks the Fin’s
current parent and Session before queuing it. Repeated status notifications for
the same completed upload do not trigger new full reports.

### Reading older history on the desktop

On a connected Cloud desktop, open Search and choose **Cloud history**. For the current
local project, its menu also offers **Project Cloud history**. The host resolves the open
folder to the same repository and subfolder key used at publication. A matching name or
a path from another device never selects a folder. Use **All projects** for copies without
a repository key. The owner can be asleep. The reader needs an account connection.

For a plain text search of at least two characters, Search also looks through older
copies from this device, then through other devices' older Threads in the account's
Thread index (see below). Each match from another device resolves to the exact saved
copy the account holds before it is listed. Its row shows the device and where the words
matched. Opening it, paging back and mentioning it work the same way as for this
device's own copies. Its device can be off. The project's **Older Cloud copies** button pages through
the same local index, five at a time. A project match needs the exact local folder.
The Cloud history filter searches that index twenty at a time and filters the
account pages already open. Matching labels include the Thread name, project,
device, harness, date and Session ID. Use the time and short ID to tell namesakes apart.

**Show older** follows the account cursor. With a filter, **Search older** looks
through up to eight more pages for a match. The query stays on the desktop and
clearing it shows the intervening rows. There is no background walk of account
history. Other devices can supply a title while a matching recent listing exists.
After that only the account's saved coordinates and device name are available here.
**Fins** lists the selected Thread and Session's saved children. A Fin can have
Fins of its own.
A saved Fin without a repository key can appear under its verified parent
in project results. A Fin with a different key stays out of those results.

Open a result to read saved message text. **Load earlier messages** prepends older text.
Attachments, commands and file links are inert. Reading a copy grants no permission
to execute. **Open local Thread** checks the saved head again and requires an existing
local placement for the same Session. The normal local reader and resume path must
restore any required records before a follow-up can run. Display text cannot start
a replacement Thread, resume a harness or authorize a move.
The desktop keeps what it reads in `history-reads/<account digest>` in its data folder. A
Thread opened again reads only the chunks that changed. A newer version drops the
chunks that only the older one used. A copy is dropped once nobody has opened it for the
sync window, or earlier if it falls outside the 8 most recent or the 64 MB total
(`CopyReaderOptions.keptFor`). Each open still asks the account for the current head first.
The kept chunks only spare a second download of the same bytes.
While Search stays open, the window keeps up to six message views. Returning to a view
checks its exact account entry again without reading record chunks if it is unchanged.
Closing Search discards the views. A changed placement, removed device or gap in account
events can end a search. Refresh to discover what is still available. An older host without
the desktop history method leaves regular Search available.

### How the owner finds a saved Session

The desktop shares one `HistoryIndex` between `QuietSessions` and `DesktopHistory`.
After an acknowledged inventory, it replaces `history-index-v1.json` atomically
with older held Sessions and any ancestors they need. The enrollment and folder
paths are hashed. The only local labels are masked Thread names and project folder
names. A Session title can come from a first prompt, so it stays out of the index.
Renaming a Thread updates the index on the next report without uploading its name.
Nothing in the index counts as evidence that a record can be removed.

`historyAccess` consults the current publication, local execution and generation,
placement, archive state, moves and parent edges for each match. A retired native
row needs the verified kept marker and an exact catalog row. `ReportWindow.historyPath`
can resolve it without making it an upload source. An open or mention also checks the
exact account head for the Session and each ancestor, up to eight Sessions in all.
A missing parent, partial answer, changed enrollment or different owner stops the read.

In the composer, type `@` and at least two characters to find saved copies. The
composer checks the head on send and keeps the draft if verification fails. A mention
in a draft from before retirement can be converted only with the full native identity,
Thread and Session. A saved mention carries an exact reference and a label. It includes
no transcript file. `thread_read` needs that grant in the caller's messages and
rechecks the caller and saved Session around the read. Its `saved` callback uses
`DesktopHistory.reference`. Concurrent reads of the same head share a bounded
slice. Turns, read and search describe that slice only. Export and payload are unavailable.

A mention of another device's copy carries the same exact reference. Each use checks it
against the account's current item and its parents again. A forged reference, or one whose
Session has since moved, reads nothing.

### The account's Thread index

Each desktop publishes one row per Thread it owns, at any age, to the account's Thread index
(`@mako/protocol/thread-index`, `CloudThreadIndex`). A row holds the title, project key, harness,
parent, created and last-activity times, hot or cold, and up to 16 Session coordinates. Its
words come from up to three of the Thread's journals: its last 20 prompts and the final reply
to each. They are read in a worker, newest first, and capped at 8,000 characters. Each text is
masked whole before it is cut (`maskWritten`, `scrubSecrets`, then `redactSharedText`), so a
secret that straddles the cut still matches its pattern. Nothing else in a journal is sent.
The index stores no tool output, file contents or paths.

Rows go from the same full report as the history inventory: this owner's Threads only, never
one under review. A changed Thread is re-sent, newest first, 100 every five seconds in writes
of 25. `thread-index-sent-v1.json` remembers what the account took, so after a restart only
changes go. A Thread missing from two whole reports in a row is withdrawn. An empty report
withdraws nothing. The account refuses a row when another device holds a newer one for
that Thread. The publisher remembers the refusal and doesn't send that row again until the
Thread changes.

Each batch is one line in the `thread-index` sync area. Diagnostics › Sync reads "In the
account: X of Y Threads, Z waiting". Signed out, or while the account's service has no index
yet, the area is held and says so.

`mako:account-thread-index` reads a page for the desk. The local Thread index
(`docs/thread-index.md`) asks the same words behind its own answer (`cloudSearch`), so every
search surface finds another device's older Threads. It takes words, a project key, a
device, a parent or a time, and follows the `next` cursor. Results are newest first and
include each match's snippet. Words match whole words and prefixes. A page is read only
from the reader's own account. An agent can't search the index: it reads another Thread
only through an exact grant in its messages (`thread_read`, `thread_search`).

Run `npx tsx scripts/test-desktop-cloud-history.ts` and `npx tsx scripts/test-archive-history.ts`
for desktop authorization and paging, `npx tsx scripts/test-cloud-thread-index.ts` for the index,
`node packages/sessions/test/journal-copies.mjs` and `node packages/sessions/test/history-reads.mjs`
for journal copies and the kept reads, `npm run test:thread-references` and
`npm run test:thread-history` for mentions, and `npm run test:account-threads-ui` for the mock desk.
