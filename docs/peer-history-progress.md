# Reproducing an unopened history stall

With workspace dependencies built, run this from the repository root.

```sh
npx tsx --tsconfig tsconfig.scripts.json scripts/test-peer-history-progress.ts
```

The first three cases simulate four minutes on a virtual clock. A busy parent changes its last
entry every four seconds. The desktop samples the listing every ten seconds.
Thirteen working Fins refresh in waves on the same desktop while four idle Fins
have older pages to save. The first two cases deliver the listing one second later,
without and with live updates. The third delivers live updates and delays the listing
by 5.5 seconds to expose a depth reset on the first refresh. All leave the Thread unopened.

The fixture starts at the desktop reader's listing and live inputs. It uses the
production Fin index, scheduler, operation encoding, owner history reader, prefix
proofs and temporary SQLite store. Grants and a 400 ms round trip are synthetic.
This exercises scheduling under contention. It cannot diagnose the network,
account eligibility or a specific device.

Read each minute's saved version against the owner version. If heads stay fresh,
Fin pages grow and the parent's remaining blocks stay flat, check the totals.
Queued and missed turns without an earlier dispatch indicate starvation. Dispatches
without saves suggest a read or acceptance failure. Replacements can happen at
one page. A reset loses previously saved depth. The command exits unsuccessfully
on stalled older reads, unexpected depth loss, stale heads or starved Fins.

## Isolating a reset

The gap cases use the same desktop and Fin inputs. They fill 13 pages with 930
entries, including short pages of 2, 65 and 63 entries at the character limit.
The viewer then goes about 34 virtual seconds between successful heads. The test
advances the clock without running the viewer timers during the gap, except when
deliberately superseding one request. The owner makes 12 revisions in the same
epoch. The number of live blocks and the base cursor stay fixed.

Compare three and four intervening captures of that same conversation. `retained`
says whether the owner still holds the old view before refresh. `certified` says
whether its reply proves the exact prior prefix. Keeping the older pages requires
that proof. A hidden edit 120 entries back must invalidate the prefix even when the
newest page looks identical to the unchanged case. The test checks that the next
older read brings back the edited entry. Loss of proof and a genuine edit can both
produce one reset with no earlier-page expiration. When the build supplies them,
`proofFrom` identifies a recovered proof after view loss. `proofMiss` and
`resetCause` show the sampled owner and viewer reasons for a failed proof and
a reset. A dash means no such sample was seen.

## Checking journal paging

To isolate the sweep cases, run the same fixture with a name filter.

```sh
npx tsx --tsconfig tsconfig.scripts.json --test --test-name-pattern='journal sweep' scripts/test-peer-history-progress.ts
```

The unopened desktop saves three 80-entry pages. The owner commits to a temporary
SQLite journal. A residency sweep pages long fields of finished blocks, the saved
base, or both. The fixture forwards the sweep's evidence to the owner reader.
It checks the exact display entries on disk before and after refresh and again
after a reset refills them. Tool payloads, raw records and original references
must stay out of the saved pages.

- `equivalent` compares the serialized owner snapshot immediately around the
  sweep. It cannot rule out edits before or after that interval.
- `storageOnly` reports an owner sample on this head that recognized a storage
  change. `certified` checks the actual reply against the requested prior proof.
  Unchanged committed rows need both for the viewer to keep all three pages.
- On a reset, `joined` checks that the resident owner miss and viewer reset
  belong to the same head request. A paging miss alone cannot distinguish an
  unchanged sweep from a concurrent edit.

The controls include edits before, during and after paging, an overlapping tail
update, display view eviction on either side of the sweep and owner release.
Two cases reuse a foreground capture of the newest revision on the owner while
the viewer stays passive. The memory cases push a different capture over the
reader's byte budget using a shared string to keep actual memory use low.
Even identical display text can hide a changed tool result or original record.
A running turn with an appended reply exercises reconstruction from journal
deltas, where the visible text alone cannot establish equivalence.

## Refreshing a complete copy

Filter on `complete history refresh` to test a live-only parent with
4,800 entries, four long Fins and five short ones. The parent finishes
before a new live revision arrives. A tail-only update must keep all 60
pages without fetching another earlier page. `priorCovered=1/1` followed
by `resetStore` means the owner and viewer proved the prefix but the store
discarded it. An edit 120 entries back must instead invalidate it. Both
cases compare the newest two saved pages against the owner.

