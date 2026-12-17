import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { withHostClient } from "@mako/host/base/host-client"
import { GATEWAY_ALLOWED } from "@mako/host/contracts/gateway-allowed"
import type { CloudHistoryRequest } from "@mako/host/contracts/cloud-history"
import type { CloudAccount } from "@mako/host/usage/cloud-account-methods"
import { DesktopHistory } from "@mako/host/usage/desktop-history"
import type { ArchiveItem, ArchiveQuery } from "@mako/protocol/session-history"
import { ListedSessionSchema } from "@mako/protocol/thread-listing"

const account = randomUUID()
const reader = randomUUID()
const device = randomUUID()
const project = "github.com/example/studio/packages/ui"
const folder = "/work/studio/packages/ui"
const activity = Date.now() - 31 * 86_400_000
const time = new Date(activity).toISOString()
const root: ArchiveItem = {
  thread: randomUUID(), session: randomUUID(), device, activity, harness: "codex", kind: "journal",
  conversation: randomUUID(), generation: 1, nativeId: randomUUID(), project, revision: 3, through: 8,
}
const other = { ...root, session: randomUUID(), thread: randomUUID(), nativeId: randomUUID(), activity: activity - 1 }
const parent = { thread: root.thread, session: root.session }
const child = { ...other, session: randomUUID(), parent, project: undefined }
const before = { activity, through: 8, session: root.session }
const recent = ListedSessionSchema.parse({
  ...parent, conversation: root.conversation, harness: root.harness, nativeId: root.nativeId, generation: 1,
  title: "Matching title", runsOn: { kind: "device", deviceId: device }, state: "idle", createdAt: time, activityAt: time, listedAt: time,
})

function desk() {
  const calls: ArchiveQuery[] = []
  const active = {
    folder, enrollment: randomUUID(), revision: 1, rows: [recent], items: [root, other, child],
    entitled: true, records: 0, earlier: 0, lookups: 0, supported: true, delay: () => Promise.resolve(),
  }
  const cloud: Partial<CloudAccount> = {
    currentDevice: () => ({ device: reader, account, origin: "https://example.com", revision: active.revision }),
    sessionEnrollment: () => active.enrollment,
    sessionAccount: () => ({ cloud: "example.com", state: {
      status: "signed-in", connection: "connected", kept: "memory",
      account: { id: account, name: "Reader", email: "reader@example.com", image: null, entitlements: active.entitled ? ["cloud"] : [] },
      device: { id: reader, name: "Desk", kind: "desktop", platform: "desktop", appVersion: null, enrolledBy: "browser", createdAt: time, lastSeenAt: time },
    } }),
    devices: async () => ({ devices: [{ id: device, name: "Owner" }], current: reader }),
    archivePage: async query => {
      calls.push(query)
      assert.equal(query.account, account)
      assert.equal(query.device, reader)
      if (!active.supported) return
      if (query.session) return { through: 8, partial: false, rows: active.items.filter(row => row.session === query.session) }
      if (query.parent) {
        assert.deepEqual(query.parent, parent)
        return { through: 8, partial: false, rows: [child, { ...child, session: randomUUID(), project: "github.com/example/another" }, { ...child, parent: { ...parent, session: randomUUID() } }] }
      }
      if (!query.before) return { through: 8, rows: [], next: before, partial: true }
      assert.deepEqual(query.before, before)
      return { through: 8, partial: false, rows: [root, other, { ...other, session: randomUUID(), device: randomUUID() }] }
    },
    readArchive: async (scope, item) => {
      active.records++
      await active.delay()
      assert.deepEqual(scope, { account, device: reader })
      return active.items.includes(item) ? {
        entries: [{ type: "text", text: item.session }, { type: "thinking", text: "private" }],
        earlier: async () => {
          active.earlier++
          return { entries: [{ type: "user", text: "Earlier", contextFiles: ["/work/context"] }] }
        },
      } : null
    },
  }
  const host = new DesktopHistory({
    cloud: () => cloud, folder: () => active.folder, listed: () => active.rows,
    project: async cwd => { active.lookups++; assert.equal(cwd, folder); return project },
  })
  const ask = (request: CloudHistoryRequest, client = "first") => withHostClient(client, () => host.request(request))
  const list = async () => {
    const result = await ask({ kind: "start", folder })
    assert.equal(result.kind, "list")
    return result
  }
  return { host, cloud, ask, active, calls, list }
}

