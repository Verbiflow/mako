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
milestone, or zero if never reached. Every fixture here still has older
content at the owner. The 64-page and 4 MiB limits can stop a copy early.
An 80-entry page is a maximum. Partial pages, shifts and larger entries
reduce the number that fit. `retained` counts the parent's saved body bytes.

Use `calls` and `bytes` for passive requests and serialized replies across
all conversations, including work superseded later. The viewer charges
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
Fin pulse to a covering passive response observed on disk. `openP95` times
separate newest-page probes on a working Fin every twenty seconds, using the
desktop foreground observer, real owner and a synthetic link outside the
passive queue. An idle case has no such probes. Rendering, actual transport
contention and interactive message delivery require a paired measurement.
