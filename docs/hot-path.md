# The hot path

This page holds streaming, batching and keeping the desk fast. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## The hot path

Token streaming must never re-send the session. The host emits `stream` with
only the in-flight message; `messages`, `tree`, and `git` go out only when they
actually change. A conversation's first change after a quiet frame flushes at
once, and the rest of a burst one flush per frame (`LIVE_FRAME_MS`, 50 ms, in
`contracts/live-conversations.ts`): windows, watching devices and the journal
get the same batches. The frame is the window's paint frame (`StreamFrames`
takes it): on 33 ms the batches beat against the paints, a third of them were
painted over unseen and a word waited longer for its paint. A long answer going
on (past `LONG_ANSWER_CHARS`, 1,500, with nothing else changed) waits up to
`LONG_ANSWER_FLUSH_MS` (400 ms) or a paragraph's end instead
(`conversations/answer-pace.ts`): sent each frame, its batches were mostly
envelope, 156 bytes a token to a phone with 7 of them its words. Status changes,
questions and approvals don't wait for it. A turn's first words (its first
text or thinking) flush at once whatever flushed before them: the turn's own
status flushes had just started a frame, and its first token waited that frame
out, 46 to 51 ms in every turn `npm run bench:vs-bare` measured. A window on the
host's own machine doesn't wait for the batches' pace at all: every paint frame
(`LIVE_AHEAD_MS`, 16 ms) it hears the text that waits for the next batch
(`LiveAhead`, `LiveConversations.ahead`), all of it each time, said of the
revision the last batch made, and draws it over its last block until that batch
lands (`shownBlocks`); the batch then carries the same text to everyone. Nothing
of it is journaled or numbered, no other device, outlet or reader of the compact
form hears it (`windowEvent` in `transport/server.ts`), and a window whose
stream holds more than 64 KB unread is told nothing ahead until it has caught
up, nor is a window that said nobody can see it (`mako:window-shown`, kept on
its stream; a stream that never says is shown, as an older window's is). Only text going on with the last block is said ahead; a new block or a call
waits for its batch, a frame at most. Held to the batches' pace, a token reached
the window 30 ms after the host had it at the median and 400 ms at worst;
`scripts/test-live-ahead.ts` holds the batches to what they were and the
window to its frame. A batch says `activityAt` only when
it moved into another second, and carries a whole value (a control, a request,
a roster) only when its content changed (`sharedFields`); a message whose
record lands on what streamed travels as its frames alone
(`deliverLiveUpdates`). A turn's end reads the harness's record back. The
merge is kept only if nothing changed while the record was read, and an update
still waiting for its batch that adds a block counts as a change, as a flushed
one does: a block the harness sent during the read may already be in the
record, and it would land after a base that holds it too. An update to a block
the merge covers doesn't: the merge takes that block from the record, so a call
streaming its output while a window reads doesn't hold the history back.
Nor does a frame that flushed such an update during the read: a snapshot that
moved only in the blocks the merge covers, however they changed, with as many
blocks, every block past them and everything else the same, is one the merge
keeps nothing of (`movedUnder`). The merge lands on it as it is then: the
call's block keeps its newest output, and the conversation shows the record's
copy of it, as of every block the merge covers, until the next merge. Fenced
on the whole snapshot, a read that outlasted the 50 ms frame while a covered
call streamed never landed (`scripts/test-record-merge-read-ends.ts`). Blocks
may move only under the count the read began with: one a read covers past it,
as the stale-base read below does, was never covered, so a frame that swapped
it is a change.

Saving a request's checkpoint during an ordinary record read or its write ahead
keeps both the checkpoint and the merge. The merge reads no file snapshots.
Every other request field must still match, including status and identity.
Completion and recovery still require the original snapshot.

Stream alignment and fork boundaries share the same shortest edit script
(`packages/sessions/src/stream-merge.ts`). A path can spend at most 2,000
insertions and deletions together. The length difference fixes how many
more of one than the other it must spend. Each round saves only positions
that can still finish within both budgets, keeping the same tie order.
After 128 edits, a hard case can also stop if the first 2,000 record units
cannot find enough possible partners even ignoring order. The estimate
counts both ways events can match and ignores a tool call's scope. Extra
possible matches just keep the search going. The record stands alone
when no path fits, as before.

A batch that withdraws blocks takes what the base and each binding cover down
by the ones it withdrew under them (`withdrawnUnder`, from the indexes
`deliverLiveUpdates` names): left where it was, the count hid the blocks that
moved into their places, an opening notice for good and the next turn's
prompt until that turn ended. A block said once the session is quiet, after a
read whose record already held it, stood past what the record covers, so it
showed twice: in the base and after it. The base is that read, so it holds the
block: a window's next refresh aligns the blocks past the covered count with
the base's tail, from the last covered call or the prompt, and covers them up
to the first the base doesn't hold as the same entry, by the base and the
record alike (`heldByBase`). Nothing is read for it and nothing is awaited
between the check and the cover, so a block said meanwhile is never covered
unchecked; one the base doesn't hold, such as a note Mako gave, stays after
the base, and the blocks before it are covered all the same
(`scripts/test-record-merge-pending.ts`). The alignment leaves out what a
harness declares only its stream keeps: a merge takes such a block from the
stream with no mismatch, as it does a stopped turn's calls, so with the
declarations a late call no record held read as held, and a base without it
hid it. The duplicate goes only at that refresh, a window's read or the
background sweep of journals (`settleBases`), not as the block arrives in a
window already open; the record entries the cover pairs were reported as the
record's own by the merge that read the base, so the cover reports nothing of
its own. A refresh that finds a read of the record in flight leaves the cover
to the next: covering under that read changed the conversation it read, so
its merge never landed, and a compaction recovery's deadline read, which
covers every block itself, waited 30 s for its next try
(`scripts/test-compaction-reconciliation.ts`, `window-read`). Every read is
begun by a refresh that found none in flight and covered first, unless it's a
completion's or a recovery's, so the cover lands at the latest with the first
refresh after the read in flight ends. The base can't tell a block from one said in its place, though: a
batch that withdraws an answer the base covers and says another left the base
holding the one withdrawn, shown with the new one after it, and no refresh
merged while the new one stood past the count. The host marks such a batch
(`withdrawnUnderBase`), and while the mark stands and a block stands past the
count, a refresh reads the record: what the record holds past the count, up
to the first block it doesn't (a note Mako gave, a person's message to a Fin, a
stopped turn's late call), is covered with the merge, and the rest stay past
the count, as `heldByBase` leaves them. The merge holds the whole record, so
while a block stays past the count it lands only if the record holds nothing
past what it holds of the blocks: a call the record holds after a note Mako
gave would be in the base and past the count, shown twice, whether the stream
said it in the same batch or says it later. While the record holds none of
them, or holds more past one it doesn't, nothing merges and the next refresh
reads again. That is one record read per refresh, shared by the windows
refreshing at once, only between such a batch and the merge that clears the
mark, or the next turn's end; an ordinary refresh never reads for it. A first
block past the count that its harness declares no record holds (an opening
notice, a person's message to a Fin) keeps the count where it is for good, so
nothing is read for it then. One no harness declares, such as a note Mako gave,
is read for at each refresh while the mark stands, and the block withdrawn
stays shown until the next turn's end. The mark is the host's alone: a host that
restarts before the merge shows the withdrawn block until the next turn's end
merges the record.

A pinned view can outlive its journal. While making a history page the host
keeps the last row it parsed from a closed journal. Checking a tool's size,
cutting its preview and reading its media can then share one read. The host
drops that row when the synchronous walk finishes or throws, so the view's
entries can still be collected and the read connection can close.

The conversation's history page the merge makes (`base`, up to 512 entries) is the
page before with the turn's entries added: a window or another host over a
direct route that reads page patches (live form 4, `BASE_PATCH_LIVE_FORM`)
hears it as what changed (`BasePatch`, `basePatchedLiveBatch`): the index from
which it keeps what it holds, the entries from there on, and the ids of the
entries it keeps nearest there, which it checks (`applyBasePatch`). A reader
whose page differs reads the conversation again. A reader of form 3 or less
hears the page whole, as before. A page that can't go whole (its entries paged,
as a long conversation's are once a sweep passes, or more than 512 of them) goes
to those readers as the notice that the history changed (`historyChanged`); a
reader of form 4 hears what changed of it in the notice's place, where only
entries the batch can carry changed. Its entries are compared by identity alone
(a refresh keeps each one it didn't change as the one held), so nothing paged is
read back and no long page is compared field by field; where what changed
reaches into paged entries, or the patch is over the size every line keeps to
(`liveLines`), every reader reads again. Before, a read of the record while the
conversation was idle (another device's offline copy takes its newest page
within 10 s of a turn's end) moved such a page by the turn the record gained,
and every window, the owner's own included, read its whole window again: 2.4 to
3.3 MB of a watcher's reads in a two-round scorecard run on one computer
(`scripts/test-paged-page-patch.ts`). The gateway's link carries page patches
from link version 45 (`BASE_PATCH_LIVE_VERSION`): a client of the gateway says
the newest form it reads (`LIVE_FORM`), the gateway tells the owner the form every
watcher of the conversation reads, but never past what the owner's link carries
(`linkLiveForm`), and the owner sends each update in the newest form it has that
fits and that form takes (`writtenFor`, as over a direct route). One watcher of
an older build makes the pages go whole for every watcher while it watches.
Before this, a watcher's every page change crossed the gateway whole: over 30
turns between two computers, 9 to 10 whole pages were 711 to 937 KB of the 1.47
to 1.69 MB a watcher was sent. While the gateway watches a conversation, an
update kept for its next link holds its compact line and the one its watchers
read as it came, never the event, and its whole line only while a watcher it
went to reads only that (or it has no other they read); while only direct
watchers do, it holds the one line they were sent. Kept whole as well, a turn's
end at a 170-turn history was 342 KB twice over beside its 16 KB patch, about
1 MB kept per conversation; once no watcher reads only the whole line, the ones
kept for it go too (`unreadWhole`). A link whose watchers read less takes the
newest of those they read, or, where it reads none of them (a watcher of an
older build joining mid-turn), reads the conversation again; and one that
missed more than was kept reads it again rather than take a patch on a page it
may not hold (`scripts/test-account-threads.ts`). A
batch's forms are each written when a reader of that form first asks
(`encodeRuntimeEvent`, `payloadFor`). A paged window, which read everything it
held again for every page change (9 of a watcher's 12 reads in six turns), now
takes the new page into what it holds (`splicedBase`, `splicePage`): its earlier
entries stay, the page's replace the rest from where it began, and its view and
page start stay, so its earlier pages read back from the same places. It does so
only where the read would show the same: it holds every live block from the
page's covered point on, the page is of the same history and begins within what
it holds, and no turn it let go of changed.
Anywhere else it reads again (`base-changed`). An entry it took in this way that
its view never held reads a current view before its original bytes are read
(`viewSpliced`). `scripts/test-live-base-patch.ts` holds both. On the
renderer side components subscribe through selectors, so a token wakes the one
turn rendering it — not the rail, the stage strip, or the titlebar's readings.

When a reader returns to a released turn, a local window asks whether the host still holds
the same view at the same revision. If confirmed, it reads only that turn’s range. Other
released turns stay cold. A changed revision, a missing view or a batch merged since the
capture requires a new snapshot because a retract can shift entry positions. Remote
windows keep the snapshot read to avoid another round trip for a small window
(`scripts/test-transcript-residency.ts`).

A history reply can carry thousands of requests and earlier request IDs.
When a list exceeds the budget for encoding a value whole, the host groups
adjacent entries under that same budget and streams any oversized entry
separately. This saves an encoder call per row while keeping the same
frame size and cursor rules (`scripts/test-live-history-paging.ts`).

**The page subscribes to the host's events once** (`getMako().onEvent`,
`src/lib/bridge.ts`). On Electron the preload passes the host's JSON text
through the context bridge on a fixed event channel. The page decodes it once,
so Electron avoids copying every field of a large Git status between worlds.
The page uses the original object subscription when the preload lacks
`onEncodedEvent`. Direct callers of `window.mako.onEvent` still get objects.
This changes only where the desktop decodes events. The host wire and call
replies stay the same. Every listener in the page shares that
one subscription, hears events in the order it subscribed, and a listener that
throws is reported without keeping the event from the rest
(`scripts/test-bridge-events.ts`).

**A hidden window draws nothing, so it does nothing for drawing**
(`lib/window-shown.ts`, `state/window-hidden.ts`). While
`document.visibilityState` is hidden (minimized, hidden, another Space) a
window still takes every batch in, so its revisions stay continuous and
nothing is read again when it's back, but the conversation on screen isn't
projected (its projection stays the object it was, `undrawnWhileHidden`),
text said ahead is dropped, and every clock that only ages a label is gone,
timer and all (`everyWhileShown`: the second clocks, the rail's and the
tabs' minutes, the wait and quiet clocks, the layout watch, the transcript's
second's row check, the composer's minute asking which account has room). It tells its
host, which sends it no `live-ahead`. A page that starts tells its host where it
stands, shown or not, since a reload keeps the window's stream: a page reloaded
after its window had hidden once assumed it showed, said nothing, and heard
nothing ahead again, so a long answer painted once a paragraph. Shown again, it tells the host, draws
the conversation once from what it last drew (`drawUndrawn`) and reads each
clock at once. `test-window-hidden.ts` holds a hidden window to no
projection and no tick. When only text, revision and update time change, React's
`useAcp` selectors wait for the next other change or for the window to show.
Direct subscribers still hear every batch. A permission or status change in
the same batch wakes selectors immediately. The test checks the same state on return as a window that was
visible throughout; `test-window-shown-host.ts` holds the host's side. Text
said ahead of a conversation that isn't on screen sets nothing either, and
what follows only the rail's facts of the live store (which folders run,
what's on screen for notifications, the first-run agent) hears the rail's
store, not every batch. Fin rows read their roster, opening route and menu
from that store. A local Fin without a live Session or native path also
follows its saved Thread in the catalog, which can change independently.
Opening a Fin still resolves its destination at the time of the click.

Each Thread row selects its final highlight. A draft keeps its highlight,
then an opening or viewed path takes precedence over the active tab.
A folded row matches any saved Session it contains. Entering or leaving
the viewer therefore changes only the rows gaining or losing the highlight.

Chromium hides a page when macOS says its window is occluded, but macOS
doesn't say so of a window wholly under another of its own size: a
maximized desk under a maximized editor still reads `visible`, and with a
Fin working it drew its marks, spinners and shimmer every frame, 12–15% of
a core in the GPU process and about as much in its renderer (`npm run
audit:desk -- --phases gpu`). On a Mac the desktop app reads it itself
(`electron/window-cover-electron.ts`): while a desk window shows without
focus, `mako-sleep-watch --covered` reads where the app windows above it
are once a second, by bounds and level only (no permission), and the page
hears `window-covered`; covered, the animation gate
(`lib/visible-animation.ts`) rests every mark at once. On blur, Fin gestures and glints,
the Shiver card's text shimmer and its working bar sweep rest even in view.
Status labels, counts and bar widths keep updating. Focus brings visible
marks back onto the shared clock when motion is allowed. Spinners and other
progress indicators in view still move beside an editor on a Mac. Where
nothing says whether the window is covered (Windows, Linux, the browser, the
phone, or a Mac whose helper is gone: `covered: null`), the gate falls
back to a stand-in: two minutes with neither focus nor a pointer, key or
wheel in the window, the marks stand on a still frame, and the first focus
or pointer over it moves them again. Clocks that age labels keep running in
a covered window; only motion rests. A loading bar's glint (`Skeleton`,
`.skeleton::after`) is on the same gate as the spinners, so a placeholder
left on screen in a hidden window draws nothing either. `npm run test:window-cover` covers a
window with another app's of its exact bounds and holds what the page hears.

What the GPU process holds is read by `npm run audit:desk -- --phases layers`:
its footprint, Chromium's memory dump (shared images, the display's swap
chain and render passes, the renderer's tiles by layer and those freed but
kept), the page's composited layers with the reason for each, and what
paints each second. A plain Thread holds about 80 MB. The working Apex held
about 550 MB. Two causes in the page: the moving marks' badges drew whatever
was painted after them into layers of their own (fixed by giving a moving
mark its own layer, `index.css`), and the shimmer repainted its rows (now a
compositor crest). The rest of the gap is Metal memory Chromium doesn't
name: 8 MB blocks the OS counts as the GPU process's (`footprint -v`), none
on a plain Thread and 43–45 of them on the working Apex (about 350 MB), with
Skia's Graphite or Ganesh alike, and fewer when another page drew in that GPU
process first. Compare footprints only between runs of the same phases, each
the median of several, and read the memory dump for what a change moved. `--phases windows` prices one more desk window: a hidden agent view,
or a second window of the person's.

Four rules hold this together, and each has a specific failure it prevents:

- **Select the narrowest slice.** `useSession((s) => s.meta)` in the transcript
  re-renders the whole list whenever a token count moves. Take `s.meta?.cwd`.
  A selector on `useAcp` runs on every streamed batch of every conversation,
  so the rail's rows read `useRailAcp` (`railAcpStore` in `acp-state.ts`): the
  same state, said only when a fact a row shows moved. What's derived from
  every conversation (`selectAcpPresence`, the Fin indexes) is kept across the
  batches that move none (`railDerived`, `sayings`), and a list of
  conversations goes in as one change (`admitAcpConversations`). The rows
  of a Fin roster share one lookup of the first conversation key per Thread
  (`childConversation`) and the first saved Session per Thread in each
  catalog (`savedFin`). The active Session still wins and each row reads
  its conversation from the current list. Compact roster patches already
  share unchanged entries with the previous roster. `reconcileRoster`
  skips those entries, compares replacements even when their timestamps
  match, and builds a lookup only when keys move. The Overview groups the
  Fins in one pass. The composer and transcript share the roster's
  questions (`personAsks`), and the transcript indexes decisions and
  answers once per roster. Each wake keeps its report rows until one of
  their questions, decisions or answers changes (`wakeReader`).
  A transcript's rows read their
  own conversation through `useAcpConversation`
  (`keyedSubscriptions` in `store.ts`), which another conversation's batch
  doesn't wake, and find a turn's request with `requestOf`, a map made once
  for the requests as they stand; what delivery and recovery read of the requests is kept per list too
  (`deliveryOf`, `candidatesOf` in `prompt-delivery.ts`), and which requests the transcript holds is read from the
  blocks a batch changed, its head taken from the list before (`userTurnsOf`): on a 13,000-block Thread those reads
  were 1 to 1.4 ms a batch at the median and 16 to 88 ms at the 95th percentile, and are 0.15 and 0.8; the maps a row is handed from the requests
  keep the values that say the same (`keptEntries`).
- **Reconcile message identity** (`src/lib/reconcile.ts`). The host rebuilds
  the entire message array whenever a tool returns, so every object arrives
  new; without reconciliation one tool result re-parses the markdown of every
  turn in the session. Entries that are the same objects are told so by
  identity, and only ones read again are compared, field by field: a message
  and each kind of block have a comparison for every field they have, and
  `test-incremental-projection.ts` has an edit for each that must stop reuse.
  A field added to one fails that test's compile until it has an edit, and
  the edit fails until reconcile compares the field, so a kept message never
  hides a change a fresh projection would show (a call's title or kind, a
  result's media, an event's body, a text's phase). A field's value is
  compared by its own keys, in order, and what each holds (`sameExact`):
  equal only where `isDeepStrictEqual` and JSON both say so, so a key set to
  nothing isn't one left out, `-0` isn't `0`, and the same keys in another
  order differ. Beyond plain JSON values it is neither: two Maps, Sets or
  Dates have no own keys and compare the same, and a prototype isn't read.
  When only the last text entry changes, `continuedReply` copies the last
  block and updates its stream ranges for Show original. A turn can have
  hundreds of calls before those words. Drawing them all again and comparing
  their results on every batch takes time away from typing. The desk still
  groups the updated messages. A changed earlier entry, a new phase, a change
  of status or adding or removing a viewed origin takes the usual path.
  That path re-projects the tail from its last turn's start (`projectLive`), through a
  change of requests or status too, where the prompts they name stand. It
  keeps the messages before the tail by where each message it drew starts,
  so a tail no live block opens (a saved prompt whose answer is live) keeps
  the saved history before it. Its exchanges are grouped again from a
  prompt before the tail, and the exchanges before that prompt stand as they
  were (`regroupedExchanges`). The last prompt before the tail is passed
  over, clean or not: a direct exchange after it doesn't take grouping on,
  so the exchange before it can still read the notes the tail adds (its
  limit lines give way to a move, `foldLimitMoves`), and it is folded again.
  Grouping starts at the nearest prompt before that one that took no notes
  from before it (notes it opens with, a cause it folds), found in one pass
  back over the exchanges and messages. All the messages are grouped, as a
  fresh projection groups them, where a steer from that prompt on is to an
  earlier one, where a placeholder of a released turn lies between, and
  where every prompt took notes from before it: every prompt of 3,000 turns
  folding a cause nothing answered costs about 4.5 ms an update. A note of
  the newest turn drawn as a new object (an event amended under its id)
  reads as one from before every prompt too, and groups everything, about
  3.3 ms an update at 3,000 turns.
  Each prompt and note is classified once a message
  (`continuations`, `noteKinds`), each setup note is placed once, and an
  exchange whose fields are all the same is the same object
  (`sameExchange`). Streaming the last answer of a 500-turn conversation
  regroups 10 messages an update, as many as for 50 turns, and reads none of
  the turns before the last three (`test-projection-tail.ts`). A
  conversation that isn't shown isn't projected at each batch: what it last
  drew waits (`behind`), and opening it projects from that, so an open costs
  what its batches changed and every turn before them is the object it was
  (`test-warm-open.ts`). Opening one this window holds reads one snapshot,
  its own (`acp.openThread`), never its owner's as well; one it holds nothing
  of is read at its newest page, and a place a pane was reading further back
  is read after that page is drawn, in one read (`loadEarlierLive`).
  A long Fin can have more receipts than fit beside its newest page.
  `readHistoryParts` accepts snapshot frames of up to 524,288 UTF-16
  code units. It uses the first frame’s actual length to ask for the
  following parts. Older owners ignore the offer and older readers still
  receive up to 262,144 code units per frame. When the host can see
  that the next part is short, it reports the total length so the reader
  can stop asking for parts beyond the end.
  A desktop keeping a copy of another device's busy Thread reads only
  the newest page on each change, plus pages it hasn't saved yet. The
  owner proves the saved older pages are unchanged, including when a
  resumed Thread's newest page still reaches into its native history
  (`docs/peer-reading.md`, "Following a head over the native base").
  Without that proof each new head restarted the copy, and a Thread
  that changed every ten seconds re-read the same older pages forever.
  The owner answers each such read at the cost of the page, not of the
  Thread: a view keeps what its last page counted of the blocks before it
  (`countedBefore`), and the next revision's view counts on from there;
  the few requests a window reads trimmed are found once per list
  (`shownRequests`); and a page of plain JSON under 64K characters is
  framed by `JSON.stringify` rather than value by value (`wholeRoom`). On
  a copy of a 19,772-block Thread a streaming head read went from about
  4 ms and 1.1 MB of garbage to about 1 ms and 0.5 MB.
- **History crosses between devices as what changed.** Even proved, the
  newest page itself (about 200 KB of JSON, 64 entries) went whole on
  every change, and a window showing another device's Thread read its
  snapshot again on every gap: one Mac took in about 25 GB a day from one
  other desktop, frames of 100 to 250 KB each. A host's account session now
  asks for `mako:live-read` answers packed (`transport/history-packing.ts`):
  zstd, and for a newest page zstd against the last newest page it read of
  that conversation (`HistoryPack.base`, its SHA-256), so a page that moved
  by a few entries crosses as those entries. On real pages from another
  desktop, plain zstd took a page to a third and against the page before
  to a 58th. The reader checks the plain text's SHA-256 before anything
  reads it. Both ends keep the bases zstd-compressed, at most 4 MiB each
  across every conversation, a reader one per kind of read and an owner
  three per reader; losing one costs one plain-zstd frame. An older owner
  or a browser gets and gives plain JSON as before.
- **Long lists are virtualized, long content uses `content-visibility`.** The
  rail isn't windowed: it draws only the rows of open folders, a few per
  folder behind "More" (`FolderSection`), and a closed folder's rows aren't
  in the page; transcript turns and
  surface-panel rows carry `.contain-turn`. Timelines above 40 turns or 120
  messages and calls (a few prompts can hold thousands of calls), and
  navigators above 100 prompts, additionally window measured rows; a timeline
  stays windowed while it's shown. Its rows are measured to the fraction of a
  pixel they're laid out at, and the crossing puts the scroller on a whole
  device pixel through an unread row's estimate, so a reader's text crosses
  into a window without moving: rounded, it painted a pixel lower on a 1×
  screen. A window keeps two turns mounted each side
  of the pane, and each of those is skipped, at the height it was laid out at,
  until it's read (`data-sized`). A row measured before stands at that size
  again, for the window's life and across a reload (`RowHeights`, twelve
  conversations in `localStorage`, a row dropped when what it holds or the
  window's width changed), and one never measured is estimated from its
  words and calls at the pixels a character has been taking in this window,
  not at one constant: scrolling a 300-turn transcript end to end corrected
  its column by 243,000 px with the constant, and by nothing once measured
  (`test-row-heights.ts`). Below the window, an open draws the turns
  that fill the pane and a pane's worth above them before it paints, and the
  rest in idle moments (`FIRST_TURNS`); the answers of turns about to mount
  are parsed ahead in the prose worker (`warmSettledProse`), a text block
  at a time as a reply's parts draw them (`drawnProse`), so mounting one
  builds elements from a tree and parses nothing. A drawn answer's elements are kept by its text for when it mounts
  again (`settled-prose.ts`), up to 800,000 characters: they hold about 40 bytes of heap a character, so the bound is
  characters, not answers (`docs/public-audits/2026-12-22/caches/desk.md`). A row coming in restyles itself, never the
  page: no `group-has-[…]`, whose universal last part restyles all of `main` for
  any element added, so write `[.group:has(…)_&]:…`
  (`check-sibling-selectors.mjs`, in lint, refuses a `:has()` with a universal last part). Its mounted rows are also held against the
  virtualizer before each paint (`row-check.ts`), so an observer that goes quiet
  never shows, and a correction it didn't report is logged with what was found
  (`Transcript row corrected` in the host's log): the rows something changed
  in for that change, and every row when rows come or go, the reader scrolls,
  and each second, since a stream changes one row a frame apart and reading
  every row's box for each was its cost. What a pane is reading (the report
  memory cleanup and bookmarks go by) is set up once per pane and said on the
  reader's input and when the turns on the page change, at most once a second
  while a followed answer grows: nothing measures the page for a streamed
  frame but the end being followed. That holds for the `scrollend` each of the
  transcript's own follow scrolls ends with too, which until 2026-12-20 asked
  for the report at once, about 10 a second while an answer streamed. A
  followed end within a pixel of `scrollHeight - clientHeight` is the end: on a
  dense display the offset stops on half a pixel and the height is rounded, and
  read as past its end, each paint of a streaming answer stopped the scroll
  for Safari's shrink fix (`settleShrink`) and set it back in a frame of its
  own. A conversation keeps at most 24 MB of
  finished turns (`CONVERSATION_MEMORY` in `live-residency.ts`), the one being
  read included: what's on screen, near it, read in the last minute or still
  at work stays, and the rest come back as the reader nears them. A
  conversation the window only lists keeps its requests' states, senders and
  times but, past its newest four, not an answered message's words or the
  Fins' reports a digest carried (`listedRequests`): opening it reads them
  again. On a desk running for days, 41 conversations' requests held 50 MB. Preserve
  prompt identity, prepend anchors and complete answer-copy data. Only actual
  user scrolling may release follow mode; virtualizer size adjustments must not.
  The transcript reads input on its own scroller. A window-wide gesture
  cannot tell it whether the reader moved the transcript, a code block or
  the Shiver card's list. A wheel stays with the inner list until it settles
  or the transcript itself starts moving. A deliberate upward move of 24 px
  (`LEFT_END`) lets go. One running total counts consecutive wheel travel
  even if a stream catches up between steps. Reversing direction starts over,
  so fingers at rest can jitter without letting go.
  Downward movement follows again at the actual end, within a pixel for
  rounding. The 96 px margin only controls when Jump to latest appears.
  Its transition reverses from its current position and only fades under
  reduced motion. A key can come up before the first scroll. A touch can
  keep moving after the finger lifts, even when the row the finger first
  touched has left the window. Listen for that lift on the original target.
  Movement stays the reader's through momentum until `scrollend`, with
  `INPUT_SETTLE_MS` of inactivity covering input that moved nothing and
  browsers without `scrollend`. Otherwise the next layout shift would read
  as the reader's. Focus resting in a turn keeps that turn, and only a selection
  or moving input postpones what's released. `test-follow-ui.mjs` holds all of it
  through bursts of reports on every form. So a UI check that brings something
  in the transcript into view to hover, press, read as drawn or picture it does
  so with the wheel (`wheelIntoView`, `wheelUntil` in
  `scripts/lib/test-window.mjs`): moved by script (`scrollIntoView`,
  `scrollTop`), the transcript still follows its end and goes back there at its
  next change, from under the pointer (#1974). A message the person just sent is
  placed 24 px below the pane's top with its answer growing under it
  (`sentTurn`): still the end being followed, over room kept after the
  column (`data-send-room`) that is as tall as it takes and shorter by every
  line the answer adds, so nothing moves while it fills, and once the turn
  fills the pane the room is nothing and the end is followed as ever. The
  room isn't kept past the transcript being shown. Under a finger the end
  waits for it to lift, and a `scrollend` there (the browser sends one for the
  page's own writes too) doesn't end the gesture;
  `test-follow-ui.mjs` holds the follow on the desk, in a laptop's browser and on a phone, and
  `npm run mobile-behavior` measures the phone's scrolling in WebKit and the iOS simulator. On phones Back, Forward and a swipe back restore the reading position from that visit in the
  page's bounded pane memory. The history entry holds only a visit ID for this purpose. The account, browser
  device, Thread, Session, owner stream and conversation must all match. A fresh link or reload starts at
  the newest turn. A Thread freshly opened paints its newest turn at the end and nothing moves it after: its
  entrance (`animate-thread`) only fades, since a 4 px rise read as the
  transcript settling late, and a windowed one opened again places its rows
  at the sizes they last measured (`measuredRows`), since the virtualizer's
  own measurements land a frame after it paints and jumped the newest turn
  48 px; `test-phone-open-ui.mjs` holds both. A Thread's transcript whose
  code is here draws without a Suspense boundary (`chunks.ts`): React holds
  a fallback it showed for 300 ms, and every cold open waited that long. One
  opened with nothing of it on the page (its first open, or after a reload)
  shows the transcript's loader (`TranscriptLoading`; in a laptop's browser the
  desktop's own `ConversationSkeleton`, in the transcript's column) over its still-empty
  transcript until its turns arrive, never an empty column under the bar: the
  transcript stays mounted under it, so the turns land at its end as a held
  one's do (mounted only once they'd arrived, a 260-turn one jumped 48 px).
  `test-phone-open-ui.mjs` reads every frame for it, a Thread and an Apex,
  cold and warm, on a Mac and on a machine. It judges each open by what the
  page did, not the wall clock: a held one paints its newest turn in the
  first frames after the tap, a read one asks its owner at once and paints in
  the frame after the answer (or after its transcript mounts, when its code
  comes later: the dev server's and the network's time, not the page's), and
  the main thread's CPU time (CDP
  `ThreadTime`) stays within 400 ms held, 700 ms read. A shared runner stops
  a renderer for seconds at a time: a cold Apex open read 2,745 ms beside
  twelve opens at 409–515 ms, the same as stopping its renderer for 2.3 s
  here, while its page needs 850 ms at six times slower CPU. The Thread's
  screen opens its conversation as it mounts (`useOpenConversation`), beside
  the transcript's code, not the transcript once that code is here: opened by
  the transcript, a cold Apex open asked its owner only once the code had
  arrived, 42 frames after the tap on a loaded runner (#2077's run).
- **A snapshot can finish a link.** The turn waits for its next draw only while both versions of the
  answer are streaming. A settled answer has no subscription to new words. A longer snapshot on reopening
  used to leave a cached prefix on screen for up to a second, even after the full text arrived.
  A stream ending with new words also needs its final Markdown parse at once (`test-stream-pace.ts`).
- **Streamed prose is throttled, not debounced.** `useStreamedText`
  (`use-live-answer.ts`) paints through `StreamFrames`
  (`src/lib/stream-frames.ts`): the first token of a burst at once, then at
  most every 48 ms for a paragraph (`STREAM_FRAME_MIN_MS`, three of the frames text
  is said ahead on: each paint is a commit, a layout, a paint and a frame the GPU
  process presents, and every 32 ms cost about a fifth more of the app's CPU),
  up to 90 ms for a long piece, by how much
  a paint parses (`streamFrameMs`, about 1.2 ms per 1,000 characters). A
  reply being written reads its words from its conversation itself, outside
  React, as each batch and each line said ahead lands: a paint renders that
  prose alone, never the turn or the timeline, so a word is drawn a frame or
  two after the window hears it however long the answer has grown. The turn
  around it is drawn again once a second while only words arrive
  (`ExchangePacer`, `STREAM_PACE_MS`), and at once for anything else. Words
  once reached the page only through the turn's draw, which a long answer
  paced at 400 ms: a long answer's prose was drawn 57 ms after the window was
  told of it at the median and 368 at the 95th percentile, against 29 and 44
  now (`npm run bench:window`).
  A pending frame survives further tokens (cancelling it per token would
  never fire under a steady stream). Only unmount stops it, and stopping must
  forget it was pending: StrictMode's simulated remount once ran that cleanup,
  re-ran the scheduling effect against a ref that still looked pending, and
  every answer sat on its first character until the turn ended ("I", then the
  tool rows). `test-streaming-markdown.ts` holds `StreamFrames` to both, and
  `test-workspace-ui.mjs` streams a reply and requires the prose to catch up
  while the turn is still running. What a paint brings is drawn as it lands,
  in full colour, the way a terminal prints it. Until 2026-12-20 it was
  revealed at a steady pace and faded in through CSS custom highlights moved
  on every display frame: a streaming answer asked for every frame (121 main
  frames a second on a 120 Hz display), repainted its region 62 times a
  second, and that alone was about a third of the app's CPU while an answer
  streamed at 50 words a second (`docs/public-audits/2026-12-20/streaming-cpu`).
  Drawn as it lands, a paint is the only frame a word costs.
- **A paint reads what it added, not the answer.** What a streaming answer
  draws (`streamingMarkdown`) and where its parse may be cut (`streamPieces`)
  are read line by line, and a line reads by the lines above it alone, so one
  answer's readings are kept between its paints (`StreamCuts`): a paint reads
  the whole lines added since the last and its unfinished last line. Read
  whole each time, a 200 KB answer cost 1.8 ms a paint in those two scans and
  a whole stream of it 67 times what it costs now. The checks that a text
  goes on from what was drawn of it (the pacer's `answerGrew`, the prose's
  own words, the growing code block) compare the two heads as strings
  (`startsWithText`): V8's `startsWith` goes a character at a time, 350 µs on
  150 KB against 5 µs, and the prose's check runs on every batch and every
  line said ahead. `test-performance-budgets.ts` holds both, and
  `test-streaming-markdown.ts` holds the kept readings to the whole ones on
  every prefix of answers built to change them.
- **A growing table can reuse its body rows.** When the last worker parse was
  one table with a body and the answer adds whole lines starting with a
  pipe, `growingTable` sends the same header and delimiter with just those
  lines. The Markdown parser still decides column alignment, escaped pipes,
  inline links and citations. The page shifts the reply's source positions
  by the omitted rows and joins the bodies before the usual React render.
  For one table the renderer copies the elements, properties and child lists
  that URL and preview handling can change, sharing text and positions.
  Rewrites, possible definitions and other blocks take the whole parse.
  The worker queue and cancellation still belong to the prose owner. A
  settled answer always reads the whole source again. The differential
  tests in `test-streaming-markdown.ts` include positions and check that the
  tree still on screen is untouched.
- **Heavy content is made once, off the page.** A code block's tokens come
  from a worker and are kept by language and source (`codeHighlights`), so a
  block mounting again draws its colours in its first render and an answer's
  blocks colour a frame apart, not in the tick it settles. An opened Edit or
  Write reads its lines once per content (`editLines`) and draws 400 of them,
  the rest on "Show all", a part at a time as each nears the viewport: every
  line is four elements, and a 5,000-line Write was 25,000 in one click.
  `test-render-caches.ts` holds each to once.

The rail bounds mounted rows through folder pagination and an explicit search
result cap; it never renders the full catalog. It still reads every listed Thread (up to the list's cap) on each
change, so each read is made to cost a lookup for a Thread that didn't change: a catalog row that only grew, as a
Fin's does each time it writes its transcript, goes into the list in its place without the list being observed,
sorted and checked again (`grewInPlace` in `threads.ts`, held by `test-rail-ref-growth.ts`); what the rail reads of
a row (its archive and identity keys, its times, whether a conversation reads it) is kept by the row object, which
an unchanged row stays; and a Thread nothing marks and no conversation reads rests idle without a status read
(`restsIdle`), with no entry in the rail's status records (`test-rail-ref-caches.ts`). `npm run bench:rail-scale`
measures it at 5,400 Threads, `npm run test:rail-scale-budget` fails over budget, and both fail unless the rail
after its changes draws what the same world read afresh draws. A virtualized list takes its rows
from `useVirtualRows` (`src/lib/virtual-rows.ts`), which hands the component the
rows in view and the list's height as values. react-virtual's `useVirtualizer`
has the component read them off one mutable object, which the React Compiler
cannot memoize, so lint reports every component calling it. Only the
transcript's timeline still calls it, for `directDomUpdates`.

When a native record moves, `acp.bindThreads` follows it only after its old path leaves the catalog.
A single record update rules out unrelated Sessions before looking up paths. On a relist only
Sessions that need a replacement enter the lookup by harness and native id. The first
record still wins when several stores share an id. Only a possible move needs the set of paths other
live Sessions already claim. `scripts/test-thread-moves.ts` counts reads in both cases.

Native JSONL files can contain multi-gigabyte tool output. Readers must cap one
record before retaining it, skip into a tail from the next newline, and collect
bounded chunks before one final concatenation. Never carry `Buffer.concat`
through a loop. Catalog scans use bounded concurrency, and provider metadata
queries select only the native session IDs being peeked rather than hydrating a
whole provider database. A file that grew reuses its cached ref only when that
ref already has a title and a model; a session captured before its first prompt
(Codex writes `session_meta` first) is re-read, and providers with a separate
title store (`refine`: Codex's state database, Claude's appended `ai-title`)
update the reused ref. While watching, followed and recently updated files are
stat-ed every 15 seconds so a missed watcher event cannot leave a row at its
first kilobytes. `test/catalog-growth.mjs` covers these.

A write refreshes one file unless the provider's `rescanRoot(path)` says the
path belongs to a shared database (Devin's `sessions.db`, OpenCode's, Cursor's
desktop `state.vscdb`); Cursor's SDK and `cursor-agent` stores are one SQLite
file per session and refresh alone, with `watchTarget` folding `-wal`, `-shm`
and `meta.json` writes onto their `store.db`, an SDK `index.db` write onto
the store of the agent it moved for, and `stat` reporting a revision that
covers all of them. Logs, shell transcripts and extension storage beside a store
are ignored, never a reason to rescan. Refreshes are throttled with a settle
window (`rescanDebounceMs`, at most four windows of latency under a
continuous stream), a refresh that changes nothing a rail can show emits no
event. Cursor's follower reads the root
blob's hash list and re-folds only from the exchange that moved; this once
re-read the whole provider — every store stat-ed, the desktop header table
queried, the followed store folded entirely — on each write of each running
`cursor-agent`, 24 ms after the write, on the host's main thread.

A row's `updatedAt` is when the conversation last moved, which is not
always when the file did. Claude Code appends `last-prompt` and
`cost-state` records when a resident CLI exits, so every host restart and
every install once bumped each idle Claude session to "now"; an open Grok
TUI rewrites `summary.json` every minute. Claude stamps rows from the newest
message's timestamp and declares `activityFromContent`, which keeps the
catalog from re-stamping a grown file until `refine` finds a message in the
appended bytes; Grok stamps from the transcript's mtime and ignores the
sidecar's stamps. `test/activity-stamps.mjs` covers both. Claude Code stamps
messages it composed itself ("API error", "no response requested") with the
model `<synthetic>`; that is never a row's model (`test/claude-title.mjs`).
`ClaudeProvider` honours `CLAUDE_CONFIG_DIR` only for the default home: a
provider built on another home is an isolated world and reads nothing from
the process environment. A shell inside Claude Code or a router sets the
variable for its own store, and `catalog-growth.mjs` once listed the
developer's real sessions among its fixtures and failed on one of their
titles (`test/catalog-growth.mjs` covers both readings).

Work that asks something of every Thread, or of every probed session, asks
it of an index, never a scan. The passes that retire Thread scratch and take
cold Threads to the account ask each Thread when it went quiet, which looks for
each conversation's journal under every host's data root in the session
ledger; the ledger keeps a row for every host that ever started on the machine,
and a person's listed 651 roots, 648 of them deleted test and fixture hosts.
Asked per conversation, that was 22.8 s of the host's thread a pass, the 11 to
16 s holds its log showed. `SessionMemory.hostDataRoots` now reads the rows
again only when the ledger's `data_version` moves and answers only roots still
on disk, looked for every 30 s: 16 ms a pass (`npm run bench:thread-quiet`). The
catalog's activity reconcile, up to four a second while Fins write, finds a
session a probe names by part of its id in each harness's rows sorted by
native id, not by comparing it with every row: 12.8 ms a reconcile at 300
probes over 6,000 rows became 0.6 ms (`npm run bench:thread-activity`). Each
bench fails over its budget.

## Searching Settings

Typing in the Settings navigation filters the index while the open page keeps its draft.
`SettingsPanes` reuses the page element so each keystroke skips drawing the models or lessons again.
The page still receives fresh values through its subscriptions. Choosing a different page changes
the section key and mounts its editor.

## Scrolling a long transcript

The transcript is windowed (`useVirtualizer` in `conversation-timeline.tsx`,
two turns each way, measured rows); `content-visibility: auto` is only on the
mounted rows outside the pane (`data-sized`), not in place of the window. A
December 2026 comparison read 83 frames over 16.7 ms per 6 s against another
desk's 10, over a 2,000-row conversation at 2,400 px/s, and took it for the
cost of rows coming into view. A Chromium trace of the same run said
otherwise: of 720 frames, 630 had exactly one scroll update and 89 had none,
none had two, a main frame took 1.3 ms at the median and 7.8 ms at p99, and
there were no long tasks. The injector (sleep 8 ms, then post a wheel event)
posted 105.7 events a second, 625 of its 719 gaps longer than a 120 Hz frame,
so the count was mostly frames the injector gave nothing to scroll. Posted
on 120 Hz deadlines instead, the same build had 21, 16 and 7 frames over
16.7 ms per 6 s, and 2, 17 and 9 in a later series, p95 10.0–10.8 ms (the
other desk's p95 was 10.6 ms). Measure scrolling with a paced injector, or
the number is the injector's.

What's left are scroll events of 5–22 ms where the window's range changes:
the virtualizer renders the new rows inside the scroll event
(`flushSync`, its default) and the row check reads their layout. Rendering
that change as a transition (`useFlushSync: false` with the offset observer
in `startTransition`) took the spikes away and starved instead: at 2,400 px/s
every scroll restarted the transition, the rows never mounted, and the pane
went blank in 5 of 11 runs. Without the transition (`useFlushSync: false`
alone) it was no better: 4, 23 and 11 frames over 16.7 ms against 2, 17 and 9
for the default, alternating at the same load. A paced run's long frames are
mostly the machine's: they rose with a load of 40 to 90 on 14 cores.

## Reading history while it streams

A window or a peer reads a conversation's history through a view, a capture of one revision
(`conversations/live-history-reader.ts`). Views keep alive what memory no longer holds of their conversation, so the
host lets them go past `VIEW_BYTES` (128 MB) and past `VIEWS_PER_CONVERSATION` a window read of one conversation, or
as many a background copy alone read (`COPY_VIEWS`): counted apart, a copy's capture of each revision never pushes out
the view a window reads, which the window would then read again whole. Weighing every
view exactly walks every block of every held conversation and view into one set, 20 to 30 ms at the median and
seconds at worst on a busy host; done after each capture and in reads, it was the largest cost inside the host's
loop holds. So a read never weighs the views. A capture weighs only its own view and its conversation's older ones, by
what each shares with memory at the same index (`ContentWeights.beyond`, pointer comparisons), and keeps a running
total. Every view is weighed exactly only when that total goes over budget, on a turn of its own, and every
`PRUNE_MS` (30 s) for what the estimate misses: views gone idle, and an older view keeping more as its conversation
moves on. `scripts/bench-live-history-reads.ts` measures it: reads of 24 streaming conversations went from
20–39 s of weighing to about 60 ms.

What a working Fin shows its Apex is read on every batch it streams. Its last step is worded once per tool block
(`lastStep`), and whether its roster entry changed compares each entry's words made once (`sameChildEntry`). A
batch reduced onto the blocks the last one made takes that reduction's index of the turn (`turnIndexes` in
`live-content.ts`) instead of scanning the whole turn again.

## A message and its checkpoint

A message never waits for its turn's "before" checkpoint. Once it leaves the
queue, `LiveCheckpoints.prompt` checks only that no rewind of the workspace is
unfinished (`assertAvailable`, a few reads), starts the capture, and lets the
prompt be put together and sent beside it. Until 2026-12-18 every turn of a
harness that couldn't hold its agent's writes (which was every Codex launch
beside the person's own hooks, plugins or process MCP servers, the usual case)
held its prompt until the capture held the workspace, up to 10 s: about 80% of
a warm Codex send and most of a new worktree's 6 s first send.

Anywhere but a Mac the capture is usually the last checkpoint again: when the
live watches heard nothing change since, HEAD is where it was and the index
stages the same, the turn's `before` is the previous turn's `after`
(`WorkspaceSnapshots.sinceLast`). Otherwise it reads what changed. On a Mac it
reads the working tree with Git each time (`docs/access-and-steering.md`). How the result is judged depends on what can
hold the agent (`LiveCheckpoints.begin`, which the `gate` stage names):

- `held`: the harness asks Mako before each tool that may write
  (`ProviderLiveDriver.firstWrite`, `WriteHolds`), so the first write waits until
  the capture holds the workspace, at most `BEFORE_CHECKPOINT_WAIT_MS` (10 s).
  The turn's `before` is the capture, unless a write was let go first (the wait
  ran out): then it has none. Claude and Codex launches that route calls
  always hold; where the person's own code runs beside Mako's hook, every tool
  waits, reads included (`everyTool`): the person's choice of 2026-11-17 for
  Claude, taken for Codex on 2026-12-18. OpenCode, Grok, Devin and Antigravity
  launches hold only where none of the person's own code runs beside it.
- `watched`: nothing holds the writes (a harness without a hook, a launch
  without Mako's tools, a Codex turn with a command still taking input). The
  turn's `before` is the capture unless the harness reported a tool or an agent
  of the turn before the capture held the workspace, or within
  `FIRST_TOOL_GRACE_MS` (500 ms) after, since its report crosses the harness's
  own queue and a pipe after the tool began. A report that comes later than
  that, after a write the capture read, is the one case where a `before` could
  hold the turn's own edit; the grace is there to make it rare.
- `skipped`: the folder's last two captures each took longer than the wait to
  hold the workspace. The turn has no `before` and nothing waits; its `after`
  is taken as ever, and a closing capture that holds the workspace in time
  ends the skipping for the folder.

A message whose submission itself runs the person's code
(`firstWrite.submitRuns`: a server's prompt as a command, an agy workflow) has
no tool to hold or report, so it waits for the capture as a held write does
(`LiveCheckpoints.beforeSubmission`). A turn can end before its run opens: its
closing checkpoint waits for the opening (`WorkspaceSnapshots.open`), and a run
abandoned meanwhile never registers, so none is left to hold rewinds.

The next turn can start while the previous turn's closing capture still reads
the workspace, and that read can come after the next turn's own capture. Its
writes held, they wait for both reads, at most the same wait; a write the
deadline lets go first marks that closing read overlapped. Watched, its first
reported tool marks any closing read still under way, or fixed within the
grace, as overlapped. An overlapped `after` is unavailable rather than holding
the next turn's edits, and a rewind to it refuses.

A turn without a `before` can't be rewound to its start (`LiveCheckpoints.target`
refuses, saying why); every other boundary stands. `test-first-write-hold.ts`
covers each case with a rewind, `test-live-snapshots.ts` and
`test-thread-stays-live.ts` the overlaps.

Each send writes one host log line as it ends, `a message's send ended`
(`conversations/send-timing.ts`): `queuedMs` from admission to leaving the queue
(a turn ahead, a wake, a gate of `drain`), then from leaving it `checkpointMs`
(until the prompt started being put together), each wait on the way
(`briefMs`, `cutAccountMs`, `interruptionMs`, `instructionsMs`, `submissionMs`,
`attachmentsMs`), `submittedMs` when the driver handed the prompt over and
`acceptedMs` when the harness said it took it, with `outcome`. Each checkpoint
logs `a turn's checkpoint was saved` with its `boundary`, `heldMs` and
`savedMs`.

Within `instructionsMs`, `noticeGroupMs` covers the wait for `noticesMs` and
`projectMailMs` together. Once receipts are settled or the wait ends,
`instructionSourcesMs` covers `projectFilesMs` and `skillsMs` together when
requested. The two waits in each group overlap. Use the group duration
instead of adding the two. These are elapsed milliseconds on a monotonic
clock, rounded and capped at 2,147,483,647. They include time the loop could
not run. They do not measure CPU. Preparing the rest of the note also counts
toward `instructionsMs`.

A wait that fails ends in `FailedMs` in place of `Ms`. A pending notice or
mail wait at the two-second deadline ends in `TimeoutMs` when the timer
fires. A sibling still pending when a failure ends the group gets
`StoppedMs`, the time spent waiting before the group returned. The work
itself can finish later. The line omits file and skill waits it never began.

### Actions on a running turn

A steer adds a receipt and then changes its outcome. Sending the full list
twice per steer made traffic grow quadratically through a long turn. Live
form 5 (`ACTION_PATCH_LIVE_FORM`, link version 48) sends the control with
only the changed suffix of its actions. Readers restore the prefix from the
previous revision and check the resulting actions in order with the same
checksum used for roster entries. A missing or different prefix requires
a fresh read. Older readers still get the entire control. The owner keeps
every receipt for recovery and duplicate checks.
