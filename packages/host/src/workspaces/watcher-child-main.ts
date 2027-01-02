import parcel, { type AsyncSubscription } from "@parcel/watcher"
import { execFile, type ChildProcess } from "node:child_process"
import { z } from "zod"
import { watch, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { watchGitMarkersHere } from "./git-marker-native.js"
import { fileEventsHelper, MacFileEvents, quietOf, type FolderListener } from "./mac-file-events.js"
import { WriterPortServer } from "./writer-port-server.js"
import { onLinux, onWindows } from "../base/platform.js"
import { membersOnly, parseTable, PS_ARGS, type RunLeader } from "../base/process-table.js"
import { windowsHelper } from "../base/windows-helper.js"
import { isProbe, isWindowsTableProbe } from "../base/probe-programs.js"
import { CanaryTestSchema, WatcherRequestSchema, type CanaryTest, type DropReason, type WatcherReply, type WatcherRequest } from "../contracts/watcher-child.js"

/*
 * A Mac's folders are heard through Mako's own helper (`MacFileEvents`), which this child runs, and everything else
 * through @parcel/watcher: other systems, a checkout whose helper isn't built, and an ignore list the helper can't take.
 * Parcel's FSEvents backend races its own callback thread on unsubscribe and when a watched root is deleted (still so
 * in 2.6.0), which corrupts the heap of whatever process hosts it. It runs here so that a crash costs a restart of
 * this child, not the app.
 */
let macEvents: MacFileEvents | undefined
/** The helper, started at the first use; undefined where there is none. Its end is this child's, which the host starts again. */
function fileEvents(): MacFileEvents | undefined {
  if (macEvents) return macEvents
  const helper = fileEventsHelper()
  if (helper) macEvents = new MacFileEvents(helper, () => process.exit(1))
  return macEvents
}

/*
 * Every parcel subscribe and unsubscribe starts once the one before it has settled. On Linux they share parcel's
 * inotify backend, and two at once lost a live watch's events with no error: its subscribe resolved, it said ready,
 * and its writes were never heard. A root that couldn't be subscribed beside it (one removed while this child
 * restarted) did so in 5 of 200 rounds; an unsubscribe beside it, in about half. One after another, none.
 */
let parcelTurn: Promise<unknown> = Promise.resolve()
function inTurn<Value>(work: () => Promise<Value>): Promise<Value> {
  const turn = parcelTurn.then(work)
  parcelTurn = turn.catch(() => {})
  return turn
}
/**
 * On Linux, parcel's inotify backend by name. Left to choose, parcel first asks for watchman through `popen`, whose
 * `sh` it never reaps when watchman isn't there: a zombie under this child for as long as it ran (2.6.0, every Linux
 * machine). Where watchman is, its daemon watched instead, which no Mako test covers.
 */
const LINUX_BACKEND = onLinux() ? { backend: "inotify" as const } : {}
function subscribeInTurn(folder: string, callback: Parameters<typeof parcel.subscribe>[1], options: Parameters<typeof parcel.subscribe>[2] = {}): Promise<AsyncSubscription> {
  return inTurn(() => parcel.subscribe(folder, callback, { ...LINUX_BACKEND, ...options })).then((subscription) => ({ unsubscribe: () => inTurn(() => subscription.unsubscribe()) }))
}

/** Hears changes under `folder` but for what `ignore` names, through the Mac helper where it can and parcel where it can't. */
async function hear(folder: string, listener: FolderListener, ignore: readonly string[] = []): Promise<AsyncSubscription> {
  const quiet = quietOf(ignore)
  const mac = quiet && fileEvents()
  if (!mac) {
    return subscribeInTurn(folder, (error, events) => {
      if (error) listener.dropped(dropReason(error))
      else if (events.length) listener.events(events.map(({ path, type }) => ({ path, type })))
    }, { ignore: [...ignore] })
  }
  const watching = await mac.subscribe(folder, listener, quiet)
  return { unsubscribe: async () => watching.unsubscribe() }
}

const subscriptions = new Map<number, Promise<AsyncSubscription | undefined>>()
/** Subscriptions still settling: a first inotify crawl holds parcel's lock, so the canary waits. */
const settling = new Set<number>()

function reply(message: WatcherReply): void {
  if (writer.took(message)) return
  if (process.connected) process.send?.(message)
}

/** What the attribution writer watches through its own port, in this process (`WriterPortServer`). */
const writer = new WriterPortServer({
  ask: (request) => perform(request),
  tell: (message) => reply(message),
})

process.on("message", (raw) => {
  const request = WatcherRequestSchema.safeParse(raw)
  if (!request.success) return
  const { id } = request.data
  if (request.data.t === "serve") {
    writer.serve(id, request.data.at)
    return
  }
  if (request.data.t === "unserve") {
    writer.unserve(id)
    return
  }
  if (request.data.t === "run") {
    runProbe(request.data)
    return
  }
  if (request.data.t === "cancel") {
    probes.get(id)?.kill()
    return
  }
  if (request.data.t === "table" || request.data.t === "members") {
    const asked = request.data
    void (asked.t === "table" ? readTable().then((text) => reply({ t: "table", id, text })) : readMembers(id, asked.runs, asked.self))
      .catch((error) => reply({ t: "failed", id, message: error instanceof Error ? error.message : String(error) }))
    return
  }
  if (request.data.t === "probe") {
    void probe(id, request.data.beats).catch((error) => reply({ t: "failed", id, message: error instanceof Error ? error.message : String(error) }))
    return
  }
  perform(request.data)
})

/** A watch begun or ended: the host's, or one the writer's port asked for, whose ids are below zero (`LocalWatches`). */
function perform(asked: Extract<WatcherRequest, { t: "sub" | "unsub" }>): void {
  const { id } = asked
  if (asked.t === "unsub") {
    const subscription = subscriptions.get(id)
    subscriptions.delete(id)
    settling.delete(id)
    void subscription?.then((current) => current?.unsubscribe()).catch(() => {})
    if (!subscriptions.size) stopCanary()
    return
  }
  settling.add(id)
  const native = asked.native
  const opening = native ? Promise.resolve().then(async () => {
    if (!subscriptions.has(id)) return undefined
    const notify = (_event?: string, filename?: string | Buffer | null) => {
      if (!subscriptions.has(id)) return
      if (native.kind !== "app-output") { reply({ t: "events", id, events: [{ path: asked.root, type: "update" }] }); return }
      if (!existsSync(asked.root)) { fail(new Error("App output folder is gone")); return }
      if (!filename) { reply({ t: "dropped", id }); return }
      const path = resolve(asked.root, filename.toString())
      if (!path.startsWith(asked.root + "/") || asked.ignore.some(ignore => path === ignore || path.startsWith(ignore + "/"))) return
      // A new step directory may already contain its first log before a recursive backend arms that subdirectory.
      if (path.endsWith(".steps")) { reply({ t: "dropped", id }); return }
      if (!/\.log(?:\.1)?$/.test(path)) return
      reply({ t: "events", id, events: [{ path, type: "update" }] })
    }
    if (native.kind === "git-markers") {
      const markers = watchGitMarkersHere(asked.root, notify, native.markers)
      await markers.ready
      return { unsubscribe: async () => { markers.close() } }
    }
    const directory = watch(asked.root, { recursive: native.kind === "app-output" }, notify)
    let closed = false
    const close = () => { if (!closed) { closed = true; directory.close() } }
    // Keep the handler after failure too: repeated errors from this handle must not crash every other watch.
    const fail = (error: Error) => {
      if (closed || subscriptions.get(id) !== subscription) return
      subscriptions.delete(id)
      settling.delete(id)
      let message = error.message
      try { close() }
      catch (failure) { message += `; closing it failed: ${failure instanceof Error ? failure.message : String(failure)}` }
      reply({ t: "failed", id, message })
      if (!subscriptions.size) stopCanary()
    }
    directory.on("error", fail)
    return { unsubscribe: async () => { close() } }
  }) : hear(asked.root, {
      events: (events) => { if (subscriptions.has(id)) reply({ t: "events", id, events }) },
      dropped: (reason) => { if (subscriptions.has(id)) reply({ t: "dropped", id, ...(reason && { reason }) }) },
      gone: () => {
        if (!subscriptions.delete(id)) return
        reply({ t: "failed", id, message: `${asked.root} is gone` })
        if (!subscriptions.size) stopCanary()
      },
    }, asked.ignore)
  const subscription = opening.then((current) => {
      settling.delete(id)
      if (subscriptions.has(id)) {
        reply({ t: "ready", id })
        startCanary()
      }
      return current
    }, (error: Error) => {
      settling.delete(id)
      subscriptions.delete(id)
      reply({ t: "failed", id, message: error.message })
      if (!subscriptions.size) stopCanary()
      return undefined
    })
  subscriptions.set(id, subscription)
}

/** Who dropped events, from parcel's messages for FSEvents' rescan flags; other backends' errors say nothing. */
function dropReason(error: Error): DropReason | undefined {
  if (error.message.includes("by the FSEvents client")) return "client"
  if (error.message.includes("by the kernel")) return "kernel"
  if (error.message.startsWith("Too many events")) return "coalesced"
  return undefined
}

/** How long a probe waits for each of its beats. */
const PROBE_WITHIN_MS = 10_000
/** Between a probe's beats, so parcel's debounce never folds two into one. */
const PROBE_GAP_MS = 100

/**
 * Delivery measured now: a folder of this probe's own, written `beats`
 * times, one after another, each timed until its own path is heard. Taken
 * after fseventsd restarts, so the person sees how late events are then
 * without waiting a minute of the canary's beats.
 */
async function probe(id: number, beats: number): Promise<void> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "mako-watch-probe-")))
  const heard = new Map<string, () => void>()
  const lagsMs: number[] = []
  let subscription: AsyncSubscription | undefined
  try {
    subscription = await hear(folder, {
      events: (events) => {
        for (const event of events) {
          const arrived = heard.get(event.path)
          if (!arrived) continue
          heard.delete(event.path)
          if (test?.lagMs) setTimeout(arrived, test.lagMs)
          else arrived()
        }
      },
      dropped: () => {},
      gone: () => {},
    })
    for (let index = 0; index < beats; index++) {
      const path = join(folder, `beat-${index}`)
      const sent = performance.now()
      const lag = await new Promise<number | undefined>((settle) => {
        const timer = setTimeout(() => settle(undefined), PROBE_WITHIN_MS)
        heard.set(path, () => {
          clearTimeout(timer)
          settle(performance.now() - sent)
        })
        writeFileSync(path, String(Date.now()))
      })
      heard.delete(path)
      if (lag !== undefined) lagsMs.push(Math.round(lag))
      await new Promise((resolve) => setTimeout(resolve, PROBE_GAP_MS))
    }
  } finally {
    await subscription?.unsubscribe().catch(() => {})
    rmSync(folder, { recursive: true, force: true })
  }
  reply({ t: "probed", id, lagsMs })
}

