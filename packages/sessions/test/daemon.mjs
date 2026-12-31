import assert from "node:assert/strict"
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { mock } from "node:test"
import { once } from "node:events"
import { createConnection, createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MessageChannel, Worker } from "node:worker_threads"
import { z } from "zod"
import {
  connectDaemon,
  connectDaemonPort,
  daemonMemoryUnsafe,
  MAX_DAEMON_RSS,
  serveCatalog,
  serveCatalogOnPort,
} from "../dist/daemon.js"
import { drawFamilyPipe, publishFamilyPipe, requireProof } from "../dist/private-pipe.js"
import { LineAssembler, parseDaemonRequest } from "../dist/daemon-wire.js"
import { CatalogSyncStatusSchema, TierCountSchema } from "../dist/scoped-uploads.js"

assert.equal(daemonMemoryUnsafe(MAX_DAEMON_RSS), false)
assert.equal(daemonMemoryUnsafe(MAX_DAEMON_RSS + 1), true)

// Line assembly: several lines in one chunk, one line across many chunks, a
// multi-byte character split between chunks, and the frame limit.
{
  const lines = new LineAssembler(64)
  assert.deepEqual(lines.push(Buffer.from("a\nb\nc")), ["a", "b"])
  assert.deepEqual(lines.push(Buffer.from("d")), [])
  assert.deepEqual(lines.push(Buffer.from("e\n")), ["cde"])
  const shark = Buffer.from("🦈\n")
  assert.deepEqual(lines.push(shark.subarray(0, 2)), [])
  assert.deepEqual(lines.push(shark.subarray(2)), ["🦈"])
  assert.equal(lines.pendingBytes, 0)
  assert.deepEqual(lines.push(Buffer.from("x".repeat(60))), [])
  assert.equal(lines.pendingBytes, 60)
  assert.equal(lines.push(Buffer.from("y".repeat(5))), null, "a pending line past the limit is refused before it is joined")
  const tail = new LineAssembler(64)
  assert.equal(tail.push(Buffer.from("ok\n" + "z".repeat(65))), null, "an oversized remainder is refused at once")
}

const root = await mkdtemp(join(tmpdir(), "mako-daemon-test-"))
const socketPath = join(root, "syncd.sock")
const thread = {
  ref: {
    harness: "codex",
    nativeId: "slow",
    path: "/slow",
    cwd: "/project/packages/app",
    workspace: "/project",
  },
  entries: [{ type: "user", text: "Still opens — café 中文 🦈" }],
}
const page = {
  ref: thread.ref,
  entries: thread.entries,
  start: 0,
  total: 1,
  hasEarlier: false,
}
let deliverEntries
let reloadFollow
/** The watches of sessions' writes the daemon holds and hasn't stopped, each path's in the order they were made. */
const writeWatches = new Map()
const watchesOf = (path) => writeWatches.get(path) ?? []
let pageOptions
let pageAt
let entryAt
const catalog = {
  count: 0,
  list: () => [
    {
      harness: "codex",
      nativeId: "full",
      identity: "full:chats",
      path: "/full",
      model: "gpt-6-astra",
      settings: { model: "gpt-6-astra", options: { effort: "high" } },
      liveResume: false,
      workspaceMissing: true,
      accessMode: "access:full",
    },
  ],
  open: async () => {
    await new Promise((resolve) => setTimeout(resolve, 150))
    return thread
  },
  page: async (_path, before, limit, options) => {
    pageOptions = options
    pageAt = { before, limit }
    return page
  },
  entry: async (_path, id) => {
    entryAt = id
    return { type: "tool", id: "call-7", name: "exec", status: "completed", output: "the whole output", record: { ranges: [[120, 4_200]] } }
  },
  follow: (_path, _fromByte, listener, reload) => {
    deliverEntries = listener
    reloadFollow = reload
    return () => {
      deliverEntries = undefined
    }
  },
  watchWrites: (path, onWrite) => {
    const watch = { onWrite }
    writeWatches.set(path, [...watchesOf(path), watch])
    return () => {
      const left = watchesOf(path).filter((each) => each !== watch)
      if (left.length > 0) writeWatches.set(path, left)
      else writeWatches.delete(path)
    }
  },
  onEvent: () => () => {},
  stop: () => {},
  foreignWrites: async (path) => (path === thread.ref.path ? { after: 1_796_115_602_000, last: 1_796_119_200_000, evidence: { source: "log", versions: ["1.0.110"], why: "its log", at: 1_796_119_300_000 } } : null),
  evictCold: async (sessions, evict) => {
    cleanup = { sessions, evict }
    return sessions.map(({ harness, nativeId }) => ({ harness, nativeId, state: "kept", bytes: 0 }))
  },
  scopeSync: (scope) => {
    syncScoped = scope
  },
  syncStatus: async () => ({ paused: false, tiers: { now: tierCount(1), day: tierCount(2), week: tierCount(3) }, stale: 0, copies: null, originals: null }),
}
let syncScoped
let cleanup
const tierCount = (sessions) => ({ sessions, threads: sessions, readable: sessions, held: sessions, whole: sessions, inCloud: sessions, threadsInCloud: sessions })

