import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mock } from "node:test"
import { DirectRouteGroup, type DirectRoutedSession } from "@mako/protocol/direct-routes"
import { Payload, type Operation } from "@mako/protocol"
import { heavy } from "@mako/host/base/heavy-packages"
import { memorySecrets } from "@mako/host/base/secrets"
import { memoryAccountEventCursors } from "@mako/host/usage/account-event-cursor"
import { CloudAccounts } from "@mako/host/usage/cloud-account"
import { projectTransport } from "@mako/host/usage/project-cloud"

const url = "https://example.com"
const account = { id: randomUUID(), name: "Person", image: null, email: "person@example.com", entitlements: ["cloud"] }
const device = { id: randomUUID(), kind: "desktop", name: "Device", platform: "linux", appVersion: "0", enrolledBy: "browser", createdAt: "0", lastSeenAt: "0" }
const secrets = memorySecrets()
await secrets.write("mako-sign-in", "fixture", JSON.stringify({ version: 1, cloud: url, credential: randomUUID(), device, account }))
const http = await heavy.undici.load("in-process project replies")
const projectId = "github.com/acme/app"
const row = { session: randomUUID(), thread: randomUUID(), generation: 1, project: { identity: projectId, folder: "/project" } }
const request = { projectId, threadId: row.thread, owner: JSON.stringify([url, account.id]) }
const state = { version: 1, claims: [], decisions: [], evidence: [] }
const entered = Promise.withResolvers<void>()
const reply = Promise.withResolvers<Response>()
let sent = 0
const stub = mock.method(heavy.undici, "load", async () => ({ ...http, fetch: async (target: URL, init: { method: string; body: string }) => {
  if (target.pathname === "/v1/devices/token") return Response.json({ device, account, connection: { token: randomUUID(), expiresAt: Math.floor(Date.now() / 1000) + 300 } })
  if (init.method === "DELETE") return Response.json({})
  assert.equal(target.pathname, "/v1/accounts/" + account.id + "/project-coordination")
  const ask = JSON.parse(init.body)
  assert.equal(ask.session, row.session)
  assert.equal(ask.project, projectId)
  sent++
  if (sent === 1) return new Response("", { status: 404 })
  if (sent === 2) return Response.json({ state })
  if (sent === 3) return Response.json({ state, applied: false })
  entered.resolve()
  return reply.promise
} }))
const cloud = new CloudAccounts({ url, links: false, secrets, secretName: "fixture", eventCursors: memoryAccountEventCursors(),
  onChange: () => {}, openExternal: async () => {}, device: async () => device })
