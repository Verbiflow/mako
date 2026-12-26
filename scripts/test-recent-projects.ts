import { init, linkedProject, LocalGit } from "./lib/synced-project.js"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { setImmediate as turn } from "node:timers/promises"
import type { ListedSession } from "@mako/protocol/thread-listing"
import type { ProjectRequest } from "@mako/host/contracts/synced-project"
import { CloudConversations } from "@mako/host/conversations/cloud-conversations"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import { RecentProjects } from "@mako/host/conversations/recent-projects"
import { SYNC_WINDOW_MS } from "@mako/host/conversations/sync-window"
import { projectOrigins } from "@mako/host/conversations/synced-project"
import type { AccountListNotice, CloudAccount } from "@mako/host/usage/cloud-account-methods"

const account = randomUUID()
const local = randomUUID()
const owner = randomUUID()
const hour = 60 * 60 * 1000
const iso = (ms: number) => new Date(ms).toISOString()
function row(folder: string, age: number, extra: Partial<ListedSession> = {}): ListedSession {
  return {
    session: randomUUID(), conversation: randomUUID(), thread: randomUUID(), generation: 1, harness: "fixture",
    state: "idle", runsOn: { kind: "device", deviceId: owner }, project: { folder }, folder,
    createdAt: iso(Date.now() - 2 * SYNC_WINDOW_MS), activityAt: iso(Date.now() - age), listedAt: iso(Date.now()), ...extra,
  }
}

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  return async (ms = 1) => {
    t.mock.timers.tick(ms)
    await turn()
  }
}

test("activity orders exact owner projects, including a worktree's project, without relisting or capture time", async t => {
  const tick = clock(t)
  const requests: ProjectRequest[] = []
  const recent = new RecentProjects({ prepare: async request => { requests.push(request); return true } })
  t.after(() => recent.close())
  const linked = row("C:\\Project", hour, { folder: "C:\\Thread", worktree: { branch: "work" } })
  const elsewhere = row("/app", hour * 2, { runsOn: { kind: "device", deviceId: randomUUID() } })
  const rows = [
    row("/app", 5 * hour), elsewhere, row("/stale", SYNC_WINDOW_MS + 1, { changedAt: iso(Date.now()), displayRevision: 100 }),
    row("/local", 0, { runsOn: { kind: "device", deviceId: local } }),
    row("/moving", 0, { state: "moving" }), row("/cloud", 0, { runsOn: { kind: "cloud", threadId: randomUUID() } }),
    row("/capture", 0, { capture: { path: "/elsewhere" } }), row("/future", -hour),
    row("/prompt", SYNC_WINDOW_MS + 1, { promptedAt: iso(Date.now() - 50) }), row("/app", 3 * hour), linked,
    row("/Users/someone", 1), row("C:\\Users\\someone\\", 2), row("/home/example", 3),
    row("/Users/someone/Mako/Chats/Automations", 1), row("C:\\Users\\someone\\Mako\\Chats\\Automations", 2),
    row("\\\\?\\X:\\Users\\someone\\", 2), row("//?/x:/Users/someone/Mako/Chats/Automations", 2),
    row("/work/Mako/Chats/Automations", 4 * hour),
  ]
  recent.update(rows, account, local)
  assert.equal(requests.length, 0, "no Git on the listing stack")
  await tick()
  for (let n = 0; n < 100; n++) recent.update(rows.map(r => ({ ...r, listedAt: iso(Date.now()), displayRevision: n })), account, local)
  for (let n = 0; n < 5; n++) await tick(500)
  assert.deepEqual(requests.map(r => r.folder), ["/prompt", "C:\\Project", "/app", "/app", "/work/Mako/Chats/Automations"])
  assert.deepEqual(requests.map(r => r.source.session), [rows[8]!.session, linked.session, elsewhere.session, rows[9]!.session, rows.at(-1)!.session])
  assert.ok(requests.every(request => request.source.account === account))
})