await writeFile(`${socketPath}.lock`, "99999999")
const server = await serveCatalog(catalog, socketPath)
assert.equal((await stat(socketPath)).mode & 0o777, 0o600)
await assert.rejects(
  serveCatalog(catalog, socketPath),
  /already (?:running|starting)/
)
// The shared reader is probed quickly. During an ordinary burst its reply can arrive after the probe deadline.
{
  const shared = await connectDaemon(socketPath, undefined, { probeMs: 500 })
  const given = []
  catalog.syncCopies = () => given.push("copies")
  catalog.syncOriginals = () => given.push("originals")
  mock.timers.enable({ apis: ["setTimeout"] })
  try {
    const requests = Promise.all([shared.syncStatus(), shared.syncCopies(null), shared.syncOriginals(null)])
    mock.timers.tick(501)
    const [status] = await requests
    assert.equal(status.stale, 0)
    assert.deepEqual(given, ["copies", "originals"])
    const silent = assert.rejects(shared.syncStatus(), /timed out/)
    mock.timers.tick(3000)
    await silent
  } finally {
    mock.timers.reset()
    shared.close()
  }
}
const client = await connectDaemon(socketPath, 100)
const refreshed = await client.refresh()
assert.equal(refreshed.pid, process.pid)
assert.ok((refreshed.rss ?? 0) > 0)
assert.equal(refreshed.script, process.argv[1], "a daemon names the script it runs so another build can retire it")
assert.equal(refreshed.runtime, process.execPath)
assert.deepEqual(await client.list(), catalog.list(), "every ref field crosses the wire")
assert.deepEqual(await client.open(thread.ref.path), thread)
assert.deepEqual(await client.foreignWrites(thread.ref.path), { after: 1_796_115_602_000, last: 1_796_119_200_000, evidence: { source: "log", versions: ["1.0.110"], why: "its log", at: 1_796_119_300_000 } }, "writes no launch of Mako's made cross the wire, with their evidence")
assert.equal(await client.foreignWrites("/elsewhere"), null, "and none, as null")
assert.deepEqual(await client.page(thread.ref.path), page)
assert.deepEqual(pageOptions, { toolOutputChars: undefined, maxChars: undefined, preview: undefined })
await client.page(thread.ref.path, undefined, undefined, { stale: true })
assert.deepEqual(pageOptions, { toolOutputChars: undefined, maxChars: undefined, preview: undefined, stale: true }, "a stale page crosses the wire")
// A page as Mako had captured the session by a time (`historyAsOf`, a capture's `Date.now()`), newest and earlier, as
// `captureNativeHistory` reads it back: without the time the daemon serves the current page.
{
  const asOf = 1_796_119_200_123
  await client.page(thread.ref.path, undefined, undefined, { asOf })
  assert.deepEqual(pageOptions, { toolOutputChars: undefined, maxChars: undefined, preview: undefined, asOf }, "an as-of page crosses the wire, to the millisecond")
  await client.page(thread.ref.path, 40, 20, { asOf })
  assert.deepEqual([pageAt, pageOptions.asOf], [{ before: 40, limit: 20 }, asOf], "and an earlier page of it")
  // A time the daemon can't read is refused, never read as the current page; a request with none is the current one.
  const asked = (asOf) => `{"id":8,"op":"page","path":"/a","asOf":${asOf}}`
  for (const unread of ['"1796119200123"', "null", "true", "1e400", "-5"])
    assert.equal(parseDaemonRequest(asked(unread)), null, `an asOf of ${unread} is refused`)
  assert.equal(parseDaemonRequest(asked("0"))?.asOf, 0, "the epoch is a time")
  assert.equal(parseDaemonRequest('{"id":8,"op":"page","path":"/a"}')?.asOf, undefined, "no asOf is the current page")
}
// A viewer page names how much tool output it wants; the option and the
// entry id cross the wire, and the entry comes back schema-checked.
await client.page(thread.ref.path, 40, 20, { toolOutputChars: 4_096, maxChars: 65_536, preview: true })
assert.deepEqual(pageOptions, { toolOutputChars: 4_096, maxChars: 65_536, preview: true })
assert.deepEqual(await client.entry(thread.ref.path, "call-7"), {
  type: "tool",
  id: "call-7",
  name: "exec",
  status: "completed",
  output: "the whole output",
  record: { ranges: [[120, 4_200]] },
})
assert.equal(entryAt, "call-7")
// A thread carrying megabytes of tool output crosses the socket in the time
// the socket needs, not the time it takes to rescan the buffer per chunk:
// ten times the entries take about ten times as long, a rescan a hundred.
const large = {
  ref: thread.ref,
  entries: Array.from({ length: 120 }, (_, i) => ({ type: "text", id: `@${i}`, text: `${i} ` + "tool output café 🦈 ".repeat(6_000) })),
}
const largeBytes = Buffer.byteLength(JSON.stringify(large))
/**
 * How many times more CPU the large thread takes to cross than a tenth of it: the least of five turns each, the
 * tenth crossing ten times a turn. CPU time, so a runner busy with other processes counts against neither.
 */
