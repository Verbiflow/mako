import { HistoryQuerySchema, type HistoryQuery, type HistoryResults } from "@mako/protocol/session-history"
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { z } from "zod"
import { newKeyPair, signGrant, signKeyEntry, signRevoke, softwareSigner, type DeviceTrust } from "@mako/protocol/device-trust"
import { encodeChunkPack } from "@mako/protocol/records"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { OwnerUnavailableError } from "@mako/host/contracts/host-connection"
import { passedOn, PASSED_ON_NOTE, YOUR_LEAD } from "@mako/host/contracts/children"
import { peerScope, ProjectPeers, projectNotice } from "@mako/host/conversations/project-peers"
import { heldReferences } from "@mako/host/conversations/thread-tree"
import { peerReferenceId } from "@mako/host/contracts/cloud-history"
import { threadToken } from "@mako/sessions/thread-references"
import { listedSummary } from "@mako/host/contracts/listed-conversations"
import { listLive, unlistLive } from "../../src/state/live-recovery"
import { prepareThreadReferences } from "../../src/lib/thread-references"
import { writeDraft } from "../../src/lib/context/draft"
import { referenceAccount } from "./peer-reference.ts"
import { SessionIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import type { LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import { threadHistoryTools, type ThreadHistoryDeps, type ThreadHistoryInput } from "@mako/host/conversations/thread-history"

const ViewRequest = z.object({ kind: z.enum(["snapshot", "earlier"]) })
const ChunkRequest = z.object({ hashes: z.array(z.string()).max(2) })
const Listing = z.object({ sessions: z.array(z.object({ session: z.uuid(), thread: z.uuid() })), next: z.uuid().optional(), partial: z.boolean() })
const Batch = z.object({ results: z.array(z.object({ session: z.uuid(), source: z.string().optional(), entries: z.array(z.string()).optional(), next: z.uuid().optional(), unavailable: z.boolean().optional() })), partial: z.boolean() })

export async function checkProjectHistory(own: LiveSnapshot, store: ReturnType<ThreadHistoryDeps["store"]>, catalog: ThreadHistoryDeps["catalog"]) {
  const account = randomUUID()
  const env = "https://example.com"
  const self = randomUUID()
  const device = randomUUID()
  const now = Date.now()
  const signer = await softwareSigner(await newKeyPair())
  const key = { device, id: signer.id, spki: signer.spki, name: "test", posture: "file" as const }
  const genesis = await signKeyEntry({ env, account, seq: 0, prev: "", op: "genesis", key, at: now }, signer)
  const grant = await signGrant({ id: randomUUID(), env, account, device, scope: { kind: "thread", thread: own.threadId!, label: "test" }, caps: ["files"], at: now, expires: now + 60_000 }, signer)
  const trust: DeviceTrust = { keys: [genesis], grants: [grant], revokes: [], revision: 1, pairings: [] }
  const revoked = await signRevoke({ id: randomUUID(), env, account, device, grant: grant.id, at: now }, signer)
  const old = "2025-12-01T00:00:00Z"
  const since = "2026-10-14T00:00:00Z"
  const until = "2026-10-15T00:00:00Z"
  const row = (runsOn: ListedSession["runsOn"]): ListedSession => ({
    conversation: randomUUID(), harness: "test-alpha", thread: randomUUID(), session: randomUUID(), runsOn,
    generation: 1, state: "idle", folder: own.session.cwd, createdAt: old, activityAt: since, listedAt: until,
  })
  const peer = row({ kind: "device", deviceId: device })
  const machine = { ...row({ kind: "cloud", threadId: randomUUID() }), thread: peer.thread, folder: "/work/checkout", repository: { url: "https://github.com/example/project" } }
  const copy = { ...row({ kind: "device", deviceId: self }), nativeId: randomUUID() }
  const missing = row({ kind: "device", deviceId: self })
  const foreign = { ...peer, session: randomUUID(), folder: own.session.cwd + "-other" }
  const later = { ...peer, session: randomUUID(), activityAt: until }
  const archived = row({ kind: "cloud", threadId: randomUUID() })
  const archives = new Map([[archived.thread, { thread: archived.thread, move: randomUUID(), archivedAt: until, sessions: [archived] }]])
  const rows = [peer, peer, machine, missing, foreign, later, copy, archived]
  const token = randomUUID()
  let active = account
  let hosted = false
  let heard = true
  let emptyPage = false
  let trustAvailable = true
  let fallbackReads = 0
  let project = "github.com/example/project"
  let duringRead = (_owner: ListedSession) => {}
  const calls: string[] = []
  const views = new Map<string, ListedSession>([[machine.conversation, machine], [peer.conversation, peer]])
  let older: ((query: HistoryQuery) => Promise<HistoryResults | undefined>) | undefined
  const summaries: LiveSummary[] = [own]
  const deps: ThreadHistoryDeps = {
    conversations: () => summaries,
    store: () => store,
    snapshot: async () => assert.fail("must not hydrate a journal"),
    catalog,
    project: {
      projectKey: async () => project,
      local: async (id) => {
        assert.equal(id, copy.conversation, "must not read an unrelated journal")
        return { record: randomUUID(), offset: 0, next: null, data: "null" }
      },
      lastMoved: () => undefined, origin: () => undefined, hide: (value) => value,
      places: {
        cloud: () => ({
          accountId: () => active, deviceId: async () => self, accountHeard: () => heard, cloudOrigin: () => env,
          cloudBlocked: async () => hosted ? undefined : "no-cloud",
          deviceTrust: async () => {
            if (!trustAvailable) throw new Error("offline")
            return trust
          },
          historyPage: older,
          deviceRecords: async (id) => {
            fallbackReads++
            assert.ok(id === self || id === device)
            return { id, base: env, authorization: "" }
          },
        }),
        listed: () => ({ account, rows, archived: archives }),
        projectKey: async () => {
          if (!project) throw new Error("project lookup failed")
          return project
        },
        paired: (id, pinned) => id === device && pinned === key.id,
        link: { call: async (target, channel, args, how) => {
          assert.equal(channel, "mako:live-read")
          assert.ok(how?.passive)
          const found = views.get(String(args[0]))!
          assert.equal(target.kind, found.runsOn.kind)
          const { kind } = ViewRequest.parse(args[1])
          calls.push(target.kind + " " + kind)
          duringRead(found)
          const newest = kind === "snapshot"
          const data = JSON.stringify({
            ...(newest && { session: { id: found.conversation }, threadId: found.thread, sessionId: found.session }),
            history: { token, before: newest ? { blocks: 1, base: 0 } : null },
            blocks: emptyPage ? [] : [{ type: "text", text: newest ? "MCP newest " + found.session : "MCP earlier" }],
          })
          return { record: randomUUID(), offset: 0, next: null, data }
        } },
      },
    },
  }
  const tools = threadHistoryTools(deps)
  const ask = (input: ThreadHistoryInput) => tools.answer(own.session.id, { thread: "project", ...input })
  const list = async () => Listing.parse(JSON.parse(await ask({ action: "list", since, until })))
  const batch = (session: string, cursor?: string) => ask({ action: "batch", query: "mcp", sessions: [{ session, cursor }] })
  assert.deepEqual((await list()).sessions.map((item) => item.session).sort(), [peer.session, missing.session, copy.session].sort())
  await assert.rejects(batch(machine.session), /unavailable/)
  await assert.rejects(batch(foreign.session), /unavailable/)
  assert.deepEqual(calls, [])
  {
    const caller = { account, origin: env, device: self, generation: 1, revision: 1,
      thread: ThreadIdSchema.parse(own.threadId), session: SessionIdSchema.parse(own.sessionId) }
    const journal: LiveSnapshot = { ...own, requests: [] }
    const history = threadHistoryTools({ ...deps, dispatchCaller: () => ({ ...caller }), snapshot: async () => journal })
    referenceAccount(account, self)
    const fork: ListedSession = { ...row(peer.runsOn), forkOf: peer.session, nativeId: randomUUID(), folder: "/other/worktree",
      project: { folder: "/other/project" }, repository: machine.repository, worktree: { branch: "other" } }
    rows.push(fork)
    views.set(fork.conversation, fork)
    const mention = (entry: ListedSession) => {
      const source = { account, device, thread: entry.thread, session: entry.session, conversation: entry.conversation, generation: entry.generation }
      const summary = listedSummary({ ...entry, project: entry.project ?? { folder: own.session.cwd } }, "Other desktop", undefined)
      listLive([{ ...summary, threadTitle: "Release notes", rail: { ...summary.rail, source } }])
      return threadToken(entry.harness, peerReferenceId(source, entry.harness))
    }
    const sibling = mention(peer)
    const forkRef = mention(fork)
    const read = (thread = sibling) => history.answer(own.session.id, { action: "read", thread })
    await assert.rejects(read(), /missing or ambiguous/)
    assert.deepEqual(calls, [], "a listing and a device grant do not attach a Session")
    trust.grants.pop()
    const draft = "Check " + sibling + " and " + forkRef
    const conversations = await prepareThreadReferences(draft, [])
    assert.equal(conversations.get(forkRef)?.peerTitle, "Release notes")
    const { text } = writeDraft({ draft, conversations, records: [] })
    assert.ok(!text.includes(device) && !text.includes(account))
    journal.requests = [{ id: randomUUID(), text, attachments: [], status: "completed" }]
    const needsFiles = { message: "Reading this attached conversation requires a current file grant for this Thread or its Apex. Ask the person to review file access on the other device before retrying." }
    await assert.rejects(read(), needsFiles)
    await assert.rejects(read(forkRef), needsFiles)
    assert.ok(!(await list()).sessions.some(item => item.session === peer.session || item.session === fork.session))
    await assert.rejects(batch(peer.session), /unavailable/)
    older = async () => {
      fallbackReads++
      return undefined
    }
    const unresolved = /couldn't verify this attachment/
    trustAvailable = false
    await assert.rejects(read(), unresolved)
    trustAvailable = true
    peer.generation++
    await assert.rejects(read(), unresolved)
    peer.generation--
    const checkUnresolved = async () => {
      rows.push({ ...fork, generation: fork.generation + 1 })
      await assert.rejects(read(forkRef), unresolved)
      rows.pop()
      fork.repository = { url: "https://github.com/example/unrelated" }
      await assert.rejects(read(forkRef), unresolved)
      delete fork.repository
      await assert.rejects(read(forkRef), unresolved)
      fork.repository = machine.repository
      project = "github.com/example/project/subfolder"
      await assert.rejects(read(forkRef), unresolved)
      project = ""
      await assert.rejects(read(forkRef), unresolved)
      project = "github.com/example/project"
    }
    await checkUnresolved()
    rows.pop()
    await assert.rejects(read(forkRef), unresolved)
    rows.push(fork)
    assert.equal(trust.grants.length, 0)
    trust.grants.push(grant)
    await checkUnresolved()
    assert.deepEqual(calls, [], "an attachment needs both a matching project and scoped file access")
    const original = journal.requests
    const forwarded = { ...original[0]!, actor: { kind: "agent" as const, session: SessionIdSchema.parse(randomUUID()) },
      text: passedOn(YOUR_LEAD) + "\n" + text + "\n\n" + PASSED_ON_NOTE + "\nCheck this." }
    journal.requests = [forwarded]
    await assert.rejects(read(), /missing or ambiguous/, "an agent's words alone cannot grant a read")
    const grants = heldReferences(original).map(item => item.ref).filter(ref => ref === sibling.slice(1))
    journal.requests = [{ ...forwarded, grants }]
    await assert.rejects(read(forkRef), /missing or ambiguous/)
    assert.ok((await read()).includes("MCP newest " + peer.session))
    journal.requests = original

    const previous = project
    project = "github.com/example/api/.."
    fork.project = { folder: "C:/work/project", identity: project }
    delete fork.repository
    assert.ok((await read(forkRef)).includes("MCP newest " + fork.session))
    const linked = Batch.parse(JSON.parse(await batch(fork.session)))
    assert.equal(linked.results[0]?.source, "device")
    assert.ok(linked.results[0]?.entries?.[0]?.includes("newest " + fork.session), JSON.stringify(linked))
    duringRead = () => {
      project = "github.com/example/other/.."
      fork.project = { folder: "C:/work/project", identity: project }
    }
    await assert.rejects(read(forkRef), unresolved, "a project change during a read withholds the page")
    duringRead = () => {}
    assert.deepEqual(calls, Array(4).fill("device snapshot"))
    calls.length = 0
    project = previous
    fork.repository = machine.repository
    await assert.rejects(read(forkRef), unresolved, "a matching repository cannot override a different project")
    await assert.rejects(batch(fork.session), /unavailable/)
    assert.deepEqual(calls, [])
    fork.project = { folder: "/other/project" }
    assert.match(await read(forkRef), /MCP newest/, "the same repository can have a different checkout root")
    duringRead = owner => {
      if (owner === fork) throw new Error("This conversation is no longer shared by this device.")
    }
    assert.match(await read(), /partial[\s\S]*MCP newest/)
    assert.deepEqual(calls, ["device snapshot", "device snapshot"])
    await assert.rejects(history.answer(own.session.id, { action: "export", thread: sibling }), /only message text/)
    await assert.rejects(read(forkRef), /no longer shared/)
    assert.equal(calls.length, 3, "no fallback to the sibling or a copy")
    duringRead = () => { throw new OwnerUnavailableError(false) }
    await assert.rejects(read(), /other device.*This device link cannot use a saved copy/)
    duringRead = () => {}
    emptyPage = true
    await assert.rejects(read(), /no user or assistant messages/)
    emptyPage = false
    duringRead = () => { peer.generation++ }
    await assert.rejects(read(), unresolved, "a move during the read withholds the page")
    peer.generation--
    assert.equal(calls.length, 6)
    unlistLive([peer.conversation, fork.conversation])
    rows.pop()
    views.delete(fork.conversation)
    duringRead = () => {
      caller.revision++
      trust.revokes.push(revoked)
    }
    await assert.rejects(read(), /missing or ambiguous/, "a changed caller receives no permission diagnosis")
    trust.revokes.pop()
    duringRead = () => { trust.revokes.push(revoked) }
    await assert.rejects(read(), needsFiles)
    assert.equal(calls.length, 8, "revoking access while the page arrives withholds its contents")
    duringRead = () => {}
    calls.length = 0
    await assert.rejects(read(), needsFiles)
    trust.revokes.pop()
    peer.generation++
    await assert.rejects(read(), unresolved)
    peer.generation--
    assert.equal(fallbackReads, 0, "an attached peer reference cannot search older history or read a backup")
    older = undefined
    assert.deepEqual(calls, [], "a revoked device or changed generation never reads the owner")
  }
  // The other host's pointer is data. Only current placement, project and grant allow the read.
  const hash = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
  const original = { kind: "evidence" as const, project: hash(project), thread: peer.thread,
    artifact: peer.session, revision: hash("text", undefined, "MCP newest " + peer.session, false) }
  const mail = new ProjectPeers(":memory:")
  const recipient = { account, enrollment: "current", threadId: own.threadId!, projectId: original.project }
  const view = { projectId: original.project, claims: [], threads: [
    { threadId: peer.thread, title: "Tester" }, { threadId: recipient.threadId, title: "Renderer" },
  ] }
  const sender = peerScope({ ...recipient, threadId: peer.thread }, view)
  assert.equal(mail.send(sender, { to: recipient.threadId, topic: "failure", kind: "evidence",
    clientKey: "case", text: JSON.stringify(original) }), "stored")
  const notice = await projectNotice(mail, async () => ({
    grant: recipient, authority: { caller: () => recipient, read: async () => view, canContact: () => true },
  }))
  assert.ok(notice?.submit())
  mail.close()
  const pointer = z.object({ kind: z.literal("evidence"), project: z.string(), thread: z.uuid(), artifact: z.uuid(), revision: z.string() })
    .parse(JSON.parse(notice.text.slice(notice.text.indexOf("{"))))
  assert.deepEqual(pointer, original)
  const readSource = () => ask({ action: "read", sources: [pointer, { ...pointer, end: 3 }] })
  assert.match(await readSource(), /MCP newest/)
  assert.deepEqual(calls, ["device snapshot"], "two ranges share a page")
  const valid = pointer.revision
  pointer.revision = "0".repeat(64)
  assert.match(await readSource(), /incomplete/, "an older page may hold this entry")
  pointer.revision = valid
  calls.length = 0
  pointer.artifact = foreign.session
  assert.match(await readSource(), /denied/)
  pointer.artifact = peer.session
  assert.equal(calls.length, 0)
  duringRead = () => { throw new OwnerUnavailableError(false) }
  assert.match(await readSource(), /offline/)
  duringRead = () => { trust.revokes.push(revoked) }
  assert.deepEqual(JSON.parse(await readSource()), { status: "denied" })
  duringRead = () => {}
  assert.match(await readSource(), /denied/)
  assert.equal(calls.length, 2)
  trust.revokes.pop()
  calls.length = 0
  const first = Batch.parse(JSON.parse(await batch(peer.session)))
  assert.match(JSON.stringify(first), /newest/)
  const cursor = first.results[0]!.next!
  assert.ok(cursor)
  hosted = true
  await assert.rejects(batch(archived.session), /unavailable/)
  const start = performance.now()
  const metadata = await ask({ action: "list", since, until, limit: 2 })
  const listed = Listing.parse(JSON.parse(metadata))
  const arriving = row(peer.runsOn)
  rows.push(arriving)
  const rest = Listing.parse(JSON.parse(await ask({ action: "list", cursor: listed.next })))
  const ids = [...listed.sessions, ...rest.sessions].map((item) => item.session)
  assert.deepEqual(ids.sort(), [peer.session, machine.session, copy.session, missing.session].sort())
  assert.equal(rest.next, undefined)
  assert.deepEqual(calls, ["device snapshot"])
  console.log("history list fixture", { ms: performance.now() - start, firstBytes: Buffer.byteLength(metadata) })
  await assert.rejects(batch(machine.session, cursor), /another Session/)
  const readAt = performance.now()
  const answer = await ask({ action: "batch", query: "mcp", sessions: [{ session: peer.session, cursor }, { session: machine.session }, { session: missing.session }, { session: machine.session }] })
  const result = Batch.parse(JSON.parse(answer))
  assert.equal(result.partial, true)
  assert.equal(result.results.length, 3)
  assert.equal(result.results[2]?.unavailable, true)
  assert.match(JSON.stringify(result.results[0]), /earlier/)
  assert.doesNotMatch(JSON.stringify(result.results[0]), /newest/)
  assert.deepEqual(calls, ["device snapshot", "device earlier", "cloud snapshot"])
  console.log("history mixed batch fixture", { ms: performance.now() - readAt, bytes: Buffer.byteLength(answer) })
  machine.generation++
  await assert.rejects(batch(machine.session, result.results[1]!.next), /another Session/)
  duringRead = () => { throw new OwnerUnavailableError(false) }
  const offline = Batch.parse(JSON.parse(await batch(machine.session)))
  assert.equal(offline.partial, true)
  assert.equal(offline.results[0]?.unavailable, true)
  assert.equal(calls.filter((call) => call === "cloud snapshot").length, 2, "one read for each selection, no wake or retries")
  heard = false
  assert.deepEqual(await list(), { sessions: [], partial: true })
  heard = true
  // No current row of the peer, no journal here, and a different root on the paired device.
  const liveRows = rows.splice(0)
  const backed = { ...copy, project: "github.com/example/project", activity: Date.parse(since), device }
  const aged = { session: backed.session, thread: backed.thread, nativeId: backed.nativeId, project: backed.project,
    activity: backed.activity, device, generation: 1, conversation: backed.conversation, harness: backed.harness }
  let pages = 0
  hosted = false
  const today = Date.now() - 60_000
  older = async (query) => {
    HistoryQuerySchema.parse(query)
    assert.ok(query.devices.includes(device))
    assert.equal(query.project, aged.project)
    if (query.since === today) return { rows: [{ ...aged, activity: today }], through: 1, partial: false }
    pages++
    return { rows: [aged], through: 1, partial: false }
  }
  const todayList = await ask({ action: "list", since: new Date(today).toISOString(), until: new Date(today + 1).toISOString() })
  assert.deepEqual(Listing.parse(JSON.parse(todayList)).sessions.map(item => item.session), [aged.session])
  const before = calls.length
  const started = performance.now()
  const quietList = await ask({ action: "list", since, until })
  assert.deepEqual(Listing.parse(JSON.parse(quietList)).sessions.map((item) => item.session), [aged.session])
  console.log("history quiet list fixture", { ms: performance.now() - started, bytes: Buffer.byteLength(quietList) })
  assert.equal(pages, 1)
  await checkCopy(aged.nativeId, (cursor) => batch(aged.session, cursor))
  assert.equal(calls.length, before, "no wake, owner read or journal for a quiet copy")
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(null, { status: 404 })
    assert.equal(Batch.parse(JSON.parse(await batch(aged.session))).results[0]?.unavailable, true)
  } finally {
    globalThis.fetch = originalFetch
  }
  summaries.push({ ...own, threadId: copy.thread, sessionId: copy.session, createdAt: aged.activity, promptedAt: undefined,
    session: { ...own.session, id: copy.conversation, nativeId: copy.nativeId, harness: copy.harness } })
  older = async () => ({ rows: [{ ...aged, device: self }], through: 2, partial: false })
  assert.equal((await list()).sessions.length, 1, "an old local summary and its backup count once")
  await checkCopy(aged.nativeId, (cursor) => batch(aged.session, cursor))
  rows.push({ ...copy, activityAt: until })
  assert.equal((await list()).sessions.length, 1, "a stale account date for this device cannot override local activity")
  rows.pop()
  summaries.pop()
  rows.push({ ...missing, activityAt: new Date(aged.activity + 1).toISOString() })
  older = async ({ before }) => {
    if (before) assert.deepEqual(before, { through: 3, activity: aged.activity + 1, session: missing.session })
    return { rows: [aged], through: 3, partial: false }
  }
  const recent = Listing.parse(JSON.parse(await ask({ action: "list", since, until, limit: 1 })))
  assert.equal(recent.sessions[0]?.session, missing.session)
  assert.ok(recent.next)
  rows.push(arriving)
  const online = older
  older = async () => { throw new Error("offline") }
  const paused = Listing.parse(JSON.parse(await ask({ action: "list", cursor: recent.next })))
  assert.deepEqual(paused, { sessions: [], partial: true, next: recent.next })
  older = online
  const resumed = Listing.parse(JSON.parse(await ask({ action: "list", cursor: recent.next })))
  assert.deepEqual(resumed.sessions.map((item) => item.session), [aged.session])
  assert.equal(resumed.next, undefined)
  rows.length = 0
  older = async () => { throw new Error("offline") }
  assert.equal((await list()).partial, true)
  await assert.rejects(batch(aged.session), /unavailable/)
  older = undefined
  hosted = true
  rows.push(...liveRows)
  duringRead = () => { trust.revokes.push(revoked) }
  await assert.rejects(batch(peer.session), /changed/)
  await assert.rejects(batch(peer.session, cursor), /unavailable/)
  duringRead = () => { active = randomUUID() }
  await assert.rejects(batch(machine.session), /changed/)
  assert.deepEqual(await list(), { sessions: [], partial: true })
  active = account
  await checkCopy(copy.nativeId, (cursor) => batch(copy.session, cursor))
}

/** A device's listed copy with no journal here. Split a UTF-8 message across several chunks. */
async function checkCopy(nativeId: string, batch: (cursor?: string) => Promise<string>) {
  const header = { copy: 1, harness: "test-alpha", nativeId, translator: "1", total: 40, stamp: "1", at: 1 }
  const entries = Array.from({ length: header.total }, (_, i) => ({ type: "text", text: "MCP issue-" + i + " " + "ø".repeat(400) }))
  const bytes = Buffer.from([header, ...entries].map((value) => JSON.stringify(value)).join("\n") + "\n")
  const chunks = new Map<string, Buffer>()
  for (let i = 0; i < bytes.length; i += 4097) {
    const body = bytes.subarray(i, i + 4097)
    chunks.set(createHash("sha256").update(body).digest("hex"), body)
  }
  const version = { seq: 0, kind: "replace", at: 1, size: bytes.length, digest: null, tail: null, chunks: [...chunks.keys()].join(""), detail: null, writer: null, writerSource: null }
  const unit = { key: "a.copy", role: "file", path: null, places: null, versions: [version] }
  const original = globalThis.fetch
  let reads = 0
  let transferred = 0
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://example.com/sessions/head?")) {
      reads++
      return Response.json({ head: { through: 1, units: [unit] } })
    }
    assert.equal(String(url), "https://example.com/chunks/read")
    const { hashes } = ChunkRequest.parse(JSON.parse(String(init?.body)))
    const pack = encodeChunkPack(hashes.map((hash) => {
      const body = chunks.get(hash)!
      transferred += body.length
      return { hash, codec: 0, size: body.length, body }
    }))
    return new Response(pack)
  }
  try {
    const start = performance.now()
    const found: number[] = []
    let cursor: string | undefined
    do {
      const response = await batch(cursor)
      const result = Batch.parse(JSON.parse(response)).results[0]!
      assert.ok(!result.unavailable)
      if (!cursor) {
        assert.ok(transferred < bytes.length / 2)
        console.log("history first copy page fixture", { ms: performance.now() - start, bytes: Buffer.byteLength(response), transferred, full: bytes.length })
      }
      for (const line of result.entries!) found.push(Number(/issue-(\d+)/.exec(line)?.[1]))
      cursor = result.next
    } while (cursor)
    assert.equal(reads, 1)
    assert.equal(transferred, bytes.length)
    assert.deepEqual(found, entries.map((_, i) => i).reverse())
  } finally {
    globalThis.fetch = original
  }
}
