# The transcript

This page holds the session tree, exchanges, and never losing a paragraph. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Edited prompts

The owner answers a prompt version request from the fork index. Each fork made just before a prompt connects that
prompt to the fork's first request. The host decodes each point once per lookup and follows those connections only
for prompts with edits or for the first request of an edit. Later follow-ups keep their own identities. Versions
stay in creation order even when an earlier fork's journal is unloaded.

Mounted prompts share one read and one listener for fork changes per transcript owner. Opening a Fin or
streaming text doesn't trigger another read. A new fork can change several prompts' version chains. If it
arrives during a read, the window discards the outdated answer and asks once more for the latest index.

The window keeps answers under the same bounded owner identities as transcript files. A saved copy or
quiet owner gets no read. Reconnecting or changing the remote account gives mounted prompts a fresh owner
and a fresh read. A failed read starts no timer. New demand can retry after five seconds, and reopening
after thirty seconds checks for edits that haven't appeared in this window's list. Text never waits for it.
`npx tsx --tsconfig tsconfig.app.json scripts/test-prompt-versions.ts` exercises these cases.

## Code in an answer being written

A visible fence colours one or more finished lines at a time. The open line stays plain. Markdown adds a newline
even to an unfinished line, so the parser marks that case and the preview leaves the synthetic newline out until
the answer settles. A piece made up of a simple open fence can draw its literal body directly (`growingFence`).
Indentation, complex info strings and closing fences go through the regular parser. The whole answer still gets
its normal final parse. Pieces retain their keys as they finish so that a selection inside a block stays put.

`streamHighlights` sends only complete new lines down a block's own port to the highlight worker. Shiki returns
the TextMate state at the end of the batch, which the worker uses for the next batch. While a grammar loads,
one request runs and the newest suffix waits. The preview appends to a plain text node, replaces just the
finished part with coloured lines, and moves any selection and reveal ranges with the text. Replacing the
finished prefix or changing languages closes the old port. Only the final source and its lines enter the
window's bounded highlight cache. If the worker fails, the open block remains readable and the usual settled
highlighter can fill in the rest. The existing 100,000-character limit still bounds the work.

## The transcript is grouped by exchange

Native-store threads and live ACP/app-server sessions all project into `ChatMessage` and render through `conversation-timeline.tsx`.
Provider-specific headers, permissions, and modes may wrap that timeline; they
must not introduce another transcript renderer.

Later reads, inputs and stops fold into the row that started the work, in transcript order.
The live step can show a read on its own, using the current command or agent name.
A steer can arrive while a call still runs. The call stays live above the steer until it returns or the
provider moves on. Only finished calls count toward the summary. After a minute without provider activity
the silence shows alongside the running call. Sending a steer does not reset that clock.
`background-work.ts` reuses the previous links only while those labels, list calls,
folded actions, handles and roster entries still agree, even if the call counts stay the same.

`src/lib/exchanges.ts` folds messages into one question plus everything the
agent did to answer it. Two things depend on that grouping and both were wrong
before it existed: **copy belongs to the whole answer**, not to each fragment
of a long reply, and the turn navigator needs something meaningful to jump
between. The prompt gets its own surface so it is unmistakably the user's.

A live projection groups its messages again on each update from a prompt shortly before the turns that changed, and
keeps the exchanges before it (`regroupedExchanges`); where something after reaches back past every such prompt, it
groups them all. It finds what each prompt and note is once a message, places each note an exchange opens with once,
and decides which limit lines stand in one pass over a turn's notes. It reuses the previous exchange only when every
field of it is the same (`sameExchange`): a released turn read back is the turn again, not its placeholder.

Previous prompts and the Previous and Next prompt commands follow the person's
questions by exchange ID. A wait, a report or a provider turn keeps its place in
the transcript. The mark stays on the last question while the reader passes it.
Live requests identify the author, so a pasted report still counts as a question.
Saved prompts use the transcript's message headers. When several messages went
together, only the person's words appear in the list. The navigator reads the
attached context before shortening the label, so a file sent alone shows its
name and a prompt with a file shows the words above it. A released turn keeps
this label separately because its placeholder loses line breaks and may cut a
message short.

### Completed requests on a cold open

A local window can ask for `pageRequests` when opening a journal. For at least 1,000 completed requests,
the owner can send the newest 32 and every request whose prompt is visible. The window recognizes this
by `history.pagedRequests`. It keeps every earlier request ID as a receipt even after unloading the transcript.
Earlier pages carry the missing rows in `promptRows` from the same read transaction. Newer rows already
held by the window win. For a paged view, the window may send `receiptPrefix` on an earlier read.
The owner then sends the turn offset and an empty earlier ID list. The window keeps the snapshot's
ordered IDs and uses the offsets to insert just this page between retained requests. A live update
that replaces the array requires a fresh order check. Older owners ignore the hint, and older
windows, jumps and unpaged reads still get the full prefix. A change to a missing row or a replacement queue calls for a fresh snapshot.

Review also gets every earlier request with changed files, plus requests with two ready checkpoints
whose file counts are still unknown. Earlier pages skip these retained rows and the window uses the
original request IDs to restore their order. When more than half the requests qualify for Review,
the owner sends the full list. This keeps the oldest changed turn, its prompt, file counts and position available
before scrolling. The usage popover counts omitted settled turns and their journal positions from
`history.omittedSettled`. As earlier pages load, their own counts take over. A count that settles on
an unloaded request causes a fresh read.

At 1,000 requests the journal builds `prompt_facts` once. Subsequent writes update changed requests
inside their journal transaction. At open, the owner checks eligibility and matches the compact IDs
against the turn index in stored order. Journal, turn index and request facts revisions (rows 1, 2 and
4 of `progress`) must agree. On upgrade the first read serves full requests immediately. Only if those rows qualify
does a reader worker rebuild missing or stale facts, rechecking the revision before committing. A failed proof falls back to full requests. Ordinary model settings,
mode and turn change records are supported. A pending change count on a completed turn is safe.
Pending or interrupted work, steers, split prompts, grants, attachments, transfers, forks and native bases
keep the full list. So do agent reads, shared and passive views, and older readers. An older owner ignores
the optional hint. The two kinds of reader get separate view tokens, even at the same revision.

Run `npx tsx --tsconfig tsconfig.scripts.json scripts/test-paged-requests.ts` for rollback, concurrent writes,
mixed readers, paging and receipt checks.

### The prompt index

A long Thread's window holds its newest pages, so the navigator once drew only the questions on them. It now draws
every question the person sent, from the conversation's prompt index: a read (`{kind: "prompts"}`,
`contracts/prompt-index.ts`) its owner answers with each question before the window's first loaded turn, oldest
first. Each entry is the key the loaded turn will have (`acp-request-…`, `native-user-…`), its place in the native
history or the journal, when it was sent, its first 640 characters and whole length, its files' names, and the
cursor a window reads back to (`from`) to load the page it's on. Steers, Mako's continuations and resume accounts
aren't questions, by the same rules the projection uses (`opensQuestion`); a goal prompt is marked, since only its
whole words say it's one.

