# Project coordination

A project starts at version zero. Reading it needs no setup, Apex, model or background turn.
The host derives membership from local Thread listings and their existing parent edges. Independent
Threads have no parent. A nested Fin names its immediate parent if both belong to the project.
Archived and away Sessions are excluded. While signed in, only Sessions vouched for by the
account's publication ledger participate. The desk selects a Thread. Agent integrations must
supply their authenticated calling Thread and enforce their own access checks.

The host follows Mako worktrees to the original folder and uses the rail's project identity.
Without a portable identity it hashes the normalized local folder. Moving such a folder starts
a different record. Local facts are scoped by account and project in
`project-coordination.sqlite` under the host data root. A row is allocated on the first change.
Signing out selects a separate local scope. A Thread spanning multiple projects must be
disambiguated before it can coordinate.

`projectCoordination({threadId})` returns membership and current facts.
`projectCoordinate({threadId, change})` checks the expected project version inside a write
transaction. Claims cover a project-relative path and its descendants, using slash-separated
names. Comparison uses uppercase NFC so differing case or Unicode composition
cannot bypass the usual overlap check on a Mac or Windows checkout. This can also block
distinct files on a case-sensitive checkout. Symlinks and filesystem-specific aliases are
not resolved. Claims are advisory. Only the claiming Thread can
release one. Evidence names a source and revision. Its ID cannot be repurposed. A decision
references evidence in this same project and advances its own version when its owner revises
it. Only the current decision is retained. Conversation compaction and removal of a member
do not discard facts. There is no automatic takeover of a departed owner's claim.
The record is bounded to 1,024 claims, 1,024 evidence items and 512 decisions.
There is no automatic evidence eviction.

An optional queue reader maps the host-derived account and project to a trusted queue.
Its snapshot carries the destination, queue journal revision, test attempts, change results and active turn without
the dispatch owner or policy. It is read before a change and never written to the project
database. The reader supplies the enrolled destination and maps the journal's turn to
`active`. It must read the authority directly to avoid calling project coordination recursively.
An absent queue means no reader supplied a result. No destination is configured
by default and neither desk call can submit or dispatch work.

For signed-in Threads with an account project key, the account exchange is the only authority.
A missing transport, older gateway or failed exchange stops the operation.
Unsigned and local-only scopes remain local. Signing in never uploads local facts. There is no automatic
fallback write or retry after an uncertain outcome.
Membership remains a local projection. These additive desk calls leave existing calls and
wire formats unchanged. Older hosts reject the new calls. Clients should omit unavailable
controls and never infer an empty record from an unknown method.

Run `npx tsx scripts/test-project-coordination.ts` after building the workspace packages.
The test uses disposable SQLite storage and the synthetic compaction driver.
