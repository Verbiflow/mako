import { createHook } from "node:async_hooks"
import { subscribe } from "node:diagnostics_channel"
import { writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { getHeapStatistics, writeHeapSnapshot } from "node:v8"
import { join } from "node:path"
import { isMainThread, threadId } from "node:worker_threads"

/**
 * Loaded into a measured host with `--import` by scripts/bench-host-headless.mjs, in every thread. It keeps, per
 * thread:
 *
 * - every module the thread loads (ES modules and `require` alike, through `registerHooks`): its URL, its source's
 *   bytes, when it loaded and how long reading it took;
 * - every callback the thread's loop runs, by kind of resource (`async_hooks`), counted between two marks, and for
 *   timers and immediates the place in the host that made them, so an idle window names what woke it.
 *
 * A file named by MAKO_START_RECORD gets the main thread's record, `<file>.<thread>.json`, each time the process is
 * sent SIGUSR2, which also starts a new counted window; every thread writes its own as it exits. What it costs: a stack for each timer made, so a busy host runs slower under it; the
 * bench reads startup time from runs without it.
 */
const file = process.env.MAKO_START_RECORD
if (file) {
  const origin = performance.timeOrigin
  const modules = []
  registerHooks({
    load(url, context, nextLoad) {
      const began = performance.now()
      const result = nextLoad(url, context)
      const source = result.source
      // A string, a Buffer or an ArrayBuffer: Buffer.byteLength counts each.
      const bytes = source == null ? 0 : Buffer.byteLength(source)
      modules.push({ url, bytes, at: Math.round(began), ms: Math.round((performance.now() - began) * 100) / 100 })
      return result
    },
  })

  /** Where a resource was made: the first frame outside Node and this file. */
  const siteOf = () => {
    const holder = {}
    const limit = Error.stackTraceLimit
    Error.stackTraceLimit = 14
    Error.captureStackTrace(holder, siteOf)
    Error.stackTraceLimit = limit
    const frames = holder.stack.split("\n").slice(1).map((line) => line.trim().replace(/^at /, ""))
    const own = frames.filter((frame) => !/node:|host-start-recorder|\(native\)|<anonymous>/.test(frame))
    return own.slice(0, 3).join(" < ").replace(/file:\/\/[^ ]*?\/(packages|node_modules|dist-electron|electron|scripts)\//g, "$1/") || "(node)"
  }
  const SITED = new Set(["Timeout", "Immediate"])
  const sites = new Map()
  let byType = new Map()
  let bySite = new Map()
  let windowFrom = performance.now()
  createHook({
    init(asyncId, type) {
      if (SITED.has(type)) sites.set(asyncId, `${type} ${siteOf()}`)
    },
    before(asyncId) {
      // `before` runs inside the callback's own context; the counts are kept outside any resource.
      const site = sites.get(asyncId)
      if (site) bySite.set(site, (bySite.get(site) ?? 0) + 1)
    },
    destroy(asyncId) {
      sites.delete(asyncId)
    },
  }).enable()
  // Every kind of callback, timers included: what the loop woke for.
  const typeOf = new Map()
  createHook({
    init(asyncId, type) {
      typeOf.set(asyncId, type)
    },
    before(asyncId) {
      const type = typeOf.get(asyncId) ?? "unknown"
      byType.set(type, (byType.get(type) ?? 0) + 1)
    },
    destroy(asyncId) {
      typeOf.delete(asyncId)
    },
  }).enable()

  // The host's named work (`hostWorkSpans`): while any is open, its loop watch checks every 20 ms.
  const openSpans = new Map()
  let spansOpened = new Map()
  subscribe("mako:host-work", ({ id, label, open }) => {
    if (open) {
      openSpans.set(id, { label, since: performance.now() })
      spansOpened.set(label, (spansOpened.get(label) ?? 0) + 1)
    } else openSpans.delete(id)
  })

  const write = (reason) => {
    const memory = process.memoryUsage()
    const heap = getHeapStatistics()
    writeFileSync(`${file}.${threadId}.json`, JSON.stringify({
      reason,
      thread: threadId,
      main: isMainThread,
      pid: process.pid,
      origin,
      now: Math.round(performance.now()),
      windowMs: Math.round(performance.now() - windowFrom),
      memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external, arrayBuffers: memory.arrayBuffers, heapLimit: heap.heap_size_limit },
      modules,
      callbacks: Object.fromEntries([...byType].sort((a, b) => b[1] - a[1])),
      sites: Object.fromEntries([...bySite].sort((a, b) => b[1] - a[1])),
      work: {
        open: [...openSpans.values()].map(({ label, since }) => `${label} (${Math.round(performance.now() - since)} ms)`),
        opened: Object.fromEntries([...spansOpened].sort((a, b) => b[1] - a[1])),
      },
      liveTimers: [...sites.values()].reduce((counts, site) => counts.set(site, (counts.get(site) ?? 0) + 1), new Map()).size,
    }))
  }
  if (isMainThread) {
    let snapshots = 0
    process.on("SIGUSR2", () => {
      // MAKO_START_HEAP_SNAPSHOT names a folder: each signal also writes the main thread's heap there, before the
      // record, so a reader that waits for the record doesn't count the snapshot's second of CPU as the host's own.
      const folder = process.env.MAKO_START_HEAP_SNAPSHOT
      if (folder) writeHeapSnapshot(join(folder, `heap-${++snapshots}.heapsnapshot`))
      write("signal")
      byType = new Map()
      bySite = new Map()
      spansOpened = new Map()
      windowFrom = performance.now()
    })
  }
  process.on("exit", () => write("exit"))
}
