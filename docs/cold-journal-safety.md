# Checking an owner journal before cold storage

An owner journal remains local at every age. A native Session restore can reproduce the harness's records. A reading page can show a conversation. Neither establishes the exact entries that the host saved in `LiveJournal`. A native record may have grown or been rewritten, a decoder can change, and the host may have stored a particular reading of an earlier answer. Entry IDs alone cannot prove its contents. A listing, an ownership record, a move receipt and a checkout checkpoint each serve different purposes.

## Local diagnostic

`conversations/cold-journal-plan.ts` is unregistered. Run `planColdJournal` only for a closed journal in a trusted local root, outside the event loop serving conversations. Supply the current Thread store, publication owner, enrollment, conversation UUID, clock and a whole-Thread quiet time. Withhold that time if work, open Fins, native activity, pending writes, moves or readers are present or unknown. The exact seven-day boundary stays hot.

Every result says `keep`. Only `no-journal-backup` includes a local manifest. The manifest counts logical entry bytes, never reclaimable space. It binds the account and device context, placement, generation, quiet time and revision. Its separate hashes cover ordered, length-framed UTF-8 rows in `blocks` and `base_entries`, and the schema and retained rows. Keep the manifest private. It is neither an upload format nor an authorization receipt.

The diagnostic covers a narrow case with an original local execution, one journal, one matching native binding and settled requests. It skips unresolved ownership, forks, transfers, merges, seeded or externally referenced bases, old inline bases, work in progress, pending appends, SQLite sidecars and layouts it cannot interpret. The host already folds streaming appends into finished blocks. A base header can name fewer rows than have been staged, so a count mismatch also stops comparison.

In a disposable directory, reconstruct the candidate rows alongside the unchanged local rows. Call `validateColdJournalRestore(expected, staged)` with the original local manifest and the same input pointing at that directory. A match proves local equality for the measured rows only. Never open a downloaded SQLite database as a journal. The test rebuilds the rows from synthetic local data and checks a normal reopen and event log against the original.

## What a future recovery path must prove

An authorized, durable backup must return the complete ordered payload for the same owner, enrollment, device, generation, Thread, Session, conversation and revision. Only content explicitly approved for backup can qualify. If required bytes cannot safely leave the device or a fresh authorized download fails to reproduce them, keep the local source. Sending the database wholesale would expose private state.

Keep execution authority, launch and native binding proofs, fork and move state, requests and their order, actions, log, control metadata, base header and indexes local. A future transition would need a fresh comparison while excluding writers, a durable recovery reference, and crash-safe restoration before any reader, fork or continuation can observe missing history. No transition, network request or change to opening a Thread is implemented here.

Run `npx tsx --tsconfig tsconfig.scripts.json scripts/test-cold-journal.ts` for the disposable regression cases. Add `--bench` to measure a recent skip and six passes over a synthetic 5,000-turn journal. The first pass is a fresh scan after writing the fixture. It does not flush the operating system's disk cache. RSS includes the fixture generator and the test process.