## Crossing into a native base

Run the six overlap cases alone to isolate a loss at the first page
containing both live and native entries.

```sh
TSX_TSCONFIG_PATH="$PWD/tsconfig.scripts.json" node --import tsx --test --test-reporter=spec --test-name-pattern='native overlap' scripts/test-peer-history-progress.ts
```

The resident base already represents the first 43 live blocks. The mixed
page takes 46 live entries and 34 native entries. Its cursor still says
43 blocks and 179 base entries. Only 179 entries remain visible. The test
derives `remaining` from the expected display sequence and compares it
with the `raw` cursor sum. A completed copy has both cursors at zero.
Prefix the command with `MAKO_PEER_STRESS=1` for 305 pages through the
boundary and more covered blocks than native entries.

- `tail` and `append` refresh the mixed page's saved history. `complete`
  first finishes the base. A certified update must retain the older rows,
  also through subsequent tail edits and appends after completion. A
  `resetStore` with `certified=true` isolates a refusal after owner proof.
- `live edit` and `base edit` change a saved row outside the new head.
  Both require a fresh head and a refill.
- In `loaded`, the owner fetched another native page after capture and
  that page now returns a correction at unchanged coordinates. The owner
  certifies the live prefix alone. The store must keep exactly those live
  entries and discard all native rows, including the mixed page's native
  portion. The test checks the corrected row after refill.

Every case checks the SQLite suffix immediately after refresh. A restarted
offline desktop then reads back every entry. Native page contents and link
latency are synthetic. `loads` counts native page fetches, `proofs` counts
covered requests over prior requests and `ms` measures real test time.

## A newest page that reaches the native base

```sh
TSX_TSCONFIG_PATH="$PWD/tsconfig.scripts.json" node --import tsx --test --test-reporter=spec --test-name-pattern='native base' scripts/test-peer-history-progress.ts
```

The Thread has 43 covered blocks and 30 visible live blocks over a 400-entry
base, so the newest page holds 30 live and 50 native entries. Each case changes
the head five times and counts `earlierReads` against `olderPages`, the pages
below the first head. `tail` streams into the last block, `append` adds blocks
that push base rows below the head, and `backfill` uses a 4,000-entry base so
every head lands while older pages are still loading (`midway`). Each must read
every older page once. `base edit` replaces the base under the third head and
must start over exactly once. Every case compares the saved pages with the
owner's display after each head.

## Checking a full copy across an upgrade

For a short offline replay, use this command with the workspace packages built.

```sh
TSX_TSCONFIG_PATH="$PWD/tsconfig.scripts.json" node --expose-gc --import tsx --test --test-reporter=spec --test-name-pattern='full offline history' scripts/test-peer-history-progress.ts
```

Prefix the command with `MAKO_PEER_STRESS=1` for 186 Fins and a 400 ms
round trip instead of four Fins and 100 ms. Both run in virtual time. The
clock moves in 50 ms steps, so a foreground measurement includes up to
one step on top of the round trip.

1. The unopened parent has 25,545 live entries and 1,076 saved base entries.
   The desktop fills 64 pages through real owner reads and closes. The test
   sets the legacy database version and stop flag in this file. The `upgrade`
   line shows the result of reopening with the same listing. A stuck flag,
   restarted depth or inability to advance past the old limit fails the test.
2. After a new page lands, the owner releases its view. The desktop must
   recover and continue. An edit 4,000 entries back must then invalidate
   the saved generation. Working Fin updates and foreground opens compete
   with the refill. The `saved` line shows the times of those transitions
   since reopen, expiry reasons, main database size and traffic for each run.
3. A new offline desktop restores the listing and validated Fin routes.
   The test opens a fresh history cursor twice for the parent and once per
   Fin. It checks every entry in order through the earliest base page,
   rejects partial copies and fails on any attempted connection.

In the saved and capacity summaries, `expiredQueueP95` measures sampled
earlier reads' time in the queue before the failed dispatch. `recheckP95`
measures time from the parent's sampled expiration requesting a recheck to
its next head dispatch. `duringRecheck` counts passive Fin requests started
in those intervals. Check `expiredSamples` and `recheckSamples` before
interpreting zeros. `recheckPendingMs` gives the age of a still pending
parent recheck. `rechecks` counts dispatches from window diagnostics
across all jobs, including reasons other than expiry.

