# Desk and client caches, 2026-12-22

Every cache the desk window, the phone's web client and the Electron desktop keep: what each holds, how it is bounded,
when it lets go, and what it costs. The host's caches are audited apart. Measured on macOS (Electron 43, Node 24) on a
heavily loaded development Mac, so timings swing; heap figures are repeatable to a few percent.

## What changed on this branch

| Commit | What | Before → after |
| --- | --- | --- |
| Count a settled answer kept again once in the prose cache | Bug: a text kept again added its characters again and kept its old place. The count drifted above what was held; past the limit the cache kept nothing. | `test-render-caches`: fails before, passes after |
| Hold at most 800,000 characters of settled answers' elements | The cache's bound was 6,000,000 characters of React elements, about 40 bytes of heap a character in a production build | 1,000 answers drawn: 51.9 → 34.6 MB at 2,000 characters each, 244.6 → 33.3 MB at 10,000 |
| Bound the text a transcript's file reads hold, not only their count | Bug: 400 reads × up to 256,000 characters, no total | 40 reads of 200,000 characters: 40 held (8 M characters) → 20 held (4 M) |
| Remove a fixture desk's client folders with the desk | Bug: a removed fixture desk left its agent views and desk windows' Electron profiles, with their Chromium caches | One development Mac: five left folders, 610 MB (0.6 to 244 MB each) |

## How it was measured

- **Heap per character** of a cached answer: render answers with React Markdown and the transcript's own plugins
  (`prosePlugins`, `rehypeAssetGroups`) and component keys, hold them, force two collections, compare `heapUsed`.
  Production React (`NODE_ENV=production`): 39 to 42 bytes a character; 12.5 without custom components, so two thirds
  is the `node` prop React Markdown hands `p` and `li`. Development React: 68 to 89. Positions are about a fifth of it;
  clearing them saved 22% and was not worth it (`treePieces` reads them).
- **Held heap before and after** the prose budget: the real `rememberSettledProse`, at each limit, fed 1,000 answers.
- **Hit rate**, prose: a replayed trace of 16 Threads of 80 answers (log-normal lengths, median 1,500 characters), three
  quarters of opens one of the last three Threads, mostly at the newest turns, a new answer every fifth open: 84.0% at
  6,000,000 characters, 81.4% at 1,000,000, 79.5% at 800,000, 73.9% at 500,000. A miss parses on the page at about
  1.2 ms a thousand characters (`prose-parser-client.ts`; 3 to 9 ms for a 2,000 character answer on this loaded Mac).
- **Hit rate on the mock desk** (`vite`, `?mock`), counters added for the run and removed: three rounds over seven
  Threads, switching and scrolling top and bottom. Settled prose 124 hits of 128 reads (97%); code highlights 2 of 8
  first renders (the rest arrive from the worker and are then kept). The mock Threads name no files or media, so the
  file-reference, turn-media and transcript-file caches were not exercised there; their behaviour is from their tests.