/*
 * A subscription that settles says nothing about delivery. A degraded
 * fseventsd, grown to gigabytes, accepts every stream and delivers to none,
 * and parcel's one debounce thread can deadlock with the same result: no
 * error, just silence. So while anything is watched, this child watches a
 * folder of its own and writes to it. Missing that twice running means
 * nothing here is being heard; the host restarts the child once and polls
 * until the canary is heard again.
 *
 * Late is not silent: a degraded fseventsd delivers in batches, seconds
 * apart, with nothing lost, and each silence costs every root a poll and a
 * rescan and the child a restart. A beat is missed only when nothing is
 * heard for `CANARY_WITHIN_MS`. How late each beat arrives goes to the host
 * (`beat`), which reads the daemon's health from it and offers the restart
 * that fixes a degraded one; the slowest of the latest is said as `delivery`.
 */
const test = canaryTest()
const CANARY_EVERY_MS = test?.everyMs ?? 10_000
const CANARY_WITHIN_MS = test?.withinMs ?? 30_000
const CANARY_MISSES = 2
/** Beats skipped for a settling subscription before the wait is itself a stall. */
const SETTLE_BEATS = 12
/** How many of the latest beats' lags the reported one is the slowest of. */
const LAGS_KEPT = 6
/** The lag is said again once it moves this far from what was said. */
const LAG_STEP_MS = 1_000

