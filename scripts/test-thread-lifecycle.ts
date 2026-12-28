import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { ThreadArchives } from "@mako/host/threads/archives"
import { ThreadLifecycle } from "@mako/host/threads/lifecycle"
import { newestSessionRow } from "@mako/host/threads/catalog"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ThreadRef } from "@mako/host/contracts/conversation-session"
import { archivedByKeys, threadArchiveKey, threadShownKey, type ThreadArchiveSnapshot } from "@mako/host/contracts/thread-lifecycle"
import { followNativeArchives } from "@mako/host/threads/lifecycle"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const root = await mkdtemp(join(tmpdir(), "mako-thread-lifecycle-"))
const archives = new ThreadArchives(join(root, "archives.sqlite"))
const states = new Map<string, LiveSessionState>()
const releases = new Map<string, () => void>()
const sent: string[] = []
let cancellations = 0
const driver: ProviderLiveDriver = {
  ...noCapabilities,
  resume: fixtureResume(),
  approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
  launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
  nativeExclusion: NO_NATIVE_EXCLUSION,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
  backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
  turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
  provider: "fixture", available: () => true,
  async start(cwd, options) {
    const state: LiveSessionState = { id:options.conversationId, nativeId:options.conversationId, nativePath:join(root,`${options.conversationId}.json`), harness:"fixture", cwd, status:"ready", connection:"connected", modes:[], currentMode:null, configOptions:[] }
    states.set(state.id, state)
    return state
  },
  async prompt(id, text, _attachments, _settings, dispatch) {
    dispatch.report({ kind: "submitted", source: "transport-call" })
    const state = states.get(id)
    assert.ok(state)
    sent.push(text)
    owner.observe({type:"live-session",session:{...state,status:"running"}})
    await new Promise<void>((resolve) => releases.set(id, resolve))
  },
  async cancel(id) {
    cancellations++
    const state = states.get(id)
    assert.ok(state)
    owner.observe({type:"live-session",session:{...state,status:"ready",lastStop:"cancelled"}})
    releases.get(id)?.()
  },
  async permission() {}, async setMode() {}, close(id) { releases.get(id)?.() },
}
const owner = new LiveConversations({root:join(root,"journals"),appPath:root,driver:()=>driver,history:async()=>null,emit:()=>{}})
const lifecycle = new ThreadLifecycle({live:owner,archives,native:{list:()=>[],editQueued:()=>[]},threads:()=>[],nativeToken:()=>null,abortNative:()=>{},external:()=>false})
const wait = async (predicate: () => boolean) => { const end=Date.now()+2000; while(!predicate()) { if(Date.now()>end) throw new Error("Lifecycle did not settle"); await new Promise(resolve=>setImmediate(resolve)) } }
try {
  const id = randomUUID()
  const other = randomUUID()
  await owner.start("fixture", root, {conversationId:id})
  await owner.start("fixture", root, {conversationId:other})
  await wait(()=>owner.snapshot(id)?.session.status === "ready" && owner.snapshot(other)?.session.status === "ready")
  const ready = states.get(id)!
  owner.observe({ type: "live-session", session: { ...ready, backgroundTasks: 2 } })
  const background = { id: randomUUID(), target: { kind: "live" as const, id }, archived: true }
  assert.throws(() => lifecycle.archive(background), /Wait for this Thread/)
  owner.observe({ type: "live-session", session: ready })
  assert.equal(lifecycle.archived(background.target), false)
  const requestId=randomUUID()
  owner.submit(id,requestId,"first")
  owner.submit(other,randomUUID(),"other")
  await wait(()=>releases.has(id) && releases.has(other))
  const queued=randomUUID()
  owner.submit(id,queued,"queued")
  const target={kind:"live",id} as const
  const refused={id:randomUUID(),target,archived:true}
  const beforeRun = archives.snapshot()
  assert.throws(() => lifecycle.archive(refused), /Wait for this Thread/)
  assert.throws(() => lifecycle.archive({ ...refused, id: randomUUID(), target: {kind:"native",provider:"fixture",nativeId:id} }), /Wait for this Thread/)
  assert.deepEqual(archives.snapshot(), beforeRun)
  assert.equal(lifecycle.controls(target).stop?.kind,"live")
  assert.equal(await lifecycle.stop({kind:"live",id,requestId:randomUUID()}),false)
  assert.equal(cancellations,0)
  await Promise.all([lifecycle.stop({kind:"live",id,requestId}),lifecycle.stop({kind:"live",id,requestId})])
  assert.equal(cancellations,1)
  assert.equal(owner.snapshot(id)?.requests.find(r=>r.id===queued)?.status,"held")
  assert.equal(owner.snapshot(other)?.session.status,"running")
  assert.deepEqual(sent.sort(),["first","other"])
  assert.equal(await lifecycle.stop({kind:"live",id,requestId}),true)
  assert.equal(cancellations,1)
  const otherTarget = { kind: "live", id: other } as const
  assert.throws(() => lifecycle.archive({ id: randomUUID(), target: otherTarget, archived: true }), /Wait for this Thread/)
  const otherState = states.get(other)
  assert.ok(otherState)
  owner.observe({
    type: "live-session",
    session: { ...otherState, status: "ready", lastStop: "end_turn" },
  })
  releases.get(other)?.()
  await wait(() => !owner.blocksArchive(other) && !owner.blocksArchive(id))
  assert.deepEqual(archives.snapshot(), beforeRun, "finishing never commits a refused archive")
  lifecycle.archive({ id: randomUUID(), target: otherTarget, archived: true })
  await wait(
    () => owner.snapshot(other)?.session.connection === "hibernated"
  )
  assert.throws(() => lifecycle.archive(refused), /Wait for this Thread/, "an earlier refusal cannot turn into an archive")
  const command = { ...refused, id: randomUUID() }
  const beforeFamily = archives.snapshot()
  const rootThread = randomUUID()
  const child = randomUUID()
  const idle = owner.summaries().find(row => row.session.id === id)!
  const parent = { ...idle, threadId: rootThread }
  const fin = { ...idle, threadPath: undefined, nativePaths: [], nativeIds: [], session: { ...idle.session, id: randomUUID(), nativeId: randomUUID() }, threadId: child, parent: { thread: rootThread, session: id } }
  const descendant = { ...fin, session: { ...fin.session, id: randomUUID(), nativeId: randomUUID(), status: "running" as const }, threadId: randomUUID(), parent: { thread: child, session: fin.session.id } }
  const family = [parent, fin, descendant]
  let ended = 0
  const guarded = new ThreadLifecycle({
    live: { summaries: () => family, blocksArchive: () => false, activeRequest: () => null, setArchived: () => { ended++ }, stopRequest: async () => false },
    archives, native: {list:()=>[],editQueued:()=>[]}, threads:()=>[], nativeToken:()=>null, abortNative:()=>{}, external:()=>false,
    archivedThread: () => { ended++ },
  })
  assert.throws(() => guarded.archive({ ...command, id: randomUUID() }), /Wait for this Thread/, "an idle Fin can have a working Fin of its own")
  family.pop()
  family[0] = { ...parent, children: { total: 2, working: 2, needs: 0, queued: 0, idle: 0, done: 0, failed: 0 } }
  assert.throws(() => guarded.archive({ ...command, id: randomUUID() }), /Wait for this Thread/, "two working Fins listed without their own Sessions")
  const alias = { provider: "fixture", nativeId: "shared" }
  family[0] = { ...parent, nativeIds: [alias], nativePaths: ["/shared"] }
  family[1] = { ...descendant, parent: undefined, nativeIds: [alias], nativePaths: ["/shared"] }
  for (const shared of [target, { kind: "native" as const, ...alias }, { kind: "file" as const, path: "/shared" }]) {
    if (shared.kind !== "live") assert.deepEqual(guarded.identity(shared), {})
    assert.equal(guarded.controls(shared).archiveBlocked, true)
    assert.throws(() => guarded.archive({ ...command, target: shared, id: randomUUID() }), /Wait for this Thread/)
  }
  assert.equal(guarded.archived({ kind: "live", id: descendant.session.id }), false)
  assert.equal(ended, 0)
  assert.deepEqual(archives.snapshot(), beforeFamily)
  lifecycle.archive(command)
  const restore={id:randomUUID(),target,archived:false}
  lifecycle.archive(restore)
  lifecycle.archive(command)
  assert.equal(archives.snapshot().keys.includes(threadArchiveKey(target)),false,"Retrying an old archive must not undo a newer restore")
  assert.throws(()=>lifecycle.archive({...command,archived:false}), /already used/)
  lifecycle.archive({id:randomUUID(),target,archived:true})
  const secondReader=new ThreadArchives(join(root,"archives.sqlite"))
  assert.deepEqual(secondReader.snapshot(),archives.snapshot())
  // The keys are held between asks, never read again for each: the same set until the archive changes, by this store
  // or by another connection to its file, and a snapshot's keys are the caller's own to change.
  const heldKeys = archives.hidden()
  assert.equal(archives.hidden(), heldKeys, "an unchanged archive is not read again")
  assert.equal(lifecycle.archived(target), true)
  archives.snapshot().keys.length = 0
  assert.equal(archives.hidden(), heldKeys, "a snapshot's keys are a copy")
  const elsewhere = { kind: "live", id: randomUUID() } as const
  secondReader.set({ id: randomUUID(), target: elsewhere, archived: true }, [threadArchiveKey(elsewhere)])
  // Within one stretch of synchronous work the archive is checked once: a walk asks about every conversation in a go.
  assert.equal(archives.hidden(), heldKeys, "checked once until the work yields")
  await Promise.resolve()
  assert.notEqual(archives.hidden(), heldKeys, "another connection's commit is read")
  assert.equal(lifecycle.archived(elsewhere), true, "what another connection archived is archived here")
  assert.deepEqual(archives.snapshot(), secondReader.snapshot())
  const before = archives.hidden()
  lifecycle.archive({ id: randomUUID(), target: elsewhere, archived: false })
  assert.notEqual(archives.hidden(), before, "this store's own write is read")
  assert.equal(lifecycle.archived(elsewhere), false)
  await Promise.resolve()
  assert.equal(secondReader.hidden().has(threadArchiveKey(elsewhere)), false, "the other connection reads it once its work yields")
  secondReader.close()

  // A Session its harness archived sits with the archived ones until it's
  // restored here; archiving it again here forgets that restore.
  const refs: ThreadRef[] = [
    { harness: "codex", nativeId: "archived-in-codex", path: "/home/.codex/archived_sessions/rollout-a.jsonl", nativeArchived: true, nativeArchiveStamp: "100" },
    { harness: "claude", nativeId: "plain", path: "/home/.claude/projects/p/plain.jsonl" },
  ]
  const natives = new ThreadLifecycle({live:owner,archives,native:{list:()=>[],editQueued:()=>[]},threads:()=>refs,nativeToken:()=>null,abortNative:()=>{},external:()=>false})
  const codex = { kind: "native", provider: "codex", nativeId: "archived-in-codex" } as const
  assert.equal(natives.controls(codex).archived, true, "archived in Codex is archived here")
  natives.archive({ id: randomUUID(), target: codex, archived: false })
  assert.equal(natives.controls(codex).archived, false, "restored here though Codex still has it archived")
  assert.ok(archives.snapshot().keys.includes(threadShownKey(threadArchiveKey(codex), "100")))
  natives.archive({ id: randomUUID(), target: codex, archived: true })
  assert.equal(natives.controls(codex).archived, true)
  assert.equal(archives.snapshot().keys.some((key) => key.startsWith("shown")), false, "archiving again forgets the restore")
  natives.archive({ id: randomUUID(), target: codex, archived: false })
  refs[0] = { ...refs[0]!, path: "/home/.codex/sessions/2026/09/28/rollout-a.jsonl", nativeArchived: undefined, nativeArchiveStamp: undefined }
  assert.equal(natives.controls(codex).archived, false, "unarchived in Codex, it stays out")
  // A look at one target reads that one row (`thread`), never the whole catalog: at a Fin's every batch, `threads()`
  // annotated every row the host lists, which was half its allocation.
  const one = new ThreadLifecycle({live:owner,archives,native:{list:()=>[],editQueued:()=>[]},
    threads:()=>{ throw new Error("the whole catalog was read for one target") },
    thread:(target)=>refs.find((ref) => "path" in target ? ref.path === target.path : ref.harness === target.harness && ref.nativeId === target.nativeId),
    nativeToken:()=>null,abortNative:()=>{},external:()=>false})
  assert.equal(one.archived(codex), natives.archived(codex), "one row answers as the whole catalog does")
  assert.equal(one.controls(codex).archived, natives.controls(codex).archived)
  assert.equal(one.archived({ kind: "file", path: refs[1]!.path }), natives.archived({ kind: "file", path: refs[1]!.path }))
  // One native id naming two stores keeps two rows; the one asked about is the newest, as the catalog's list orders
  // them, whichever was catalogued first.
  const older: ThreadRef = { harness: "codex", nativeId: "two-stores", path: "/home/.codex/archived_sessions/rollout-two.jsonl", updatedAt: "2026-11-10T10:00:00.000Z", nativeArchived: true, nativeArchiveStamp: "7" }
  const newer: ThreadRef = { harness: "codex", nativeId: "two-stores", path: "/home/.codex/sessions/2026/11/12/rollout-two.jsonl", updatedAt: "2026-11-12T10:00:00.000Z" }
  assert.equal(newestSessionRow([older, newer], { harness: "codex", nativeId: "two-stores" }), newer, "the newer row, catalogued second")
  assert.equal(newestSessionRow([newer, older], { harness: "codex", nativeId: "two-stores" }), newer, "and catalogued first")
  assert.equal(newestSessionRow([older, newer], { harness: "claude", nativeId: "two-stores" }), undefined, "another harness's session is none of them")
  const twoStores = new ThreadLifecycle({live:owner,archives,native:{list:()=>[],editQueued:()=>[]},threads:()=>{ throw new Error("whole catalog read") },
    thread:(target)=>"path" in target ? undefined : newestSessionRow([older, newer], target),nativeToken:()=>null,abortNative:()=>{},external:()=>false})
  assert.equal(twoStores.archived({ kind: "native", provider: "codex", nativeId: "two-stores" }), false, "not archived: the newest row isn't, whatever order the rows came in")

  // A restore holds for the harness's archive it answered, no longer.
  const shownKeys = () => archives.snapshot().keys.filter((key) => key.startsWith("shown"))
  const events = new Set<(event: HostEvent) => void>()
  const emitted: ThreadArchiveSnapshot[] = []
  const stopFollowing = followNativeArchives(
    natives,
    (subscriber) => { events.add(subscriber); return () => events.delete(subscriber) },
    (event) => { if (event.type === "thread-archives") emitted.push(event.snapshot) }
  )
  const observe = (event: HostEvent) => { for (const subscriber of events) subscriber(event) }
  const archivedPath = "/home/.codex/archived_sessions/rollout-a.jsonl"
  refs[0] = { ...refs[0]!, path: archivedPath, nativeArchived: true, nativeArchiveStamp: "100" }
  natives.archive({ id: randomUUID(), target: codex, archived: false })
  observe({ type: "threads", threads: refs })
  assert.equal(emitted.length, 0, "the archive a restore answered is no reason to forget it")
  assert.equal(natives.controls(codex).archived, false)
  refs[0] = { ...refs[0]!, nativeArchiveStamp: "200" }
  assert.equal(natives.controls(codex).archived, true, "archived again in Codex, even unseen in between, is archived here")
  observe({ type: "thread-ref", ref: refs[0]! })
  assert.deepEqual(shownKeys(), [], "the stale restore is forgotten")
  assert.equal(emitted.at(-1)?.revision, archives.snapshot().revision, "windows hear the forgetting")
  natives.archive({ id: randomUUID(), target: codex, archived: false })
  assert.equal(natives.controls(codex).archived, false)
  refs[0] = { ...refs[0]!, path: "/home/.codex/sessions/2026/09/28/rollout-a.jsonl", nativeArchived: undefined, nativeArchiveStamp: undefined }
  observe({ type: "thread-removed", path: archivedPath })
  observe({ type: "thread-ref", ref: refs[0]! })
  assert.deepEqual(shownKeys(), [], "unarchived in Codex, which moves the rollout out, the restore is done")
  refs[0] = { ...refs[0]!, path: archivedPath, nativeArchived: true, nativeArchiveStamp: "200" }
  assert.equal(natives.controls(codex).archived, true, "unarchived and archived again in Codex, even to the same stamp, is archived here")
  // Where Mako keeps a copy, unarchiving turns the old path into that copy
  // rather than a removal; Codex's next archive to it ends the restore.
  natives.archive({ id: randomUUID(), target: codex, archived: false })
  observe({ type: "thread-ref", ref: { ...refs[0]!, archived: true } })
  refs[0] = { ...refs[0]!, path: "/home/.codex/sessions/2026/09/28/rollout-a.jsonl", nativeArchived: undefined, nativeArchiveStamp: undefined }
  observe({ type: "thread-ref", ref: refs[0]! })
  assert.deepEqual(shownKeys(), [threadShownKey(threadArchiveKey({ kind: "file", path: archivedPath }), "200")], "only the saved copy's path keeps a marker")
  refs[0] = { ...refs[0]!, path: archivedPath, nativeArchived: true, nativeArchiveStamp: "300" }
  assert.equal(natives.controls(codex).archived, true)
  observe({ type: "thread-ref", ref: refs[0]! })
  assert.deepEqual(shownKeys(), [])

  // Cursor records no archive time: only a row seen unarchived ends a restore.
  const cursorRef: ThreadRef = { harness: "cursor-desktop", nativeId: "cursor-chat", path: "/cursor/state.vscdb#cursor-chat", nativeArchived: true }
  refs.push(cursorRef)
  const cursor = { kind: "native", provider: "cursor-desktop", nativeId: "cursor-chat" } as const
  natives.archive({ id: randomUUID(), target: cursor, archived: false })
  assert.equal(natives.controls(cursor).archived, false)
  observe({ type: "threads", threads: [{ ...cursorRef, nativeArchived: undefined, archived: true, path: "/mako/kept/cursor-chat.json" }] })
  assert.equal(natives.controls(cursor).archived, false, "Mako's saved copy says nothing about Cursor's archive")
  assert.equal(shownKeys().length > 0, true)
  observe({ type: "thread-ref", ref: { ...cursorRef, nativeArchived: undefined } })
  assert.deepEqual(shownKeys(), [], "unarchived in Cursor, the restore is done")
  assert.equal(natives.controls(cursor).archived, true, "archived again in Cursor is archived here")
  refs.pop()

  // A restore through a live conversation marks its live key; the row the
  // conversation owns ends that one too.
  const liveRef: ThreadRef = { harness: "fixture", nativeId: id, path: join(root, `${id}.json`), nativeArchived: true, nativeArchiveStamp: "1" }
  refs.push(liveRef)
  const liveTarget = { kind: "native", provider: "fixture", nativeId: id } as const
  const liveKey = threadArchiveKey({ kind: "live", id })
  lifecycle.archive({ id: randomUUID(), target: { kind: "live", id }, archived: false })
  natives.archive({ id: randomUUID(), target: liveTarget, archived: false })
  assert.ok(shownKeys().includes(threadShownKey(liveKey, "1")))
  observe({ type: "thread-ref", ref: { ...liveRef, nativeArchived: undefined, nativeArchiveStamp: undefined } })
  assert.deepEqual(shownKeys(), [], "the owning conversation's marker goes with the row's")
  refs.pop()
  stopFollowing()
  assert.equal(events.size, 0)
  const plain = { kind: "native", provider: "claude", nativeId: "plain" } as const
  natives.archive({ id: randomUUID(), target: plain, archived: true })
  natives.archive({ id: randomUUID(), target: plain, archived: false })
  assert.equal(archives.snapshot().keys.some((key) => key.startsWith("shown:") && key.includes("plain")), false, "restoring a Session only Mako archived records nothing more")
  assert.equal(archivedByKeys(["file:/x"], new Set(), { nativeArchived: true }), true)
  assert.equal(archivedByKeys(["file:/x"], new Set(["shown:file:/x"]), { nativeArchived: true }), false)
  assert.equal(archivedByKeys(["file:/x"], new Set(["shown:file:/x", "file:/x"]), { nativeArchived: true }), true, "Mako's own archive wins over a restore marker")
  assert.equal(archivedByKeys(["file:/x"], new Set(["shown@7:file:/x"]), { nativeArchived: true, nativeArchiveStamp: "7" }), false)
  assert.equal(archivedByKeys(["file:/x"], new Set(["shown@7:file:/x"]), { nativeArchived: true, nativeArchiveStamp: "8" }), true, "a restore of another archive doesn't answer this one")
  assert.equal(archivedByKeys(["file:/x"], new Set(["shown:file:/x"]), { nativeArchived: true, nativeArchiveStamp: "8" }), true)

  // The account's archived cloud Threads are kept by account: a restart shows them archived before the list is read.
  const accountPath = join(root, "account-archives.sqlite")
  const held = new ThreadArchives(accountPath)
  const cloudKey = threadArchiveKey({ kind: "live", id: "cloud-conversation" })
  assert.ok(held.account("account-a", [cloudKey]))
  assert.equal(held.account("account-a", [cloudKey]), null, "the same keys again change nothing")
  held.close()
  const restarted = new ThreadArchives(accountPath)
  assert.ok(restarted.snapshot().keys.includes(cloudKey), "archived from the start, before the account answers")
  assert.equal(archivedByKeys([cloudKey], new Set(restarted.snapshot().keys), undefined), true)
  // Another account's list replaces them; each account's are its own.
  assert.equal(restarted.account("account-b", [])?.keys.includes(cloudKey), false)
  assert.ok(restarted.account("account-a", [cloudKey])?.keys.includes(cloudKey))
  restarted.close()
  const again = new ThreadArchives(accountPath)
  assert.ok(again.snapshot().keys.includes(cloudKey), "the last account's")
  again.close()
  console.log("Thread lifecycle: shared archive/restore receipts, duplicate commands, exact-run Stop, held queue and unrelated-run isolation verified; a Session its harness archived is archived here until restored here, and archived again once its harness unarchives and re-archives it")
} finally { await owner.stop(); archives.close(); await rm(root,{recursive:true,force:true}) }
