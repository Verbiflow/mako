import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { QuietSessions } from "@mako/host/conversations/quiet-sessions"
import { HistoryIndex } from "@mako/host/usage/history-index"
import { test } from "node:test"
import { withHostClient } from "@mako/host/base/host-client"
import { GATEWAY_ALLOWED } from "@mako/host/contracts/gateway-allowed"
import type { CloudHistoryRequest } from "@mako/host/contracts/cloud-history"
import type { CloudAccount } from "@mako/host/usage/cloud-account-methods"
import { DesktopHistory } from "@mako/host/usage/desktop-history"
import { JOURNAL_RECORDS } from "@mako/sessions/journal-records"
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

function desk(index?: HistoryIndex, projectOf?: (cwd: string) => Promise<string | undefined>) {
  const calls: ArchiveQuery[] = []
  const active = {
    denied: new Set<string>(), folder, enrollment: randomUUID(), revision: 1, rows: [recent], items: [root, other, child],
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
    index, access: index && (() => item => active.denied.has(item.session) ? undefined : item.kind === "native"
      ? { kind: "native", ref: { harness: item.harness, path: "/fixture/retired", identity: "source-" + item.nativeId,
        sessionId: item.session, threadId: item.thread, nativeId: item.nativeId, archived: true, cold: true } } :
      { kind: "journal", conversation: item.conversation, nativeId: item.nativeId }),
    cloud: () => cloud, folder: () => active.folder, listed: () => active.rows,
    project: projectOf ?? (async cwd => { active.lookups++; assert.equal(cwd, folder); return project }),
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

test("an explicit remote search stops on a matching label or eight pages without sending the query or losing intervening rows", async () => {
  const { ask, active, cloud } = desk()
  let pages = 0
  cloud.archivePage = async query => {
    assert.ok(!JSON.stringify(query).includes("matching"))
    pages++
    const row = pages === 11 ? root : { ...other, session: randomUUID() }
    return { rows: [row], partial: false, through: 8, next: { ...before, activity: activity - pages } }
  }
  const start = await ask({ kind: "start" })
  assert.ok(start.kind === "list" && start.next)
  assert.equal(pages, 1)
  const first = await ask({ kind: "more", cursor: start.next, term: "matching" })
  assert.ok(first.kind === "list" && first.next)
  assert.equal(first.rows.length, 8)
  assert.equal(pages, 9)
  const next = await ask({ kind: "more", cursor: first.next, term: "matching" })
  assert.ok(next.kind === "list" && next.next)
  assert.equal(next.rows.length, 2)
  assert.equal(next.rows.at(-1)?.title, recent.title)
  assert.equal(pages, 11)
  assert.equal(active.records, 0)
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

test("saved names survive restart and page locally past 20 rows without retaining listing text", async t => {
  const directory = await mkdtemp(join(tmpdir(), "history-search-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const enrollment = randomUUID()
  const labels = Array.from({ length: 45 }, (_, i) => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), generation: 1, harness: root.harness,
    nativeId: randomUUID(), kind: "journal" as const, activityAt: new Date(activity - i).toISOString(),
    project: { folder: i === 40 ? "/another/studio/packages/ui" : folder },
    title: "private first prompt", waitingOn: "request text", threadTitle: i >= 40 ? "Release notes" : "Review " + i,
  }))
  const missing = labels[44]!.session
  const held = new Map<string, ArchiveItem>()
  let revision = 0
  const inventory = new QuietSessions(() => ({
    accountId: () => account, deviceId: async () => reader, sessionEnrollment: () => enrollment,
    historyHeads: async () => ({ revision, held: [], desktop: true }),
    publishHistory: async page => {
      assert.doesNotMatch(JSON.stringify(page), /Release notes|first prompt|request text|\/work\//)
      const rows = page.rows.filter(row => row.session !== missing)
      for (const row of rows) held.set(row.session, { ...row, revision: 1, through: 8, device: reader })
      return { revision: ++revision, held: rows.map(row => row.session) }
    },
  }), async () => project, Date.now, new HistoryIndex(directory))
  await inventory.update([], false, labels)
  assert.equal(revision, 2)
  labels[3]!.threadTitle = "Renamed"
  await inventory.update([], false, labels)
  assert.equal(revision, 2, "a name change is local")
  const file = await readFile(join(directory, "history-index-v1.json"), "utf8")
  assert.match(file, /Renamed/)
  assert.ok(!file.includes('"Review 3"'))
  assert.doesNotMatch(file, /first prompt|request text|\/work\//)
  for (const absent of [missing, enrollment, account]) assert.ok(!file.includes(absent))
  const { host, ask, calls, active } = desk(new HistoryIndex(directory))
  active.items = [...held.values()]
  active.enrollment = enrollment
  const search = { kind: "find", surface: "search", term: "release" } as const
  const saved = await ask(search)
  assert.equal(saved.kind, "list")
  assert.deepEqual(saved.rows.map(row => row.session), labels.slice(40, 44).map(row => row.session))
  assert.ok(!JSON.stringify(saved).includes(labels[40]!.nativeId))
  const projectOnly = await ask({ ...search, surface: "rail", folder })
  assert.equal(projectOnly.kind, "list")
  assert.deepEqual(projectOnly.rows.map(row => row.session), labels.slice(40, 44).map(row => row.session), "a copy from another folder of the project is its project's too")
  const first = await ask({ ...search, surface: "history", term: "" })
  assert.equal(first.kind, "list")
  assert.equal(first.rows.length, 20)
  const next = await ask({ ...search, surface: "history", term: "", after: first.next })
  assert.equal(next.kind, "list")
  assert.equal(next.rows[0]?.session, labels[20]!.session)
  assert.equal(calls.length, 0)
  const id = saved.rows[2]!.id
  assert.equal((await ask({ kind: "pick", id }, "second")).kind, "changed")
  assert.equal((await ask({ kind: "local", id })).kind, "changed")
  const open = await ask({ kind: "pick", id })
  assert.equal(open.kind, "page")
  assert.equal(open.local, true)
  assert.equal(open.lines[0]?.text, labels[42]!.session)
  assert.equal(calls.length, 1)
  assert.deepEqual(await ask({ kind: "local", id }), {
    kind: "local", target: { kind: "journal", conversation: labels[42]!.conversation, nativeId: labels[42]!.nativeId },
  })
  const mentions = await ask({ ...search, surface: "mention" })
  assert.equal(mentions.kind, "list")
  const mention = mentions.rows[2]!.mention!
  assert.ok(mention)
  assert.deepEqual(await ask({ kind: "reference", id: mention, harness: root.harness }), { kind: "reference", title: "Release notes" })
  assert.equal(await host.reference(mention, "other"), undefined)
  const [one, two] = await Promise.all([host.reference(mention, root.harness), host.reference(mention, root.harness)])
  assert.deepEqual(one?.lines, open.lines)
  assert.deepEqual(one, two)
  assert.equal(active.records, 2, "simultaneous reads share the same bounded slice")
  active.denied.add(labels[42]!.session)
  assert.equal(await host.reference(mention, root.harness), undefined)
  assert.equal((await ask({ kind: "local", id })).kind, "changed")
  active.items = []
  assert.equal((await ask({ kind: "pick", id: saved.rows[1]!.id })).kind, "changed")
  assert.equal(active.records, 2)
  active.enrollment = randomUUID()
  assert.equal((await ask({ kind: "pick", id })).kind, "changed")
  assert.deepEqual(await ask(search), { kind: "list", rows: [], partial: false })
  await inventory.update([], false, [])
  assert.ok(!(await readFile(join(directory, "history-index-v1.json"), "utf8")).includes("Release notes"))
})

test("a draft typed before retirement needs a full native identity and exact placement", async t => {
  const directory = await mkdtemp(join(tmpdir(), "history-native-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const index = new HistoryIndex(directory)
  const { active, ask } = desk(index)
  const { revision: _revision, through: _through, device: _owner, ...coordinates } = root
  const native = { ...coordinates, kind: "native" as const }
  active.rows = []
  active.items = [{ ...root, device: reader, kind: "native" }]
  await index.replace(active.enrollment, new Map([[root.session, native]]), new Set(), [{ session: root.session, threadTitle: "Kept" }])
  const request = { kind: "reference", id: "source-" + root.nativeId, harness: root.harness, native: parent } as const
  const answer = await ask(request)
  assert.ok(answer.kind === "reference" && answer.id?.startsWith("saved-v1:"))
  assert.equal((await ask({ ...request, id: root.nativeId })).kind, "changed")
  assert.equal((await ask({ ...request, native: { ...parent, thread: randomUUID() } })).kind, "changed")
  active.denied.add(root.session)
  assert.equal((await ask(request)).kind, "changed")
  assert.equal(active.records, 0)
})

test("a local Fin needs its exact published parent through the end of a read", async t => {
  const directory = await mkdtemp(join(tmpdir(), "history-child-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const index = new HistoryIndex(directory)
  const { active, ask, calls } = desk(index)
  active.rows = []
  active.items = [root, child].map(item => ({ ...item, device: reader }))
  const coordinates = active.items.map(({ device: _owner, through: _through, revision: _revision, ...row }) => row)
  await index.replace(active.enrollment, new Map(coordinates.map(item => [item.session, item])), new Set(), [
    { session: root.session, project: { folder }, threadTitle: "Parent" }, { session: child.session, threadTitle: "Review copy" },
  ])
  const find = { kind: "find", surface: "search", term: "Review copy", folder } as const
  const list = await ask(find)
  assert.equal(list.kind, "list")
  assert.equal(list.rows[0]?.parent, "Parent")
  active.delay = async () => { active.denied.add(root.session) }
  assert.equal((await ask({ kind: "pick", id: list.rows[0]!.id })).kind, "changed")
  assert.equal(active.records, 1)
  assert.ok(calls.every(query => query.session === root.session || query.session === child.session))
  assert.deepEqual(await ask(find), { kind: "list", rows: [], partial: false })
})

test("a project the rail has no folder for gets its Cloud copies under a heading of its own, one it has a folder for doesn't", async t => {
  const directory = await mkdtemp(join(tmpdir(), "history-projects-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const enrollment = randomUUID()
  // Shop is on the rail; its worktree since removed is Shop too. Tools is on no heading, and a scratch folder has no key.
  const keys = new Map([["/work/shop", "github.com/example/shop"], ["/work/worktrees/shop-1a2b/fix-login", "github.com/example/shop"], ["/work/tools", "github.com/example/tools"]])
  const labels = ["/work/shop", "/work/worktrees/shop-1a2b/fix-login", "/work/tools", "/work/tools", "/work/scratch"].map((at, i) => ({
    session: randomUUID(), thread: randomUUID(), conversation: randomUUID(), generation: 1, harness: root.harness,
    nativeId: randomUUID(), kind: "journal" as const, activityAt: new Date(activity - i).toISOString(), project: { folder: at }, threadTitle: `Thread ${i}`,
  }))
  const held = new Map<string, ArchiveItem>()
  let revision = 0
  const inventory = new QuietSessions(() => ({
    accountId: () => account, deviceId: async () => reader, sessionEnrollment: () => enrollment,
    historyHeads: async () => ({ revision, held: [], desktop: true }),
    publishHistory: async page => {
      for (const row of page.rows) held.set(row.session, { ...row, revision: 1, through: 8, device: reader })
      return { revision: ++revision, held: page.rows.map(row => row.session) }
    },
  }), async at => keys.get(at), Date.now, new HistoryIndex(directory))
  await inventory.update([], false, labels)
  const { ask, active } = desk(new HistoryIndex(directory), async at => keys.get(at))
  active.items = [...held.values()]
  active.enrollment = enrollment
  active.folder = "/work/shop"
  const answer = await ask({ kind: "projects", folders: ["/work/shop"] })
  assert.equal(answer.kind, "projects")
  const projects = answer.kind === "projects" ? answer.projects : []
  assert.deepEqual(projects.map(({ name, project }) => ({ name, project })), [{ name: "tools", project: "github.com/example/tools" }, { name: "scratch", project: undefined }],
    "Tools by its identity's name, the scratch folder by its own; Shop's removed worktree isn't a project of its own")
  const shop = await ask({ kind: "find", surface: "rail", term: "", folder: "/work/shop" })
  assert.deepEqual(shop.kind === "list" && shop.rows.map(row => row.session), labels.slice(0, 2).map(row => row.session), "Shop's heading offers its removed worktree's copy too")
  const tools = await ask({ kind: "find", surface: "rail", term: "", cloud: projects[0]!.id })
  assert.deepEqual(tools.kind === "list" && tools.rows.map(row => row.session), labels.slice(2, 4).map(row => row.session))
  const scratch = await ask({ kind: "find", surface: "rail", term: "", cloud: projects[1]!.id })
  assert.deepEqual(scratch.kind === "list" && scratch.rows.map(row => row.session), [labels[4]!.session])
  const none = await ask({ kind: "projects", folders: ["/work/shop", "/work/tools", "/work/scratch"] })
  assert.deepEqual(none, { kind: "projects", projects: [] }, "every project on the rail already")
})

test("another device's older Thread is found by its words, opened and mentioned from the account with that device off", async t => {
  const directory = await mkdtemp(join(tmpdir(), "history-words-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const { host, cloud, ask, active } = desk(new HistoryIndex(directory))
  active.rows = []
  const recentThread = randomUUID()
  const asked: string[] = []
  // The account's index: the owner's 31-day-old Thread, one of its newer ones still in the list, and one of this desk's.
  cloud.threadIndexPage = async query => {
    asked.push(query.text ?? "")
    assert.equal(query.account, account)
    const row = (thread: string, at: number, owner: string, session: string) => ({ thread, device: owner, harness: root.harness, created: at,
      activity: at, state: "cold" as const, title: "Ledger cleanup", snippet: "…moved the ledger to the new store…",
      sessions: [{ session, conversation: root.conversation, harness: root.harness, nativeId: root.nativeId, generation: 1, kind: "journal" as const }] })
    return { rows: [row(recentThread, Date.now(), device, randomUUID()), row(root.thread, root.activity, device, root.session), row(randomUUID(), root.activity, reader, randomUUID())] }
  }
  const search = { kind: "find", surface: "search", term: "ledger" } as const
  const found = await ask(search)
  assert.equal(found.kind, "list")
  assert.deepEqual(asked, ["ledger"])
  assert.deepEqual(found.rows.map(row => [row.session, row.owner, row.title, row.snippet]), [[root.session, "Owner", "Ledger cleanup", "…moved the ledger to the new store…"]],
    "only another device's Thread older than the list, with its saved copy")
  assert.ok(!JSON.stringify(found).includes(root.nativeId))
  const open = await ask({ kind: "pick", id: found.rows[0]!.id })
  assert.equal(open.kind, "page")
  assert.deepEqual(open.lines, [{ type: "text", text: root.session }], "read from the account's copy, newest first")
  assert.equal(open.local, undefined, "another device's Thread is never opened as a local one")
  const earlier = await ask({ kind: "earlier", id: found.rows[0]!.id, cursor: open.version })
  assert.equal(earlier.kind, "page")
  assert.equal((await ask({ kind: "local", id: found.rows[0]!.id })).kind, "changed")

  // A mention carries an exact reference, read again from the account for each use; a forged or stale one reads nothing.
  const mentioned = await ask({ ...search, surface: "mention" })
  assert.equal(mentioned.kind, "list")
  const mention = mentioned.rows[0]!.mention!
  assert.match(mention, /^saved-v1:/)
  assert.deepEqual(await ask({ kind: "reference", id: mention, harness: root.harness }), { kind: "reference", title: project })
  const read = await host.reference(mention, root.harness)
  assert.deepEqual(read?.lines, open.lines)
  assert.equal(await host.reference(mention, "other"), undefined)
  assert.equal(await host.reference(`saved-v1:${root.session}:${"0".repeat(64)}`, root.harness), undefined, "a forged reference reads nothing")
  active.items = [{ ...root, generation: 2 }]
  assert.equal(await host.reference(mention, root.harness), undefined, "nor does one whose saved copy changed placement")
  active.items = [root]
  // A journal's backup is a record, never a Session: neither one the index names nor one the account holds is offered.
  const indexed = cloud.threadIndexPage
  assert.ok(indexed)
  cloud.threadIndexPage = async query => {
    const page = await indexed(query)
    assert.ok(page)
    return { rows: page.rows.map(row => ({ ...row, sessions: row.sessions.map(each => ({ ...each, harness: JOURNAL_RECORDS })) })) }
  }
  const backups = await ask(search)
  assert.equal(backups.kind, "list")
  assert.deepEqual(backups.rows, [], "the index's backup Sessions are skipped")
  cloud.threadIndexPage = indexed
  active.items = [{ ...root, harness: JOURNAL_RECORDS }]
  const held = await ask(search)
  assert.equal(held.kind, "list")
  assert.deepEqual(held.rows, [], "and so is a backup the account holds under a Session's coordinates")
  assert.equal(await host.reference(mention, JOURNAL_RECORDS), undefined)
  active.items = [root]
  // Gone from the account's list of devices, its Threads aren't offered.
  cloud.devices = async () => ({ devices: [], current: reader })
  const gone = await ask(search)
  assert.equal(gone.kind, "list")
  assert.deepEqual(gone.rows, [])
})
