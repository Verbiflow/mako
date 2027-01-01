import { tsImport } from "tsx/esm/api"
const { registeredHarnessIds } = await tsImport(
  "./registered-harnesses.ts",
  import.meta.url
)
const { HostJobs } = await tsImport("@mako/host/base/host-jobs", import.meta.url)
const { ThreadStore } = await tsImport("@mako/host/threads/store", import.meta.url)
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { randomUUID } from "node:crypto"
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { setImmediate as tick } from "node:timers/promises"
import { build } from "esbuild"

// Exercise the production threads owner; hold only its external startup/transport boundaries.
const root = await mkdtemp(join(tmpdir(), "mako-catalog-readiness-"))
const deferred = () => Promise.withResolvers()
const state = {
  root,
  lineage: deferred(),
  workers: [],
  clients: [],
  catalogs: [],
  reads: [],
  events: [],
  scan: deferred(),
  prepare: Promise.resolve(),
  daemonEnabled: false,
  sharedEnabled: false,
  list: null,
}
globalThis.__catalogReadinessTest = state
class Client {
  events = new Set()
  closes = new Set()
  closed = false
  stats = { pid: process.pid }
  onEvent(fn) {
    this.events.add(fn)
    return () => this.events.delete(fn)
  }
  onClose(fn) {
    this.closes.add(fn)
    return () => this.closes.delete(fn)
  }
  async list(_filter, onSnapshot) {
    const refs = state.list ? await state.list.promise : []
    onSnapshot?.(refs)
    return refs
  }
  async saved() {
    return state.saved ?? []
  }
  async refresh() {
    return this.stats
  }
  async page(path) {
    state.reads.push(path)
    return path === "missing"
      ? null
      : {
          ref: { harness: path, path, nativeId: path },
          entries: [],
          start: 0,
          total: 0,
          hasEarlier: false,
        }
  }
  async open(path) {
    return this.page(path)
  }
  async entry(path, id) {
    state.reads.push(path)
    return { type: "text", id, text: path }
  }
  async follow(path) {
    state.reads.push(`follow:${path}`)
  }
  async unfollow(path) {
    state.reads.push(`unfollow:${path}`)
  }
  close() {
    if (this.closed) return
    this.closed = true
    for (const fn of this.closes) fn()
  }
}
state.connect = async () => {
  const client = new Client()
  state.clients.push(client)
  return client
}
state.catalog = () => {
  const client = new Client()
  client.prepare = () => state.prepare
  client.scan = () => state.scan.promise
  client.list = () => []
  client.startWatching = () => {
    state.reads.push("watch")
  }
  client.stop = () => {
    client.closed = true
  }
  state.catalogs.push(client)
  return client
}
state.Worker = class extends EventEmitter {
  constructor(entry, options) {
    super()
    state.workers.push(this)
    // A worker asked to stop through its stop port (`StoppableWorker`) ends itself, as `exitWhenStopped` does; at once, as
    // this stand-in's `terminate()` does.
    const stop = options?.workerData?.makoStopPort
    if (stop) stop.exit = () => this.emit("exit", 0)
  }
  async terminate() {
    this.emit("exit", 0)
    return 0
  }
}
const mocks = {
  "./catalog-connection.js": `export const connectOnDemandCatalog = async (_signal, options) => {
    const s = globalThis.__catalogReadinessTest
    if (!s.sharedEnabled) return null
    if (s.connecting) {
      options.onStart()
      await s.connecting.promise
    }
    return s.connect()
  };`,
  "node:worker_threads": `export class MessagePort {}
    export class MessageChannel { port2 = new MessagePort(); port1 = { close() {}, postMessage: () => this.port2.exit?.() } }
    export const workerData = undefined; export const Worker = globalThis.__catalogReadinessTest.Worker;`,
  "@mako/sessions": `const s = globalThis.__catalogReadinessTest;
    export const savedNativeRows = async identity => s.preview(identity);
    export const connectDaemonPort = () => s.connect();
    export const defaultCatalog = () => s.catalog();
    export const PROTOCOL_VERSION = 31; export const threadIdentity = ref => ref.path;
    export const connectDaemon = () => s.connect();
    export const daemonSocketPath = () => '/fixture/syncd.sock';
    export const onDemandCatalogPaths = () => ({ socket: '/fixture/reader.sock' });
    export const daemonMemoryUnsafe = () => false;
    export const MAX_DAEMON_RSS = 1024 * 1024 * 1024;
    export { buildTranscript, transcriptNote, writeTranscript } from ${JSON.stringify(fileURLToPath(new URL("../packages/sessions/dist/transcript-builder.js", import.meta.url)))};
    export const makoViews = () => '';
    export { VIEWER_PAGE, contextFreeTitle } from ${JSON.stringify(fileURLToPath(new URL("../packages/sessions/dist/format.js", import.meta.url)))};
    export { ChildSidecars, toolIdsOf } from ${JSON.stringify(fileURLToPath(new URL("../packages/sessions/dist/child-sidecars.js", import.meta.url)))};`,
  "./daemon-login.js": `export const daemonLoginEnabled = async () => globalThis.__catalogReadinessTest.daemonEnabled;
    export const daemonLoginOwner = () => false; export const daemonLoginProcess = async () => null;
    export const daemonScript = () => ''; export const refreshDaemonLoginJob = async () => {};
    export const setDaemonLogin = async () => {};`,
  "./daemon-vintage.js": `export const daemonIsForeign = () => false; export const retireForeignDaemon = async () => true;`,
}
try {
  const outfile = join(root, "threads.mjs")
  await build({
    entryPoints: ["packages/host/src/threads/catalog.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    plugins: [
      {
        name: "catalog-boundaries",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) =>
            args.path in mocks
              ? { path: args.path, namespace: "fake" }
              : undefined
          )
          b.onLoad({ filter: /.*/, namespace: "fake" }, (args) => ({
            contents: mocks[args.path],
            loader: "js",
            resolveDir: fileURLToPath(new URL("..", import.meta.url)),
          }))
        },
      },
    ],
  })
  const { threadCatalog } = await import(pathToFileURL(outfile).href)
  const { pagedThread } = await import("@mako/sessions/paged-thread")

  // A whole read from another process comes a page at a time, newest first,
  // every page of one decode: a session that moves while it's read is read
  // again, and one that keeps moving is opened whole.
  {
    const sessionOf = (total, bytes) => ({ total, bytes, entries: Array.from({ length: total }, (_, index) => ({ type: "text", id: `e${index}`, text: `${bytes}:${index}` })) })
    const reader = (sessions) => {
      const calls = []
      let session = sessions.shift()
      return {
        calls,
        async page(path, before, _limit, options) {
          calls.push(before ?? "newest")
          assert.equal(options.maxChars, 4 * 1024 * 1024, "a page of a whole read is bounded by its content")
          if (before !== undefined && sessions.length) session = sessions.shift()
          const end = Math.min(before ?? session.total, session.total)
          const start = Math.max(0, end - 3)
          return { ref: { harness: "codex", path, nativeId: path, bytes: session.bytes }, entries: session.entries.slice(start, end), start, total: session.total, hasEarlier: start > 0 }
        },
        async open(path) {
          calls.push("open")
          return { ref: { harness: "codex", path, nativeId: path, bytes: session.bytes }, entries: session.entries }
        },
      }
    }
    const steady = reader([sessionOf(8, 1)])
    assert.deepEqual((await pagedThread(steady, "a")).entries, sessionOf(8, 1).entries)
    assert.deepEqual(steady.calls, ["newest", 5, 2], "newest first, each page before the last")
    const moved = reader([sessionOf(8, 1), sessionOf(9, 2), sessionOf(9, 2)])
    assert.deepEqual((await pagedThread(moved, "a")).entries, sessionOf(9, 2).entries, "a session that moved is read again, whole")
    assert.deepEqual(moved.calls, ["newest", 5, "newest", 6, 3])
    const moving = reader([sessionOf(8, 1), sessionOf(9, 2), sessionOf(9, 3), sessionOf(10, 4)])
    assert.deepEqual((await pagedThread(moving, "a")).entries, sessionOf(10, 4).entries)
    assert.equal(moving.calls.at(-1), "open", "one that keeps moving is opened whole")
  }
  const probes = []
  const deps = {
    dataRoot: root,
    userRoot: root,
    isolated: false,
    app: { appRoot: root, packaged: false, version: "0.0.1", build: {} },
    sessionMemory: null,
    threadStore: null,
    worktreeOrigins: { of: () => undefined },
    lineage: { load: () => state.lineage.promise, annotate: (ref) => ref },
    harnesses: { label: (harness) => harness, processProbes: () => probes },
    readFile: () => { throw new Error("Catalog readiness must not read preview files") },
    catalogIdentity: async () => "catalog-readiness",
    jobs: new HostJobs(),
    readOnly: false,
    emit: (event) => state.events.push(event),
  }
  const threads = threadCatalog(deps)
  const install = () => threads.start()
  const listening = async () => {
    await tick()
    state.workers
      .at(-1)
      .emit("message", { type: "listening", sessions: 0, prepareMs: 0 })
    await tick()
  }
  install()
  let settled = false
  const pending = threads.page("codex").finally(() => {
    settled = true
  })
  await tick()
  assert.equal(
    settled,
    false,
    "A read before catalog startup must wait, never report missing history"
  )
  assert.equal(threads.ready(), false)
  state.lineage.resolve()
  await listening()
  assert.equal((await pending).ref.harness, "codex")
  assert.equal(threads.ready(), true)
  assert.equal(
    await threads.page("missing"),
    null,
    "A ready reader still reports an actually absent source"
  )
  threads.stop()

  // The reader is shared by every harness, including extensions not in today's registry.
  state.lineage = deferred()
  state.list = deferred()
  let reading = deferred()
  probes.push({ provider: "codex", pollIntervalMs: 1, probe: () => reading.promise })
  install()
  probes.length = 0
  const providers = [...registeredHarnessIds(), "future-provider"]
  const pages = providers.map((provider) => threads.page(provider))
  const opened = threads.open("claude")
  const entry = threads.entry("devin", "@0")
  threads.follow("stale-view", 0)
  threads.follow("current-view", 0)
  state.lineage.resolve()
  await listening()
  assert.deepEqual(
    (await Promise.all(pages)).map((page) => page.ref.harness),
    providers
  )
  assert.equal((await opened).ref.harness, "claude")
  assert.deepEqual(await entry, { type: "text", id: "@0", text: "devin" })
  assert.ok(state.reads.includes("follow:current-view"))
  assert.ok(!state.reads.includes("follow:stale-view"))
  assert.equal(
    threads.ready(),
    false,
    "known paths do not wait for full discovery"
  )
  const client = state.clients.at(-1)
  for (const listener of client.events) {
    listener({
      event: "entries",
      path: "current-view",
      entries: [{ type: "user", text: "during discovery" }],
      replace: false,
    })
    listener({
      event: "updated",
      ref: { harness: "codex", path: "updated", title: "new" },
    })
    listener({ event: "removed", path: "removed" })
  }
  assert.ok(
    state.events.some(
      (e) => e.type === "thread-entries" && e.path === "current-view"
    ),
    "follow delivery is independent of list hydration"
  )
  state.list.resolve([
    { harness: "codex", path: "updated", title: "newest snapshot" },
    ...Array.from({ length: 601 }, (_, index) => ({ harness: "other", nativeId: String(index), path: "other-" + index })),
    { harness: "other", nativeId: "old", identity: "older-store", path: "old" },
  ])
  await tick()
  assert.equal(threads.ready(), true)
  assert.equal(
    threads.list().find((ref) => ref.path === "updated").title,
    "newest snapshot"
  )
  // Drive the real catalog through its probe boundary. A keyed read must follow each replacement of the map.
  const keyed = threads.activityFor
  assert.equal(keyed("updated"), undefined)
  for (const status of ["active", "needs-input", "open", undefined]) {
    const changed = deferred()
    const unsubscribe = threads.subscribe(event => {
      if (event.type === "thread-activity" && event.path === "updated") changed.resolve()
    })
    const timeout = setTimeout(() => changed.reject(new Error("Missing activity transition")), 5000)
    try {
      reading.resolve({ kind: "available", sessions: status ? [{ path: "updated", status }] : [] })
      reading = deferred()
      await changed.promise
      assert.equal(keyed("updated")?.status, status)
      assert.equal(keyed("updated"), threads.activity().updated)
      assert.equal(keyed("other-0"), undefined)
    } finally {
      clearTimeout(timeout)
      unsubscribe()
    }
  }
  assert.ok(!threads.list().some((ref) => ref.path === "removed"))
  assert.ok(!threads.list({ harness: "other" }).some((ref) => ref.path === "old"))
  assert.equal(threads.referenceRows("other", "older-store")[0].path, "old", "exact identities past the rail cap still count")
  assert.equal(threads.referenceRows("other", "old")[0].identity, "older-store")
  // Another Mako on this Mac lists this Mac's own sessions too: the catalog says which it keeps, by harness, native ID
  // and folder, in step with each row it hears.
  assert.equal(threads.keepsNative("claude", "0b7e", "/Users/ana/api"), false, "a session the catalog hasn't heard of isn't kept here")
  for (const listener of client.events) listener({ event: "updated", ref: { harness: "claude", nativeId: "0b7e", path: "/claude/0b7e.jsonl", cwd: "/Users/ana/api", title: "Retry" } })
  assert.equal(threads.keepsNative("claude", "0b7e", "/Users/ana/api"), true, "one it heard of is, at once")
  assert.equal(threads.keepsNative("claude", "0b7e", "/Users/bo/api"), false, "the same ID in another folder is another computer's")
  for (const listener of client.events) listener({ event: "removed", path: "/claude/0b7e.jsonl" })
  assert.equal(threads.keepsNative("claude", "0b7e", "/Users/ana/api"), false, "and once it's gone, it isn't")
  state.list = null

  // Losing the worker temporarily removes the reader; requests share its one restart.
  const workersBefore = state.workers.length
  state.clients.at(-1).close()
  const recovering = threads.page("opencode")
  await tick()
  assert.equal(state.workers.length, workersBefore + 1)
  await listening()
  assert.equal((await recovering).ref.harness, "opencode")

  // The fallback also serves known paths while discovery remains incomplete.
  state.scan = deferred()
  state.clients.at(-1).close()
  let fallbackSettled = false
  const fallback = threads.page("grok").finally(() => {
    fallbackSettled = true
  })
  await tick()
  assert.equal(threads.ready(), false)
  assert.equal(fallbackSettled, true)
  state.scan.resolve([])
  assert.equal((await fallback).ref.harness, "grok")
  await tick()
  assert.equal(threads.ready(), true)
  threads.stop()

  // A lost reader's delayed list cannot erase its replacement in the same lifetime.
  state.list = deferred()
  install()
  await listening()
  assert.equal((await threads.page("codex")).ref.harness, "codex")
  const lostList = state.list
  state.list = null
  state.clients.at(-1).close()
  await listening()
  assert.equal(threads.ready(), true)
  lostList.resolve([{ harness: "codex", path: "lost-reader" }])
  await tick()
  assert.ok(!threads.list().some((ref) => ref.path === "lost-reader"))
  assert.equal(threads.ready(), true)
  threads.stop()

  // Failed initialization is an error, including for subsequent reads; not absent history.
  state.lineage = deferred()
  install()
  const failed = assert.rejects(
    threads.page("claude"),
    /fixture lineage failed/
  )
  state.lineage.reject(new Error("fixture lineage failed"))
  await failed
  await assert.rejects(threads.page("codex"), /fixture lineage failed/)
  assert.equal(threads.ready(), false)
  threads.stop()

  // Stop settles waiters before a held operation finishes. Its late completion cannot install.
  state.lineage = deferred()
  install()
  const stopped = assert.rejects(threads.page("cursor"), /reader stopped/)
  await tick()
  const staleLineage = state.lineage
  const beforeStop = state.workers.length
  threads.stop()
  await stopped
  state.lineage = deferred()
  install()
  staleLineage.resolve()
  await tick()
  assert.equal(state.workers.length, beforeStop)
  assert.equal(threads.ready(), false)
  state.lineage.resolve()
  await listening()
  assert.equal((await threads.page("devin")).ref.harness, "devin")
  threads.stop()

  // Stop while the worker itself is starting must not trigger an in-process fallback.
  install()
  const workerStopped = assert.rejects(
    threads.page("codex"),
    /reader stopped/
  )
  await tick()
  const catalogsBefore = state.catalogs.length
  threads.stop()
  await workerStopped
  await tick()
  assert.equal(state.catalogs.length, catalogsBefore)
  assert.equal(threads.ready(), false)

  // Stop during a fallback scan; a late scan result cannot publish or restart watchers.
  state.scan = deferred()
  install()
  const scanRead = threads.page("codex")
  await tick()
  state.workers
    .at(-1)
    .emit("message", { type: "failed", message: "fixture worker failure" })
  await tick()
  const watches = state.reads.filter((value) => value === "watch").length
  threads.stop()
  assert.equal((await scanRead).ref.harness, "codex")
  state.scan.resolve([])
  await tick()
  assert.equal(threads.ready(), false)
  assert.equal(state.catalogs.at(-1).closed, true)
  assert.equal(state.reads.filter((value) => value === "watch").length, watches)
  // Failed discovery does not turn a working known-path reader into missing history.
  state.scan = deferred()
  install()
  const brokenScan = threads.page("claude")
  await tick()
  state.workers
    .at(-1)
    .emit("message", { type: "failed", message: "fixture worker failure" })
  await tick()
  state.scan.reject(new Error("fixture scan failed"))
  assert.equal((await brokenScan).ref.harness, "claude")
  await tick()
  assert.equal(threads.ready(), false)
  assert.equal(state.catalogs.at(-1).closed, false)
  assert.ok(
    state.events.some(
      // The scan's own words are the host log's (#761); the person is told the one thing that fixes it.
      (e) => e.type === "notice" && e.message === "Your Threads couldn't be read." && e.action?.does === "restart"
    )
  )
  threads.stop()

  // Preparation failure still rejects known-path reads and closes the failed reader.
  const preparation = deferred()
  state.prepare = preparation.promise
  install()
  const brokenPrepare = assert.rejects(
    threads.page("codex"),
    /fixture preparation failed/
  )
  await tick()
  state.workers
    .at(-1)
    .emit("message", { type: "failed", message: "fixture worker failure" })
  await tick()
  preparation.reject(new Error("fixture preparation failed"))
  await brokenPrepare
  assert.equal(state.catalogs.at(-1).closed, true)
  threads.stop()
  state.prepare = Promise.resolve()

  // A detached daemon is not ready until its initial list is adopted.
  state.daemonEnabled = true
  state.list = deferred()
  install()
  const daemonRead = threads.page("devin")
  await tick()
  assert.equal(threads.ready(), false)
  assert.equal((await daemonRead).ref.harness, "devin")
  state.list.resolve([])
  await tick()
  assert.equal(threads.ready(), true)
  state.list = null
  state.clients.at(-1).close()
  const reconnectRead = threads.page("claude")
  await listening()
  assert.equal((await reconnectRead).ref.harness, "claude")
  threads.stop()

  // A daemon still decoding a large session answers its ping, and the open
  // stays with it rather than decode the session twice. One that doesn't
  // answer is stuck, and the session is read here.
  install()
  assert.equal((await threads.page("codex")).ref.harness, "codex")
  const decodingDaemon = state.clients.at(-1)
  const decoding = deferred()
  const served = decodingDaemon.page.bind(decodingDaemon)
  decodingDaemon.page = (path) => (path === "large" ? decoding.promise : served(path))
  const catalogsBeforeOpen = state.catalogs.length
  const waited = threads.open("large")
  await new Promise((resolve) => setTimeout(resolve, 1200))
  assert.equal(state.catalogs.length, catalogsBeforeOpen, "a daemon that answers keeps the open")
  decoding.resolve({ ref: { harness: "codex", path: "large", nativeId: "large" }, entries: [], start: 0, total: 0, hasEarlier: false })
  assert.equal((await waited).ref.path, "large")
  decodingDaemon.page = () => new Promise(() => {})
  decodingDaemon.refresh = () => new Promise(() => {})
  assert.equal((await threads.open("stuck")).ref.path, "stuck")
  assert.equal(state.catalogs.length, catalogsBeforeOpen + 1, "one that doesn't is read here")
  threads.stop()

  // A list reply from an older lifetime cannot erase a replacement catalog.
  state.list = deferred()
  install()
  const staleDaemon = threads.page("codex")
  await tick()
  const oldList = state.list
  const oldClient = state.clients.at(-1)
  threads.stop()
  assert.equal((await staleDaemon).ref.harness, "codex")
  state.list = null
  install()
  await threads.page("new-catalog")
  oldList.resolve([{ harness: "codex", path: "old-catalog" }])
  await tick()
  assert.equal(oldClient.closed, true)
  assert.ok(!threads.list().some((ref) => ref.path === "old-catalog"))
  assert.equal(threads.ready(), true)
  threads.stop()

  // A reader's saved list draws the rail while its discovery runs. Only its list makes the catalog ready, and replaces
  // what was drawn: a session deleted since the last run goes, one made since comes.
  state.list = deferred()
  state.saved = [{ harness: "codex", path: "saved-last-run" }, { harness: "codex", path: "deleted-since" }]
  install()
  await threads.page("drawn-early")
  await tick()
  assert.deepEqual(threads.list().map((ref) => ref.path).sort(), ["deleted-since", "saved-last-run"], "the last run's list is drawn at once")
  assert.equal(threads.ready(), false, "and is not taken for discovered")
  state.list.resolve([{ harness: "codex", path: "saved-last-run" }, { harness: "codex", path: "made-since" }])
  await tick()
  assert.equal(threads.ready(), true)
  assert.deepEqual(threads.list().map((ref) => ref.path).sort(), ["made-since", "saved-last-run"], "the discovered list replaces it whole")
  state.saved = undefined
  state.list = null
  threads.stop()

  // Login opt-out still shares an on-demand reader; disconnection recovers once.
  state.daemonEnabled = false
  state.sharedEnabled = true
  state.list = deferred()
  const workerCount = state.workers.length
  install()
  assert.equal((await threads.page("cursor")).ref.harness, "cursor")
  assert.equal(threads.ready(), false)
  assert.equal(state.workers.length, workerCount)
  threads.follow("cursor", 10)
  const shared = state.clients.at(-1)
  const staleSharedList = state.list
  state.list = null
  shared.close()
  const recovered = await Promise.all(
    providers.map((provider) => threads.page(provider))
  )
  assert.deepEqual(
    recovered.map((page) => page.ref.harness),
    providers
  )
  assert.equal(state.clients.at(-1).closed, false)
  assert.ok(
    state.events.some(
      (event) => event.type === "thread-reader-reset" && event.path === "cursor"
    ),
    "selected view must refresh before following a replacement reader"
  )
  assert.equal(state.workers.length, workerCount)
  staleSharedList.resolve([{ harness: "codex", path: "stale-shared-reader" }])
  await tick()
  assert.ok(
    !threads.list().some((ref) => ref.path === "stale-shared-reader")
  )
  assert.equal(threads.ready(), true)
  threads.stop()
  assert.equal(state.clients.at(-1).closed, true)
  await tick()
  assert.equal(
    state.workers.length,
    workerCount,
    "stop does not start another reader"
  )

  // The on-demand reader is still starting. Only the display may use its cache, and only in this lifetime.
  {
    const store = new ThreadStore(join(root, "preview.sqlite"))
    const service = threadCatalog({ ...deps, threadStore: store })
    const recent = { harness: "codex", path: "/fixture/recent", nativeId: "recent" }
    const unknown = { ...recent, path: "/fixture/unknown", nativeId: "unknown" }
    const placed = store.place(recent, { kind: "service", name: "catalog" })
    const identities = []
    state.preview = (identity) => { identities.push(identity); return [recent, unknown] }
    state.connecting = deferred()
    state.list = deferred()
    try {
      service.start()
      await tick()
      assert.deepEqual(identities, ["catalog-readiness"])
      assert.equal(service.ready(), false)
      assert.deepEqual(service.list(), [], "sync and lookups cannot see preview rows")
      assert.deepEqual(service.rail().map(row => row.threadId), [placed.thread])
      assert.deepEqual(service.rail({ harness: "claude" }), [])
      assert.equal(store.placedThread(unknown), undefined, "a stale row cannot create a Thread")
      state.saved = [{ ...recent, path: "/fixture/new", nativeId: "new" }]
      state.connecting.resolve()
      await tick()
      assert.deepEqual(service.rail().map(row => row.nativeId), ["new"])
      assert.equal(service.ready(), false)
      state.list.resolve([])
      await tick()
      assert.equal(service.ready(), true)
      assert.deepEqual(service.rail(), [], "an empty discovery removes every preview row")
    } finally {
      service.stop()
      store.close()
      state.connecting.resolve()
      state.connecting = state.saved = state.list = state.preview = undefined
    }
  }

  // Retention sees placed rows beyond the sidebar and never creates a placement to qualify one.
  {
    const store = new ThreadStore(join(root, "retention-window.sqlite"))
    const older = { harness: "fixture", nativeId: "old", path: "/fixture/old", updatedAt: "2026-01-01T00:00:00Z" }
    const placed = store.place(older, { kind: "service", name: "catalog" })
    const recent = Array.from({ length: 601 }, (_, i) => ({ harness: "fixture", nativeId: String(i), path: "/fixture/" + i, updatedAt: "2026-12-01T00:00:00Z" }))
    const service = threadCatalog({ ...deps, threadStore: store })
    state.list = deferred()
    service.start()
    await tick()
    try {
      assert.deepEqual(service.retentionRows(), [])
      state.list.resolve([...recent, older])
      await tick()
      const prior = store.placedAlready(recent).size
      const found = service.retentionRows().find(row => row.path === older.path)
      assert.equal(found?.threadId, placed.thread)
      assert.equal(found?.sessionId, placed.session)
      assert.equal(store.placedAlready(recent).size, prior)
      assert.equal(service.list().some(row => row.path === older.path), false)
    } finally { service.stop(); store.close(); state.list = null }
  }

  // A journal can become recent without writing its older native siblings or Fin.
  {
    const store = new ThreadStore(join(root, "report-window.sqlite"))
    const actor = { kind: "service", name: "catalog" }
    const at = Date.parse("2026-11-08T02:30:00Z")
    const ref = (id, time) => ({ harness: "fixture", nativeId: id, path: `/fixture/${id}`, cwd: "/fixture/project", updatedAt: new Date(time).toISOString() })
    const older = ref("older", at - 1)
    const child = ref("child", at - 1)
    const single = ref("single", at - 1)
    const sameInstant = { ...ref("offset", at), updatedAt: "2026-11-07T18:30:00-08:00" }
    const parent = store.place(older, actor)
    store.createSession({ operationId: randomUUID(), thread: parent.thread, actor })
    const fin = store.place(child, actor)
    store.keepEdge({ child: fin.thread, parent: parent.thread, parentSession: parent.session, name: "child", role: "worker", origin: "started", asked: { brief: { objective: "Fixture" } }, op: randomUUID(), startedBy: actor, createdAt: 1 })
    let passes = 0
    const sessionMemory = {
      annotate: row => ({ ...row, accessMode: "plan" }),
      reportHolds: () => {
        passes++
        return row => ({ ...row, heldBy: "another host" })
      },
    }
    const service = threadCatalog({ ...deps, threadStore: store, sessionMemory })
    state.list = deferred()
    service.start()
    await tick()
    state.list.resolve([older, child, single, sameInstant])
    await tick()
    try {
      const paths = new Map()
      const selected = service.recent(new Date(at).toISOString(), paths)
      assert.deepEqual(selected.map(item => item.nativeId).sort(), ["child", "offset", "older"])
      assert.equal(paths.get("fixture\nsingle"), single.path, "an old native path is usable when its journal moves")
      assert.equal(passes, 1, "recent rows and older companions share one hold lookup")
      assert.ok(selected.every(row => row.heldBy === "another host" && !row.accessMode))
      const listed = service.list()
      assert.equal(listed.length, 4)
      assert.ok(listed.every(row => row.accessMode === "plan"))
    } finally { service.stop(); store.close(); state.list = null }
  }

  // Raw native history remains available to lifecycle/read owners, while
  // known internal reviews never become ordinary rows, even with an older
  // originless cached ref. Worker titles/roles and unknown origins remain.
  {
    const store = new ThreadStore(join(root, "internal-history.sqlite"))
    const actor = { kind: "service", name: "catalog" }
    const ref = (id, nativeAgent) => ({ harness: "codex", nativeId: id, path: `/fixture/${id}.jsonl`, cwd: "/fixture/project", title: id, updatedAt: new Date().toISOString(), ...nativeAgent && { nativeAgent } })
    const internal = ref("review", { kind: "internal-review", source: "guardian_review" })
    const old = ref("retained-review")
    const worker = ref("guardian-worker", { kind: "agent", role: "guardian" })
    const unknown = ref("unknown", { kind: "unknown", role: "future" })
    const parent = store.place(worker, actor)
    const child = store.place(old, actor)
    store.keepEdge({ child: child.thread, parent: parent.thread, parentSession: parent.session, name: "internal", role: "worker", origin: "discovered", asked: { brief: { objective: "Internal native review" }, harness: "codex" }, op: "discovered:codex:retained-review", startedBy: actor, createdAt: 1, run: { harness: "codex", nativeId: old.nativeId, device: store.deviceId, startedAt: 1, nativeAgent: internal.nativeAgent } })
    const retained = store.place(internal, actor)
    // A current metadata classification and one recovered from durable
    // history have the same ordinary-listing semantics.
    store.keepEdge({ child: retained.thread, parent: parent.thread, parentSession: parent.session, name: "other-internal", role: "worker", origin: "discovered", asked: { brief: { objective: "Internal native review" }, harness: "codex" }, op: "discovered:codex:review", startedBy: actor, createdAt: 1, run: { harness: "codex", nativeId: internal.nativeId, device: store.deviceId, startedAt: 1, nativeAgent: internal.nativeAgent } })
    const raw = [internal, old, worker, unknown]
    const service = threadCatalog({ ...deps, threadStore: store })
    state.list = deferred()
    service.start()
    await tick()
    const reader = state.clients.at(-1)
    reader.page = async path => ({ ref: raw.find(ref => ref.path === path), entries: [], start: 0, total: 0, hasEarlier: false })
    state.list.resolve(raw)
    await tick()
    try {
      assert.deepEqual(service.rail().map(ref => ref.nativeId).sort(), [unknown.nativeId, worker.nativeId].sort(), "fresh and persisted internal identities stay out of the rail")
      assert.equal(service.list().length, 4, "native catalog history is retained for lifecycle owners")
      assert.equal((await service.readRef(old.path)).nativeAgent.kind, "internal-review", "an originless historical read inherits its confirmed identity")
      assert.equal((await service.viewPage(internal.path)).ref.nativeAgent.kind, "internal-review", "viewer read keeps metadata for graceful stale-tab handling")
      for (const listener of reader.events) listener({ event: "updated", ref: old })
      assert.equal(state.events.findLast(event => event.type === "thread-ref" && event.ref.path === old.path).ref.nativeAgent.kind, "internal-review", "an originless event cannot restore a known internal row")
      assert.ok(!service.rail().some(ref => ref.path === old.path))
      console.log("Catalog internal-review projection: retained history, stale refs/events, worker and unknown-source controls passed")
    } finally { service.stop(); store.close(); state.list = null }
  }

  // A reference can be prepared on one host, read on another, and reused after
  // the Session moved again without the native transcript changing at all.
  {
    const { referenceItems } = await import("@mako/sessions/thread-references")
    const { writeMessage, readMessage } = await import("@mako/sessions/context-wire")
    const mac = new ThreadStore(join(root, "mac.sqlite"))
    const cloud = new ThreadStore(join(root, "cloud.sqlite"), { self: { kind: "cloud", runtime: randomUUID() } })
    const windows = new ThreadStore(join(root, "windows.sqlite"))
    const actor = { kind: "service", name: "handoff" }
    const ref = { harness: "codex", nativeId: "first", title: "Original", path: join(root, "record"), cwd: "/Users/someone/project", revision: "a" }
    const first = mac.place(ref, actor)
    const thread = first.thread
    mac.attachWorktree({ thread, path: ref.cwd, repoRoot: "/fixture", project: "/fixture", branch: "private-branch", base: "base" })
    const service = threadCatalog({ ...deps, threadStore: mac })
    state.list = deferred()
    service.start()
    await tick()
    const reader = state.clients.at(-1)
    let reads = 0
    reader.page = async () => {
      reads++
      return { ref, entries: [{ type: "user", text: "A historical request" }], start: 0, total: 1, hasEarlier: false }
    }
    state.list.resolve([ref])
    await tick()
    const move = (from, to) => {
      const move = randomUUID()
      from.beginMove({ move, thread, target: to.self, actor })
      const handoff = from.release({ operationId: randomUUID(), move, actor })
      const receipt = to.claim({ operationId: randomUUID(), handoff, actor })
      from.confirm({ operationId: randomUUID(), receipt, actor })
    }
    const token = "thread:codex:first"
    const message = async () => {
      const items = await referenceItems([token, token], () => service.list()[0], rows => Promise.all(rows.map(row => service.transcriptArtifact(row.path))))
      const text = writeMessage({ body: "Review it", items })
      assert.equal(readMessage(text).items.length, 1)
      assert.equal(items[0].attrs.ref, token)
      assert.doesNotMatch(text, /someone|private-branch|historical request|[0-9a-f]{8}-[0-9a-f]{4}-|transcript\.md/)
      return text
    }
    try {
      const prepared = await service.transcriptArtifact(ref.path)
      assert.doesNotMatch(await readFile(prepared.file, "utf8"), /someone/)
      assert.match(await message(), /Thread worktree registered/)
      move(mac, cloud)
      assert.match(await message(), /recorded owner cloud.*device→cloud/)
      const second = cloud.createSession({ operationId: randomUUID(), thread, actor })
      move(cloud, windows)
      assert.deepEqual(cloud.transcriptSource(first.session).moves, ["device→cloud", "cloud→device"])
      assert.deepEqual(cloud.transcriptSource(second.session).moves, ["cloud→device"], "the second Session joined later")
      assert.deepEqual(windows.transcriptSource(first.session).moves, ["cloud→device"], "a destination never invents earlier moves")
      assert.doesNotMatch(await message(), /cloud→device/, "the offline store knows only its own handoff")
      move(windows, mac)
      move(mac, cloud)
      move(cloud, mac)
      assert.deepEqual(mac.transcriptSource(first.session).moves, ["device→device", "device→cloud", "cloud→device"])
      assert.match(await message(), /Session 1 of 2.*device→device, device→cloud, cloud→device/)
      assert.equal(reads, 1, "placement updates without reading the native history again")
      const cancelled = randomUUID()
      mac.beginMove({ move: cancelled, thread, target: cloud.self, actor })
      assert.match(await message(), /leaving/)
      mac.cancelMove({ move: cancelled, operationId: randomUUID(), actor })
      assert.doesNotMatch(await message(), /leaving|cloud→device, device→cloud/)
      ref.revision = "b"
      for (const listener of reader.events) listener({ event: "updated", ref })
      await message()
      assert.equal(reads, 2, "a record revision can change without bytes or time changing")
      ref.title = "Renamed"
      for (const listener of reader.events) listener({ event: "updated", ref })
      assert.match(await message(), /Renamed/)
      assert.equal(mac.transcriptSource(undefined), undefined)
      assert.equal(mac.transcriptSource(randomUUID()), undefined)
      console.log("Transcript context: bounded Session handoffs, stale replicas, late tabs, cache, rename and pathless references passed")
    } finally {
      service.stop()
      mac.close()
      cloud.close()
      windows.close()
      state.list = null
    }
  }

  // An agent run's watch of its Session crosses the reader's wire whole: the reader's catalog hears the file written and
  // says `written`, and the host's catalog tells the run (`ThreadCatalog.watchWrites`), which then reads its own tail.
  {
    const { SessionCatalog } = await import("@mako/sessions")
    const { connectDaemon, serveCatalog } = await import("@mako/sessions/daemon")
    const socket = join(root, "reader.sock")
    const session = join(root, "run-session.jsonl")
    await writeFile(session, "{}\n")
    const reader = new SessionCatalog([], { readOnly: true })
    const server = await serveCatalog(reader, socket)
    const connect = state.connect
    state.connect = () => connectDaemon(socket)
    state.lineage = deferred()
    state.lineage.resolve()
    const threads = threadCatalog(deps)
    const until = async (check, what) => {
      const deadline = Date.now() + 2_000
      while (!check()) {
        if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
    try {
      threads.start()
      await listening()
      await until(() => threads.ready(), "the reader to be adopted")
      const told = []
      const stop = threads.watchWrites(session, () => told.push(Date.now()))
      await until(() => reader["writeWatches"].has(session), "the reader to watch the run's Session")
      await appendFile(session, "{}\n")
      await until(() => told.length > 0, "the run to be told its Session was written, over the wire")
      stop()
      await until(() => !reader["writeWatches"].has(session), "the reader's watch to end with the run's")
    } finally {
      threads.stop()
      state.connect = connect
      server.close()
      await reader.stop()
    }
  }

  console.log(
    "Catalog readiness: all-six/future reads, paged whole reads, missing source, follow replacement, recovery/fallback, failure and stop/reinstall passed"
  )
} finally {
  delete globalThis.__catalogReadinessTest
  await rm(root, { recursive: true, force: true })
}