- **Highlighted code**: `highlightCode` on a 7,600 character TypeScript file, 100 variants: 14.4 bytes a character
  held, 26.5 after a structured clone (what crossing from the worker makes: every token's colour string is copied).
- **Disk**: `du` of each profile folder under Application Support; entry dates and the chunk URLs inside entries for
  the code cache.

## Inventory

Hit rates are "not measured" where no run exercised the cache; the cell says what covers it instead.

| Cache | Where | Holds | Key | Bound | Eviction | Invalidation | Hit rate (how) | Cost | Correctness | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Settled prose elements | `src/components/transcript/settled-prose.ts:18` | Rendered React elements of a settled answer | Answer text | 600 entries, 800,000 characters (was 6,000,000) | LRU; a hit refreshes | None needed: elements read context when they render | 97% mock desk; 79.5% trace model | ≈40 B/char production; ≤ ~33 MB | Count drift fixed; desk and phone share it | Fixed, shrunk |
| Code highlights | `src/lib/highlight-client.ts:16` | Token lines per code block | Language + source | 300 entries, 1,500,000 characters of source | LRU by `want`; `get` doesn't refresh | Content-keyed | 2/8 first renders on mock; "made once" in `test-render-caches` | 26.5 B/char after clone, ≤ ~40 MB | Sound | Opportunity: intern colour strings on arrival, ≈40 → 22 MB at the cap; not shipped (no test can see string identity) |
| Prose parsed ahead | `src/lib/prose-parser-client.ts:105` | hast trees parsed in the worker | Text | 64 entries, 1,500,000 characters | LRU; dropped once drawn (`forgetWarmedProse`) | Content-keyed | Not measured | ~37 B/char while held | Sound | Keep |
| Transcript file reads | `src/state/transcript-media.ts:57` | `FileContents` and signed URLs | Owner generation, conversation or thread, path, purpose | 400 reads, 256,000 characters each, now 4,000,000 in all | Oldest kept first (FIFO; a hit doesn't refresh) | URL 30 min, text 5 min, 5 s while running, conversation revision, host disconnect, owner change | Not measured (covered by `test-attachment-pipeline`) | Was up to 100 M characters | Wall-clock TTLs only shorten after sleep | Fixed |
| Turn media answers | `src/state/turn-media.ts:21` | Host's media confirmation per call path | Source + call + path + evidence + digest + end | 20,000 | Oldest first | "pending" 3 s; key changes when a call ends | Not measured | Small | A pending answer is asked again only on the next render, no timer; harmless because the key changes as the call ends | Keep |
| Turn media snapshots | `src/state/turn-media.ts:118` | Same-identity answer arrays for `useSyncExternalStore` | Joined keys | 2,000 | Oldest first | n/a | n/a | ~1 KB each | Sound | Keep |
| File references | `src/state/file-references.ts:34` | Which file a spelling means | Source + as-of + spelling | 20,000 | Oldest first | Found 60 s, unsure 10 s; chosen kept | Not measured | Small | A remote choice (kept only here) can be evicted after 20,000 newer answers and the tie shows again | Note |
| Transcript owners | `src/state/transcript-owner.ts:22` | Owner generation fencing the caches above | Conversation | 2,000 | Oldest first | Account change, any host-connection change, owner facts | n/a | Small | Bumps the generation on any owner fact change, so the dependent caches miss after a copy refresh: by design | Keep |
| Conversation residency | `src/state/live-residency.ts:25` | Which conversations and turns stay in memory | Conversation, turn | 64 MB window, 24 MB a conversation, 2 recent | Least recently shown; cold turns by last read | Readers, panes, activity | Covered by `test-transcript-residency` | Weights are 2× JSON length | Turn weights reuse the per-block WeakMap, so a sweep over budget is pointer walks | Keep |
| Content weights | `packages/host/src/contracts/residency.ts:99` | Each block's measured weight | Block object (WeakMap) | GC | GC | Identity | n/a | Small | Sound | Keep (host contract, not edited) |
| Reading bookmarks | `src/state/transcript-reading.ts:40` | A pane's place in each transcript | Pane, source | 32 panes × 256 sources | Inner LRU; outer by first insert | Pane forgotten on unmount | n/a | Identifiers only | The outer map isn't refreshed on use, so a long-lived pane's places go first once 32 panes have read; live panes are fewer | Note |
| Reading visits | `src/state/transcript-reading.ts:37` | Turns read and when | Source | 128 × 32 | LRU | 60 s "warm" window | n/a | Identifiers | Sound | Keep |
| Background tabs | `src/state/tabs.ts:74` | Messages, stream, tree of a tab not shown | Tab id | 2 | LRU | `dropCache`, hydrate clears | n/a | A tab's messages | Sound | Keep |
| File tree models | `src/state/file-tree.ts:259` | Listing models for local panes | Source key | 8 | Oldest first | Remote sources never kept | n/a | Listings of opened folders | Listings of another index epoch are never drawn | Keep |
| Folder listings | `src/state/file-tree.ts:87` | One model's folder listings | Folder path | Folders opened in that model | With the model | Index epoch | n/a | Small | Sound | Keep |
| Cloud history | `src/state/cloud-history.ts:62` | Pages and lists read | Row id, parent id | 6 pages; lists until reset | Pages oldest first | Refresh, failure | n/a | Small | A list seen once stands until Refresh, by design | Keep |
| Control pointer trails | `src/state/control-pointer.ts:22` | Recent pointer samples | Conversation | 64 × 48 samples | Oldest first | Source or size change | n/a | Tiny | Sound | Keep |
| Palette memory | `src/state/palette-memory.ts:27` | What the palette learned (localStorage) | Storage scope | 300 rows | Oldest opens | Read once a page | n/a | Tiny | Read before the web client's scope is set would be written under the scope later; the palette isn't opened before connecting | Note |
| Palette prepared fields | `src/components/palette/palette-search.ts:257` | Folded search fields | Text | 50,000 | Cleared whole past it | Content-keyed | n/a | Small | Clear-all is a cliff past 50,000 texts | Keep |
| Palette rows | `src/components/palette/palette-sources.ts:163` | Built palette rows | Thread ref (WeakMap) | GC | GC | Fields compared | n/a | Small | Sound | Keep |
| Thread index answers | `src/state/thread-index.ts:24` | In-flight and recent searches | Query JSON | 2 s, swept past 64 | Age | 2 s | n/a | Tiny | Sound | Keep |
| Inline page reports | `src/components/transcript/inline-page.tsx:27` | A page preview's last size | Path | 500 | LRU | Replaced by a new report | n/a | Tiny | Sound | Keep |
| Turn change summaries | `src/components/transcript/turn-changes.tsx:19` | Checkpoint-read change counts of old turns | Conversation + request | 200 | LRU | None needed: a finished turn's checkpoints don't change | n/a | Tiny | Sound | Keep |
| Row heights | `src/lib/row-heights.ts:99` | Measured row sizes (localStorage) | Conversation, window width | 12 conversations × 600 rows, 256 KB | LRU | Row facts compared before reuse | n/a | ≤ 256 KB disk | A font-size change at the same width seeds stale sizes; rows re-measure on mount | Keep |
| Row facts | `src/components/transcript/conversation-timeline.tsx:185` | A turn's characters, lines, tools | Exchange (WeakMap) | GC | GC | Identity | n/a | Tiny | Sound | Keep |
| Draft histories | `src/lib/draft-history.ts:196` | Undo steps per draft | Draft key | 24 drafts × 200 steps, 200,000 characters | LRU | — | n/a | ≤ ~10 MB worst | Sound | Keep |
| Row check notices | `src/components/transcript/row-check.ts:94` | When a row last warned | Row key | 64 | Oldest first | 10 s | n/a | Tiny | Sound | Keep |
| Renderer console notices | `electron/renderer-health.ts:74` | When a message was last logged | Message | 256 | Oldest first | 60 s | n/a | Tiny | Sound | Keep |
| Selector slices | `src/state/store.ts:103` | A hook's last slice | Per hook: state and selector | 1 | Replaced | State or selector identity | n/a | Tiny | Keyed on the selector too, so a closure over another tab is never served | Keep |
| Store indexes | `src/state/acp-state.ts:507` and the other WeakMaps in `src/state` | Rosters, indexes, requests by id | Store objects | GC | GC | Identity | n/a | Small | Sound | Keep |
| Preview grants (phone) | `src/web-client/previews.ts:169` | A gateway's preview address | Owner + port | One per owner and port | — | 5 min before it ends | n/a | Tiny | Sound | Keep |
| Read copies (phone) | `src/web-client/copy-store.ts:15` | Session copies in IndexedDB | Manifest key, chunk hash | The copy reader's bounds (`@mako/sessions`) | The reader's | Content-addressed | n/a | Disk | Bounded in the sessions package, outside this audit | Keep |

## Disk caches in Application Support

| Folder | Measured | Bounded by | Verdict |
| --- | --- | --- | --- |
| A desk window's `Code Cache/js` (`<data>-ui-desktop`) | 127 MB, 4,803 entries written over 16 days; 399 distinct `mako-app://desk/assets/<hash>.js` chunks in a sample of 400 | Chromium's own size limit only | One build's JS cache is about 4.25 MB (`docs/renderer-loading.md`), so about 120 MB is bytecode for chunks no current build loads. Fixed in a follow-up: `electron/desk-code-cache.ts` clears the whole cache once when a new build first starts, whose scripts compile cold on that launch anyway. Clearing by URL can't do it: `clearCodeCaches({ urls })` leaves each script's bytecode on disk (`docs/renderer-loading.md`) |
| `Cache`, `GPUCache` of the same folder | 1.5 MB, 3.6 MB | Chromium | Keep |
| The agent browser's `Partitions/preview` caches | 39 MB HTTP, 16 MB code, 0.5 MB GPU | Chromium | Keep |
| Fixture desks' client folders (`mako-fixture-*-ui-*`) | 610 MB in five, left after their desks | Nothing, before this branch | Fixed: removed with their desk |
| Test and check profiles (`mako-*-ui`, `mako-ui-warm`, …) | 76 folders, 2.6 GB in all, on a development Mac | The scripts that made them | Most come from UI checks and the CI warm-up, which make a profile per run name; not changed here |

## Not verified

- Windows and Linux: nothing here was run there. The changes are platform-neutral JavaScript; the fixture-desk removal
  reads folder names the same way on each.
- The person's own running desk was not inspected: no heap snapshot of it was taken. How much of its heap the prose
  cache held is inferred from the measurements above, not read from it.
