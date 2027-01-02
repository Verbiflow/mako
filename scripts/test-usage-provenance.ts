import assert from "node:assert/strict"
import { AccountUsageAnswerSchema, placeTotals, type UsageLimitReading } from "@mako/protocol/account-usage"
import { portableIdentity } from "@mako/host/harnesses/accounts-common"
import { finLogin, finLoginName } from "@mako/host/contracts/fin-tuning"
import { DeviceSignInsReadSchema } from "@mako/protocol/device-sign-ins"
import { nextUsageExpiry, reportedLimits, verifiedLimit } from "../src/lib/reported-limits"

const now = Date.UTC(2026, 11, 14, 12)
const minute = 60_000
const window = { usedPercent: 40, windowMinutes: 300, resetsAt: now + 60 * minute }
const reading = { harness: "example", account: "shared@example.com", readAt: now - minute, windows: [window] }
const place = (id: string, limits: UsageLimitReading[]) => ({
  id, kind: "device", digest: {
    name: id, at: now, sources: ["Example"], hours: [[now / 3_600_000, 0, 100, 0, 0, 1]], limits,
  },
})
const access = Symbol()
const reports = (limits: UsageLimitReading[]) => reportedLimits({
  answer: AccountUsageAnswerSchema.parse({ places: [place("one", limits)] }), access,
}, access, now)

assert.equal(reports([reading]).length, 1)
for (const readAt of [now + 1, now - 30 * minute, now - 60 * minute]) {
  assert.deepEqual(reports([{ ...reading, readAt }]), [])
}
assert.equal(reports([{ ...reading, readAt: now - 30 * minute + 1 }]).length, 1)
for (const resetsAt of [now - 1, now]) {
  assert.deepEqual(reports([{ ...reading, windows: [{ ...window, resetsAt }] }]), [])
  assert.deepEqual(reports([{ ...reading, windows: [{ ...window, resetsAt }, window] }])[0]?.windows, [window])
}
assert.deepEqual(reports([{ ...reading, windows: [] }]), [])

// A catalog can distinguish the same user in two organizations. A digest cannot.
const login = (name: string, org: string) => ({ name, portableIdentity: portableIdentity(reading.harness, "user", org) })
const a = login("first", "one")
const b = login("second", "two")
const choice = finLogin(a)
assert.ok(choice)
assert.equal(finLoginName([b], choice), undefined)
assert.equal(finLoginName([b, login("other-slot", "one")], choice), "other-slot")
assert.equal(finLoginName([a, login("duplicate", "one")], choice), undefined)
const unverified = { ...reading, portableIdentity: a.portableIdentity }
const answer = AccountUsageAnswerSchema.parse({ places: [
  place("one", [reading, unverified]),
  place("two", [{ ...reading, readAt: now - 2 * minute }]),
] })
assert.ok(!("portableIdentity" in answer.places[0]!.digest.limits[1]!))
const snapshot = { answer, access }
const rows = reportedLimits(snapshot, access, now)
assert.deepEqual(rows.map(row => [row.place.id, row.label, row.readAt]), [
  ["one", reading.account, reading.readAt], ["one", reading.account, reading.readAt], ["two", reading.account, now - 2 * minute],
])
assert.ok(rows.every(row => !("portableIdentity" in row) && !("account" in row)))
assert.deepEqual(reportedLimits(snapshot, undefined, now), [], "loss of access")
assert.deepEqual(reportedLimits(snapshot, Symbol(), now), [], "a late reply after re-enrollment")
assert.deepEqual(reportedLimits(undefined, access, now), [], "failed refresh")
assert.deepEqual(reportedLimits(snapshot, access, now + 30 * minute), [], "ages without a new answer")
assert.equal(placeTotals(answer, now - minute, now + 1).length, 2)
// Exercise every ordering at the read, upload, reset and viewer-access boundaries.
let cases = 0
let accepted = 0
for (const at of [now - 1, now, now + 1]) {
  for (const readAt of [now - 30 * minute, now - 30 * minute + 1, now - 1, now, now + 1]) {
    for (const resetsAt of [null, now - 1, now, now + 1]) {
      const source = place("source", [{ ...reading, readAt, windows: [{ ...window, resetsAt }] }])
      source.digest.at = at
      const sample = { answer: AccountUsageAnswerSchema.parse({ places: [source] }), access }
      for (const viewer of [undefined, Symbol(), access]) {
        const result = reportedLimits(sample, viewer, now)
        if (result.length) {
          accepted++
          assert.equal(viewer, access)
          assert.ok(readAt <= at && at <= now && now - readAt < 30 * minute)
          assert.ok(resetsAt === null || resetsAt > now)
        }
        cases++
      }
    }
  }
}
assert.equal(cases, 180)
assert.equal(accepted, 10, "a current viewer sees all ten valid timestamp combinations")
console.log("Usage reports preserve origin and age, expire on reset or access loss and never identify a login")

// A legacy reply or an untrusted answer can never synthesize the receiving host's verification.
const binding = { owner: "one", publication: crypto.randomUUID(), index: 0, generation: crypto.randomUUID() }
const scoped = { harness: reading.harness, readAt: reading.readAt, windows: reading.windows, binding }
const verified = { ...scoped, portableIdentity: a.portableIdentity, source: "First", validUntil: now + minute }
const wire = AccountUsageAnswerSchema.parse({
  places: [{ ...answer.places[0], digest: { ...answer.places[0]!.digest, scopedLimits: [scoped] } }],
  verifiedLimits: [verified],
})
const selected = { harness: reading.harness, ...a }
assert.equal(verifiedLimit(snapshot, access, selected, now), undefined)
assert.equal(verifiedLimit({ access, answer: wire }, access, selected, now), undefined)
const received = { access, answer: { ...wire, verifiedLimits: [verified] } }
assert.equal(verifiedLimit(received, access, selected, now)?.source, "First")
assert.equal(verifiedLimit(received, access, { ...selected, ...b }, now), undefined)
assert.equal(verifiedLimit(received, access, { ...selected, signedOut: true }, now), undefined)
assert.equal(verifiedLimit(received, Symbol(), selected, now), undefined)
assert.equal(verifiedLimit(received, access, selected, now + minute), undefined)
assert.equal(verifiedLimit({ access, answer: { ...wire, verifiedLimits: [verified, verified] } }, access, selected, now), undefined)
assert.equal(verifiedLimit({ access, answer: { ...wire, verifiedLimits: [{ ...verified, windows: [{ ...window, resetsAt: now }] }] } }, access, selected, now), undefined)
assert.equal(placeTotals(wire, now - minute, now + 1)[0]?.tokens, 100)

// The old strict peer decoder only accepts the non-negotiated shape. Empty origins acknowledge the capability.
const peers = { mine: binding.publication, revision: binding.generation, peers: [], renewals: [] }
const legacyPeers = DeviceSignInsReadSchema.unwrap().omit({ origins: true })
assert.deepEqual(DeviceSignInsReadSchema.parse(peers), legacyPeers.parse(peers))
assert.equal(legacyPeers.safeParse({ ...peers, origins: [] }).success, false)
assert.deepEqual(DeviceSignInsReadSchema.parse({ ...peers, origins: [] }).origins, [])
assert.equal(nextUsageExpiry(received.answer, now, minute * 2), minute)
assert.equal(nextUsageExpiry(received.answer, now, 5), 5)
const resetting = { ...verified, windows: [{ ...window, resetsAt: now + 1 }] }
assert.equal(nextUsageExpiry({ ...wire, verifiedLimits: [resetting] }, now, minute), 1)
