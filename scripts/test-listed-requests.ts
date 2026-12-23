import assert from "node:assert/strict"
import { mock } from "node:test"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { auditSnapshot, auditId } from "./performance-audit-fixtures"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { LiveHistoryRead } from "@mako/host/contracts/live-history"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { PrincipalIdSchema, ThreadIdSchema } from "@mako/host/contracts/thread-identity"

/**
 * A conversation the window only lists keeps its requests' states but not their words. Unloading one let its transcript
 * go and kept every request it ever had whole: a desk running for days held 50 MB of strings in 41 conversations'
 * requests, 26 MB in one Apex's 4,048, most of it the reports its Fins' news carried. Here an Apex with 2,000 digests and
 * eleven Threads with 150 messages each, all off screen, hold their requests before and after a residency sweep.
 */
setFlagsFromString("--expose-gc")
const collect: NonNullable<typeof globalThis.gc> = runInNewContext("gc")
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
installMockBridge()
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { applyLiveSnapshot, hydrateLive, unloadLive } = await import("../src/state/live-recovery")
const { watchLiveResidency } = await import("../src/state/live-residency")

const idle = async () => { for (let n = 0; n < 20; n++) await new Promise(resolve => setTimeout(resolve, 2)) }
const heapMB = () => { collect(); collect(); return process.memoryUsage().heapUsed / 1048576 }
// Words different in every request, so no two share a string.
const words = (id: string, size: number) => `${id} `.repeat(Math.ceil(size / (id.length + 1))).slice(0, size)
const reader = ThreadIdSchema.parse("11111111-1111-4111-8111-111111111111")
const news = (id: string): NonNullable<LiveRequest["digest"]> => ({ notices: [{
  id: `${id}-notice`, label: "Reader", fin: { name: "Reader", harness: "fixture" }, from: "reader",
  report: { child: reader, summary: words(`${id} report`, 2_500), ownerGeneration: 1, id: `${id}-report`, at: 1, status: "done" },
}] })

const host = new LiveHistoryReader()
const sources = new Map<string, ReturnType<typeof auditSnapshot>>()
function conversation(index: number, count: number, request: (id: string, at: number) => LiveRequest) {
  const source = auditSnapshot(2, "fixture", 256, 256)
  source.session = { ...source.session, id: auditId(9000 + index), status: "ready" }
  source.epoch = `g1.listed-requests.${index}`
  source.requests = [...source.requests.map(request => ({ ...request, status: "completed" as const })),
    ...Array.from({ length: count }, (_, at) => request(`${index}-r${at}`, at))]
  sources.set(source.session.id, source)
  // Cloned as it crosses from the host: the window's strings are its own.
  applyLiveSnapshot(structuredClone(host.capture(source, { blocks: 0, base: 0 })))
  return source.session.id
}
const APEX_REQUESTS = 2_000
const THREADS = 11
const THREAD_REQUESTS = 150
const apex = conversation(0, APEX_REQUESTS, (id, at) => ({ id, text: words(id, 1_000), attachments: [], status: "completed", createdAt: at, digest: news(id) }))
const person = { kind: "person", principal: PrincipalIdSchema.parse("00000000-0000-4000-8000-000000000001") } as const
const threads = Array.from({ length: THREADS }, (_, index) => conversation(index + 1, THREAD_REQUESTS, (id, at) => ({
  id, text: words(id, 3_500), attachments: [], createdAt: at, actor: person,
  status: at === 10 ? "failed" : at === THREAD_REQUESTS - 1 ? "queued" : "completed",
})))
const shown = conversation(99, 3, (id, at) => ({ id, text: words(id, 3_500), attachments: [], status: "completed", createdAt: at }))
acpStore.set({ activeKey: shown })
for (const id of [apex, ...threads]) assert.ok(unloadLive(id), "each conversation off screen is only listed")
const before = heapMB()
const reads = mock.method(getMako(), "liveRead", (id: string, input: LiveHistoryRead) => host.read(id, input, async () => sources.get(id)!))
const stop = watchLiveResidency({ bytes: 64 * 1024 * 1024, recent: 2 })
try {
  await idle()
  const after = heapMB()
  const requests = (id: string) => acpStore.get().conversations[id]!.requests!
  const listed = requests(threads[0]!)
  assert.equal(listed.length, THREAD_REQUESTS + 2, "a listed conversation keeps every request it had")
  assert.equal(listed[2]!.text, "", "an answered message off screen keeps no words")
  assert.equal(listed[2]!.status, "completed", "and keeps its state")
  assert.equal(listed[2]!.actor?.kind, "person", "and who sent it")
  assert.equal(listed[2]!.createdAt, 0, "and when")
  const failed = listed.find(request => request.status === "failed")!
  assert.equal(failed.text, sources.get(threads[0]!)!.requests.find(request => request.id === failed.id)!.text, "a failed message keeps its words, for sending it again")
  for (const request of listed.slice(-4)) assert.ok(request.text, "the newest messages stay whole")
  assert.ok(listed.at(-1)!.status === "queued" && listed.at(-1)!.text, "a queued message stays whole")
  const digests = requests(apex)
  assert.ok(digests[100]!.digest && !digests[100]!.digest.notices.length, "a digest off screen says it was Fins' news, without their reports")
  assert.ok(digests.at(-1)!.digest!.notices.length, "the newest digest keeps its reports")
  assert.ok(requests(shown).every(request => request.text), "the conversation on screen keeps its requests whole")

  // Opening one reads its requests whole again.
  assert.ok(await hydrateLive(apex), "the Apex opens")
  const opened = requests(apex)
  assert.equal(opened[100]!.text, sources.get(apex)!.requests[100]!.text, "opened, its messages have their words")
  assert.equal(opened[100]!.digest!.notices.length, 1, "and its digests their reports")
  acpStore.set({ activeKey: apex })
  await idle()
  assert.equal(requests(apex)[100]!.text, sources.get(apex)!.requests[100]!.text, "and keeps them while it's loaded")

  const freed = before - after
  console.log(`Requests of ${THREADS + 1} listed conversations: ${before.toFixed(1)} MB of heap before a sweep, ${after.toFixed(1)} MB after (${freed.toFixed(1)} MB freed)`)
  assert.ok(freed > 8, `a sweep frees what listed conversations' requests held: ${freed.toFixed(1)} MB`)
} finally {
  stop()
  reads.mock.restore()
}