The `offline` line reports real milliseconds. `reopenMs` includes desktop and
fixture setup. `headMs` measures the first offline page and `allMs` includes
that page, pagination and comparisons. Cold means a fresh desktop with a
new SQLite connection. The OS file cache can still be warm. With exposed GC,
`retainedHeap` estimates the change in JS heap bytes across the offline pass
after collection. Both the heap and timings include test overhead. The
fixture simulates the legacy database version and flag on real pages. It
restarts the desktop reader in process without a prior executable or a network.

## Comparing capacity

With the same dependencies and TypeScript sources as above, use this filter for
a short replay. Replace `history capacity` with `history capacity mixed` to
isolate the growing Thread. Each case prints one JSON object after `capacity `.

```sh
TSX_TSCONFIG_PATH="$PWD/tsconfig.scripts.json" node --import tsx --test --test-reporter=spec --test-name-pattern='history capacity' scripts/test-peer-history-progress.ts
```

The clock advances in 10 ms steps over four simulated minutes. SQLite sampling
runs every 100 ms. The unopened parent starts with 25,414 entries. Periodic
larger pages put pressure on the byte allowance. The cases share one owner
and viewer per test and use a complete owner roster alongside a compact listing.

- `idle` and `heavy` isolate the page and byte limits on a fast route.
- `mixed` appends and edits the tail under 186 Fins. Thirteen working Fins
  update every ten seconds. New parent activity every four seconds reaches
  the viewer through listings every fourteen seconds.
- `stream` also delivers the parent's version through the live path.
  `saturated` increases the number of working Fins to 24. `slow` runs 16
  working Fins with a one-second round trip.
- `interrupt` pauses the link for twenty seconds and later edits an entry
  120 places back. Both invalidate continuity. Check the gap cases above
  for exact replacement contents.

Read `depth` at each minute alongside the remaining live blocks in `left`.
`firstMinute` counts parent earlier requests in the first minute.
`first800`, `first2400` and `capped` give elapsed milliseconds to each
milestone, or zero if never reached. Both idle cases must finish past
64 pages, including a heavy copy larger than 4 MiB. Other jobs may still
have work outstanding at four minutes. An 80-entry page is a maximum.
Partial pages, shifts and larger entries reduce the number that fit.
`retained` counts the parent's saved body bytes.

Use `calls` and `bytes` for passive requests and serialized replies across
all conversations, including work superseded later. `requestBytes` counts
serialized passive operations and `openBytes` counts encoded foreground
replies. These totals exclude transport framing. The viewer charges
payload bytes only. `chargeMs` measures that budget, `priority` counts actual
expedited starts and `overdue` counts busy heads waiting at least ten seconds.
Compare `fins` and `finPages` for competing copies and `finPending` for
outstanding updates. The worker process also measures CPU time across
the replay and samples its JS heap once per virtual second. These include
the synthetic owner, transport, assertions and measurement work. Heap peaks
depend on garbage collection and prior tests. Use one case per process for
memory comparisons.

All p95 times are in milliseconds. `headP95` measures the time from the first
unseen parent change to a newer SQLite revision, including listing delay.
`behind` counts remaining revisions. `finP95` measures completed waits from a
Fin pulse to a covering passive response observed on disk. `finPending`
can include Fins served through the separate foreground path. For all
pulses, `finInclusiveP95` counts every update covered by either path and
the current ages of `pulsesPending` updates still missing on disk.
`oldestFin` and `headPendingMs` give the oldest unresolved update ages.
`firstFinP95` measures time from the listing to each Fin's first saved page.
After a restart, the replay checks the restored routes against SQLite before
advancing the clock. The `restoredFins` already on disk count as zero wait,
even if they never receive another snapshot. Each of the `firstFinPending`
unresolved Fins contributes its age at the cutoff, a lower bound.
`missingFinP95` and `missingFinMax` use only the Fins that needed a first
page when the replay began. Both are zero if all pages were already present.
`expirations` groups sampled owner misses by reason. `openP95` times
separate newest-page probes on a working Fin every twenty seconds, using the
desktop foreground observer, real owner and a synthetic link outside the
passive queue. An idle case has no such probes. Rendering, actual transport
contention and interactive message delivery require a paired measurement.
