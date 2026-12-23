# Caches: host conversations, threads, sessions and the sync daemon

An audit of what the host's conversations and threads domains, `@mako/sessions` and mako-syncd keep for later, how
each is bounded and let go, and whether it can serve something stale. Numbers come from scripts run on copies of one
person's views and catalog cache, on a Mac at load average 40-50 unless said. Desk caches and the host's other domains
are audited beside this one (`desk.md`, `host-edges.md`).

## Fixed in this pass

| What | Before | After | Test |
| --- | --- | --- | --- |
| `SessionCatalog.hold`, `sendRecords` and the stale-view rebuild opened a session whole to take its ref | A 127 MB view read whole: 4.6 s, +400 MB heap, peak RSS 800 MB. mako-syncd reached 956 MB RSS and retired over its memory limit while doing this | The ref comes from the view (`served`): one page read, 23 ms and +3 MB on the same view | `packages/sessions/test/catalog-refs-not-whole.mjs` |
| The history tool's native sessions read whole (`thread-history.ts`, `opened`) | Up to 4 kept, 256M characters together, for the host's life. Measured at 1.5 bytes of heap a character, about 400 MB | Also let go 3 minutes after the last call read one, timer included | `scripts/test-history-opened-idle.ts` |
| View temporaries' SQLite journals (`views/*.view.db.<id>.tmp-journal`) | Never swept: 14 found two months on (small, but forever) | Swept with the temporary, once a minute old | `packages/sessions/test/view-temporaries.mjs` |
| The catalog's cache file (`catalogs/<identity>/metadata.json`, 2.6 MB, 5,629 rows) | Written in place every 30 s while any session grew. A reader stopped mid-save (as one retiring over memory is) leaves it cut short, and the next start peeks every session again | Written beside it and renamed over it | `packages/sessions/test/catalog-cache-saves.mjs` (the file is replaced, not written into) |

Tried and dropped: keeping each catalog row's JSON so a save rebuilds only changed rows. Quiet, `JSON.stringify` of the
whole cache took 13.6 ms. Joining the kept rows took 4.5 ms, but encoding the joined string brought it to 16 ms. No win.

## Inventory

Hit rates are measured where the row says how. "Not measured" means no counter exists and none was added.