test("an owner clock just ahead cannot lose the only listing or restart an active checkout", async t => {
  const tick = clock(t)
  const started: string[] = []
  const held = Promise.withResolvers<void>()
  const recent = new RecentProjects({ prepare: async ({ folder }, current) => {
    started.push(folder)
    await held.promise
    return current()
  } })
  t.after(() => recent.close())
  const first = row("/first", -1_700)
  const second = row("/second", -1_600)
  const far = row("/future", -hour)
  recent.update([second, first, far], account, local)
  await tick()
  assert.deepEqual(started, ["/first"])
  const next = { ...first, promptedAt: iso(Date.now() + 1_800) }
  recent.update([next], account, local, new Set([first.conversation]))
  held.resolve()
  await turn()
  await tick(500)
  await tick(2_000)
  assert.deepEqual(started, ["/first", "/second"])
})

test("foreground work preempts immediately, but the next project waits for cancellation to settle", async t => {
  const tick = clock(t)
  const running = Promise.withResolvers<void>()
  const starts: string[] = []
  let cancelled = false
  let live = 0
  let most = 0
  const recent = new RecentProjects({ prepare: async ({ folder }, current, signal) => {
    starts.push(folder)
    most = Math.max(most, ++live)
    signal.addEventListener("abort", () => { cancelled = !current() })
    if (starts.length === 1) await running.promise
    live--
    return current() || "retry"
  } })
  t.after(() => recent.close())
  const older = row("/old", 2 * hour)
  const first = row("/first", hour)
  recent.update([older, first], account, local)
  await tick()
  const end = recent.foreground()
  const other = recent.foreground()
  assert.equal(cancelled, true)
  recent.update([older, first, row("/new", 1)], account, local)
  end()
  end()
  await tick(5_000)
  assert.deepEqual(starts, ["/first"])
  other()
  await tick(5_000)
  assert.deepEqual(starts, ["/first"])
  running.resolve()
  await turn()
  for (let n = 0; n < 4; n++) await tick(500)
  assert.equal(most, 1)
  assert.deepEqual(starts, ["/first", "/new", "/first", "/old"])
})

test("foreground cancellation after a possible write never repeats that checkout", async t => {
  const tick = clock(t)
  let attempts = 0
  const recent = new RecentProjects({ prepare: async (_request, _current, signal) => {
    attempts++
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()))
    return false
  } })
  t.after(() => recent.close())
  const held = row("/project", 0)
  recent.update([held], account, local)
  await tick()
  recent.foreground()()
  await turn()
  recent.update([held], account, local)
  await tick(hour)
  assert.equal(attempts, 1)
})

test("unlisting, changing placement or enrollment and crossing the inclusive week fence retire held work", async t => {
  const tick = clock(t)
  const signals: AbortSignal[] = []
  const recent = new RecentProjects({ prepare: async (_request, _current, signal) => {
    signals.push(signal)
    await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()))
    return false
  } })
  const atEdge = row("/edge", SYNC_WINDOW_MS - 1)
  recent.update([atEdge], account, local)
  await tick()
  assert.equal(signals[0]?.aborted, false)
  await tick()
  assert.equal(signals[0]?.aborted, true)
  const held = row("/project", 0)
  const changed = new Set([held.conversation])
  recent.update([held], account, local, changed)
  await tick(500)
  const moved = { ...held, generation: 2 }
  recent.update([moved], account, local, changed)
  assert.equal(signals[1]?.aborted, true)
  await turn()
  await tick(500)
  recent.update([], account, local, changed)
  assert.equal(signals[2]?.aborted, true)
  await turn()
  recent.update([held], account, local)
  await tick(500)
  recent.update([held], "another", local)
  assert.equal(signals[3]?.aborted, true)
  await turn()
  await tick(500)
  recent.update([held], "another", "other-device")
  assert.equal(signals[4]?.aborted, true)
  await turn()
  await tick(500)
  recent.clear()
  assert.equal(signals[5]?.aborted, true)
  recent.close()
  recent.update([held], account, local)
  await tick(10_000)
  assert.equal(signals.length, 6)
})