interface Canary {
  folder: string
  subscription: Promise<AsyncSubscription | undefined>
  timer?: NodeJS.Timeout
  heard: number
  misses: number
  waited: number
  delivering?: boolean
  /** When the oldest beat not yet heard was written. */
  unheardSince?: number
  /** How late the latest beats were heard, oldest first. */
  lags: number[]
  /** The lag last reported. */
  reported?: number
}

let canary: Canary | undefined

function startCanary(): void {
  if (canary) return
  let folder: string
  try {
    folder = mkdtempSync(join(tmpdir(), "mako-watch-canary-"))
  } catch {
    return
  }
  const current: Canary = { folder, heard: 0, misses: 0, waited: 0, lags: [], subscription: Promise.resolve(undefined) }
  canary = current
  current.subscription = hear(folder, {
      events: () => {
        if (test?.deafWhile && existsSync(test.deafWhile)) return
        if (test?.lagMs) setTimeout(() => heard(current), test.lagMs)
        else heard(current)
      },
      dropped: () => {},
      gone: () => {},
    })
    .then((subscription) => {
      if (canary === current) beat(current)
      return subscription
    }, () => {
      if (canary === current) stopCanary()
      return undefined
    })
  // A subscribe that never settles is the stall itself: beats start regardless.
  current.timer = setInterval(() => beat(current), CANARY_EVERY_MS)
}

function beat(current: Canary): void {
  if (canary !== current) return
  if (settling.size && current.waited < SETTLE_BEATS) {
    current.waited += 1
    return
  }
  current.waited = 0
  const sent = Date.now()
  try {
    writeFileSync(join(current.folder, "beat"), String(sent))
  } catch {
    return
  }
  current.unheardSince ??= sent
  setTimeout(() => {
    if (canary !== current) return
    if (current.heard >= sent) {
      current.misses = 0
      report(current, true)
    } else if (++current.misses >= CANARY_MISSES) report(current, false)
  }, CANARY_WITHIN_MS)
}

