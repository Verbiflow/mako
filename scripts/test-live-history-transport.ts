import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { spawn } from "node:child_process"
import { z } from "zod"
import { createServer } from "vite"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import { LiveHistoryCursorSchema, LiveHistoryReadSchema } from "@mako/host/contracts/live-history"
import { startWebHost } from "@mako/host/transport/server"
import { invokeRuntime, subscribeRuntime } from "@mako/host/transport/connection"
import type { RuntimePacket } from "@mako/host/contracts/runtime"
import { SharedConversations } from "@mako/host/conversations/shared-conversations"
import { SessionMemory } from "@mako/host/threads/session-memory"
import { withHostClient } from "@mako/host/base/host-client"
import { webHostProxy } from "../electron/web-dev-proxy.mjs"
import { auditSnapshot } from "./performance-audit-fixtures"
import { arrayBlocks } from "@mako/host/contracts/history-pages"
import { promptWords, snapshotPromptIndex } from "@mako/host/contracts/prompt-index"
import { testScratch } from "./lib/test-scratch.mjs"
import { fixtureHosts } from "./fixtures/host-listener"

/** The retained-history window a history-aware client reads from a snapshot or an earlier page. */
const HistoryViewSchema = z.object({
  history: z.object({
    token: z.string().uuid(),
    blockStart: z.number().int().nonnegative(),
    blockEnd: z.number().int().nonnegative(),
    before: LiveHistoryCursorSchema.nullable(),
  }),
  requests: z.array(z.unknown()).optional(),
})
const root = testScratch("mako-history-wire-")
const cleanup = new DisposableStack()
// Each host listens as a profile's does: on Windows a pipe it publishes, which the peer forwards to only once proven.
const start = fixtureHosts(root, cleanup)
const source = auditSnapshot(300, "claude", 150, 120 * 1024)
// The row the UI proof opens is a command: a read's row says all it has in its line and opens nothing (`toolOpens`),
// while a command's long output is what a row opens onto, its rest read from history then.
for (const block of source.blocks ?? [])
  if (block.type === "tool" && block.id === "tool-299") Object.assign(block, { title: "Bash", name: "Bash", toolKind: "execute", input: JSON.stringify({ command: "cat src/file-43.ts" }) })