test("only a transient preflight backs off, relists cannot accelerate it and other work makes progress", async t => {
  const tick = clock(t)
  const starts: string[] = []
  const recent = new RecentProjects({ prepare: async ({ folder }) => {
    starts.push(folder)
    if (folder === "/unknown") throw new Error("outcome unknown")
    if (folder === "/retry") return "retry"
    return folder !== "/refused"
  } })
  t.after(() => recent.close())
  const rows = ["/retry", "/unknown", "/refused", "/next"].map((folder, index) => row(folder, index * hour))
  recent.update(rows, account, local)
  await tick()
  for (let n = 0; n < 8; n++) {
    recent.update(rows, account, local)
    await tick(500)
  }
  assert.deepEqual(starts, ["/retry", "/unknown", "/refused", "/next"])
  await tick(26_000)
  await tick(120_000)
  await tick(hour)
  assert.deepEqual(starts.slice(4), ["/retry", "/retry"])
})

test("continuous arrivals cannot starve a waiting project", async t => {
  const tick = clock(t)
  const starts: string[] = []
  const recent = new RecentProjects({ prepare: async ({ folder }) => { starts.push(folder); return true } })
  t.after(() => recent.close())
  recent.update([row("/waiting", hour), row("/new", 1)], account, local)
  for (let n = 0; n < 9; n++) {
    await tick(500)
    const fresh = row("/new-" + n, 0)
    recent.update([fresh], account, local, new Set([fresh.conversation]))
  }
  assert.equal(starts[7], "/waiting")
})

test("only the same eligible placement resumes once, even if the key arrives during cleanup", async t => {
  const tick = clock(t)
  const original = row("/shared", 3)
  const other = row("/shared", 1)
  const calls: string[] = []
  const release = Promise.withResolvers<void>()
  let listed = false
  const missing = { preview: { device: local, github: true, repositories: [] }, githubId: "123", eligible: () => listed }
  const recent = new RecentProjects({ prepare: async ({ source }, _current, _signal, resume) => {
    calls.push(source.session)
    if (resume) assert.equal(resume, missing)
    await release.promise
    return missing
  } })
  t.after(() => recent.close())
  recent.update([original], account, local)
  await tick()
  recent.update([other, original], account, local)
  listed = true
  recent.signerChanged()
  release.resolve()
  await turn()
  await tick(500)
  recent.signerChanged()
  await tick(120_000)
  assert.deepEqual(calls, [original.session, original.session], "no sibling, polling or second retry")

  for (const stop of ["withdrawn", "removed", "account", "device", "expired"]) {
    listed = false
    const candidate = row("/" + stop, SYNC_WINDOW_MS - 1_000)
    recent.update([candidate], account, local)
    await tick(500)
    const before = calls.length
    assert.equal(calls.at(-1), candidate.session)
    if (stop === "expired") await tick(1_001)
    else recent.update(stop === "removed" ? [] : [candidate], stop === "account" ? "other" : account,
      stop === "device" ? "other" : local, undefined, () => false)
    listed = true
    recent.signerChanged()
    await tick(500)
    assert.equal(calls.length, before, stop)
  }
})

