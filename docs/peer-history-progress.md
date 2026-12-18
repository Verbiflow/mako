# Reproducing an unopened history stall

With workspace dependencies built, run this from the repository root.

```sh
npx tsx --tsconfig tsconfig.scripts.json scripts/test-peer-history-progress.ts
```

Each case simulates four minutes on a virtual clock. A busy parent changes its last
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
on stalled older reads, lost depth, stale heads or starved Fins.
