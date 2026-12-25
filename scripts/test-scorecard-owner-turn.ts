import assert from "node:assert/strict"
import { caughtUp, undrawnApproval, unsettledTurn, type Counted } from "./lib/scorecard-owner-turn.ts"

// Whose a scorecard item's failure is (scripts/scorecard-sync.ts): an owner turn that failed is counted apart from the
// watcher's k/n, and everything else the watcher missed counts against its route. The owner is a stand-in answering
// the driver's `approval` ask as a desk does: the approval it holds open, or null.
const holding = (id: string | null) => async () => (id === null ? null : { id, options: [{ optionId: "allow", kind: "allow_once" }] })
const drew = (marks: number): Counted => ({ watcherAt: Array.from({ length: 2 }, (_, index) => (index < marks ? 1 : undefined)), complete: null })

// A cut lost the watcher's answer to an approval: the watcher's call returned, but the owner still asks the same
// approval, so its turn never settles. That's the watcher's miss, not the owner's turn failing.
const lost = await unsettledTurn(holding("permission-1"), "permission-1")
assert.equal(lost.ownerTurn, undefined, "an owner still asking the approval the watcher answered waits on the watcher")
assert.match(lost.why, /the watcher's answer never reached it/)
assert.equal(caughtUp([{ ...drew(1), error: `owner: never settled: ${lost.why}`, ownerTurn: lost.ownerTurn }]), "0/1", "and counts against the watcher's route")

// The answer reached the owner, which then never settled: the owner's own turn failed.
const reached = await unsettledTurn(holding(null), "permission-1")
assert.equal(reached.ownerTurn, "unsettled", "an owner whose approval was answered and still never settled failed itself")
assert.equal(caughtUp([{ ...drew(1), error: "never settled", ownerTurn: reached.ownerTurn }]), "0/0 (1 owner turn failed)")
// So did one asking another approval than the one answered, a turn that went on to ask again.
assert.equal((await unsettledTurn(holding("permission-2"), "permission-1")).ownerTurn, "unsettled", "an owner asking another approval failed itself")
// And one that can't say what it asks.
const silent = await unsettledTurn(() => Promise.reject(new Error("owner exited 1")), "permission-1")
assert.equal(silent.ownerTurn, "unsettled", "an owner that can't say what it asks is the owner's failure")
assert.match(silent.why, /owner exited 1/)
// A turn with no approval answered that never settled is the owner's, whatever it holds.
assert.equal((await unsettledTurn(holding("permission-1"), undefined)).ownerTurn, "unsettled", "an unsettled turn the watcher answered nothing in is the owner's")

// An approval the owner never drew is its turn failing before it asked; one it drew and the watcher didn't is the
// watcher's miss.
assert.equal(undrawnApproval(false, "failed"), "never asked (failed)", "an approval the owner never drew is the owner's")
assert.equal(undrawnApproval(false, undefined), "never asked (unknown)")
assert.equal(undrawnApproval(true, "running"), undefined, "an approval the owner drew and the watcher didn't is the watcher's")

// A watcher's send that a cut lost leaves the owner idle (ready): nothing is said of the owner's turn, so what the
// watcher didn't draw counts against it.
assert.equal(caughtUp([drew(0), { ...drew(2), complete: true }]), "1/2", "a lost send is the watcher's miss")
assert.equal(caughtUp([{ ...drew(0), ownerTurn: "never asked (failed)" }, { ...drew(0), ownerTurn: "failed" }, { ...drew(2), complete: true }]), "1/1 (2 owner turns failed)")
assert.equal(caughtUp([{ ...drew(2), complete: false }]), "0/1", "an item drawn unlike the owner's isn't caught up")
assert.equal(caughtUp([]), null, "a disturbance no item had says nothing")

process.stdout.write("scorecard owner turns: ok\n")
