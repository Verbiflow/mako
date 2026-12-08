/**
 * A cloud machine's Fins in the cloud (`MachineCloudFins`): every step goes to the account on the machine's own
 * credential at `machineCloudFinsPath`, with the body a device sends; the account's limits are held from the first
 * read and read again once old or after a step; an account that refuses says so, and a machine not linked yet says
 * that, never a silent nothing.
 */
import assert from "node:assert/strict"
import { machineCloudFinsPath } from "@mako/protocol/cloud-fins"
import { MachineCloudFins } from "../packages/host/src/conversations/machine-cloud-fins.ts"

const link = { gatewayUrl: "https://gateway.test", machine: "m-0123456789abcdef", credential: "machine-secret" }
const day = "2026-12-08"
const limits = { at: 1, day, planSandboxes: 8, sandboxCentsPerHour: 17, runningSandboxes: 1, dailySpendCents: 2000, spentTodayCents: 10, reservedTodayCents: 0, revision: 3 }
const start = { op: "start:s:fin-1", inputSha256: "a".repeat(64), thread: "t-00000000000000f1" }
const reservation = { ...start, by: "00000000-0000-4000-8000-0000000000b1", at: 1, phase: "reserved", cancel: false, generation: 1, planRevision: 1, leaseUntil: 2, retireUntil: 3, reservedCents: 17 }

const asked: Array<{ method: string; path: string; authorization: string | null; body: unknown }> = []
let answer: (path: string) => { status: number; body: unknown } = (path) => (path.endsWith("/cloud-fins") ? { status: 200, body: limits } : { status: 200, body: { ok: true, reservation, limits } })
// SAFETY: MachineCloudFins calls fetch with a URL and an init alone, which this answers as fetch would.
const fetching = (async (url: URL | string, init?: RequestInit) => {
  const target = new URL(String(url))
  asked.push({ method: init?.method ?? "GET", path: target.pathname, authorization: new Headers(init?.headers).get("authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined })
  const { status, body } = answer(target.pathname)
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}) as typeof fetch

let now = 1_000
const fins = new MachineCloudFins(() => link, { fetch: fetching, now: () => now })
assert.equal(fins.held(), undefined, "nothing held before the first read")
await fins.read()
assert.deepEqual(fins.held(), limits, "the account's limits, held")
assert.deepEqual(asked.at(-1), { method: "GET", path: machineCloudFinsPath(link.machine), authorization: "Bearer machine-secret", body: undefined })

// Taken off the object, as the host's cloud Fins call them.
const { reserveCloudFin } = fins
const reserved = await reserveCloudFin(start)
assert.equal(reserved.ok, true)
assert.deepEqual(fins.held(), limits, "while it's read again after a step, the last reading stands: a placement then isn't told the room is unknown")
assert.deepEqual(asked.find((each) => each.path.endsWith("/reserve")), { method: "POST", path: `${machineCloudFinsPath(link.machine)}/reserve`, authorization: "Bearer machine-secret", body: start })
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(asked.filter((each) => each.method === "GET").length, 2, "a step has the limits read again")

// Old limits are read again behind the one held.
now += 31_000
const before = asked.length
assert.deepEqual(fins.held(), limits)
await new Promise((resolve) => setTimeout(resolve, 0))
assert.equal(asked.length, before + 1)

// A refusal of the account's says why; so does a start whose answer isn't one.
answer = () => ({ status: 200, body: { ok: false, reason: "policy", limits } })
const refused = await fins.reserveCloudFin(start)
assert.ok(!refused.ok && refused.reason === "policy", "a key that doesn't allow the cloud, as the account said")
answer = (path) => (path.endsWith("/start") ? { status: 403, body: { title: "This account's plan doesn't include the cloud" } } : { status: 200, body: limits })
await assert.rejects(fins.startCloudFin({ ...start, repository: { url: "https://github.com/acme/web" }, harness: "opencode" }), /refused this machine's cloud Fin start \(HTTP 403\).*plan doesn't include the cloud/)

// The machine's harnesses, as the account says its machines run them.
answer = () => ({ status: 200, body: { image: "img", revision: "abc", harnesses: { opencode: "1.0.0" } } })
assert.deepEqual(Object.keys((await fins.cloudHarnesses())?.harnesses ?? {}), ["opencode"])
assert.equal(asked.at(-1)?.path, `${machineCloudFinsPath(link.machine)}/harnesses`)

// Not linked yet: said, never answered as nothing; its limits are read on their own once it is.
let linked: typeof link | null = null
answer = () => ({ status: 200, body: limits })
const unlinked = new MachineCloudFins(() => linked, { fetch: fetching, retryMs: { first: 20, most: 40 } })
await assert.rejects(unlinked.reserveCloudFin(start), /isn't linked to Mako's cloud yet/)
await unlinked.read()
assert.equal(unlinked.held(), undefined)
linked = link
await new Promise((resolve) => setTimeout(resolve, 150))
assert.deepEqual(unlinked.held(), limits, "a failed read is tried again until it's read")

console.log("Machine cloud Fins: each step on the machine's credential at its path, callable off the object, limits held through a step and read again until read, refusals said")