const growth = async (open) => {
  const least = [Infinity, Infinity]
  for (let round = 0; round < 5; round++)
    for (const [index, count, times] of [[0, 12, 10], [1, 120, 1]]) {
      catalog.open = async () => ({ ref: thread.ref, entries: large.entries.slice(0, count) })
      const started = process.cpuUsage()
      for (let time = 0; time < times; time++) {
        const back = await open(thread.ref.path)
        assert.equal(back.entries.length, count)
        assert.equal(back.entries.at(-1).text, large.entries[count - 1].text)
      }
      const { user, system } = process.cpuUsage(started)
      least[index] = Math.min(least[index], (user + system) / 1_000 / times)
    }
  return { ratio: least[1] / least[0], ms: least[1] }
}
const socketGrowth = await growth((path) => client.open(path))
assert.ok(socketGrowth.ratio < 10 ** 1.5, `${(largeBytes / 1e6).toFixed(1)} MB took ${socketGrowth.ratio.toFixed(1)} times a tenth of it to cross the socket`)
catalog.open = async () => {
  await new Promise((resolve) => setTimeout(resolve, 150))
  return thread
}
const streamed = new Promise((resolve) => {
  client.onEvent((event) => {
    if (event.event === "entries") resolve(event)
  })
})
await client.follow(thread.ref.path, 0)
deliverEntries?.([{ type: "text", text: "Live" }], false)
assert.deepEqual(await streamed, {
  event: "entries",
  path: thread.ref.path,
  entries: [
    { type: "text", text: "Live" },
  ],
  replace: false,
})
// The client takes a reload, so the daemon follows with one: it reaches the client as an event.
const reloaded = new Promise((resolve) => {
  client.onEvent((event) => {
    if (event.event === "reload") resolve(event)
  })
})
reloadFollow?.()
assert.deepEqual(await reloaded, { event: "reload", path: thread.ref.path })
assert.deepEqual(parseDaemonRequest(JSON.stringify({ id: 3, op: "follow", path: "/a", fromByte: 4 })), { id: 3, op: "follow", path: "/a", fromByte: 4 }, "an older client's follow asks for no reload")
// An agent run's watch of its session's writes: each change reaches the client as `written`, with nothing read for it.
{
  const written = new Promise((resolve) => {
    client.onEvent((event) => {
      if (event.event === "written") resolve(event)
    })
  })
  await client.watchWrites(thread.ref.path)
  for (const watch of watchesOf(thread.ref.path)) watch.onWrite()
  assert.deepEqual(await written, { event: "written", path: thread.ref.path })
  await client.unwatchWrites(thread.ref.path)
  assert.equal(writeWatches.has(thread.ref.path), false, "unwatching ends the watch")
  await client.watchWrites(thread.ref.path)
  await client.watchWrites(thread.ref.path)
  assert.equal(watchesOf(thread.ref.path).length, 1, "a second watch of a path takes the first's place, stopping it")
  assert.equal(parseDaemonRequest(JSON.stringify({ id: 7, op: "watch-writes" })), null, "a watch names its session")
}
{
  const link = { id: "https://gateway.test/v1/machines/m-1/records", base: "https://gateway.test/v1/machines/m-1/records", authorization: "Bearer mmc_x" }
  assert.deepEqual(parseDaemonRequest(JSON.stringify({ id: 4, op: "records", link })), { id: 4, op: "records", link }, "a records link reaches the catalog")
  assert.deepEqual(parseDaemonRequest(JSON.stringify({ id: 5, op: "records", link: null })), { id: 5, op: "records", link: null }, "and its end")
  assert.equal(parseDaemonRequest(JSON.stringify({ id: 6, op: "records", link: { id: "x", base: "not a url", authorization: "y" } })), null, "a link that isn't one is refused")
}
// The sync requests of a host of another build, whose window was 30 days, as they cross the socket; and a request
// the daemon can't read is answered with why, never dropped for its sender to wait out.
{
  const ask = async (frame) => {
    const socket = createConnection(socketPath)
    await new Promise((resolve, reject) => {
      socket.once("connect", resolve)
      socket.once("error", reject)
    })
    const answered = new Promise((resolve, reject) => {
      setTimeout(() => reject(new Error(`no answer to ${frame.op} ${frame.id}`)), 2_000).unref()
      let text = ""
      socket.on("data", (chunk) => {
        text += chunk
        const end = text.indexOf("\n")
        if (end >= 0) resolve(JSON.parse(text.slice(0, end)))
      })
    })
    socket.write(`${JSON.stringify(frame)}\n`)
    try {
      return await answered
    } finally {
      socket.destroy()
    }
  }
  const session = (tier) => ({ harness: "codex", nativeId: `n-${tier}`, path: `/s/${tier}`, thread: `t-${tier}`, busy: false, tier })
  const inventory = { enrollment: "fixture", originals: "originals", copies: "copies", history: "on", keys: ["codex\nn-week"] }
  await client.scopeSync({ sessions: [session("now"), session("week")], paused: false, inventory })
  assert.deepEqual(syncScoped.inventory, inventory)
  const check = { harness: "codex", nativeId: "n-week", beforeMs: Date.now() - 7 * 86_400_000, installed: { version: "1.0.0" }, background: true }
  assert.equal((await client.evictCold([check], true))[0].state, "kept")
  assert.deepEqual(cleanup, { sessions: [check], evict: true }, "the reader sees the cleanup cutoff, runtime evidence and scheduling priority")
  assert.deepEqual(syncScoped.sessions.map((each) => each.tier), ["now", "week"], "this build's scope reaches the catalog")
  assert.deepEqual(await ask({ id: 90, op: "sync-scope", scope: { sessions: [session("day"), session("month")], paused: true } }), { id: 90, ok: true, result: null })
  assert.deepEqual(syncScoped.sessions.map((each) => each.tier), ["day", "week"], "an earlier build's month is read as the week, the oldest tier this one keeps")
  // Answered, not left to time out: `ask` gives up on a request the reader never answers.
  const refused = await ask({ id: 91, op: "sync-scope", scope: { sessions: "every one" } })
  assert.equal(refused.id, 91)
  assert.equal(refused.ok, false)
  assert.match(refused.error, /couldn't read this sync-scope request/)
  await assert.rejects(client.scopeSync({ sessions: "every one", paused: false }), /couldn't read this sync-scope request/, "a client hears the refusal as its request's error")
  // A refusal says which check failed, not a guess: a credential past the link's limit is named, its value never said; only
  // an op this build doesn't know is put down to another build.
  const credential = `Bearer ${"c".repeat(8_200)}`
  const tooLong = await ask({ id: 93, op: "copies", link: { id: "l", base: "https://gateway.example/v1/records", authorization: credential } })
  assert.match(tooLong.error, /couldn't read this copies request: link\.authorization: Too big/)
  assert.doesNotMatch(tooLong.error, /another Mako build|cccc/)
  assert.match((await ask({ id: 94, op: "fetch-everything" })).error, /couldn't read this fetch-everything request: this build has no such request: it comes from another Mako build/)
  assert.match((await ask({ id: 95, op: "open" })).error, /couldn't read this open request: its arguments don't read/)
  const status = await ask({ id: 92, op: "sync-status" })
  // The status as a build of the 30-day window reads it: all four tiers required.
  const earlier = CatalogSyncStatusSchema.extend({ tiers: z.object({ now: TierCountSchema, day: TierCountSchema, week: TierCountSchema, month: TierCountSchema }) })
  assert.ok(earlier.safeParse(status.result).success, "an earlier build's host reads the status: its month is there, empty")
  assert.equal(status.result.tiers.month.sessions, 0)
  assert.deepEqual(Object.keys((await client.syncStatus()).tiers), ["now", "day", "week"], "this build reads only its own tiers")
}
const oversized = createConnection(socketPath)
await new Promise((resolve, reject) => {
  oversized.once("connect", resolve)
  oversized.once("error", reject)
})
const rejected = new Promise((resolve) => oversized.once("close", resolve))
oversized.write("x".repeat(1024 * 1024 + 1))
await rejected
client.close()
await new Promise((resolve, reject) =>
  server.close((error) => (error ? reject(error) : resolve()))
)
// The claim is a lock the kernel holds and drops with the reader (macOS keeps
// `<socket>.lock` and locks it with O_EXLOCK; it is never removed), so what
// a closed reader must leave is a claim the next one can take.
const restarted = await serveCatalog(catalog, socketPath)
await new Promise((resolve, reject) =>
  restarted.close((error) => (error ? reject(error) : resolve()))
)
const racePath = join(root, "race.sock")
const raced = await Promise.allSettled([
  serveCatalog(catalog, racePath),
  serveCatalog(catalog, racePath),
])
const winner = raced.find((result) => result.status === "fulfilled")
assert.equal(raced.filter((result) => result.status === "fulfilled").length, 1)
assert.ok(winner)
const retiring = await connectDaemon(racePath)
const retired = new Promise((resolve) => winner.value.once("close", resolve))
await retiring.retire()
await assert.rejects(connectDaemon(racePath, 200))
await retired
// A retired reader's claim is free for the next (the lock file stays; the kernel dropped its lock).
const reclaimed = await serveCatalog(catalog, racePath)
await new Promise((resolve, reject) => reclaimed.close((error) => (error ? reject(error) : resolve())))
// A client that never asks for a list must not keep a failed reader alive or its successor out.
{
  const discovery = Promise.withResolvers()
  const failed = await serveCatalog(catalog, socketPath, undefined, { discovery: discovery.promise })
  const idle = await connectDaemon(socketPath, 500)
  const left = new Promise((resolve) => idle.onClose(resolve))
  const closed = once(failed, "close", { signal: AbortSignal.timeout(5_000) })
  try {
    discovery.reject(new Error("discovery failed"))
    await closed
    await left
    await assert.rejects(idle.refresh(), /went away/, "a dead link rejects even a request made after close")
  } finally {
    idle.close()
    if (failed.listening) failed.close()
  }
  const successor = await serveCatalog(catalog, socketPath)
  const stopped = once(successor, "close")
  successor.close()
  await stopped
}

// Let the real Windows proof finish after the daemon client's deadline. On Unix the random pipe name is a
// relative socket path in this fixture, and only the initial choice of transport sees a Windows platform.
{
  const cwd = process.cwd()
  const local = process.env.LOCALAPPDATA
  const platform = Object.getOwnPropertyDescriptor(process, "platform")
  const family = String.raw`\\.\pipe\mako-test-reader`
  const drawn = drawFamilyPipe(family)
  const listener = createServer({ pauseOnConnect: true })
  let socket
  try {
    process.chdir(root)
    process.env.LOCALAPPDATA = root
    publishFamilyPipe(family, drawn)
    listener.listen(drawn.pipe)
    await once(listener, "listening")
    const incoming = once(listener, "connection", { signal: AbortSignal.timeout(5_000) })
    Object.defineProperty(process, "platform", { value: "win32" })
    const refused = assert.rejects(connectDaemon(family, 50), /did not answer/)
    Object.defineProperty(process, "platform", platform)
    const [accepted] = await incoming
    socket = accepted
    await refused
    const closed = once(socket, "close", { signal: AbortSignal.timeout(5_000) })
    const proof = createServer()
    requireProof(proof, () => drawn.proof)
    const proved = once(proof, "connection", { signal: AbortSignal.timeout(5_000) })
    proof.emit("connection", socket)
    await proved
    socket.resume()
    await closed
  } finally {
    Object.defineProperty(process, "platform", platform)
    if (local === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = local
    socket?.destroy()
    listener.close()
    process.chdir(cwd)
  }
}
await rm(root, { recursive: true, force: true })

// The same protocol over a MessageChannel: what a host uses to reach the
// catalog on its own worker thread. Frames arrive whole, so the large thread
// costs one message, and closing either end closes the other.
let portMs
{
  const channel = new MessageChannel()
  const served = serveCatalogOnPort(catalog, channel.port2, { memoryGuard: false })
  const over = await connectDaemonPort(channel.port1, 500)
  assert.equal(over.stats.pid, process.pid)
  assert.deepEqual(await over.open(thread.ref.path), thread)
  catalog.open = async () => ({ ref: thread.ref, entries: [{ kind: "user", text: "an earlier build's message" }] })
  // The request's own timeout would say it timed out, 30 s on.
  await assert.rejects(over.open(thread.ref.path), /open reply doesn't match this build's schema/, "a reply this build can't read fails at once, not at the request's timeout")
  catalog.open = async () => large
  const post = channel.port2.postMessage.bind(channel.port2)
  let posted = 0
  channel.port2.postMessage = (value) => {
    posted++
    post(value)
  }
  const back = await over.open(thread.ref.path)
  channel.port2.postMessage = post
  assert.equal(back.entries.length, 120)
  assert.equal(back.entries[119].text, large.entries[119].text)
  assert.equal(posted, 1, `the ${(largeBytes / 1e6).toFixed(1)} MB thread crossed the port as one message`)
  const portGrowth = await growth((path) => over.open(path))
  assert.ok(portGrowth.ratio < 10 ** 1.5, `${(largeBytes / 1e6).toFixed(1)} MB took ${portGrowth.ratio.toFixed(1)} times a tenth of it over the port`)
  portMs = portGrowth.ms
  const live = new Promise((resolve) => {
    over.onEvent((event) => {
      if (event.event === "entries") resolve(event)
    })
  })
  await over.follow(thread.ref.path, 0)
  deliverEntries?.([{ type: "text", text: "Port" }], false)
  assert.equal((await live).entries[0].text, "Port")
  await over.watchWrites("/watched-over-the-port")
  assert.ok(writeWatches.has("/watched-over-the-port"))
  const serverClosed = new Promise((resolve) => served.onClose(resolve))
  const clientClosed = new Promise((resolve) => over.onClose(resolve))
  over.close()
  await Promise.all([serverClosed, clientClosed])
  assert.equal(deliverEntries, undefined, "closing the port unfollows")
  assert.equal(writeWatches.has("/watched-over-the-port"), false, "and ends its watches")
  await assert.rejects(over.refresh(), /went away/, "a closed port rejects new requests too")

  // A port that crosses into a real worker thread: retire from the client
  // side stops the service and closes the port.
  const across = new MessageChannel()
  const worker = new Worker(
    new URL("./daemon-port-worker.mjs", import.meta.url),
    { workerData: { port: across.port2 }, transferList: [across.port2] }
  )
  const exited = new Promise((resolve) => worker.once("exit", resolve))
  const remote = await connectDaemonPort(across.port1, 2_000)
  assert.equal((await remote.list()).length, 1)
  assert.equal((await remote.open("/remote")).entries[0].text, "from the worker")
  await remote.retire()
  assert.equal(await exited, 0)
}

console.log(`Daemon checks clean: locking, frame bounds, restart, long reads, live broadcasts and the worker port verified; a ${(largeBytes / 1e6).toFixed(1)} MB thread crossed the socket in ${socketGrowth.ms.toFixed(0)} ms of CPU (${socketGrowth.ratio.toFixed(1)} times a tenth of it) and the port in ${portMs.toFixed(0)} ms.`)
