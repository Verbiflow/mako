# Integration queue

`packages/host/src/git/integration-queue.ts` implements a queue against one trusted bare Git repository. Run
`npx tsx scripts/test-integration-queue.ts` after building the host packages. It creates disposable repositories
and uses a fake platform. No destination is enrolled by default.

## Local integration on a desktop

The host owner can provision one private integration repository per project and account in a profile.
This is a staging branch for a Git check. It cannot publish to the source, an existing destination,
a pull request or a remote. A passing check means the merge succeeded and `git diff --check` found no
whitespace errors or conflict markers in the candidate relative to its first parent. It says nothing
about application tests, review, required checks or permission to merge elsewhere.

Use a dedicated trusted OS account. Protect the profile, Git configuration and authority from
untrusted writers, including agents with shell access. Filesystem ownership cannot distinguish
processes running with the same user privileges. Keep the authority on a local filesystem. The
operator commands below belong outside a recipe or agent. Neither the agent tool list nor the
desk provides a way to provision, submit or change policy. Peer consent grants no queue access.

After building the host, the owner prepares a JSON grant outside the checkout. Supply the exact
project identity from the project record, the acting local Thread ID, an explicit display name
and the full commit to start from. Replace `localOnly` with a scope of `{"owner":"account-id"}`
for an account. A signed-out profile cannot act for an account or vice versa.

```json
{
  "projectId": "example.com/image/render",
  "scope": { "localOnly": true },
  "threadId": "36be0252-bfac-47f1-bfb2-64f076bc032a",
  "destination": "Render integration",
  "publication": "local-integration-only",
  "test": "git-diff-check",
  "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
}
```

With the host stopped, run `node scripts/project-queue.mjs provision <profile-data-root> <local-source> <grant.json>`.
This creates a fresh bare repository under the private `project-queues` directory, seeds only
`refs/heads/integration` and initializes the journal once. It prints the authority path. A second
provision refuses to overwrite the first. The policy revision pins the entire grant. A changed
grant cannot reopen its journal. Remove the grant with the host stopped to disable the worker.
Keep the repository and journal until all outcomes have been reconciled.

Run `node scripts/project-queue.mjs submit <authority> <local-source> <full-commit>` to import
an exact descendant of the seed and create its request. This works while the host is offline.
The request identifies a commit, never a moving branch. The operator is responsible for source
selection. All changes run singly. Concurrent requests are numbered in admission order. The desk
shows the admitted changes, attempts and publication status in the project record. Check that
record for a receipt before taking further action.

Ordinary desktop startup, a machine wake or a request directory event starts one pass. A burst
during a pass requests one more pass. There is no timer or model. An unavailable project, missing
account, missed filesystem notification or failed evidence write can require a wake or restart.
A host lock on the authority lets a successor recover interrupted testing. A pending dispatch
only reconciles against the recorded candidate. Without proof of publication it remains pending
and holds further admission. A lost answer is never permission to send a second push.

Run `npx tsx scripts/test-project-worker.ts` for competing submissions, competing workers, refusal,
offline recovery and revocation. The sealed host exercise in [project peers](project-peers.md)
also opens an ordinary host without an injected project, checks the desk read after a live and
an offline submission, and verifies the same evidence after restart.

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

The journal assumes cooperating authority processes on one repository. It does not implement network admission,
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
An explicitly injected binding takes precedence over local discovery. Ordinary desktop launches
discover only the local staging authorities above. A cloud machine or fixture desk starts neither.
GitHub and other protected destinations still use the existing pull request path. A negative
or missing merge queue lookup cannot establish direct publication permission.

Each completed test produces one immutable evidence row
per participating change. Its source is `queue/<destination>/<batch>/<change>` with URI-encoded destination and change IDs.
The batch groups split retests. The revision is the exact tested candidate. An individual pass does not imply publication. A merge conflict or delegated platform check has no local
test commit to export. Version mismatches stop the pass. A subsequent pass reads existing evidence first and skips
matching rows. Recording evidence never runs the queue. The coordinator must enforce its own project membership,
version and capacity limits. This adapter has no desk bridge registration.