/** A beat arrived: how late the oldest one waiting was, kept, and said when the slowest kept moves a step either way. */
function heard(current: Canary): void {
  if (canary !== current) return
  const now = Date.now()
  current.heard = now
  if (current.unheardSince === undefined) return
  const lag = now - current.unheardSince
  current.lags.push(lag)
  current.unheardSince = undefined
  reply({ t: "beat", lagMs: lag })
  if (current.lags.length > LAGS_KEPT) current.lags.shift()
  const lagMs = Math.max(...current.lags)
  if (current.reported !== undefined && Math.abs(lagMs - current.reported) < LAG_STEP_MS) return
  current.reported = lagMs
  // While unheard, the beat that ends it reports the lag along with delivery.
  if (current.delivering !== false) reply({ t: "delivery", ok: true, lagMs })
}

function report(current: Canary, ok: boolean): void {
  if (current.delivering === ok) return
  current.delivering = ok
  reply({ t: "delivery", ok, ...(ok && current.lags.length && { lagMs: Math.max(...current.lags) }) })
}

function stopCanary(): void {
  const current = canary
  if (!current) return
  canary = undefined
  clearInterval(current.timer)
  void current.subscription.then((subscription) => subscription?.unsubscribe()).catch(() => {}).finally(() => {
    rmSync(current.folder, { recursive: true, force: true })
  })
}

/** Tests shorten the beat, make the canary deaf while a file exists, and delay what it and a probe hear. */
function canaryTest(): CanaryTest | undefined {
  const raw = process.env.MAKO_WATCHER_CANARY_TEST
  if (!raw) return undefined
  try {
    return CanaryTestSchema.parse(JSON.parse(raw))
  } catch {
    return undefined
  }
}

process.on("exit", () => {
  if (canary) rmSync(canary.folder, { recursive: true, force: true })
})

// The host is gone, let this child go, or stopped it: nothing here outlives it, its probes included, which a host
// that died rather than stopped leaves no one to end.
const leave = () => {
  for (const probe of probes.values()) probe.kill("SIGKILL")
  process.exit(0)
}
process.on("disconnect", leave)
process.on("SIGTERM", leave)

/** At most this much of `ps`'s output, as the host's own read allows. */
const TABLE_BYTES = 16 * 1024 * 1024
/** A `ps` this slow is stuck; the host reads its own table instead. */
const TABLE_MS = 15_000

/** The process table as `ps` prints it: one `ps` per ask, in this child's process group, ended with it. */
function readTable(): Promise<string> {
  // Windows has no `ps`, and would look for one in the working folder first: the host reads its own table there.
  if (onWindows()) return Promise.reject(new Error("No ps on Windows"))
  return new Promise<string>((done, fail) => {
    execFile("ps", [...PS_ARGS], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: TABLE_BYTES, timeout: TABLE_MS }, (error, stdout) => {
      if (error) fail(error)
      else done(stdout)
    })
  })
}

/** Probes under way, by the host's id, so a `cancel` ends one. */
const probes = new Map<number, ChildProcess>()

/** A probe, answered whatever becomes of it: its output, its exit, and why it failed when it did. */
function runProbe(asked: Extract<WatcherRequest, { t: "run" }>): void {
  const { id, file, args } = asked
  // Only fixed system queries with the child's own environment. Killing the helper ends the job,
  // including when the watcher itself is lost during a launch.
  const helper = onWindows() ? windowsHelper() : undefined
  if (onWindows() ? !helper || asked.env || asked.cwd !== undefined || !isWindowsTableProbe(file, args) : !isProbe(file, args)) {
    reply({ t: "failed", id, message: `Not a probe: ${file}` })
    return
  }
  const words = helper ? ["run-in-job", String(process.pid), file, ...args] : args
  const child = execFile(helper ?? file, words, { windowsHide: true, env: asked.env ?? process.env, cwd: asked.cwd, timeout: asked.timeout ?? 0, maxBuffer: asked.maxBuffer ?? 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
    probes.delete(id)
    // An exit code is a number; a string code (ENOENT, the output past its limit) is a failure to run.
    const exited = z.number().int().safeParse(error?.code)
    const named = z.string().safeParse(error?.code)
    const exit = !error ? 0 : exited.success ? exited.data : null
    const failure = error && exit === null ? { message: error.message, ...(named.success && { code: named.data }) } : undefined
    reply({ t: "ran", id, stdout, stderr, code: exit, signal: error?.signal ?? null, killed: Boolean(error?.killed), ...(failure && { failure }) })
  })
  probes.set(id, child)
}

/** Only `runs`' processes of the table, parsed and matched here, off the host's loop. */
async function readMembers(id: number, runs: RunLeader[], self: number): Promise<void> {
  reply({ t: "members", id, rows: membersOnly(parseTable(await readTable()), runs, self) })
}