The owner builds the index from what it already keeps, without walking a transcript to answer a read:
- a resident conversation's blocks, held in memory, and a cold one's journal through its `turn_index` table, which
  each block's write keeps in the same transaction (`ColdJournal.promptRows`), so a closed Thread's index reads
  only its prompt rows;
- a native history the snapshot holds only the newest of, read backward a page at a time once and kept by path and
  revision;
- an account's copy (`CopyHistory`), when the device that owns the Thread is off, paged backward from its saved
  pages.

`PromptIndexes` (`conversations/prompt-index.ts`) keeps each conversation's index between reads and checks the
prompts it holds still stand (an edit, a rewind or a fork changes them) before it adds only the blocks written
since, yielding the host loop every 256. On 2,600 turns the first read took 6.5 ms, a read after 40 more turns
4.7 ms, and a cold journal's 15 ms (`scripts/test-prompt-index.ts`, which also covers steers, queued requests,
forks and long prompts). The answer is serialized once (`boundedJson`), not walked value by value.

A window reads the index when its window has earlier history (`wantPromptIndex`, `src/state/prompt-index.ts`) and
reads it again when its start moves past what it holds, its history token changes or its conversation's epoch changes.
A successful reply can still be missing the earlier native pages. The window shows the questions it has and
retries an incomplete index after five seconds while mounted, doubling the interval up to 320 seconds if the
record remains unavailable. While the index is on its way, the
navigator fills gaps from the page's `earlierRequests` in journal order. Only requests with a turn before the page
count. The same author and message rules exclude Fin reports and service turns. Native prompts with no request appear
when the index arrives. The navigator keeps both the questions it knows and the reader's selection through a
failed index read. The mounted transcript asks again after 5 s even when nobody scrolls
(`src/components/transcript/use-prompt-index.ts`). A different selection, Thread or owner cancels the jump.
A new owner can supply its own index immediately. Late answers from the old owner are ignored. If the index
locates the selected question but its page fails to load, Retry asks for that page again.
One refused while this computer reads the account's list again
(`UNREPAIRED_READ`) is asked again once the host says it can (`whenReadAgain`) and the window holds a view of the
conversation again, one wait a conversation however often it's refused meanwhile. The index's whole words
come on demand (`{kind: "prompt", at}`), for Copy. A Thread on another device or in the cloud answers both reads
through the same forwarding as its pages (`scripts/test-live-history-transport.ts` reads them through a peer host,
`scripts/test-peer-history-progress.ts` from an offline device's copy).

The navigator draws a tick from the first question onward, and past one row a question (a row is at least 4 px), neighbouring
questions share a row whose flyout lists them, with the days they span once at its head. Show full question opens the
whole text in place for both single questions and grouped ones. Only the selected question needs a read, and
the flyout scrolls when its contents exceed the rail's height. Hovering a tick reads its
question back without moving the view: its first lines, when it was sent, its files, and a Copy of its whole words
(read from the owner when only the head is held). The flyout opens level with its tick, measured from where the
centred tick column actually starts, and clamped inside the rail. On its way from a tick to the flyout the pointer
crosses other ticks: while it moves toward the flyout's near edge (`navigator-aim.ts`), the flyout keeps its row
unless the pointer rests on another tick for 180 ms, and it outlives the pointer leaving the rail by 200 ms, so a
person can reach its Copy and its list. The arrow keys, Home, End and Page keys move along the ticks, C
copies the question under focus and Escape closes the flyout. Clicking a question that isn't loaded reads history
back to it in one read (`loadLiveHistoryTo`), the tick pulsing while it loads, and lands on it as any jump does; a
jump closes the flyout, and the question it lands on is outlined for a moment (`data-landed`, a still outline with
reduced motion). `?mock&app=long-thread` is a 2,400-question Thread read a page at a time through the same contract
functions, `&questions=24` a short one.
Add `&questions=531&reports=471` for 60 questions followed by enough Fin reports to push every question off the newest page.
`&repairing`, `&release` and `window.longScene` refuse its reads as a repair
does and let go of its turns (`docs/development.md`, "Working on the UI").

Words written for the agent never reach the person as markup. Harnesses and
Mako wrap what they tell a model in tags (`<system-reminder>`, OpenCode's
`<fork-notice>`, Mako's `<mako-…>`) and head Mako's messages to agents with
`[mako · …]` lines. One rule names them all, in
`packages/sessions/src/internal-envelopes.ts`:
- `withoutInternalEnvelopes` takes leading envelopes off the person's words
  (`userTextFrom`);
- `onlyForTheAgent` tells a harness's own message that is nothing else apart,
  by name or by a compound tag's shape, so a tag a harness adds later is covered
  before anyone lists it (`isOpenCodeInstruction`: the notice OpenCode 2.4 starts
  every fork with drew a raw `<fork-notice>` line);
- `cleanEntry` strips any left at the start of a notice, at the boundary every
  saved transcript passes.

The desk, the web client, the phone and a shared page all draw the entries
the host builds there, so none of them parses a harness's raw records.
`scripts/test-internal-envelopes.ts` covers it.

For a live answer, the conversation owner resolves file names in batches through
`mako:resolve-file-references`. The conversation ID is inside the first argument.
The owner uses its journal, including the answer time for a finished turn, and
opens files through the existing `mako:read-live-file` access checks. A match
says where a file is. It grants no access to its contents. A missing conversation
cannot resolve an absolute path against the viewer's disk. Saved records stay local.

The text and web links draw before those checks return. An explicit path can
open through its conversation while the check is pending or unsupported.
A bare name waits for a match. A remote pick among ties stays in the window.
File matches, previews and media checks are scoped to the conversation and
owner, so a move, account change or return from a saved copy asks again.
A browser checks the account and placement again when a file arrives and
when its address arrives. Desktop copies belong to the viewing enrollment.
Both clients keep up to 128 file addresses for at most 30 minutes or until
the grant expires, whichever comes first. The desktop drops a refused
address before the next request. A page signs the identity of its entry
alone, so a relative asset is reused only within the same owner grant.
A transcript can hold a full 256 KiB inline document within the window's
four million character budget. A remote page with a confirmed saved manifest
can use up to a quarter of that budget for its source. Scrolling back to it
reuses the signed URL, so the browser can reuse the page and its assets.
The host still authorizes the read. Refresh, expiry, a new revision or a
different owner still require a fresh read. A settled copy and a live path have separate
reads. A late reply from a replaced read cannot satisfy the old caller.
Activity time alone leaves the open file and its matches intact. Earlier pages
share a limit of four simultaneous file and media checks with the visible
answers. Each call releases its own slot. When the visible Thread gets a
turn ahead of an older page, the oldest waiting batch goes next. Each
answer keeps its own lookup time.
For remote media the window sends batches to `mako:live-turn-media` with the
conversation ID. Only its owner checks them against its records. An older
owner that cannot answer never sends the viewer to its own disk.
Records include the answers: a picture, PDF or recording an answer embeds
(`![](…)`), links or names by its absolute path counts as named, in either
system's path style. The owner keeps that picture as a content-addressed copy, and the window draws
the copy's thumbnail, so another device sees the picture an answer links in
prose as it sees one it embeds. A path no answer names, a hidden folder's file or
a key's folder is never kept this way (`ConversationMedia`,
`scripts/test-gateway-confinement.ts`). A window's own claim that an answer
embedded a file is still refused from another device.

A peer image reply with no URL, thumbnail, contents or refusal fails before
it enters the transcript cache. A grid tile can draw a thumbnail on its own.
If the original URL is missing, the full preview offers a retry that asks the
owner again. Refusals keep their own recovery behavior.

The owner holds only a long conversation's newest page in memory. An earlier
page's answers are named as the owner serves that page to another of the person's
devices: a desktop, or a browser or phone signed in (`LiveHistoryReader.servedAnswers`,
bounded like the tool images it remembers). Scrolling back is what makes them
keepable, and nothing is read ahead of it. A tool's picture on a page is sent as a
reference the device reads when it draws it, checked against the records and its
bytes (`PeerArtifacts.lookup`). A browser or phone has no pairing, so that picture is
all of a desktop's grant it gets. A shared page's viewer is whoever has the link, not
the person (`personalDevice`): its pages carry pictures inline as before and name nothing.
Its reads of a turn's kept copies are refused on the host too, not only at the gateway.
An answer is kept by the answer as it landed. While its turn is held in memory, the same answer is also there
as it streamed, with no time. That copy never takes the landed answer's place, or the copy would be made but
not saved as the conversation's, and the device's read of it refused.

A paired desktop can request a shown picture by its former path after the source
has moved. The owner verifies the retained copy before offering smaller sizes
through the same signed file. The grid and transcript can then request the size
they need. Zoom and download still use the original bytes.

The window asks about an answer's picture only once it is near the screen
(`useVisible`), so a loaded page that is scrolled past asks for no thumbnails
(`scripts/test-desktop-peer-reading.ts`).

When the gallery opens a picture that already has a thumbnail or inline rendition on screen,
it draws those pixels at the original's fitted size. Zoom and pan work while the original
loads. Once it decodes, the same view shows the original. The preview belongs to the selected
entry and its current file grant. It is never saved or used for downloads. Rotating the screen
resizes the viewer immediately. The caption layout behind it changes when the viewer closes,
so the selected entry stays mounted.

An answer's file names are links. `inlineFileTarget` (`src/lib/file-citations.ts`)
turns inline code into one when the whole span reads as a path with a known
extension, alongside the providers' own citation forms. Most of those names
carry no directory, because prose says `use-row-flip.ts`, so
`WorkspaceFiles.locate` resolves a relative request against the workspace root
first and then by _suffix_ against the tracked file list: one match is the
answer and `FileContents.path` reports it, so the tab, its refresh, its `@`
mention and Open in your editor all name the file that was read. Several or
none is a sentence naming what was looked for; an absolute request is taken
literally. Before this, clicking `test-notifications.ts` in an answer read
nothing and showed
`Error invoking remote method 'mako:read-live-file': Error: ENOENT … stat
'/Users/you/project/test-notifications.ts'` — a path nobody typed, about a
file that was one directory away. Electron's IPC wrapper is stripped in
`createMakoBridge` so no host error reaches a reader wearing a channel name,
and so the desktop and local-web transports say the same thing; the error
object is never replaced, because `host-call-recovery.ts` decides by `instanceof`.
`scripts/test-file-open.ts` covers both halves.

A turn's media is read from its records, never left to the agent to cite.
`callMedia` in `@mako/sessions/turn-media` reads each call as
`entriesToMessages` draws it (so live and saved alike): what `show` on the
`mako` server stated in its result's `_meta` (`MEDIA_META`, or the call's
own arguments where a harness drops `_meta`, by `identifyTool` whatever the
call is wrapped in), image blocks a tool returned, files `mako-computer`
says it made, create/write effects on media files, and media paths a
command line named. `mergeMedia` keeps each file once under its strongest
evidence; an image a call only looked at stays out unless the turn made
it. Only images, video, audio, HTML and PDF, never text. The host
confirms paths in one call per turn (`mako:resolve-turn-media`,
`packages/host/src/media/`): a named file counts only when it changed
while its command ran, each kept file is copied by content hash so the
turn keeps its own bytes after an overwrite or a `/tmp` cleanup, and the
answer is stored by call and path. On reopen the host checks the copy
against its recorded SHA-256. After cleanup the original can restore a
missing copy only if the bytes still match. Another device can read only
a verified copy named by that conversation's records. The turn's record
of changes (`LiveRequest.changes`) adds media no
call names, such as a PNG a script drew (`changedMedia` in
`src/lib/media-shelf.ts`), but only files the Thread changed for sure
(`own`): a file only timing names (`maybe`) may be what a pull or another
process wrote in the checkout while the turn ran, so it is never the
turn's media. A page counts there only when the turn created it, since an
`index.html` it edited is an app's entry. `show`'s result draws where it
was called (a `shown` section, kept in view by a settled fold); the rest
draws after the stretch of work holding the call that made it, and what
only the record names ends the answer (`placeMadeMedia`), less what the
prose already previews. An inline page (`InlinePage`) fits the height the
page reports (`PAGE_FIT_SCRIPT` in `contracts/page-frame.ts`), between
`PAGE_MIN_HEIGHT` and a cap. Until a page reports one, or when it is too
big to be fitted, it holds 16:10 of the column. A page that loaded and
drew nothing shows a quiet empty state at the minimum height, never a
sliver.
What a page loads beside it comes through its signed URL's folder grant
(`verifyFilePreview`): styles, scripts and modules, data, pictures, fonts,
media, WebAssembly, and what a 3-D page fetches (models, their buffers and
textures, shaders), each with its type (`text/javascript`, `application/wasm`).
Both go by one list of types, `PAGE_ASSETS` in `base/page-assets.ts`. A shown
page is drawn from the copy the host kept of it (`keepPage`), on its own device
and every other, so that copy takes what the page loads, not only what its
markup links: it follows names from the page to its stylesheets, scripts and
modules, JSON and glTF files, and from each to what it names in turn, keeping
those that are files of the page's folder, at most 200 and 50 MB. A name in a
script is looked for beside the page, where `fetch` resolves it, and beside the
script, where `import` does. Only files up to 2 MiB are scanned for links.
The snapshot skips missing files, links through symlinks, hard-linked assets,
hidden and sensitive names, and paths that cannot travel across devices.

