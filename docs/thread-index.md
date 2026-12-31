# The Thread index

Every search surface finds a Thread of any age as fast as one from this morning. The window lists only the newest
Threads (the rail draws 600), and the journals, the Thread store and the catalog each know part of the rest. The
Thread index is one small SQLite file per profile, `<dataRoot>/thread-index.sqlite`, with a row for every Thread this
device has heard of and a capped excerpt of what was said in it. The rail's search, ⌘K, ⌘⇧F, the @ menu and
`thread_search`'s project search ask it. None of them walks journals or the window's rows to find an old Thread.

## What a row holds

One row per Thread: its ID, title, folder (or the account's project key for another device's row), device, harness,
the Thread that started it, when it was made and last worked in, where its body is (`hot` here, `cold` here but its
records retired to the account, `remote` on another device), whether it's archived, and its newest native session file.
An unplaced native session has a row too, keyed `session:<harness>:<native id>`.

The searchable text is the journal's first prompt, its newest reply and then the newest prompts and replies that fit,
at most 4,000 characters a journal (`THREAD_INDEX_TEXT_CHARS`). A reply is a turn's last text block. Titles and text
are masked on the host the way the history index masks them (`maskWritten`) before they reach the file. A Thread costs
2–5 KB.

The file is a projection and never pruned. An index of another shape is dropped and built again from its sources,
never migrated (`SCHEMA` in `thread-index-store.ts`).

## How it stays current

Two worker threads do the work, so the host's loop only masks and forwards:

- **The index worker** (`thread-index-worker.ts`) holds the only connection to the file. Writes come 500 rows to a
  message and commit as one transaction; searches run between them.
- **The reader** (`thread-index-reader-worker.ts`) opens the Thread store and journals read-only. It reads the store's
  Threads, titles, parents and which journals and session files are each Thread's, and posts only rows that changed.
  During backfill it skips journals whose size and modification time match the stored version.
  A turn starting or ending requests a fresh excerpt. When the masked text and owning Thread are unchanged,
  the index saves only a changed source version. A move rebuilds the search rows for both Threads, even when
  the text stays the same.

The sources:

- **Journals.** A turn starting or ending marks its journal; 1.5 s later the reader reads its excerpt again.
- **The Thread store.** Read at start, when the host says Threads changed, when an edge is added, released or its Fin
  moves (`ThreadStore.onEdges`, heard after the write's transaction has closed; a Fin's steps say nothing, and an edge
  reads only the store again, never the catalog or the archive), and every 10 minutes, since a deletion by another host
  says nothing here. The first read after a start forgets Threads the store no longer has. A merged Thread's sessions
  go to the Thread it merged into. A Fin this device placed on another has a Thread here and nothing else, and this
  device's row outranks the account's: its row names the device it runs on and its conversation there, `remote`, so it
  opens from here (`readLocalThreads`). One moved on to the cloud names neither and opens by the account's list, and a
  Fin that runs here names no device. A Thread that's no Fin here says nothing of a device, so one the account's list
  named (on a placed Fin's device, its Apex's Thread) keeps the device it gave.
- **The catalog.** Compared 1,000 rows per turn of the host's loop. Archived Threads are marked, and an unplaced
  native session the catalog drops is forgotten. A Thread with a journal here keeps its journal's folder: a session file
  back from the cloud still names the machine's until its harness opens it here.
- **Titles.** A rename reaches the row at once.
- **The account.** Rows from the account's listing of every device's Sessions, and rows its Thread index search
  returns (`ingestRemote`). A remote row never overrides one this device wrote. Another device's rows carry a title,
  project and snippet only: the account doesn't return their text.

### Backfill

The first start reads every journal once. The index records each journal's version as it goes, so a backfill cut off
by a quit carries on where it stopped; once all journals are read it records `backfill = done`, and searches say
`complete: true`. On a copy of a Mac with 5,997 Threads and 753 journals, the reader read the store in 139 ms and the
journals in about 3 s on one thread (slowest journal 347 ms, a 2.7 KB excerpt each on average). Through the two
workers on a busy Mac, with a 6,500-row catalog beside it, the whole first backfill took 9–16 s; the host's loop was
held 1.3 ms at the median and 2–3.5 ms at the 99th percentile, at most 8–18 ms once. The file was 10 MB. A restart with
the backfill done is ready in about 0.2 s and reads no journal again.

The host logs one line per written batch and per backfill step under `thread-index`.

## Searching

Each typed word is a phrase and the last is a prefix (`ftsQuery`), all of them required. FTS5 ranks by bm25 with the
title weighted ten times the text; the best 400 are re-ranked with recency (a 14-day half-life) and the words around
the match come back as a snippet. A part of a word in a title and the head of a Thread ID match too, as the rail's
search always did. On that copy (12,500 rows), typical queries answer in 2–6 ms; "the" takes about 16 ms. Surfaces
ask from two characters on.

