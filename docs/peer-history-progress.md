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