| Cache | Where | Holds | Key | Bound | Eviction | Invalidation | Hit rate / cost measured | Concurrency, restart, sleep, other devices | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pager parse cache | `conversations/paged-entries.ts` `EntryPager.cache` | Parsed journal rows of paged entries | The paged entry object | 2M characters a journal | LRU by characters; cleared on every residency sweep (`forgetReads`) and on release | A row is detached before the journal writes over it | Not measured. One field read after another, or `JSON.stringify` of a paged entry, parses once instead of once a field | Holds nothing once the journal closes, so entries can be collected. Bounded per journal, not across journals: with no load and at most `recent` loose conversations no sweep runs, so N pinned journals can hold up to N × 2M characters parsed | OK. A shared budget would bound the worst case; not shipped |
| Live history views | `conversations/live-history-reader.ts` | Captured snapshots windows read history through | Token (UUID); one view per conversation, epoch and revision | 4 a conversation (`VIEWS_PER_CONVERSATION`); 128 MB beyond what memory holds | LRU by `used`, weighed after each capture and every `PRUNE_MS` | Conversation released or loaded cold; roster change renames the token and keeps 3 aliases | A copy's 10 s reads push a window's view out within about 40 s (fin:sync-wire's numbers, from another device's log) | A missing view is refused and the window re-reads once (`withLiveView`) | Thrash owned by fin:sync-wire (stop the copy's polling, keep the window's view apart) |
| Copy views | `contracts/copy-history.ts` | Views of an offline device's copy | Token | 8 (`COPY_VIEWS`) | Least recently read | Copy moved on: the read is named expired | Not measured | Per process (Mac host, browser) | OK |
| History read records | `contracts/history-pages.ts` `HistoryRecords` | A read's remaining serialized frames | Record UUID | 8 records, 32 active reads, 4 kept for local windows | Oldest pages first; idle 10 min | Frames are immutable; a lost reply pins nothing | Not measured | A remote reader can't push out a local window's read | OK |
| Prompt indexes | `conversations/prompt-index.ts` | Each conversation's prompts, live and native earlier | Conversation | Per conversation held | With the reader | Snapshot revision | Not measured | Per host | OK |
| History tool: records read whole | `conversations/thread-history.ts` `opened` | Whole native sessions | Path + catalog row stamp | 4 sessions, 256M characters, none over 64M | LRU; idle 3 min (this pass) | Row stamp moved: read again | `test-history-opened-idle.ts`: calls 100 ms apart share one read | A cold row is never served from it | Fixed (idle expiry) |
| History tool: turn indexes | same, `indexes` | Turn-opener counts per 200-entry chunk | Record path + view identity | 64 records (`RECORD_INDEXES`), numbers only | LRU | An append extends; a rewrite counts again | Not measured; numbers only | | OK |
| Session views on disk | `packages/sessions/src/view-cache.ts` `ViewCache` | Decoded sessions, one SQLite file each (`~/.mako/views`) | sha256 of the record path; stamp (bytes, mtime, revision) and decoder build checked | 512 MiB | Least recently used by file mtime (touched on each read) | Stamp or translator build differs: decoded again; `continued` extends a grown record | On one Mac: 152 views, 512 MiB, at its budget. The largest is 127 MB, one quarter of the budget; its whole decode took 10.1 s. A record that grows is continued (564 times for one) | Writes are serialized per process; publish by rename; Windows readers read a hard-linked snapshot. `continued` cloned the file: copy-on-write on APFS, Btrfs and XFS, **a full copy on NTFS and ext4** (measured: 126 MB a continuation on both) | Fixed temporaries. **Fixed** since: a continuation writes its own entries into a file of its own beside the earlier ones' (`ViewMeta.parts`), 126 MB → 0.08 MB a continuation on NTFS and ext4. The view a quarter of the budget: below |
| Session views held open | same, `open` | Open readers | Path + inode | 8 (`OPEN_VIEWS`) | LRU | Replaced file: new inode | Not measured | | OK |
| Session views in memory | same, `memory`; `catalog.ts` `memoryViews` | Fast-decoding sessions (< 10 ms), and every view of a catalog that writes none | Path | 192 MiB and 16 views (`MEMORY_VIEW_BYTES`, `MEMORY_VIEWS`) | LRU | Same stamp check | Not measured | Weighed by compressed bytes; a whole view by characters × 2 | OK |
| Decodes in flight | `catalog.ts` `decoding` | Shared decode promise | Path + stamp | In flight only | On settle | | Two asks share one decode | | OK |
| Followed reads | `catalog.ts` `opened` | Where a follow takes over | Path | 8 (`OPENED_KEPT`) | LRU | | | | OK |
| Catalog cache file | `catalog.ts` `saveCache`, `catalog-cache.ts` | Every native file's row (bytes, mtime, peek version, ref) | Path | One file per catalog identity (2.6 MB, 5,629 rows on one Mac) | Rewritten whole, at most every 30 s, only when changed | `CATALOG_CACHE_VERSION`, per-row peek version | 13.6 ms to build quietly | Written atomically (this pass). 672 identity folders, 647 untouched for 14 days, 779 MB: retention is fin:disk-footprint's | Fixed write; retention handed over |
| Kept outputs | `packages/sessions/src/kept-outputs.ts` | Full tool outputs a page cut | Output id | 4,096 copies, 16 MiB | | | Not measured | | OK |
| Record readers | `record-reads.ts` | Open record readers | Path | 8 (`READERS_KEPT`) | LRU | | | | OK |
| Remembered record sizes | `record-files.ts` | Sizes read | Path | 8,192 | Cleared whole at the bound | | | | OK (a clear at the bound costs one re-stat each) |
| Ledger annotations | `threads/session-memory.ts` `annotations` | What the ledger says of a native session | Harness + native id | One a session listed (about 6,000) | 2 s TTL checked on read; never deleted | This host's writes at once; another host's within 2 s | Not measured | A wall-clock TTL: a sleep expires it, which is right | OK |
| Workspace presence | `threads/catalog.ts` `workspacePresence` | Whether a temporary-root cwd still exists | cwd | Temporary cwds only | 60 s TTL on read | | | | OK |
| SQLite page caches | live journals (default 2 MB a connection), attribution journals (`READER_CACHE_KIB`/`WRITER_CACHE_KIB`), WAL primer 128 KiB, the pager's temporary 64 KiB, view readers (default) | Pages | | Per connection | SQLite LRU | | malloc was about 0.2 GB of a 2.0 GB host (fin:host-memory's vmmap) | | OK |
| Thread index | `threads/thread-index-store.ts` | Index of every Thread's text | | `THREAD_INDEX_TEXT_CHARS` a journal | | Settles 1.5 s after a change | Not measured | WAL, `temp_store = MEMORY` | OK |