When the account offers a Thread index search, the same words are asked there behind the local answer, which never
waits for it. What it finds of other devices' Threads goes into this file, so the next keystroke has it.

## Where it's asked

- **The rail.** Search adds the index's hits after the rows the window lists, with a snippet line. Search includes archived
  Threads and offers Restore. The Archived view searches only archived Threads. Below the list,
  "Older Threads N" opens a page of 50 at a time of the Threads older than the oldest listed one (no Fins, nothing
  archived).
- **⌘K.** Typed words add the index's Threads the catalog doesn't already offer.
- **⌘⇧F.** Conversations the index finds join Search's list with their snippet.
- **The @ menu.** Two typed characters add up to six older Threads; each inserts the same `@thread:` token a listed
  Thread does, from the session the catalog lists for it.
- **`thread_search` with `thread: "project"`.** The Threads the index ranks for the words are read first, so the
  search's budget goes to them. Ranked Threads the budget didn't reach are named under "Also matching, by the Thread
  index" with their date and snippet. The list of Threads that couldn't be read is left out of a project's answer.

## Opening a hit

`threadIndexOpen` says how a hit opens, in this order: the window's row for its session file; else its journal, which
reads the records back from the account first if they were retired (`ensureLocal`, `pullCold`); else, for another
device's Thread (a Fin placed there from here among them), its conversation there while the window lists it, then the
account's Cloud history; else it's missing. Surfaces open a Thread the window lists by its ID
first and ask the index only for one it doesn't.

Opening an indexed cold Session pulls its originals on demand. Concurrent opens of the same Session
share one pull. The catalog announces the row from its saved listing without rereading the other
Sessions, including related Fins. If the listing is unreadable or its harness, native ID or path
doesn't match the recovered Session, the catalog skips the announcement. The verified records still
open. The row stays marked cold until the harness has the Session back.
Older recovery marks without a saved listing still need a catalog refresh.

## Files

- `packages/host/src/contracts/thread-index.ts`: the wire types.
- `packages/host/src/threads/thread-index.ts`: the host side (`ThreadIndex`), its sources and methods.
- `packages/host/src/threads/thread-index-store.ts`: the schema, merge rules and search.
- `packages/host/src/threads/thread-index-text.ts`: a journal's excerpt.
- `packages/host/src/threads/thread-index-sources.ts`: the Thread store read.
- `src/state/thread-index.ts`: what the window's surfaces call.
- `scripts/test-thread-index.ts` (`npm run test:thread-index`): backfill, resume, restart, renames, deletes, merges,
  the account's rows and search latency.

## Following a source after a handoff

Ask `thread_search` with `{"thread":"project","query":["render failure","release day"]}`.
An array requests one to four literal searches together. A string still searches the full history as before.
Each result, in request order, has room for one saved decision and one piece of evidence. The decision comes
from the same scoped files and account lessons that `memory_recall` reads. It needs a decision marked as the
person's with a quote. A prompt, reply or tool output is evidence even if it sounds like an instruction.
This lookup never reads repository instruction files, changes rules or writes a lesson.

The index orders local Sessions. The host checks the underlying history even for an index hit. If a query
has no verified hit it widens to recent Sessions, up to eight newest pages total across the batch.
`widened` says it checked a Session outside the index results. `incomplete` means there may be more
history or a saved source could not be read. Use a string query for a deeper search or page Sessions with
`thread_read` and `sessions`. No match on the device says nothing about a different device.

Keep the hit's `source` object across compaction. Pass up to four such objects as `thread_read`'s
`sources`, adding optional `start` and `end` to each. The range starts at zero and excludes the end,
in UTF-16 code units, up to 512 per read. The returned end is the next start. Two ranges in one Session
share its page. The source identifies the project, originating Thread when known, artifact and revision.
A history artifact is a Session ID. A decision uses a digest of the scope and topic. The project digest
uses the account project key when available. With `portable: false` it only identifies this local folder.
A pointer carries neither file access nor a copy of the text.

Each read checks placement and permissions again, including after a remote page arrives. A changed grant
or unrelated project can return `denied`. An authorized but unavailable page returns `offline`.
An old revision returns `stale` when the current page can rule it out, or `incomplete` when an older page
or missing content could still explain it. A retained replacement record returns `superseded` without the old
text. Search again to get a current source. The revision checks the content observed during lookup.
It cannot establish that an old report still describes today's build.

Run `BENCH_PROJECT_RETRIEVAL=1 npx tsx scripts/test-thread-history.ts` after building to compare four
separate searches with one batch over the same local MCP fixture. It prints response text bytes and
process CPU microseconds for the upper median of ten warm runs. This includes client and host work.

### Compatibility

The tool split removed the `thread_history` alias at link version 46. Past transcripts can still
display that name. Use `thread_search` to find earlier work and `thread_read` with `turns: "last"`
for the newest turn. Session cursors still page older history, and `memory_recall` still supplies
lesson provenance and file locations.