The entry's `digest` still verifies the HTML alone. A new `show` also records
`pageDigest`, the SHA-256 of the JSON pair of the portable entry name and a
list sorted by relative path. Each row contains the slash-separated path,
SHA-256 and byte count of one file, including the entry. Unsafe entry names
become `index.html`. The host publishes the folder in one rename. An edit to
an imported stylesheet or a missing picture changes the page version even
when the HTML is unchanged. Identical copies reuse one folder across source
locations. A saved page must still match its full manifest before the host
grants it or restores it. Older records can still find their original folder
by HTML digest and source path.
A name below the page's folder may be a link elsewhere in the Thread's folder
the page was read in (`lib -> ../shared/lib`, the grant's `root`), never
outside it and never to a hidden file. A window loads the page on its own
scheme, `mako-page://asset/…` (`pageFrameUrl`, `PAGE_SCHEME`): a page loads
modules, data and WebAssembly with CORS requests, which Chromium sends only to
a CORS-enabled scheme, and Electron doesn't hold a custom scheme's answers to
CORS, so `mako-file` and the desk's scheme stay closed to them (a page that
could reach `mako-file://workspace//…` reads any file) and `mako-page` serves
signed URLs alone. The web client loads it from the gateway's `/file/asset/…`
the same way. A link's query (`viewer.html?model=chair.json`) is the page's:
the page is read without it and shown with it, inline, full screen and in a tab
(`pageLink`). WebGPU is there for a page that asks; its frame grants no
permissions beyond scripts, forms and popups. `test:page-assets-ui` holds it.
An action of the control SDK may say what it does for the person: `{say}` on
`click`, `activate`, `setValue`, `pressKey`, `scroll`, `selectOption`,
`navigate`, `hover` and `drag`, and on a locator's (`Said`, at most
`SAY_CHARS`, 120). It rides the action's call beside its arguments, never in
them: the program's runtime takes it off before the call reaches the session
and gives it to the call's step (`ControlStep.say`, `StepLog`), so the
running row and its step list read the caption over the call's name, and
the live view of the tab or app shows the running call's newest caption
over the picture. Once the call settles its steps are gone, so its row reads
the captions the program's own source wrote as plain literals
(`callCaptions`), its last beside the row's words. `packages/control/test/say.mjs`,
`test-control-hibernation.ts` (a real locator click with one) and
`test-action-captions.ts` hold it.
`show` with a `name` versions what it shows: the host counts that name's
shows by the Thread (`TurnMedia.version`, its own `versions` table in
`media.db`, since an older build sharing the file writes `shown` three
values a row), the same files again (a retried call) being the same
version, and states `name` and `version` in `MEDIA_META`; a harness that
drops `_meta` keeps the name from the call's arguments and the transcript
counts its place among the name's shows. Each named card says its name and
version, and an earlier one "v3 is newer", which jumps to the turn that
showed it (`shownVersions`, `ShownVersion`, read only by a named card, each
turn once). `test-turn-media.ts` and `test-shown-versions.tsx` hold it.