test("the verified desktop roster schedules before any click and cancels on a list gap, quiet device or removal", async t => {
  const folder = await mkdtemp(join(tmpdir(), "mako-recent-roster-"))
  const listed = row("/project", hour)
  const state = { seq: 1, enrolled: true, sessions: [listed], members: true }
  let skip = false
  let notice: (message: AccountListNotice) => void = () => assert.fail("no roster listener")
  const unexpected = async () => assert.fail("unexpected write or move")
  const cloud: CloudAccount = {
    token: async () => undefined, gateway: () => undefined,
    id: async () => state.enrolled ? account : undefined,
    sessionEnrollment: () => state.enrolled ? "enrollment" : undefined,
    currentDevice: () => state.enrolled ? { account, device: local, origin: "https://example.com", revision: 1 } : undefined,
    session: () => { throw new Error("No transport in the fixture") },
    deviceId: async () => local,
    devices: async () => {
      if (!state.members) throw new Error("No membership proof")
      return { devices: [{ id: owner, name: "Owner", kind: "desktop" }, { id: local, name: "Here", kind: "desktop" }], current: local }
    },
    sessionListings: async () => {
      const snapshot = { sessions: state.sessions, seq: state.seq }
      // An unrelated account change can overtake both the startup and reconnect reads.
      if (skip) state.seq++
      notice({ seq: ++state.seq, event: { type: "messages-waiting", session: listed.session, messages: [] } })
      return snapshot
    },
    onThreadListings: listener => { notice = listener; return () => {} },
    createThread: unexpected, askBases: unexpected, sendCheckpoint: unexpected, handOverMove: unexpected,
    refuseMove: unexpected, moveAnswer: unexpected, threadRecords: unexpected, deviceRecords: unexpected, deviceOriginals: unexpected,
    readCheckpoint: unexpected, beginReturn: unexpected, releaseReturn: unexpected, cancelReturn: unexpected, giveBackReturn: unexpected,
    finishReturn: unexpected, archiveReturn: unexpected, returnState: unexpected, wake() {}, stop() {},
  }
  const router = new CloudConversations({ heardAwake: () => {},
    file: join(folder, "conversations.json"), peerFolder: folder, account: () => cloud, emit() {}, repositoryOf: unexpected,
  })
  const signals: AbortSignal[] = []
  const devices: string[] = []
  const scheduler = new RecentProjects({ prepare: async (request, current, signal) => {
    signals.push(signal)
    devices.push(await router.projectDevice(request))
    if (current()) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()))
    return false
  } })
  try {
    const stop = router.watchRecentProjects(scheduler)
    const tick = clock(t)
    await router.start()
    await turn()
    await tick()
    assert.deepEqual(devices, [local], "the first verified listing, without a start or a window")
    notice({ seq: ++state.seq, event: { type: "device-quiet", deviceId: owner, since: iso(Date.now()) } })
    assert.equal(signals[0]?.aborted, true)
    await turn()
    notice({ seq: ++state.seq, event: { type: "device-quiet", deviceId: owner, since: null } })
    await tick(500)
    assert.equal(signals.length, 2)
    state.members = false
    notice({ gap: { after: state.seq, seq: ++state.seq, why: "skipped" } })
    assert.equal(signals[1]?.aborted, true)
    await turn()
    await tick(1_000)
    assert.equal(signals.length, 2, "a list without membership cannot reauthorize the project")
    state.members = true
    skip = true
    notice("linked")
    await turn()
    await tick(1_000)
    assert.equal(signals.length, 2, "an uncovered range cannot resume project preparation")
    skip = false
    notice("linked")
    await turn()
    await tick(1_000)
    assert.equal(signals.length, 3, "a contiguous change after the reconnect snapshot resumes preparation")
    const next = row("/next", 1)
    notice({ seq: ++state.seq, event: { type: "sessions-listed", sessions: [next] } })
    notice({ seq: ++state.seq, event: { type: "sessions-unlisted", sessions: [listed.session] } })
    assert.equal(signals[2]?.aborted, true)
    await turn()
    await tick(500)
    assert.equal(signals.length, 4)
    stop()
    assert.equal(signals[3]?.aborted, true)
    await turn()
    const off = router.watchRecentProjects(scheduler)
    await tick(500)
    router.revoked(owner)
    assert.equal(signals[4]?.aborted, true)
    off()
    scheduler.close()
  } finally {
    scheduler.close()
    await router.dispose()
    await rm(folder, { recursive: true, force: true })
  }
})

