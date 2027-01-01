# Checking an owner journal before cold storage

An owner journal remains local at every age. A native Session restore can reproduce the harness's records. A reading page can show a conversation. Neither establishes the exact entries that the host saved in `LiveJournal`. A native record may have grown or been rewritten, a decoder can change, and the host may have stored a particular reading of an earlier answer. Entry IDs alone cannot prove its contents. A listing, an ownership record, a move receipt and a checkout checkpoint each serve different purposes.

## Local diagnostic

`conversations/cold-journal-plan.ts` is unregistered. Run `planColdJournal` only for a closed journal in a trusted local root, outside the event loop serving conversations. Supply the current Thread store, publication owner, enrollment, conversation UUID, clock and a whole-Thread quiet time. Withhold that time if work, open Fins, native activity, pending writes, moves or readers are present or unknown. The exact seven-day boundary stays hot.

Every result says `keep`. Only `no-journal-backup` includes a local manifest. The manifest counts logical entry bytes, never reclaimable space. It binds the account and device context, placement, generation, quiet time and revision. Its separate hashes cover ordered, length-framed UTF-8 rows in `blocks` and `base_entries`, and the schema and retained rows. Keep the manifest private. It is neither an upload format nor an authorization receipt.

The diagnostic covers a narrow case with an original local execution, one journal, one matching native binding and settled requests. It skips unresolved ownership, forks, transfers, merges, seeded or externally referenced bases, old inline bases, work in progress, pending appends, SQLite sidecars and layouts it cannot interpret. The host already folds streaming appends into finished blocks. A base header can name fewer rows than have been staged, so a count mismatch also stops comparison.

In a disposable directory, reconstruct the candidate rows alongside the unchanged local rows. Call `validateColdJournalRestore(expected, staged)` with the original local manifest and the same input pointing at that directory. A match proves local equality for the measured rows only. Never open a downloaded SQLite database as a journal. The test rebuilds the rows from synthetic local data and checks a normal reopen and event log against the original.

## Backup to the account

`conversations/journal-backup.ts` sends a closed journal's history to the account, and `journal-backups.ts` runs it.
Every 15 minutes on power, a pass reads each journal that the signed-in person owns here (`ThreadStore.publication`),
that no window holds open, and that nothing has written for 10 minutes. It goes newest first, at most 256 MiB of rows
a pass, in a worker. While checking file timestamps the host yields every 128 journals so it can handle requests.
After yielding it checks ownership again before starting backups. The backup lives in the device's originals under the record name `mako-journal`, keyed by the
conversation UUID, as two units:

- `rows`: the history's ordered, length-framed rows, `base:<index>:<bytes>` then `block:<index>:<bytes>`, each
  followed by its UTF-8 entry. Chunks are 64 KiB, zstd when that's smaller, and named by the SHA-256 of their plain
  bytes. A journal that grew sends only its new rows, as an append, while the account's copy is still a prefix of it.
  Otherwise the unit is replaced.
- `header`: the session's harness, native ID, folder, title and settings; the thread path; the active binding; the
  base page's fields; and the rows' counts and SHA-256.

The reader takes exactly the base page's `entryRows` rows, so the backup does too. Rows written ahead past them are a
close's to tidy. A journal whose last turn is still being folded in (`block_appends`), or whose base is in the older
inline layout, waits until it changes.

A backup counts once it's read back. The first is downloaded whole, every chunk decoded and hashed, and compared with
what was sent. An append is read back from the versions it added: the account verified the prefix before and never
rewrites a version. What was verified is kept in `<dataRoot>/journal-backups.json` (each journal's file signature,
the rows' bytes, SHA-256 and version, and the header's). A journal unchanged since is never read again.

Requests, approvals, actions, the event log, launch and binding proofs, fork and move state, and execution authority
never leave the device. A restored journal has none of them.

## Restoring a missing journal

When a window reads a conversation (`mako:live-read`, `mako:live-snapshot`), or a message or reply goes to it
(`mako:live-prompt`, `mako:live-continue`), and its journal isn't on disk, the host restores it from the backup first
(`restoreBeforeUse`). The restore is written as a new journal in `<root>/.journal-restores/<id>/`, bound to the
native session its header names, as an imported conversation is. It's read back and compared entry by entry with the
backup, then linked into place. The link fails rather than replace a journal that appeared meanwhile. The
conversation is then listed (`LiveRecords.adopt`) and reads as any saved one. When the account has no backup, the
conversation isn't asked about again for 10 minutes.

## Journals stay on disk

Nothing deletes a journal. A backup makes a lost journal recoverable; it doesn't make pruning one safe yet. Pruning
would also need a fresh comparison while excluding writers and a durable recovery reference. It would need the
restore to run before every other reader: forks, Fins' parents, search and the agents' history tools, not only the
four calls above. None of that is implemented. The `journal-backups` sync area (Settings › Diagnostics › Sync,
`docs/tracing.md`) reports how many journals are backed up and current; each pass, restore and failed journal is one
line under that area.

Run `npx tsx --tsconfig tsconfig.scripts.json scripts/test-cold-journal.ts` for the disposable regression cases. Add `--bench` to measure a recent skip and six passes over a synthetic 5,000-turn journal. The first pass is a fresh scan after writing the fixture. It does not flush the operating system's disk cache. RSS includes the fixture generator and the test process.
