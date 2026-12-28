# Saving an editable memory

[Saved lessons](storage.md#saved-lessons) describes the Markdown format. The host keeps
transaction state in the private rules folder. It never adds transaction markers to lessons.

The index lock serializes Mako writers. Editors can still save or delete a document at any time.
The host journals the proposed and previous text in `memory-pending.json`, then moves each old
entry to `MEMORY.md.<transaction>` beside it and compares the captured bytes with the read.
It links a complete, synced `.next` file into the vacant name. An editor saving in that gap wins.
There can be a brief interval when the public name is absent. A filesystem without hard links
cannot publish this change.

The index commits last. Before commit, rollback can withdraw an unpublished document only if
it still shares its file identity with the private link and its bytes match. It moves that entry
to `.rollback` and checks again before restoring through an exclusive link from `.restore`.
Rollback reattaches the original inode so open descriptors keep working.
A replacement with identical words still belongs to the editor. Older journals lack a file
identity, so recovery uses their recorded digest and checks the displaced bytes again.
An older host cannot interpret a new journal and must leave recovery to a current build.

## Resolving a conflict

If an editor wins and rollback completes, the editor's document stays in place. One
`memory-conflict.json` keeps the journal for comparison. Review the previous and proposed
text against the live document and move the conflict file out of the rules folder after review.
Keep those copies private. A second conflict cannot overwrite the first.

When a deletion is ambiguous, the index changed unexpectedly, or two competing edits cannot
both be restored, recovery leaves the pending journal and any unresolved captures in place.
It still attempts the other scopes. Back up the entire rules folder while writers are stopped.
Compare the index, live Markdown, pending changes and captured files. Restore the missing
document from the intended version or reconcile the conflicting copies before retrying.
A blank document explicitly clears a scope. Deleting the file does not.

A first save that collides with a new editor document leaves a pending journal. Move
the unindexed document to a safe private location, retry recovery and reconcile its text
after creating the first section.

Each scope keeps at most one previous document named `.memory-previous-<digest>` and one
aborted publication named `.memory-aborted-<digest>`. Routine copies stay inside the private scope. When a host save removes a heading,
recovery clears both routine slots and discards the displaced copy. Manual edits outside
the host do not trigger this cleanup. Conflicts, including late edits, stay private until
reviewed and may still include forgotten words. A late write through the old file descriptor changes that copy.
Rotation checks the contents before unlink and again through the open handle
afterward. If the digest changes, it preserves the edited bytes and stops. Compare and move the edited copy
to safety before retrying. An exception after unlink can still be handled through the open descriptor.
A process kill, power loss or read failure between the final unlink and durable rescue
can lose an edit made after the last digest check. Filesystems here have no atomic
operation to unlink only if the contents still match. The protection lasts one generation. A descriptor still open
through another rotation can outlive the last link to its file.

The host assumes its private transaction names and parent directories are under its control.
A writer that keeps an old descriptor open after its name is retired can continue writing to
an unlinked file. No pathname protocol can recover those later writes.

Run `node --import tsx scripts/test-memory-publication.ts` for deterministic editor and
interruption cases in disposable folders.