Every word Mako gives an agent belongs to one layer of OIR, its instruction
layering (`docs/oir.md`, `packages/host/src/contracts/oir.ts`): read that map
before adding or moving a sentence an agent reads. Every harness is told
Mako's primer (`contracts/primer.ts`, whose `routes` block carries
`SHOW_MEDIA_LINE`): Claude in its appended system prompt, Codex
as turn context, OpenCode in an instructions file, Antigravity in its system
prompt where its `initialize` offers an append
(`_meta.antigravity.systemPrompt.append`, sent on each `session/new` and
`session/load`; `ProviderAcpSource.systemPrompt`), the others in Mako's note before the prompt
(`makoInstructions` on the live driver says which, and `holds` whether a
session took it). Codex shows each `additionalContext` value whole only up to
4,000 bytes (1,000 tokens at 4 bytes each) and cuts the middle of a longer
one ("…387 tokens truncated…") without a word to the client: Mako's routes,
policy and server block went as one 5.9 KB entry until 2026-11-26, and 4 of
10 Codex rollouts that week lost the policy, the Fins' report rule and the
pull request wait rule. Each block is now an entry of its own, a longer one
cut between lines, keyed `mako_01`, `mako_02` in Codex's order
(`primerEntries`, `CONTEXT_ENTRY_BYTES`), and a rollout holds the primer only
when the newest entry under every key says it (`rolloutHoldsPrimer`,
`test-codex-primer-cadence.ts`). That note
(`makoNote`, `conversations/control-cadence.ts`) has standing
lines, each under a name (the cloud machine, Local Control, the Thread's
environment, and on a harness without a slot the primer's `routes` and
`policy`), and notices (a worktree move, a cloud
return), each said once when it happens. A binding's process hears the
standing lines whole on its first prompt, then only those that changed
(`CHANGED_LINE`), nothing when none did, and the whole note again
(`REPLACED_LINE`) when one stops applying. `Resident.controlSaid` records
what it heard under the binding's start (`bindingGenerations`), so a
relaunch or resume hears it whole; a compaction, a rewound history or a
failed send forgets it. `scripts/test-control-cadence.ts` covers it, and
`scripts/test-primer-delivery.ts` the primer on it. The note goes ahead of
the prompt (`notedPrompt`), which a harness keeps as sent; every harness's
history reader takes it off again (`withoutMakoFraming`: the sink's
`cleanEntry`, or the reader itself where it makes its own entries, as
Antigravity's does), so a Fin's wake or an Apex's message reads back by its
header as who sent it, never as the person's. Until 2026-12-08
Antigravity's reader left it on, and a wake behind a "Changed since" note
drew as the person's message once its history came from agy's store.
`scripts/test-mako-prompts-saved.ts` reads both back from all seven
harnesses' stores. The decode pairs draw
each turn's media, so live and saved must find the same files;
`scripts/test-turn-media.ts` covers each source and the host.

What a turn made outlives the place it ran when its Thread keeps its
artifacts (`media/run-artifacts.ts`, `@mako/protocol/run-artifacts`): a
machine's save keeps only files Git sees, each at most 8 MiB, so a
screenshot in `/tmp` or a recording would go with a replaced machine. At a
turn's end its host reads the turn from the records as the transcript does
(`turnMedia`, confirmed by `TurnMedia`, never a harness's own shape): images
a call returned, files a call showed, made or wrote, images the answer
attached or embedded, files its Fin reports name, and the branch's diff when
it has commits of its own. The host snapshots reported files and media
with a digest before sending them. A report's SHA-256 identifies the only
bytes that can fill that entry. A missing file, a link, or different bytes
at that path are skipped. Uploads and retries use the same snapshot until
the turn's manifest is recorded. The manifest lists files that exceed
the file, run or account limits and gives the reason for each skip.
Copies go up in the background, one turn at a time, every read a stream; on a cloud machine
they're its work (`ARTIFACTS_WORK`), so it says it's idle, and pauses, only
once they're kept. Only a Thread that keeps them is read at all: an API
run's by default, any Thread its person turns it on for
(`PUT /v1/threads/:id/artifacts/keep`), and a Fin of either, which its own
host copies as its turns end and names its lead as it asks (`?parent=`), so
its lead's run lists them marked with the Fin. Everything else keeps nothing.
`scripts/test-run-artifacts.ts` covers it.

The `mako` server's instructions reach the model only up to the shortest cut
a harness makes: Claude Code's 4,096 characters, Grok's about 2,047. So they
open with what agents worked around: waiting by ending the turn (`wait:`),
then `ORCHESTRATION_INSTRUCTIONS`, a Fin's report first, then parallel work
through `agents_start` and ending the turn after it; what's refused says why
at the call, so that line may fall past Grok's cut
(`test:mako-instructions`). Claude Code defers MCP tools behind its tool
search, and an agent that never loaded `agents_start` or `wait` ran an agent
CLI or a sleep instead: those two, `agents_report` and `agents_send` are
listed with `_meta` `anthropic/alwaysLoad` (`ALWAYS_LOADED_TOOLS`,
`toolMeta`), so they're in its prompt from the first turn.

No answer of Mako's floods an agent's context or meets a harness's own cap on a tool result, which cuts blindly: a
text past 32,000 characters (`RETAINED`, `base/retained-output.ts`) is kept whole in the Thread's scratch folder
(`<scratch>/tool-output/<tool>-<digest>.txt`, so a retried call writes the same file), and the reply is its start
and that path (`retainText`). Every tool of the `mako` server, over HTTP and in-process, and the `computer` server's
`js` go through it (`retainedContent` in `conversation-mcp.ts`, the folder the conversation launched with); a
conversation with no scratch folder hears that the rest wasn't kept. A run's output keeps its own budget and
excerpt (its errors with their lines around and its end, `presentOutput`) and points at the log it already has
(`retainedReply`). `scripts/test-retained-output.ts` holds both servers and both transports.

An Apex's turns that exist only because its Fins reported read as one row. `foldReportRuns`
(`src/lib/report-runs.ts`) takes the transcript's turns as the timeline is about to draw them and makes each run of
report turns one exchange (`Exchange.run`): two or more in a row, between two of the person's messages, whose
prompt is Mako's digest with its reports as data (`readFinReports`) and whose answer is a remark (`reportTurn`: at
most `REMARK_CHARS` of words, nothing shown or made, no plan or review, no failed call, no notice a turn's own fold
keeps drawn). The person's own turns, an answer they'd read, and a turn that streams, stopped or failed always
stand. So does the transcript's newest turn while nothing follows it, so what the Apex last said reads as a turn,
which the row keeps only as a faint detail and a phone's row not at all; it joins the run above it once another turn
follows, and the run keeps its id, so its open fold. The row (`ReportRun`) counts what was reported, what needs the person first (`runPhrase`: "1 Fin needs you ·
1 failed · 5 finished"), and under the closed line names each report a count must never be all that's said of it: a
question still open, a failure, an end without a result, an open decision. Opened, it is its turns as they were.
The timeline windows, measures, keys and names the row as any turn, so it is folded before all of that, from
what the turns already hold: a settled turn is classified once (`WeakMap`), an unchanged run is the same object from
frame to frame, and a list with no run is the list given. A question for the person is one line wherever it stands
in the transcript (`ReportLine`), never a card with buttons: the Shiver card under the transcript answers it, the
line says "Answer below" while the roster holds it open, then that it was asked, with the answer while the roster
says it (`WakeReport.answered`). The Overview is the side rail's own surface and keeps its buttons.
`scripts/test-report-runs.ts` holds the rule and the words, and `scripts/test-shiver-card.tsx` the update's lines,
the one place to answer and the Shiver card's rows.

Opening a fold in Reader, Console or on a phone makes its heading the reading position. The timeline captures
it before activation changes the layout, including a press of Enter. New text can keep arriving below the fold.
Scrolling takes over immediately. If the reader is still at the end when the fold settles, following resumes.
`scripts/test-phone-open-ui.mjs` exercises this with 47 folded reports and one failure outside the fold.

## Chat style

Settings › Appearance › Chat style (and "Toggle Console chat style" in the palette) picks how a Thread's conversation
is drawn on a computer: Reader, Mako's own look and the default, or Console, a terminal log. A phone and a pane drawn
compact (`CompactPresentationContext`) keep Reader whatever the setting says.

On the desk, Console sets navigation, counts and Review headings in the code face. Titles and prose keep the
reading face. A prompt marks the current Thread. Longer names reserve room for their last word, and a narrow
rail drops the age before the status. Overview wraps whole counts, with the full breakdown in the tooltip and
accessible name. “What it handles” opens the Apex description for reading or editing. The shell supplies the
style to both rails, so opening a file or switching Threads keeps the same look.

Console is a skin over the one transcript, never a second renderer. The timeline marks its column and the composer
marks its own root with `data-chat-style="console"`; `src/components/transcript/console.css` restyles the rows the
transcript already draws through their data attributes (`data-prompt`, `data-transcript-tool`, `data-tool-state`,
`data-fold-line`, `data-thinking`, `data-fin-report`, `data-diff-line`, `data-run`, …), and nothing in it matches
outside such a root. So windowing, measured rows, the prose and highlight workers and the rules above hold for both
looks. React knows the look only where Console draws a fact Reader doesn't (`ChatStyleContext`): a call's time at the end
of its row (`CallTook`), an output as one row per line for its tree (`TreeRows`), a call's input as name and value
lines instead of JSON (`ArgumentLines`), a failed call's "✗ Failed · 7s" foot (`FailedFoot`), a diff's syntax colours
(the highlight worker, by the file's language), a shut fold's strip of tool glyphs and lines changed (`FoldKinds`,
`FoldChanges`, the fold's words then its tooltip), and the composer's resting prompt and single status bar. An edit's
diff is its whole body in Console: neither the input nor an "Applied" line under it. A live thought opens in place on
a click.

The language, taken from terminal agents' logs: one face (the code font) on a cell grid of 17 px lines (about 1.3 of
the face), across the pane's whole width up to 160 columns; a three-cell gutter holding what each line is (❯ the
person, ● a call, grey when it ended well and red when it failed, a turning star while it runs, ✻ a thought or a
stretch of work, ◆ a Fin's report in its state's tone, ▤ a plan, ▸/▾ a fold); a dotted leader from a call's words to
its time at the right edge; what a call returned hanging from it on a tree, a failed call's inside a red frame; a diff
with one line-number column, thin red and green bars, syntax colours, and long lines that scroll sideways rather than
wrap; Markdown drawn as Markdown (`## ` headings, `- ` lists, fenced code, [x] to-dos, a table as ruled columns);
colour as the only hierarchy. A running turn's clock is a status line under what's being written. The composer is one
prompt line in a hairline box ("Ask Claude Code — / commands · @ files") over one status bar (model, access, folder,
branch), the one place a composer is outlined. A reader who asks for less motion gets still glyphs: a running call is
a plain dot.

Switching looks changes every row's height, so the timeline remounts on a switch (`key={chatStyle}`) and keeps each
look's measured heights apart (`console:` before the conversation's key in `RowHeights`, and its own learned ratio of
pixels to characters). The reading position survives the switch the way it survives leaving and coming back to a
pane. `src/dev/console-check.tsx` (`/scripts/console-browser.html?style=console`, `&theme=light`, `&repeat=N`,
`&settled`; `&scene=look` is the ten-turn conversation the comparison with Tern used, with `&live` and `&noplan`) draws a long Thread with every kind of row on the mock bridge for screenshots and timing;
`scripts/test-tool-row-words.tsx` and `scripts/test-row-heights.ts` hold the facts and the heights.

## Huge outputs and find

A call's output shows its first 12,000 characters until "Show all". Shown whole, an output of more than 1,000 lines
draws only the lines near its own scroll box's view (`WindowedLines`, `windowed-output.tsx`): parts of 64 lines, the
ones in view and one past each edge, with the rest standing as room at the height it would take (estimated from each
line's length at the box's width until drawn, measured after; a part above the view that measured differently moves
the box's scroll by the difference, so the lines in view stay put). Console's row per line had made a 60,000-line log
60,000 nodes and 900 ms in one press; Reader laid out its one 3.5 MB text node in 230 ms. Both now draw a few hundred
lines. The desk audit's `showAll` phase measures it in each look, and `--check` holds its nodes to a budget.

What isn't drawn must still be found, selected and copied. A windowed output registers its whole text as a find
source (`find-sources.ts`): a copy of a selection that crosses it reads the source for the part inside it, drawn or
not, and the page for the rest; ⌘A (Ctrl+A) inside the output selects all of it; the part holding the selection's
start stays drawn while a selection is dragged past it. The copy button copies the whole output as before.

The desk's window has no find of its own, and a browser's sees only what's drawn, so the transcript has one
(`TranscriptFind`): ⌘F on a Mac, Ctrl+F elsewhere, on the transcript the focus is in or beside, else the first on
screen (never while a dialog it isn't in holds the focus). Pressed again in the bar's field, the key is left to the
browser, so the web client still reaches its own find over the whole page. It reads the transcript's drawn text as a browser would,
ignoring case, a run of text in one block read as one string so a match may cross bold or code inside a sentence,
and a windowed output's whole text from its source, in reading order. Typing searches once it pauses, from the first
match in view; Enter and Shift+Enter (⌘G and ⇧⌘G, F3) step on and back and wrap; Escape closes it and gives the focus
back. Stepping to a match tells the timeline the reader moved (`readerMoves`), so it stops following the end, then
scrolls each box from the match's out to the transcript's so the match stands in the middle; a match in a windowed
output first has its part drawn. Matches are lit with the CSS Custom Highlight API (`::highlight(mako-find)` and
`mako-find-current`), so nothing is added to the DOM. While the bar is open, the transcript's changes (turns drawn as
it scrolls, an answer streaming) search again and keep the current match. The bar is a labelled search region whose
count ("3 of 120", "No matches") is a polite live region.

Find also checks the navigator labels of questions in the loaded window that have scrolled out or been released.
Each matching label gives one stop until its turn mounts. The timeline jumps by turn ID and the normal viewport
reader restores nearby turns. Find then checks the drawn words and counts their exact matches. It drops the pending
reveal on a new query or close. No new index or history scan is needed. Labels cover up to 512 characters with
whitespace collapsed. Offscreen answers, unopened pages and closed folds stay outside this search.
A screen reader reading a windowed output reads the drawn lines; the output's
box is focusable and labelled with its line count, scrolls with the keys, and draws as it moves.
`scripts/test-transcript-find-ui.mjs` holds find, stepping, the count, copy and select-all in both looks.

## Never lose a paragraph

A draft is the one thing in the desk the user made and cannot get back. Every
other state — the diff, the tree, the token count — is recoverable by asking
again. So the composer clears optimistically, because typing the next thing
should be instant, and `drafts` in `composer.tsx` keeps the text per session so
switching tabs mid-sentence costs nothing.
The desk keeps each draft in `localStorage` under a key of its own
(`src/state/drafts.ts`), beside an index of them that also holds the refused
sends and the queued edits. The writer (`drafts-writer.ts`) loads as the desk
starts, out of its first paint. A key writes only the draft it changed, a quarter
second after the last key and within two seconds of steady typing, and at once
when the window hides or closes and before Quit or an update
(`assertDraftsSaved`). Until December 2026 every draft was one value,
stringified and stored whole on every key; it moves over once, on first read.
`tsx scripts/test-draft-persistence.ts` holds the writes, the flushes and the move.

Restoring a refused send is where this gets subtle, and the trap is timing. A
send can settle long after the composer cleared; restoring a draft then would
overwrite the paragraph the person has since typed, losing work in the name of
saving it, or paint it into whatever session is on screen by then. Anything
that repaints the textarea later must first check that the draft is still
empty and the session has not changed; otherwise leave the text in `drafts`
and say so.

A queued message is edited in the composer, never in its row of "Up next"
(`src/state/queued-edit.ts`, on the desk, in a laptop's browser and on the
phone). The pencil holds it on the host (`editQueued` `pause`,
`LiveRequest.editing`), so a turn ending mid-edit sends what was ahead of it
and nothing after: it keeps its place and what's behind it waits too
(`keepsLine`). Its words, files and chips go in the composer under a draft of
their own (`queuedEditKey`), and the draft being written waits under its own
key exactly as it was (words, files, chips and, from the textarea, the
caret), so ending the edit is switching back. A caret the composer places a
frame later (`focusComposerSoon`) belongs to the draft it was placed in, and
is dropped once the field holds another: the edit's words asked for one at
their end, and an edit ended before the next frame drew put it in the draft
brought back. The edit is kept with the
drafts (`QueuedEditRecord`), so another Thread opened mid-edit, or a reload,
comes back to it. Enter or ✓ saves it in its place (`edit` carries the files
the composer sends now), and the queue goes on; ⌘↩ saves it and sends it
into the running turn, as the row's ↑ does, whichever way `steerOnEnter`
turns the two keys for a new message; Escape or Cancel releases an unchanged
message this edit paused. Opening an existing edit hold and canceling leaves
it held. From the pencil press until the pause answers, this window reserves
the composer and marks the row Opening. Only a confirmed edit becomes a draft.
The host reports a hold without naming a device or window. With no matching
local edit, the row says “Paused for editing” and offers Resume to send the
queued version. If the reply is lost, the window never retries or resumes
the message on its own. The host queue determines what Save does
(`editStanding`): one sent or removed before the save (another device, or a
race) says "Already sent · Send this as a new message", and one another
device saved first says "Queued message changed · Save yours over it";
Enter does what the line offers, and a refused save keeps the words in the
field. `npm run test:queued-edit-ui` plays the host's queue rule in the page
and holds all of it, phone included.

The web app's phone composer keeps the same promise across a page the system
may kill at any moment (`src/web-client/drafts.ts`): each Session's draft and
New's are kept in `localStorage` by account and place, written a quarter second
after the last key and at once when the page hides or the composer closes. A
send mints the message's request ID in the composer; the words leave the field
at once but stay in the draft under that ID until the host confirms them, and
the renderer's outbox (`message-outbox.ts`) holds the message under the same ID
across a reload, so a page that dies mid-send finds it again rather than
losing it or sending it twice: re-asked under its ID, which the host settles by
(`LiveConversations.submit`), it lands once. A steer is kept the same way
(`steerTo`): its action takes the composer's ID, and with no turn left to
steer, or a steer the host refused before the harness heard it, the words go
as the next message under that ID; the host takes one ID once, as a steer or
as a message. The host admits messages to a conversation in the order they
arrived (`admitInOrder`), whatever each resolves first. A host that comes back
after a crash pauses what was still queued, as a quit does, and Resume wakes
the conversation. `npm run test:send-race` sends from the Mac, a phone and
another Mac at once, through the protocol's gateway, with lost replies, cut
links, messages taken twice from the account and restarts, and holds each to
landing once, one turn at a time, in arrival order, with nothing left queued.
The outbox never turns the person away for a host that can't take a message
yet (`sendTo`, `steerTo`, `delivery-policy.ts`): a message is drawn and kept at
once, and one conversation's messages reach the host one at a time, in the
order sent. A host that's away (the composer sends to a live conversation
while disconnected), slow (an answer past `DELIVERY_PATIENCE_MS`, or the
bridge's `HostCallTimeoutError`) or busy (a rewind, a provider switch, a turn
still ending, a move in transit; `waitsFor`) leaves it waiting, with that
reason on its row in the queue ("Waiting · …", with Send now and Remove), and
later messages wait behind it; it goes by itself under its one ID. A steer
shows as steering until the turn takes it; a host busy with the previous steer
is asked again for `STEER_BUSY_MS` before the words go next, and a steer whose
outcome is unknown no longer holds the next one (`LiveActions.submit`).
`npm run test:durable-outbox` holds it to that against a scripted host: away,
busy, 5 s stalls, a lost answer, duplicate tries, steers mid-turn and a reload
mid-delivery; `test:steer-landing` checks a message queues and a steer lands
mid-turn on each of the six harnesses by its own driver's landing.
A refused message comes back
into the field only if the field is empty, else it's kept under the composer
with Retry (`outbox.ts`). Under each sent message the phone says where it is,
in a word (`delivery.ts`): Waking…, Sending…, Not confirmed · Retry, Queued,
Delivered; and the status capsule says Working only once the host started the
turn. `npm run test:cloud-conversations` (`test-web-client.ts`) covers the
rules, and the web proof's Mac (`prove-web-client.ts`, `begin`) gives the
phone's behaviour cases a Thread of their own on each scripted cue.

When something can't be reached, the web app says where it stops, never just
"off" (`src/web-client/diagnosis.ts`): the chain this phone → Mako Cloud →
the Mac (or the cloud machine) → its harness, each reached, not reached, or
not checked, from what each call last met (`reach.ts`: the gateway's own
outcome and correlation ID, kept by the place it went to), the list's word on
a quiet Mac (last seen, clamped to now) and the open Session's failed start.
One headline names the first hop that failed. Try again reads the list afresh
and asks the Mac. Copy diagnostics quotes IDs, versions and times, never
secrets.

Where the hop that failed is the device, the card names its stage
(`DiagnosisStage`) and gives the one thing that brings it back (`fix`).
That's something done on the device itself, since the phone can't do it, and
the card leaves by itself once the device answers. The stage comes from what
the device said as it went: its runtime's `going-quiet` reason, which the
account carries as `QuietDevice.why` on `device-quiet`. The stages are:

- `sleep`: asleep. Where another of the account's devices is awake on its
  network, Wake (below); otherwise the fix says what to do on it: press a key
  or open its lid.
- `quit`: Mako is closed. Open Mako there.
- `sign-out`: signed out. Sign in there.
- No reason: it dropped. It's asleep or offline; wake it or check its
  network, with the causes it may be.
- A Mako older than `DEVICE_MAKO_NEEDED`: it needs Mako's update. Update it
  there.
- A link that fails while the account doesn't call the device quiet: its
  network. Mako reconnects by itself.

A quiet device's stage and fix are said plainly wherever it shows, in the same
words (`quietTitle`, `quietFix`, `quietLine`), never only in Copy diagnostics:

- A Thread on it: on a phone or tablet, over the composer's words
  (`QuietDeviceLine`), whether the Thread is read from its copy or only its
  waiting messages show; in a laptop's browser and on the desk, the notice
  over the composer (`useCopyNotice`), the fix on its line. The bar's moon
  stays; no card or strip says it again.
- Settings › Devices & sync › Devices, on every form: "Asleep since 14:02" ("Mako
  closed", "Signed out"; "Quiet" where it said nothing), its fix under it.
- A row in the rail or the phone's list: its tip and spoken label
  ("Studio is asleep, last seen 3 hours ago").

Wake (`docs/device-wake.md`): each device says how it's woken (its MACs, a
hashed name for each network it's on, whether waking is on, a Sleep Proxy on
Wi-Fi), read without root and carried on the account's list as `wake`.
`wakePlan` picks a peer awake on the sleeper's network; the peer reads the
sleeper's MACs from the list itself (`mako:wake-send`), never from the caller,
and broadcasts the magic packet on UDP 9 and 7. A phone reaches the peer
through the gateway; a Mac or an agent (`machine`'s `wake`) asks its own host
(`mako:wake-device`). The woken device is asked to stay up (`mako:wake-hold`:
`caffeinate -u`, then a 10-minute idle hold), since a packet's wake is a dark
one. Every quiet-device surface and the place picker's rows use one action
(`useWake`, `WakeAction`, the pickers' `provideDeviceWake`): Wake, "Waking Studio…",
cleared when it answers, or after 30 s why it probably didn't and its fix. No
peer on its network: no Wake, the fix on the device, Continue in the cloud
where the Thread may move. Turning a Mac's waking on (`pmset -a womp 1`) takes
the person's password, asked from that Mac's own row in Settings › Devices & sync ›
Devices. A proof never wakes or sleeps the Mac it runs on: a screenless host
neither stirs it nor holds it, and `test:device-wake-live` sends to a made-up
MAC on a high port.

The desk's stage panels say them too. A read the network failed is asked once more; a change never is
(`Gateway.rest`). An account whose Mac was never heard from gets Connect your
Mac (`connect-mac.tsx`), which ticks itself from `device-joined` and the Mac's
first rows or answer; a Mac the account calls quiet connected before, and gets
the diagnosis instead. Only `owner-unavailable`, `unavailable` and `restarting`
say a place wasn't reached; any other refusal came from one that answered, and
a Mac's live update is it answering. Mako Cloud's standing is one fact for the
list and every Thread (`cloudReach`): the live account stream, else the last
request. A Thread's app is said once per screen (`appShownAs`): the capsule's
App running · Open on a phone, a card per server with a tablet's or laptop's
room (`previews.ts`, read from `mako:thread-app` while the Thread is in front,
closely while it starts, and passively, so a window left open on a cloud
Thread neither wakes its machine nor keeps it running); loopback links in its
transcript open there. A move between a Mac and the cloud is watched, not
waited on: a Mac's rows say it from its first step (`ListedSession.move`,
link version 11, `MovesUnderWay`, cleared when the move stops running however
it ended), a watched conversation's owner relays each `thread-move-step` and
`thread-return-step` (`SessionPublisher.own`), packing with its upload's bytes
(`SentProgress`), and a strip above the Thread's transcript, which stays with
its composer (`move-card.tsx`), draws a bar that only goes forward
(`move-progress.ts`), written through refs, from the step's start as the list
said it. After `own-branch` with `to` the forked conversation is followed. A
move's answer the network lost is `unconfirmed`, never a failure: the Mac is
asked again under the same move ID (`followAnswer`), and a later step
overrides it; Retry mints a new move only after the owner's refusal. A turn a
refused move paused goes on here in words that say it stayed
(`SavedContinuation.stayed`), so no transcript draws "Moved to the cloud" over
it.

A client and a device on the same network or tailnet talk directly
(`docs/direct-routes.md`, `@mako/protocol/direct-routes`). A host client (the
`CloudAccount.session()` that another Mac's desk uses) and the web client's
`Gateway` both wrap the gateway session in `directRoutedSession`. It asks the
device for its routes through the gateway (`mako:direct-routes`, passive),
and moves new calls and live followers when a direct route proves faster.
If it closes or goes silent, the client falls back immediately. Repeats use
the original connection while available and the gateway after that. The device
runs an operation once by ID (`CarriedOperations`, shared with the direct listener).
The device's side is `DirectRoutesHost` (`transport/direct-network.ts`,
`direct-server.ts`):
- a TLS listener on each private IPv4 address of a real interface, with its
  own pinned certificate;
- Tailscale Serve on 47443 to a loopback listener, set only where HTTPS is on
  and the port is free, and said only after it reaches itself.

Both take only a gateway-signed connection token for the device's own account
(checked against the cloud's `/.well-known/jwks.json`, `connection-token.ts`)
and the same actor rule as the gateway. A device removed or signed out
(`device-removed` on the account's stream) loses every direct connection at
once: listeners close its connections and refuse its tokens
(`DirectRoutesHost.revoke`), across a host restart too (`direct/removed.json`,
held `REMOVED_HELD_MS`, past its last token's life), and clients stop reaching it directly
(`DirectRoutedSession.removed`). A browser takes only the tailnet
route: no browser trusts a LAN IP's self-signed certificate, and an https page
can't open `ws://`. Cloud machines don't listen; the gateway is their only
entrance. `MAKO_DIRECT_ROUTES=0` turns it off. `npm run
test:cloud-conversations` (`test-direct-routes.ts`) and `bench:sync-latency
-- --direct` cover it.

The account's devices are one component on a Mac and in a browser
(`src/components/settings/devices.tsx`, `Devices`): Settings › Devices & sync › Devices on the
desk (`devices-section.tsx`, fed by the host's `mako:cloud-devices`) and the
web app's Settings (`web-client/devices.tsx`, fed by the account's list and
the gateway). It reads nothing itself; `form` picks a window's sizes or a
finger's. Every rule it shows is in `contracts/account-devices.ts`, so both
say the same of a device: its family (`deviceFamily`: a `runtime` device is a
machine of the person's own), its health (`deviceHealth`: the account's
`device-quiet` where the list hears it; then `heard`, a device that lists
work the account doesn't call quiet, which is there whatever its record says;
else `lastSeenAt`, which is only as new as the record's last read and which
the cloud writes as a device joins, so one that never moved past that never
connected. A row is evidence of when it was heard, never of now, so the
list's word, quiet or there, counts only while the list is current: in a
browser, followed live and said something within `HEARD_FRESH_MS`
(`deviceReadings`; each event and each re-read of the devices while Settings
shows makes it so), never a list painted from the cache or one being
followed again; on a Mac, while its own link to the account is up
(`deviceEvidence` in `lib/device-places.ts`, over the conversations its host
lists). Otherwise the counts stay and each record speaks for itself),
whether its Mako is behind (`needsMakoUpdate` against `DEVICE_MAKO_NEEDED`; a
checkout's 0.0.1 is never judged), and the lines Add a machine shows
(`joinCommand`, `containerCommand` after `CONTAINER_APPARMOR_COMMAND`, which read the container's profiles from its
image), which are `docs/linux-device.md`'s and
change with it. Every line runs as it's written: where a window can't name
the cloud the container's line passes the shell's own `MAKO_CLOUD_URL` on,
never a placeholder a shell would read as a redirection. A Mac names the
cloud it's signed in to; a browser names the one its gateway says of itself
with its connection (`WebConnection.cloud`), since the app's own host passes
on only the app's routes and a machine can't join there. A row's facts say each thing once (`deviceFacts`: a Linux
machine's system leaves out the Linux its kind said), each kept whole when the
line breaks. What runs on a device is its Threads, counted from what the
window already holds: a browser folds the list's rows by Thread, a Mac its
conversations by the place they name; which rows are Fins the list doesn't
say. Add a machine waits on the account's `device-joined`
(`cloudAccountStore.joined`, `accountListStore.joined`) and turns into what
joined; while it's open the join's toast is left out (`addingMachine`). The
account never says a join failed, so the sheet stops claiming a wait once a
code's life is past (`JOIN_WAIT_MS`, by the list's clock, which is read again
when the window comes to the front; copying a line starts the wait again) and
says how to get a new code (the join line again; in a container
`CONTAINER_START_COMMAND`, since a container whose code ran out has stopped
and keeps its name, so its run line can't run twice); a machine that joins
after still turns it. Over SSH, the first way a Mac's sheet offers (`ssh` on `Devices`,
`machine-ssh-setup.tsx`), is a setup the Mac's host runs itself
(`usage/machine-setup.ts`, `MachineSetups`): the person's own `ssh` with
`BatchMode` and `StrictHostKeyChecking=accept-new`, one POSIX script on its
stdin (`machine-setup-script.ts`) that lays the host out as the Linux image
does (Node, `MACHINE_NODE`, runtime/host/Dockerfile's, pointer-compressed on
arm64 too where its glibc runs that build, `machineNodeBuild`; the Mac's own
build from `hostBuildCheckout`, `npm ci --omit=dev --workspace @mako/host`
there, pruned), joins with `mako-host join --json` and runs it as
`mako-host.service` does. The code is the person's to approve on the account's
page, which opens once; nothing on the Mac approves it. Every stop is a state
with its one fix (`MachineSetupFix`: a line to run here, or retry, which goes
on from what's installed). Settings (`mako:machine-setup-start`, the
`machine-setup` event), the agents' `machine` tool (`mako:machines-act`,
`MachineTool`: on full access it runs; below it a machine is the person's, and
the refusal names the one field in Settings; never another device's Apex's) and
`mako-host machine add` are its three doors. A setup that's ready is recorded by
its device (`machines.json` beside the cached Node builds), so Remove in
Settings, once the account removed the device (`removed` on
`declareCloudAccountMethods`), takes Mako off that machine over the same SSH
(`MachineSetups.uninstall`); a device sends the name it joined as with its usage
digest, not its hostname; the bridge carries Settings' calls
as one member (`machineSetup`) and the store follows the events once Settings
loads it, so none of it weighs on the desk's start;
`scripts/test-account-devices.ts` drives it through a stand-in `ssh`. On a phone a row's facts break between facts and its
lines wrap, so nothing runs into Remove or is cut;
`scripts/test-account-devices-pane.tsx` checks each fact is whole and none starts with a dot. A
removal pressed in the sheet fails in the sheet (`failure.device`), never
behind it. Where a Thread runs is one glyph
(`ui/place-mark.tsx`, `runPlace`): a cloud, a server for a machine of the
person's own, a laptop for a Mac. The device's kind travels with the row
(`LiveSummary.elsewhereKind`, from the account's devices in
`CloudConversations` and `sessionOf`), and a conversation's place stays what
its listing said through its live batches (`summaryOf`), so a window that
lists after one still names the machine. `scripts/test-account-devices.ts`
holds the rules, and `scripts/test-account-devices-pane.tsx` draws the pane in
the desk's and the touch form without a window: each device's row, Add a
machine joining, its code run out and a removal failing, Wake, trusted devices
and browsers (`web-desk.html?machine` and `phone-apex.html?machine` still run
Threads on a machine).

For a completed tool result longer than 12,000 characters, Show end jumps to
its final line. Show start restores the beginning, including any recovery
instructions. Show all reveals the whole available result. Show less returns
to the start. Copy always uses the whole result. Running output continues to follow the latest text.
