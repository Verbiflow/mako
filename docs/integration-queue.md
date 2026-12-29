# Integration queue proof

`packages/host/src/git/integration-queue.ts` implements a queue against one trusted bare Git repository. Run
`npx tsx scripts/test-integration-queue.ts` after building the host packages. It creates disposable repositories
and uses a fake platform. No command, tool, account, transport or branch is enrolled by this change.

## Ownership

An administrator chooses one repository and branch and initializes its journal once. Every device must route to
that authority. Only the authority may write the journal or publish to the branch. Protect those refs and the
repository configuration from other writers. Keep the journal private. It retains submitted commits, candidates
and change IDs. The bare repository needs a Git identity, merge-tree with --write-tree and atomic push support.
It must allow a local push to itself and reserve refs/mako/integration for the authority.

The journal records the policy revision, mode, review requirement, batch limit and platform repository. A
missing or different journal prevents work. The host's ordinary pull request lease can fall back to a local lease
when disconnected. That fallback would let two disconnected writers run here, so this queue never takes it.

Trusted callers admit immutable change IDs and exact commit IDs. They import their objects into the authority,
authenticate submitters, verify dependencies and classify core changes before submission. A duplicate submission
with the same data is harmless. An ID cannot designate a new head. Concurrent submissions compare the journal
revision and preserve one another. During direct publication new submissions must wait for the receipt.

## One turn

Each run picks up to eight independent ready changes in submission order, stopping at a core change. Core changes
run alone. Dependencies must have already landed. Missing or cyclic dependencies wait. The authority checks access
and any mandatory review against the pinned change before testing and again before dispatch. Its authorization
callback must reject stale policy, unauthorized writes and unknown protections. Only unprotected destinations
explicitly allowing direct publication qualify. The platform owns destinations requiring its checks or queue.

In direct mode Git merges exact heads on a captured base without a checkout. The test callback receives the
resulting commit and must check it in isolation. A thrown error abandons testing. A deterministic failure splits
the batch into single changes against the same base. Independent failures are held. Survivors must pass a new
turn. If every single passes, the whole combination stays held as an interaction. This conservative rule does
not identify a minimal conflicting subset in a larger batch.

A replacement worker can revoke a specific testing owner. The old worker can finish testing but cannot reserve
dispatch. Dispatch never expires. Both the tested candidate and the journal receipt advance in one atomic Git
push conditional on the captured base and reserved journal revision. Both new commits descend from their expected
tips. Receive hooks can still refuse the push. An intervening base change requires a fresh test. On an ambiguous
result, read the journal. A landing receipt or verified candidate ancestry confirms publication. Without evidence
the destination stays uncertain, including a crash between reservation and sending. Never retry that write.

In GitHub mode provide `platformEnqueue` with the authorized checkout and normal account resolver. It uses
`landPullRequest`, pins the head, checks the repository, base and review, and only requests the platform queue.
GitHub builds and checks the integration commit. The authority dispatches one pull at a time and requires a
trusted read of that exact pull, destination and head to confirm a merge. A queue entry alone cannot release
a dependency. A lost reply prevents another enqueue.

## Limits

This proof covers cooperating authority processes on one repository. It does not implement network admission,
ACL provisioning, review collection, isolated test execution, policy migration, journal compaction or operator
resolution of held changes. Those belong with enrollment and the authority service. The journal stores a full
snapshot per transition. Measure storage and contention before enabling long-lived queues. Existing manual
landing, protected branches and CI configuration are unchanged.

## Project evidence

The host may bind a queue to an enrolled project and stable destination ID and supply the authenticated Thread ID.
Keep those bindings on the host. A batch ID groups the initial test with any individual retests.
A conflict has no tested candidate. The projection grants no actions.

The host owner supplies an existing queue and its stable destination in `HostConfig.project.integration`.
The host wires `integrationReader` into project reads for that project and account. A separate, explicit
`localOnly` enrollment works only while signed out. Only the trusted worker runs the queue. No agent
or desk request can change the destination, enqueue a change or authorize publication.
The store checks Thread membership and applies `ProjectQueueSchema` to the result. This retains the destination, revision, test history,
changes and active turn. Evidence remains available separately for decisions. The reader must never call back into the store.

An optional `dispatch.connect` receives the worker entry point and a stop signal. The host checks
the acting Thread against the owner's permission and the live project before running and again
during authorization. A run returns its publication outcome separately from whether
`integrationEvidence` recorded the results. After an interruption or a failed recording, use
`reconcile` to read the journal and fill missing evidence without starting a dispatch.
The ordinary launcher supplies no destination or worker. There is no production enrollment flow,
submission service, background scheduler or automatic platform dispatch.

Each completed test produces one immutable evidence row
per participating change. Its source is `queue/<destination>/<batch>/<change>` with URI-encoded destination and change IDs.
The batch groups split retests. The revision is the exact tested candidate. An individual pass does not imply publication. A merge conflict or delegated platform check has no local
test commit to export. Version mismatches stop the pass. A subsequent pass reads existing evidence first and skips
matching rows. Recording evidence never runs the queue. The coordinator must enforce its own project membership,
version and capacity limits. This adapter has no desk bridge registration.