## What else was found

- **mako-syncd retired over memory** once on this Mac (05:27 UTC), at 956 MB RSS, while a 104 MB Codex rollout was
  decoded in its child and read whole in the reader. The fix above takes away the whole read for holds, sends and view
  rebuilds. A thread read whole on purpose (`catalog.open`, the daemon's `open` call) still costs what the thread weighs.
- **Wall clocks for cache freshness are right.** A TTL counting sleep expires a cache across a sleep, which is what
  freshness wants: another device may have written meanwhile. `AwakeClock` is for limits on work.
- **No class- or module-level Map or Set in `packages/host/src`, `packages/sessions/src`, `packages/protocol/src` or
  `packages/git/src` only grows**: a static check of `.set`/`.add` with no delete, clear or size bound found none.

## The view a quarter of the budget

On one Mac, the largest of 159 views (536 MB in all) was 133 MB: a Codex conversation of three months, decoded with
the 12 earlier rollouts it continues, into 38,582 entries and 259 million characters. It took 10.1 s to decode.

- **Why it's that large**: shell commands' output, kept whole. 24,838 `exec_command` entries hold 207 million of the
  characters, many near Codex's own 1 MiB cap on an output. Tool rows are 92 MB of zstd bodies and 16 MB of brief
  forms (the head a page shows). Text, thinking and the person's messages are 3 MB. Few outputs repeat: identical
  ones are 1.1 MB.
- **Paged already**: a page reads 200 rows' brief forms and an entry its own row, so no read costs the view's size.
  The one cost that grew with it, the copy each continuation made, now writes only what changed.
- **Worth its share**: it saves 76 ms of decoding per MB it weighs, against a median of 31 for the 159 views and 1.3
  for the cheapest. An eviction by size would drop the one view that is slowest to make again; evicting by decode
  time saved per byte, then by age, would keep it and drop the views that are cheap to decode again first.
- **What would shrink it, measured on its rows**: compressing each row at zstd level 19 instead of 3 saves 8%.
  Compressing 1 MiB runs of rows together saves 21% but loses reading a row on its own. Briefs of rows whose
  compressed body is under 16 KB are 16.0 of the 16.3 MB: trimming those bodies as a page reads them would save
  12% of the file, for a decompression of each such row a page shows.

Not changed: splitting or paging it further buys no read, and the decode-cost eviction and the dropped small briefs
are trade-offs of their own, left for whoever owns the view cache's budget.

## Not verified

- Windows and Linux: the fixes are platform-neutral (a rename, a sweep pattern, a timer, a lookup), and the tests use
  temporary folders, but they ran on macOS only. The full copy per view continuation on NTFS and ext4 was read from
  `cloneFile`, then measured (`bench:view-continuation`, a 126 MB view continued 30 times, the system's count of
  bytes written): 126 MB a continuation on NTFS (Windows 11) and on ext4 (a loop device in a Linux container), 0.5 to
  0.8 MB on APFS. After the fix: 0.08 MB, 0.07 MB and 0.2 MB, and the median continuation 46 → 8 ms, 102 → 5 ms and
  27–74 → 15–35 ms (a loaded Mac, alternating runs).
- Hit rates where the table says "Not measured": no counters were added.
