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

## Upgrade and ownership

The first read builds a roster from the existing Thread store. It doesn't import messages
as facts, infer approvals from text or turn a Thread into an Apex. Existing Threads need no
backfill. All callers, including the browser, use a Thread as the entry point. Its current
account and placement decide which project it can reach.

| Responsibility | Existing records and writers | Reader after upgrade |
| --- | --- | --- |
| Project and checkout identity | The rail's project identities and worktree origins | The roster follows the same original folder, including nested worktrees. |
| Who started a Fin | Thread store edges, updated on placement or handoff | The roster reads each direct parent. A claim cannot change a parent. |
| Approval, pending action, wake | The existing grant, report action, answer, delivery and turn wait records | The original owner handles the action. Reading a project consumes no report and arms no wake. |
| Coordination facts | The project authority checks the version and acting Thread on each change. | The desk reads one version with the owning Thread IDs. Local and account facts are never merged implicitly. |
| Project instructions and saved preferences | The person's rules and scoped memory files keep their existing writers. | Recall reads them in their original scope. An instruction is never copied into a second editable project decision. |
| Source evidence | Journals and the Thread index keep the original content. | Search returns references. A source read must recheck access and revision. Evidence alone cannot grant access. |
| Direct mail | A recipient's inbox and checkpoint cover delivery only. | Reading a message cannot settle the parent's question or trigger another turn. The local store never imports mail. |
| Integration | The destination's Git journal records attempts and dispatch. | The desk receives a projection. A project claim, decision or passing test grants no write access. |

At link 46 the old coordination tool registrations and the separate host wait operation
were removed. The CLI's existing wait syntax uses the same held turn wait as MCP.
History reads and searches share the existing reader. Old names in stored transcripts are
presentation data. No compatibility writer or duplicate tool list is needed to display them.
A client that cached a retired tool must refresh its listing. A client that cannot reach
the current authority must refresh the project before submitting another change.

The upgrade case in `scripts/test-fin-ownership.ts` opens an older store twice and verifies
that an existing report stays undelivered, the same action stays pending and one check-in
remains armed. `scripts/test-project-coordination.ts` exercises concurrent edits, a lost
reply after acceptance, reconnect, account changes and a member removed during a read.
