# Synthetic CU ownership

This fixture exercises the [host grant contract](browser-and-computer-control.md)
inside Control runtime. No default host, CLI or desktop route loads it. It
requires Node 24 with SQLite and a private local filesystem with reliable
SQLite locking. Run `node test/cu-ownership.mjs` in the built control-runtime
package to exercise the synthetic pipes and two competing host processes.

Provision a new private directory once with `provisionCuStore`. Every host
for this fixture must use the same absolute directory and grant through
`grantSyntheticCu`, including readers. Keep the directory and its parent
under trusted host control. Never replace, roll back or delete the ledger
or lock files. If history is lost, retire the fixture. The store contains
the synthetic title and label predicate, so keep real data out of it.

Supply the pinned launcher, live authority and exact target as for
`DriverBroker.grantCu`. The host also supplies `quiescent`, which must
positively establish under the target lock that no previous worker can
still act. A host's death alone cannot establish that its child stopped.
A supervisor must fence or reap any surviving worker before returning true.
If this cannot be proved, refuse ownership. Keep device and approval
checks in `active` through the receipt. Pass the returned lease to the
normal Control session with its drive gate and revoke on task teardown.

Each input approval has one stable host-issued ID across tasks, targets
and restarts. Bind that ID to the authorized action in host policy. Never
mint a fresh ID to retry. A reservation spends the ID even if the task is
revoked before input. A separate SQLite writer lock covers the PID and
window ID through the lease, including during journal commits. The host
commits `unknown` before RUN and records `verified` only after the verified
receipt and live checks. Journal contention fails closed.

An unknown entry blocks the whole target, even for a new approval. To
reconcile, use `reconcileSyntheticCu` with a dedicated, never reused task,
fresh read authority, the original binding and a fresh worker. It accepts
only a new full tree with one matching label showing the expected result.
A fixture that omits the label cannot reconcile. Cancellation, ambiguity,
a changed lifetime or the old value leaves the target blocked. A successful
read records `observed` and permits a separately authorized operation.
It establishes current state only. The original delivery remains uncertain
and its approval stays spent.
