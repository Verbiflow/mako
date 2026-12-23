# Caches: the host's edge domains, @mako/git and control

An audit of what the host keeps for later in `harnesses/`, `tools/`, `workspaces/`, `git/`, `attribution/`, `base/`,
`transport/` and `usage/`, and in `packages/git`, `packages/control-runtime` and `packages/control`: how each cache is
bounded and let go, and whether it can serve something stale. The conversations, threads, sessions and sync daemon
caches are in `host-conversations-sessions.md`; the desk's in `desk.md`.

Numbers come from scripts run on this branch, and from read-only copies of one person's cache files, on a Mac at load
average 40 to 50. Before and after were measured in the same run, alternating, where the row says so. "Not measured"
means no counter exists and none was added. Nothing here was checked on Windows or Linux.

## Fixed in this pass

| What | Before | After | Test |
| --- | --- | --- | --- |
| MCP listings file (`tools/mcp-listing-store.ts`, `mcp-listings.json`) kept its 64 newest usable entries **plus every entry this build couldn't read**, which an older build wrote | On one Mac, 127 entries: 63 unreadable ones from two weeks earlier, 525 KB of a 1,238,783-byte file rewritten on every save | Unreadable entries count against the same 64 places by `listedAt`, written back as found while among the newest. The same file saved once: 704,130 bytes, 64 entries, all 64 usable ones kept | `scripts/test-mcp-listings-bounded.ts` (90 entries kept without the fix) |
| Conversation file readers (`workspaces/files.ts`, `ConversationFiles.read`) were dropped only by a later read finding them 5 s old | A name found by its suffix lists the folder. Eight checkouts of this repository: heap 19.4 → 41.7 MB after the reads, still 41.7 MB after 6 s idle, and for as long as no read came | A timer lets each reader go 5 s after its last read finishes (not while one is in flight). Same reads: 38.3 MB after, 21.4 MB 6 s later | `scripts/test-file-readers-idle.ts` (fails without the fix: the reader is still held) |
| Repeated-call counter (`transport/repeated-calls.ts`) hashed the whole JSON of every host call's arguments | Noting one call carrying 8 MB of base64 (`mako:machine-slot-take`): 87.5 ms of the host's thread (525 ms for 6, alternating with hashing it whole) | Strings over 1 KB stand in the key by length and first and last 256 characters: 0.05 to 0.13 ms a call | `scripts/test-repeated-calls.ts` (the timing ratio fails without the fix: 525 ms against 637 ms) |

## Measured, not shipped

- **Devin's model catalog** is 434,734 of the 754,923 bytes of `provider-profiles.json` on one Mac. One model
  (`fusion`) lists 1,307 variants, which are 410 KB; every other model has at most 18. `JSON.stringify` of it takes
  0.49 ms quiet. `HarnessProfiles.shareModels` stringifies each folder's profile twice per discovery of the account
  (every `DISPLAY_TTL_MS`, 6 hours, or when asked), about 1 ms a folder held. Not a cache defect: the catalog's shape
  is the harness's. Worth asking whether the desk needs every combination listed.
- **MCP CLI listings in memory** (`tools/mcp-cli-cache.ts`, `limit: 64`): the file shows codex and grok each listed in
  58 folders, 116 keys for 64 places, so a start in a folder listed long ago runs that harness's CLI again. A codex
  listing is 15 to 18 KB; 256 places would hold about 4.4 MB in memory and in a file rewritten on every save.
  Memory comes first, so the limit stays.