test("the desktop follows suppressed pages, distinguishes identical conversation IDs and checks a Fin's parent", async () => {
  const { list, ask, active, calls } = desk()
  assert.equal(calls.length, 0)
  const result = await list()
  assert.equal(result.partial, true)
  assert.equal(calls.length, 2)
  assert.equal(active.records, 0)
  assert.deepEqual(result.rows.map(row => [row.session, row.title]), [[root.session, recent.title], [other.session, undefined]])
  assert.ok(!JSON.stringify(result).includes(root.nativeId))
  const id = result.rows[0]!.id
  const open = await ask({ kind: "open", id })
  assert.equal(open.kind, "page")
  assert.deepEqual(open.lines, [{ type: "text", text: root.session }])
  const earlier = await ask({ kind: "earlier", id, cursor: open.version })
  assert.equal(earlier.kind, "page")
  assert.deepEqual(earlier.lines, [{ type: "user", text: "Earlier" }])
  assert.equal((await ask({ kind: "earlier", id, cursor: open.version })).kind, "changed")
  assert.equal(active.earlier, 1)
  assert.equal((await ask({ kind: "open", id, cached: earlier.version })).kind, "current")
  assert.equal(active.records, 1)
  const second = await ask({ kind: "open", id: result.rows[1]!.id })
  assert.equal(second.kind, "page")
  assert.equal(second.lines[0]?.text, other.session)
  const fins = await ask({ kind: "fins", id })
  assert.equal(fins.kind, "list")
  assert.equal(fins.rows.length, 1)
  assert.deepEqual(await ask({ kind: "fins", id }), fins)
  const fin = { kind: "open", id: fins.rows[0]!.id } as const
  assert.equal((await ask(fin)).kind, "page")
  active.items = [child]
  assert.equal((await ask(fin)).kind, "changed")
  assert.equal((await ask({ kind: "open", id, cached: earlier.version })).kind, "changed")
  assert.equal(active.records, 3)
})

test("only the opening desktop and exact active project can follow a selection", async () => {
  assert.equal(GATEWAY_ALLOWED.has("mako:cloud-history"), false)
  const { host, ask, list, active, cloud } = desk()
  assert.equal((await ask({ kind: "start" }, "gateway:other")).kind, "unavailable")
  assert.equal((await withHostClient("first", () => host.request({ kind: "start" }), false, undefined, { sessionProof: "agent" })).kind, "unavailable")
  assert.equal((await ask({ kind: "start", folder: "/work/another" })).kind, "changed")
  assert.equal(active.lookups, 0)
  const { rows } = await list()
  const open = { kind: "open", id: rows[0]!.id } as const
  assert.equal((await ask(open, "second")).kind, "changed")
  active.folder = "/work/another"
  assert.equal((await ask(open)).kind, "changed")
  active.folder = folder
  host.disconnect("first")
  assert.equal((await ask(open)).kind, "changed")
  active.supported = false
  assert.equal((await ask({ kind: "start" })).kind, "unavailable")
  delete cloud.archivePage
  assert.equal((await ask({ kind: "start" })).kind, "unavailable")
  assert.equal(active.records, 0)
})

test("a late reply cannot outlive a move, changed account, membership, project, withdrawal or close", async () => {
  for (const change of ["move", "enrollment", "revision", "entitlement", "folder", "withdrawal", "close", "refresh"]) {
    const { host, ask, list, active } = desk()
    const { rows } = await list()
    const wait = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    active.delay = () => { started.resolve(); return wait.promise }
    const read = ask({ kind: "open", id: rows[0]!.id })
    await started.promise
    if (change === "move") active.rows = [{ ...recent, generation: 2 }]
    if (change === "enrollment") active.enrollment = randomUUID()
    if (change === "revision") active.revision++
    if (change === "entitlement") active.entitled = false
    if (change === "folder") active.folder = "/other"
    if (change === "withdrawal") assert.ok(host.invalidate({ seq: 1, event: { type: "sessions-unlisted", sessions: [root.session] } }))
    if (change === "close") await ask({ kind: "close" })
    if (change === "refresh") await list()
    wait.resolve()
    assert.equal((await read).kind, "changed", change)
  }
})

test("a sparse project advances eight pages at a time and never broadens to a sibling path", async () => {
  const { list, cloud, ask } = desk()
  let requests = 0
  cloud.archivePage = async query => {
    assert.equal(query.before?.activity ?? 10, 10 - requests)
    requests++
    return requests === 9
      ? { rows: [other], partial: false, through: 8 }
      : { rows: [{ ...root, project: project + "-other" }], partial: false, through: 8, next: { ...before, activity: 10 - requests } }
  }
  const first = await list()
  assert.deepEqual(first.rows, [])
  assert.ok(first.next)
  assert.equal(requests, 8)
  const next = await ask({ kind: "more", cursor: first.next })
  assert.equal(next.kind, "list")
  assert.equal(next.rows[0]?.session, other.session)
  assert.equal((await ask({ kind: "more", cursor: first.next })).kind, "changed")
  assert.equal(requests, 9)
})

test("replacement of a saved head fences a cached view even with identical live placement", async () => {
  const { active, ask, list, host } = desk()
  const id = (await list()).rows[0]!.id
  const page = await ask({ kind: "open", id })
  assert.equal(page.kind, "page")
  assert.equal(host.invalidate({ seq: 2, event: { type: "sessions-listed", sessions: [recent] } }), false)
  active.items = [{ ...root, through: root.through + 1 }]
  assert.equal((await ask({ kind: "open", id, cached: page.version })).kind, "changed")
  assert.equal(active.records, 1)
  assert.equal(host.invalidate({ seq: 3, event: { type: "sessions-listed", sessions: [{ ...recent, generation: 2 }] } }), true)
})