source.epoch = "paging-fixture"
source.session.title = "Review retained conversation history"
source.session.status = "ready"
source.requests.forEach(request => { request.status = "completed" })
const id = source.session.id
const reader = new LiveHistoryReader()
const client = randomUUID()
const methods = ["mako:live-read", "mako:live-snapshot", "mako:live-continue"]
const info = { protocol: 1 as const, instanceId: randomUUID(), pid: process.pid, version: "history-fixture", methods }
const file = async () => new Response(null, { status: 404 })
let reads = 0
const { socket, host } = await start("owner", (at, pipeSecret) => startWebHost(at, async (channel, args, _client, history) => {
  assert.equal(args[0], id)
  reads++
  const value = channel === "mako:live-read"
    ? await reader.read(id, LiveHistoryReadSchema.parse(args[1]), async () => source)
    : history ? reader.present(source) : source
  return JSON.stringify(value)
}, file, undefined, info, undefined, undefined, undefined, undefined, undefined, undefined, undefined, pipeSecret))
// The peer answers only once its router below is made: nothing calls it before.
const { socket: peerSocket, host: peer } = await start("peer", (at, pipeSecret) => startWebHost(at, (channel, args, client, history) => withHostClient(client ?? "fixture", async () => {
  const routed = await router.route(channel, args)
  assert.equal(routed.handled, true)
  return routed.handled ? routed.value : "null"
}, history), file, undefined, { ...info, instanceId: randomUUID() }, undefined, undefined, undefined, undefined, undefined, undefined, undefined, pipeSecret))
const memory = new SessionMemory(join(root, "memory.sqlite"), { pid: process.pid, startedAt: 1, label: "Fixture peer", socket: peerSocket })
memory.rememberJournal(id, socket)
const router = new SharedConversations(memory, event => peer.conversationEvent(event))
let stop: (() => void) | undefined
let legacyStop: (() => void) | undefined
let vite: Awaited<ReturnType<typeof createServer>> | undefined
const until = async (test: () => boolean) => {
  const end = Date.now() + 10_000
  while (!test()) { assert.ok(Date.now() < end, "Transport did not settle"); await new Promise(resolve => setTimeout(resolve, 10)) }
}
try {
  await assert.rejects(invokeRuntime(socket, client, "mako:live-snapshot", [id]), /too large to load/)
  for (const target of [socket, peerSocket]) {
    const value = await invokeRuntime(target, client, "mako:live-snapshot", [id], 1, { history: true })
    const snapshot = HistoryViewSchema.parse(value)
    assert.ok(snapshot.history.before)
    assert.ok(JSON.stringify(value).length < 512 * 1024)
    const chunk = await invokeRuntime(target, client, "mako:live-read", [id, { kind: "earlier", token: snapshot.history.token, before: snapshot.history.before }], 1, { history: true })
    const frame = z.object({ data: z.string() }).parse(chunk)
    const page = HistoryViewSchema.parse(JSON.parse(frame.data))
    assert.equal(page.history.blockEnd, snapshot.history.blockStart)
    assert.equal(page.requests, undefined, "Earlier content does not resend stale controls")
    // The prompt index of a conversation another host owns, read through the forwarding a peer or the cloud relays:
    // every prompt before the window, as the owner itself would build it, and one of them whole.
    const start = { blocks: snapshot.history.blockStart, base: 0 }
    const indexFrame = z.object({ data: z.string(), next: z.null() }).parse(await invokeRuntime(target, client, "mako:live-read",
      [id, { kind: "prompts", token: snapshot.history.token, before: start }], 1, { history: true }))
    const expected = snapshotPromptIndex(snapshot.history.token, source, arrayBlocks(source.blocks ?? []), start)
    assert.ok(expected.prompts.length > 100, "The fixture has prompts on pages the window hasn't loaded")
    assert.ok(expected.complete)
    assert.deepEqual(JSON.parse(indexFrame.data), expected)
    const first = expected.prompts[0]!
    const wordsFrame = z.object({ data: z.string() }).parse(await invokeRuntime(target, client, "mako:live-read",
      [id, { kind: "prompt", token: snapshot.history.token, at: first.place }], 1, { history: true }))
    assert.deepEqual(JSON.parse(wordsFrame.data), promptWords(first.place.side === "live" ? source.blocks?.[first.place.index] : undefined))
  }
  const events: string[] = []
  const oldEvents: string[] = []
  const payload = (packet: RuntimePacket) => packet.channel === "ready" ? JSON.stringify(packet) : packet.payload
  stop = subscribeRuntime(peerSocket, randomUUID(), packet => events.push(payload(packet)), () => {}, { history: true })
  legacyStop = subscribeRuntime(peerSocket, randomUUID(), packet => oldEvents.push(payload(packet)), () => {})
  await until(() => events.length > 0 && oldEvents.length > 0)
  host.event({ type: "live-batch", batch: { id, revision: 2, epoch: source.epoch,
    updates: [{ kind: "text", text: "x".repeat(700_000) }] } })
  await until(() => events.length > 1 && oldEvents.length > 1)
  assert.ok(events.at(-1)?.includes('"historyChanged":true'))
  assert.ok((events.at(-1)?.length ?? Infinity) < 512)
  assert.ok((oldEvents.at(-1)?.length ?? 0) > 700_000, "Legacy subscribers retain ordinary events")
  console.log("PASS: actual desktop socket, existing shared-owner forwarding, opt-in compatibility, the prompt index through both, and bounded event invalidation")

  if (process.argv.includes("--ui")) {
    vite = await createServer({ cacheDir: join(root, "vite"), plugins: [webHostProxy(peerSocket)], server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await vite.listen()
    await writeFile(join(root, "package.json"), JSON.stringify({ main: resolve("scripts/test-live-history-ui.mjs") }))
    const url = vite.resolvedUrls?.local[0]
    assert.ok(url, "Vite reports the local URL it listens on")
    const env: NodeJS.ProcessEnv = { ...process.env, MAKO_HISTORY_URL: url, MAKO_HISTORY_ROOT: root, MAKO_HISTORY_ID: id }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { env, stdio: "inherit" })
    const exit = await new Promise((resolve, reject) => { child.once("exit", resolve); child.once("error", reject) })
    assert.equal(exit, 0, "Production UI proof passes")
  }
  console.log(`History wire requests: ${reads}`)
} finally {
  await vite?.close()
  stop?.(); legacyStop?.(); router.dispose(); cleanup.dispose(); memory.close()
  await rm(root, { recursive: true, force: true })
}