- **Worktree summaries file** (`workspaces/worktree-summary-cache.ts`, `summaries.json`): 3,283,567 bytes, rewritten
  whole every 5 minutes while anything changes, about 40 MB of writes an hour on a busy host. Landings and counts are
  at their 4,096 cap (1.1 MB and 0.63 MB, keys about 200 characters, each carrying its repository's path); pull lists
  of 58 repositories are 0.85 MB, 3 of them for repositories no longer on disk. Retention is fin:disk-footprint's.
- **Media renditions** (`workspaces/media-renditions.ts`, `<data root>/thumbnails`): 1,008 files, 159 MB. The comment
  says each is tens of kilobytes; PNGs average 198 KB and video posters 122 KB, so the 2,000-file cap is about
  315 MB. Pruned by write time: a rendition read every day is the first to go. Retention is fin:disk-footprint's.

## Inventory

| Cache | Where | Holds | Key | Bound | Eviction | Invalidation | Hit rate / cost measured | Concurrency, restart, sleep, other devices | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Provider profiles file | `harnesses/provider-profile-cache.ts` `ProviderProfileCache` | Each account's model catalog (by content hash) and each folder's own defaults | `<harness>:<account key>:`; folders by `<account><path>` | 8 entries and 16 folders a harness; 30 days unconfirmed | Newest `savedAt` per harness | `put` writes only for a new hash or hourly confirmation; `clear` on sign-out | On one Mac: 22 entries, 9 snapshots, 69 folders (antigravity and codex at 16), 755 KB, of which Devin 435 KB | Every host of the user shares it: each write re-reads and merges by `savedAt`, keeps what it dropped (`dropped`) from coming back; a newer format is left alone. In memory the file is read once, so another host's new catalog is seen only after this host's next write | OK. Old per-environment keys from before 2026-12-18 still age out |
| Harness profiles in memory | `harnesses/harness-profiles.ts` `HarnessProfiles.cache`, `catalogs` | Each folder's profile; each account's catalog | `<account><real path>` | None: one entry per folder a discovery or the file answered for | Cleared per account on sign-out (`forgetAccount`) | Runtime, account or sign-in change; `DISPLAY_TTL_MS` (6 h); a person's ask | Not measured. Entries share the account's `models` array after any discovery (`shareModels`), so each is a few hundred bytes. `scopes` grows the same way | Wall clock TTL; a sleep makes the list due | OK (small, grows with folders discovered in one host's life) |
| Account usage readings | `harnesses/account-usage-readings.ts` | One usage reading and the last good one per account | `<harness>:<name>` | Accounts listed | 60 s fresh, 15 s after a failure, at a window's reset; spent drops it | Credential revision (on `read`), identity change, login through Mako, a turn spent | Not measured | `readElsewhere`/`readShown` don't compare the revision `read` holds; a terminal login of the same identity keeps the earlier plan name until the next full read | OK |
| Cursor account answers | `harnesses/cursor/sdk/models.ts` `cursorAccountCache` | Cursor's model list per credential | sha256 of `CURSOR_*` settings and the SDK's sign-in file | 4 | Oldest settled | 1 h TTL; `forget` on a refusal | Not measured | Concurrent callers shared one load that checked the **first caller's** signal: when that caller aborted, the others' shared answer rejected too (a picker read failing beside a cancelled start) | **Fixed**: the load runs under a signal of its own; a caller's abort lets only that caller go, and the load is cancelled once the last caller waiting lets it go (`test-cursor-model-cache.ts`) |
| Codex question history | `harnesses/codex/question-history.ts` | Parsed async questions of a rollout | Rollout path, checked by inode, size and times | 4 files, 16 MB | LRU | Append extends from an anchor; anything else reads whole | Not measured | A compressed rollout (`.jsonl.zst`) is a new path: read whole once | OK |
| Call notes | `harnesses/call-notes.ts` | Which routing notes a conversation heard | Conversation | 2,048 | LRU | `forget` on compaction or new session | Not measured | Per host | OK |
| Call gate notes, call bounds, live engine call times, SDK agent rosters | `harnesses/call-gate.ts`, `call-bounds.ts`, `live-engine.ts`, `claude/sdk-agents.ts`, `codex/agents.ts` | Small per-call or per-agent records; call bounds hold content refs, not content | Call or agent id | 256 to 2,048 each | Oldest | On the call's end | Not measured | Per process | OK |
| MCP CLI listings | `tools/mcp-cli-cache.ts` | A harness CLI's `mcp list --json` output | Harness, account, folder, executable; stamped by every input's stat | 64 in memory | LRU | Stamp change runs the CLI before answering; 5 min age refreshes behind the answer once idle | 116 keys wanted on one Mac for 64 places (see above) | Concurrent asks share a run. `peek` answers from a stale stamp by design, for a harness a start doesn't wait on | OK |
| MCP listings file | `tools/mcp-listing-store.ts` | The above, between hosts | Same | 64 (now counting an older build's entries) | Newest `listedAt` | Stamps compared on load; a newer format left alone | 1.24 MB before, 704 KB after on one Mac | Shared by every build on the root, merged by `listedAt` | **Fixed** |
| MCP registry repositories, identities | `tools/mcp-registry.ts` | Folder → repository; each folder's server identities | Folder | 256 (cleared whole), 64 | Clear; oldest | None for the repository map | Not measured | A folder replaced by another repository's checkout keeps the old answer until 256 others are asked | OK |
| Skill snapshots | `tools/skill-snapshots.ts` | A folder's and a Thread's skills | Folder; data folder | 64 each | Oldest | 10 min; cleared on any write through Mako | Not measured | A skill written by hand waits up to 10 minutes, as documented | OK |
| Conversation file readers | `workspaces/files.ts` `ConversationFiles.held` | A `WorkspaceFiles` per folder, with its lazily built index | Resolved folder | 8 | LRU, and 5 s after the last read (timer, this pass) | Unwatched index rereads after 5 s | 20.5 MB held for eight large checkouts before; 2 MB after 6 s | Timer is `unref`'d | **Fixed** |
| Conversation folder indexes and kept Git | `workspaces/files.ts` `indexes`, `gits` | A watched folder index; a watched repository | Resolved folder | 6 each | LRU, 3 min idle timer | The watch | Not measured | | OK |
| Media renditions | `workspaces/media-renditions.ts` | Posters and thumbnails on disk; picture hashes in memory | Picture content hash, or the file's identity for a video | 2,000 files; 512 hashes | Oldest by write time, swept at most every 10 min when one is made | A rewritten file has a new identity | 1,008 files, 159 MB on one Mac | `.partial` per pid, then a rename: two hosts can't tear one | Handed to fin:disk-footprint (bytes, LRU) |
| Worktree summaries | `workspaces/worktree-summary-cache.ts`, `thread-worktrees.ts` | Landings, commit counts, trees, each worktree's summary, pull lists, start points | Commits and repository path; worktree path | 4,096 per commit map; worktrees as listed | LRU; worktrees not listed are dropped | Commits in the key; summary by index time and refs | 3.3 MB file, landings and counts at cap | Shared file, last writer wins (answers are re-readable) | OK; write volume handed over |
| Checkpoint facts and tops | `workspaces/snapshots.ts` `checkouts`, `tops` | A checkout's facts; a folder's top level | Working tree; folder | 256 each | LRU | Config stamp; the nearest `.git` | Not measured | | OK |
| Cold worktree retries | `workspaces/cold-worktrees.ts` | When a blocked move is tried again | Path | 256 | Oldest | | | | OK |
| Plan builds | `workspaces/plan-builds.ts` | Where each plan was built; claim ids | Plan id; claim id | `MAX_PLAN_BUILDS` | Oldest | | | Written atomically | OK |
| Diff comments | `git/diff-comments.ts` | Each owner's comments | Owner | 64 | LRU | Writes go through this host | Not measured | One writer per data root | OK |
| `#` menu searches | `git/answer-cache.ts` (pull requests, issues) | Search answers | Repository, query, limit | 64 | Oldest; 30 s (5 min for the repository) | Failure not kept | Not measured | | OK |
| GitHub reads | `git/github-reads.ts` | `gh` answers; ETags and bodies | Login, host, repository, read | 512 reads; 512 validators and 8M characters | Expired first; oldest validator | 60 s to 30 min by kind; `forgetRepository` on a local ref event | Not measured | Rate limits per login and pool | OK |
| Settled checks | `git/github.ts` | A pull request head's settled checks word | URL and head | 512 | Oldest | Head in the key | | | OK |
| Git previews | `packages/git/src/preview-cache.ts` | Diff previews | Comparison, path | 64 MB shared, 8 MB an entry | LRU across repositories | Worktree side dropped on any change under its path or a full change; commits never change | Not measured | Cached only while watched | OK |
| Open repositories | `packages/git/src/open.ts` | Repository objects with status and previews | Root; folder → root | 64 open, 512 folders, 512 outside | LRU skipping watched or busy; 5 min idle | A deleted `.git` or a new one inside | Not measured | | OK |
| Draft summaries | `packages/git/src/drafting/analysis.ts` `DraftSummaries` | A commit draft's model summaries, reused by a retry or a second draft | Summary id, checked against its children and unit count | 4,096 | LRU | Different children or units: not reused | Not measured | Per host | OK |
| Stat cache | `attribution/stat-cache.ts` | Each tracked path's last stat and content ref, packed in columns | Path | The tracker's roots | Deleted with the path | | About 93 bytes a row (from its own comment) | | OK |
| Checkpoint fingerprints | `attribution/checkpoint-fingerprints.ts` | A checkout's thread-side fingerprint | Checkout and thread | 128 | Oldest | Journal checkpoint version | Not measured | An incomplete input isn't kept | OK |
| Thread work and carried history | `attribution/thread-files.ts` | A Thread's calls and writes; carried parts | Thread, by journal version | 16 and 32 threads | LRU | Journal version; incremental from the last sequence | Not measured. One Apex has 84,000 calls, all kept while it's among the 16 | | OK; worth a byte bound if a heap profile shows it |
| Shared journal open activity | `attribution/shared-journal.ts` | Activity starts without an end | Activity | 10,000 | Oldest | On the end mark | | | OK |
| Compile cache | `base/compile-cache.ts` | V8 bytecode | Node's own (source hash, V8 version) | Node's own | Node's own | New build misses once | | Throwaway hosts share one directory | OK |
| Poll answers | `base/poll-answers.ts` | The last answer text of each call per conversation | Conversation, call | 1,024 × 32 | LRU | 10 min window, new turn | Not measured | Holds answer text, not a digest: worst case 32,768 answers in memory | OK; a digest would bound it |
| Stream mismatches, native unknowns, tool refusal streaks | `base/stream-mismatches.ts`, `native-unknown.ts`, `tool-refusals.ts` | Counts of odd frames and refusals | Kind | 1,024; 512 | Oldest | | | | OK |
| Repeated calls | `transport/repeated-calls.ts` | Counts of identical calls | Client, channel, digest of arguments | 512 | LRU | 10 s window | 87.5 ms → 0.05 to 0.13 ms for an 8 MB call | | **Fixed** |
| Gateway carried results | `transport/gateway.ts` | Settled carried calls | Id | 500; 10 min | Oldest; age | | | | OK |
| Direct network keys and removed devices | `transport/direct-network.ts` | Connection keys; refused devices | Cloud origin; device | 1 h (60 s for an unknown key); 1,024 removed | Age; oldest | A removed device's hold ends past its last token | | A retired key counts for up to an hour | OK |
| Host telemetry, machine reservations | `usage/host-telemetry.ts`, `usage/machine-runtime.ts` | Turn start times; reserved generations | Request; thread and generation | 1,000; 32 | Oldest | | | | OK |
| Control session views, refs, snapshots, routes, visuals | `packages/control-runtime/src/control-session.ts` | Indexes of observations and refs (ids, not trees) | View, ref, snapshot id, pid | 64 views, 20,000 refs, 64 snapshots, 1,024 issued views | Oldest | A target's refs dropped when it's observed again | Not measured | Per control session | OK |
| Driver owners, program cells | `control-runtime/src/driver-broker.ts`, `control/src/program/runtime.ts` | Owners; a cell's result until collected | Owner; cell | 512; one cell | Oldest; collected | | | | OK |

## Not verified

- Windows and Linux: nothing was run there. Path keys are taken as the platform gives them: `ConversationFiles`
  resolves folders with `resolve`, so on Windows two spellings of one folder differing only in case are two readers
  (bounded at 8, so only a missed share). The MCP listing and provider profile keys carry paths as each harness
  reports them.
- Hit rates of in-memory caches on a live host: no counters exist, and none were added.