test("an exact local project survives a fresh scheduler, including linked and multi-repository sources", async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mako-recent-git-")))
  try {
    const { linked, main, keep, worktrees } = linkedProject(root)
    const project = join(root, "source")
    const here = join(root, "local")
    for (const part of ["web", "library"]) {
      init(project, part)
      init(here, part)
    }
    const git = new LocalGit()
    const rows = [row(project, 2 * hour), row(linked, hour, { folder: worktrees[0]!.path, worktree: { branch: "work" } })]
    const tick = clock(t)
    const found: string[] = []
    for (let run = 0; run < 2; run++) {
      const checkouts = new PlacedCheckouts({ git, projects: join(root, "managed"), known: () => [main, here] })
      let finished = Promise.withResolvers<void>()
      const recent = new RecentProjects({ prepare: async ({ folder }, current) => {
        try {
          const members = await projectOrigins(git, folder)
          const result = members.length === 1 ? await checkouts.find(members[0]!.remote) : await checkouts.findProject("source", members)
          assert.ok("folder" in result && current())
          assert.deepEqual(await projectOrigins(git, result.folder, "destination"), members)
          found.push(result.folder)
          finished.resolve()
          return true
        } catch (error) {
          finished.reject(error)
          throw error
        }
      } })
      recent.update(rows, account, local)
      await tick()
      await finished.promise
      await turn()
      finished = Promise.withResolvers<void>()
      await tick(500)
      await finished.promise
      await turn()
      const calls = git.calls
      recent.update(rows, account, local)
      await tick(5_000)
      assert.equal(git.calls, calls)
      recent.close()
    }
    assert.deepEqual(found, [main, here, main, here])
    assert.deepEqual(git.blocked, [], "no Git fetch, clone or writes")
    keep()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test("a burst of roster deltas uses the existing index, performs no eager reads and starts a single job", async t => {
  const tick = clock(t)
  const starts: string[] = []
  const recent = new RecentProjects({ prepare: async ({ folder }) => { starts.push(folder); return true } })
  t.after(() => recent.close())
  const rows = Array.from({ length: 8_192 }, (_, i) => row("/project-" + (i % 256), 10_000 + i))
  const start = performance.now()
  recent.update(rows, account, local)
  const coldMs = performance.now() - start
  const samples: number[] = []
  for (let n = 0; n < 1_000; n++) {
    const change = { ...rows[n]!, activityAt: iso(Date.now() - (1_000 - n)) }
    const before = performance.now()
    recent.update([change], account, local, new Set([change.conversation]))
    samples.push(performance.now() - before)
  }
  samples.sort((a, b) => a - b)
  assert.deepEqual(starts, [])
  await tick()
  assert.deepEqual(starts, [rows[999]!.project!.folder])
  console.log("Recent projects, 8192 rows and 1000 one-row changes", { coldMs, medianMs: samples[500], p95Ms: samples[950] })
})

test("a changed grant or a second recent Session can supply fresh proof for the same project", async t => {
  const tick = clock(t)
  const first = row("/one", SYNC_WINDOW_MS - 5_000)
  const next = row("/one", 0)
  const starts: string[] = []
  const recent = new RecentProjects({ prepare: async ({ source }, _current, signal) => {
    starts.push(source.session)
    if (source.session === first.session) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()))
    return !signal.aborted
  } })
  t.after(() => recent.close())
  recent.update([first], account, local, undefined, () => false)
  await tick()
  assert.deepEqual(starts, [])
  recent.update([first], account, local, undefined, () => true)
  await tick(500)
  recent.update([next], account, local, new Set([next.conversation]))
  await tick(4_500)
  await tick(500)
  assert.deepEqual(starts, [first.session, next.session])
})

test("a withheld source can yield only to another current Session of the same project", async t => {
  const tick = clock(t)
  const attempts: ProjectRequest[] = []
  const recent = new RecentProjects({ prepare: async request => {
    attempts.push(request)
    return "withheld"
  } })
  t.after(() => recent.close())
  const first = row("/shared", 0)
  const old = row("/shared", SYNC_WINDOW_MS + 1)
  const other = row("/shared", 20, { runsOn: { kind: "device", deviceId: randomUUID() } })
  const unrelated = row("/another/shared", 30)
  const denied = row("/shared", 40)
  const ready = row("/shared", 50, { folder: "/worktrees/thread", worktree: { branch: "design" } })
  const many = Array.from({ length: 24 }, (_, i) => row("/shared", 100 + i))
  const rows = [first, old, other, unrelated, denied, ready, ...many]
  const listed = () => recent.update(rows, account, local, undefined, r => r.source.session !== denied.session)
  listed()
  await tick()
  const selected = attempts[0]!
  assert.equal(recent.alternative(selected)?.source.session, ready.session)
  assert.equal(recent.alternative({ ...selected, source: { ...selected.source, account: "other" } }), undefined)
  for (let i = 0; i < 12; i++) {
    listed()
    await tick(500)
  }
  assert.deepEqual(attempts.filter(r => r.source.device === owner && r.folder === first.folder).map(r => r.source.session),
    [first.session, ready.session, many[0]!.session], "bound fresh owner probes even across repeated listings")
  recent.clear()
  assert.equal(recent.alternative(selected), undefined)
})