try {
  await cloud.ready()
  // A direct-only burst shares establishment. Each grant is checked again right before its own send.
  const enrolled = cloud.projectAccount()
  assert.ok(enrolled)
  const target = randomUUID()
  const runtime = "d-" + target
  // A separate session selects a healthy direct route while the project connection is still opening.
  const lane = cloud.session()
  const direct: string[] = []
  const other: DirectRoutedSession = {
    ...lane,
    call: async () => assert.fail("no gateway dispatch"),
    callDirect: async op => {
      direct.push(op.id)
      return { v: op.v, id: op.id, ok: true, value: Payload.of("other") }
    },
    routeOf: () => ({ via: "direct", kind: "lan", since: Date.now() }),
    directRoute: () => undefined,
    removed() {},
  }
  let selected: DirectRoutedSession | undefined
  const winner = mock.method(DirectRouteGroup.prototype, "selected", () => selected)
  let changed!: NonNullable<Parameters<CloudAccounts["session"]>[0]>
  const pending = Promise.withResolvers<never>()
  const dispatched = Promise.withResolvers<void>()
  const sentIds: string[] = []
  let retired = 0
  const opening = mock.method(cloud, "session", (report: typeof changed) => {
    changed = report
    return {
      ...lane,
      call: async (op: Operation) => {
        sentIds.push(op.id)
        dispatched.resolve()
        return pending.promise
      },
      close: () => { retired++ },
    }
  })
  const lose = () => changed(runtime, { via: "gateway", why: "unreachable", failures: 1 })
  const fresh = () => enrolled.direct(target, [], () => true)
  try {
    const failed = assert.rejects(fresh(), /Direct route unavailable/)
    selected = other
    const alongside = fresh()
    const old = changed
    lose()
    await failed
    assert.equal(await alongside, "other")
    assert.equal(await fresh(), "other")
    assert.equal(retired, 1)
    selected = undefined
    const uncertain = assert.rejects(fresh(), { code: "host-disconnected", unconfirmed: true })
    changed(runtime, { via: "direct", kind: "lan", since: Date.now() })
    old(runtime, { via: "gateway", why: "unreachable", failures: 2 })
    assert.equal(retired, 1, "a stale callback cannot retire a new opening")
    await dispatched.promise
    selected = other
    lose()
    assert.equal(await fresh(), "other")
    pending.reject(new Error("outcome unknown"))
    await uncertain
    assert.equal(retired, 2)
    assert.equal(await fresh(), "other")
    await assert.rejects(enrolled.direct(target, [], () => false), /Direct route unavailable/)
    assert.equal(sentIds.length, 1)
    assert.equal(direct.length, 4)
    assert.equal(new Set([...direct, ...sentIds]).size, 5)
  } finally {
    opening.mock.restore()
    winner.mock.restore()
    lane.close()
  }
  const idle = cloud.session()
  const attempts: string[] = []
  let opens = 0
  let closes = 0
  const connected: Array<() => void> = []
  const start = mock.method(cloud, "session", (changed: Parameters<CloudAccounts["session"]>[0], only: string) => {
    assert.equal(only, runtime)
    opens++
    connected.push(() => changed?.(runtime, { via: "direct", kind: "lan", since: Date.now() }))
    return {
      ...idle,
      call: async (operation: Operation) => {
        assert.equal(operation.op, "host.project-peer")
        assert.equal(operation.attempt, 1)
        attempts.push(operation.id)
        throw new Error("The link closed after dispatch")
      },
      close: () => { closes++ },
    }
  })
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    let valid = true
    const first = assert.rejects(enrolled.direct(target, [], () => true))
    const second = assert.rejects(enrolled.direct(target, [], () => true))
    const withdrawn = assert.rejects(enrolled.direct(target, [], () => valid), /Direct route unavailable/)
    valid = false
    for (const ready of connected) ready()
    await Promise.all([first, second, withdrawn])
    assert.equal(opens, 1)
    assert.equal(closes, 0)
    mock.timers.tick(10_000)
    assert.equal(closes, 1)
    assert.equal(attempts.length, 2)
    assert.equal(new Set(attempts).size, 2)
  } finally {
    mock.timers.reset()
    start.mock.restore()
    idle.close()
  }
  const exchange = projectTransport({ rows: () => [row], account: () => cloud.projectAccount(), machine: () => null })
  await assert.rejects(exchange({ ...request, owner: "other" }))
  assert.equal(sent, 0)
  await assert.rejects(exchange(request))
  assert.deepEqual(await exchange(request), state)
  await assert.rejects(exchange({ ...request, change: { kind: "claim", path: "src", expectedVersion: 0, id: "edit" } }))
  const late = assert.rejects(exchange(request))
  await entered.promise
  await cloud.signOut()
  reply.resolve(Response.json({ state }))
  await late
  assert.equal(sent, 4)
} finally {
  await cloud.close()
  stub.mock.restore()
}

const operations: string[] = []
const receipts = projectTransport({
  rows: () => [row], machine: () => null,
  account: () => ({ owner: request.owner, exchange: async ask => {
    assert.ok("op" in ask)
    operations.push(ask.op)
    return { state, applied: true }
  } }),
})
const edit = (expectedVersion: number) => receipts({ ...request, change: { kind: "claim", path: "src", expectedVersion, id: "edit" } })
for (const version of [0, 0x123456789abc, 0xffffffffffff, 0]) await edit(version)
assert.deepEqual(operations.map(op => op.slice(0, 15)), ["00000000-0000-8", "12345678-9abc-8", "ffffffff-ffff-8", "00000000-0000-8"])
assert.equal(new Set(operations).size, 4)
await assert.rejects(edit(0x1000000000000), /project version/)
assert.equal(operations.length, 4)

const link = { gatewayUrl: url, machine: "m-00000000000000c4", credential: randomUUID() }
let linked: typeof link | null = link
const machine = projectTransport({ rows: () => [row], machine: () => linked, account: () => undefined })
const fetchStub = mock.method(globalThis, "fetch", async (target: URL, init: RequestInit) => {
  assert.equal(target.pathname, "/v1/machines/" + link.machine + "/project-coordination")
  assert.equal(init.redirect, "error")
  return Response.json({ state })
})
try {
  const moved = { ...request, owner: "machine:" + link.machine }
  assert.deepEqual(await machine(moved), state)
  fetchStub.mock.mockImplementationOnce(async () => {
    row.generation++
    return Response.json({ state })
  })
  await assert.rejects(machine(moved), /latest project state/)
  fetchStub.mock.mockImplementationOnce(async () => {
    linked = null
    return Response.json({ state })
  })
  await assert.rejects(machine(moved))
  await assert.rejects(machine(moved))
  assert.equal(fetchStub.mock.callCount(), 3)
} finally {
  fetchStub.mock.restore()
}
