import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname } from "node:path"
import { z } from "zod"
import type { LocalBuildState, UpdateSource } from "../contracts/app-lifecycle.js"
import type { AutoUpdateState, AutoUpdateWait } from "../contracts/auto-update.js"
import type { MachineReading } from "../base/machine-load.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"

/**
 * A locally signed install keeping itself current, with no step of the person's (approved 2026-12-09: "auto build +
 * install when idle"). See docs/updates-and-exit.md, "Building and installing by itself".
 *
 *   * **Look.** Soon after the host starts, then about hourly (jittered), it fetches the source checkout's upstream
 *     (`origin/main`). When the running build lacks the upstream's newest commit, it builds that commit.
 *   * **Build.** Always the upstream, in Mako's own clean clone (`upstream-copy.ts`): never the checkout as it is, so no
 *     uncommitted file of anyone's goes in. One build at a time (`LocalUpdates` runs one job), its steps nice
 *     (`AUTOMATIC_BUILD_NICENESS`), and not while the Mac's memory is under pressure. The bundle records it
 *     (`makoBuild.from` `upstream`, `makoBuild.automatic`).
 *   * **Install.** Once its build is ready, it waits for quiet: no turn or other work the lifecycle counts for
 *     `quietMs`, nobody at the Mac for `awaySeconds`, the next release's harness builds in place, nothing the person
 *     asked the lifecycle for. Then it asks the lifecycle to install once work ends (`wait`, `install`), which never
 *     stops a turn, and the app reopens as after Install once agents finish.
 *   * **Or at a safe point.** An Apex with Fins at work is never quiet for ten minutes, and a build that waited for that
 *     waited for good (2026-12-10). After `safePointMs`, with nobody at the Mac and every other wait cleared, agents
 *     still working don't hold it when every piece of work is a turn the next start goes on with
 *     (`AutoUpdateLifecycle.handsOff`): the lifecycle stops them as Stop agents and install does, each turn cut as
 *     Mako's own exit cuts it (`host-quit`), installs, and the new host continues them. The window says so once
 *     (`AutoUpdateState.installed`). Work that wouldn't go on by itself (a headless run, a workspace operation, a Thread
 *     whose person turned continuing off) keeps it waiting; the title bar's Restart to update stays meanwhile.
 *   * **Or a newer one first.** A ready build keeps looking about hourly. When the upstream has moved past it (a harness
 *     bump merged while it waited for quiet), it builds the newest upstream in its place, so what landed arrives in one
 *     install rather than two. Never while it installs or an install is pending, never while a build runs, and the safe
 *     point still counts from when the first of them began waiting, so a main that moves every hour can't keep a busy
 *     Mac from installing.
 *   * **Fail.** A failed build or install is logged and tried again later, an hour after the first failure and
 *     doubling to a day; Settings › Maintenance shows when.
 *
 * A build the person made (Build in Settings) is theirs: it's never installed from here. One made from their checkout
 * is never replaced either, and looking waits until it's installed or gone. One made from the upstream waits for them
 * only while it has the upstream's newest commit: once the upstream moves past it, the newest is built in its place,
 * as for its own, so a Build nobody installed can't hold every update after it. The person turns all of this off in
 * Settings › Maintenance.
 */

/** A ready build made from the upstream, by the person or by itself: the build `look` would make. */
const fromUpstream = (ready: Extract<LocalBuildState, { kind: "ready" }>): boolean => (ready.from ?? ready.build.from) === "upstream"

/** What it drives: Settings' builder (`LocalUpdates`). */
export interface AutoUpdateBuilder {
  check(options: { fetch: boolean; force?: boolean }): Promise<UpdateSource | null>
  start(from: "upstream", options: { automatic: true }): void
  snapshot(): { source: string | null; local: LocalBuildState }
  readonly building: boolean
  runningHas(commit: string): Promise<boolean>
  /** Whether the build waiting to install already has `commit`. */
  readyHas(commit: string): Promise<boolean>
  /** The last build failed because the Mac slept through it (`failedInSleep`), not because of the code or the Mac. */
  readonly failedAsleep?: boolean
}

/** The host's lifecycle, as an install waits on it (`application/index.ts`). */
export interface AutoUpdateLifecycle {
  /** Turns, queued replies, native runs: whatever an install waits for, but a build of the update itself. */
  working(): boolean
  /** An install, quit or restart is pending, or one is under way. */
  pending(): boolean
  /** Install once no work runs (`wait`, `install`); answers whether it failed, and why. */
  install(): Promise<{ failed?: string }>
  /**
   * How many turns an install now would pause and hand to the next start, when every piece of work is one the next
   * start goes on with by itself; null when any isn't (a headless run, a workspace operation, a permission waiting, a
   * Thread whose person turned continuing off).
   */
  handsOff(): number | null
  /** Install now, pausing running turns for the next start to continue (`stop`, `install`); answers whether it failed. */
  installHandingOff(): Promise<{ failed?: string }>
}

interface AutoUpdateTiming {
  /** The first look after the host starts. */
  firstAfterMs: number
  /** Then a look this often, plus up to `spreadMs` at random, so Macs and restarts don't all fetch at once. */
  everyMs: number
  spreadMs: number
  /** How long no work must have run before an install. */
  quietMs: number
  /** How long nobody may have touched the Mac before an install. */
  awaySeconds: number
  /** How long a ready build waits for quiet before it installs at a safe point, handing running turns to the next start. */
  safePointMs: number
  /** How often a ready build reads whether it's quiet. */
  tickMs: number
  /** After a failure, the wait before the next try, doubling with each failure in a row up to `retryMaxMs`. */
  retryMs: number
  retryMaxMs: number
  /** A Mac under memory pressure is looked at again after this. */
  busyRetryMs: number
}

export const AUTO_UPDATE_TIMING: AutoUpdateTiming = {
  firstAfterMs: 5 * 60_000,
  everyMs: 60 * 60_000,
  spreadMs: 10 * 60_000,
  quietMs: 10 * 60_000,
  awaySeconds: 120,
  safePointMs: 60 * 60_000,
  tickMs: 30_000,
  retryMs: 60 * 60_000,
  retryMaxMs: 24 * 60 * 60_000,
  busyRetryMs: 15 * 60_000,
}

/**
 * Proofs shorten the timing (`MAKO_AUTO_UPDATE_TIMING`, JSON of any `AutoUpdateTiming` fields): a scratch app can't
 * wait an hour. Anything it can't read leaves the defaults.
 */
export function autoUpdateTiming(env: NodeJS.ProcessEnv = process.env): AutoUpdateTiming {
  const text = env.MAKO_AUTO_UPDATE_TIMING
  if (!text) return AUTO_UPDATE_TIMING
  try {
    const parsed = TimingSchema.parse(JSON.parse(text))
    return { ...AUTO_UPDATE_TIMING, ...Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined)) }
  } catch {
    hostWarn("updates", "MAKO_AUTO_UPDATE_TIMING isn't timing JSON; the defaults hold")
    return AUTO_UPDATE_TIMING
  }
}

const TimingSchema = z.lazy(() => z.object({
  firstAfterMs: z.number().nonnegative(),
  everyMs: z.number().positive(),
  spreadMs: z.number().nonnegative(),
  quietMs: z.number().nonnegative(),
  awaySeconds: z.number().nonnegative(),
  safePointMs: z.number().nonnegative(),
  tickMs: z.number().positive(),
  retryMs: z.number().positive(),
  retryMaxMs: z.number().positive(),
  busyRetryMs: z.number().positive(),
}).partial().strict())

const FailedSchema = z.lazy(() => z.object({ revision: z.string(), at: z.string(), count: z.number().int().positive(), message: z.string(), retryAt: z.number() }))
/** An install of its own, written as it asks for it: the next host, running that revision, says so once. */
const InstallSchema = z.lazy(() => z.object({ revision: z.string(), at: z.string(), handedOff: z.number().int().nonnegative() }))
const SavedSchema = z.lazy(() => z.object({ on: z.boolean(), failed: FailedSchema.nullable().optional(), install: InstallSchema.nullable().optional() }))
type Failed = z.infer<typeof FailedSchema>
type Install = z.infer<typeof InstallSchema>

/** How long after its own install a new build still says so. */
const INSTALLED_SAID_MS = 24 * 60 * 60_000

/** What a ready build of its own still waits on, or how it installs now. */
type Verdict = { wait: AutoUpdateWait } | { install: "quiet" } | { install: "hand-off"; turns: number }

interface LocalAutoUpdatesOptions {
  builder: AutoUpdateBuilder
  lifecycle: AutoUpdateLifecycle
  /** Where the person's choice and the last failure are kept: `updates/auto.json`. */
  file: string
  /** Seconds since the person last touched the Mac; undefined when it can't be read, which counts as away. */
  idleSeconds(): Promise<number | undefined>
  /** The Mac now: a build waits while its memory is under pressure. */
  machine(): Promise<Pick<MachineReading, "memory">>
  /**
   * Whether the Mac is asleep, woken for seconds by macOS's own upkeep (`readDarkWake`): a build started then runs in
   * a few seconds a quarter hour, and waits for the Mac to be awake instead. Absent, it never is.
   */
  asleep?(): Promise<boolean>
  /** Whether the next release's harness builds are in place, or their fetch has ended either way. */
  harnessBuildsReady(): boolean
  /** Why it can't run here, or null when it can. */
  unavailable: string | null
  changed(): void
  timing?: AutoUpdateTiming
  now?: () => number
  random?: () => number
}

type Step = AutoUpdateState["step"]

/** How the automatic update stands, beside the upstream commit its last look found the running build already has. */
export interface AutoUpdateAnswer {
  state: AutoUpdateState
  current: string | null
}

export class LocalAutoUpdates {
  readonly #options: LocalAutoUpdatesOptions
  readonly #timing: AutoUpdateTiming
  readonly #now: () => number
  readonly #random: () => number
  #on = true
  #step: Step = { kind: "watching" }
  #failed: Failed | null = null
  /** Its last install, as asked: kept until a host running that revision has read it. */
  #install: Install | null = null
  /** The install the running build came from, for the window to say once. */
  #installed: Install | null = null
  #lookedAt: number | null = null
  #nextAt: number | null = null
  #lookTimer: NodeJS.Timeout | null = null
  #tickTimer: NodeJS.Timeout | null = null
  #looking: Promise<void> | null = null
  /** The upstream commit the last look found the running build already has; null once it's behind or unread. */
  #current: string | null = null
  #ticking = false
  /**
   * When work the lifecycle counts was last seen going, or first seen gone: the quiet period counts from the first
   * tick that finds it ended, never from the last that saw it, which can be a whole tick before it ended.
   */
  #workAt: number
  /**
   * When the first ready build of a run of replacements began waiting: a build that replaces one still waiting keeps
   * its safe point (`#look`), so the upstream moving on never holds the install back. Null when none waits.
   */
  #waitingSince: number | null = null
  /** Whether the last reading saw work. */
  #sawWork = false
  /** No install is asked before this, after one that failed. */
  #installAfter = 0
  #stopped = false
  /** The last save asked for (`#save`), which the next waits on. */
  #saving: Promise<void> = Promise.resolve()

  constructor(options: LocalAutoUpdatesOptions) {
    this.#options = options
    this.#timing = options.timing ?? AUTO_UPDATE_TIMING
    this.#now = options.now ?? Date.now
    this.#random = options.random ?? Math.random
    this.#workAt = this.#now()
  }

  /** Reads the person's choice and the last failure, then looks soon after. */
  async start(): Promise<void> {
    const saved = await readFile(this.#options.file, "utf8").then((text) => SavedSchema.parse(JSON.parse(text)), (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") hostWarn("updates", "the automatic update's saved state couldn't be read; it starts on", { error: error.message })
      return null
    }).catch(() => null)
    if (this.#stopped) return
    this.#on = saved?.on ?? true
    this.#failed = saved?.failed ?? null
    await this.#readInstall(saved?.install ?? null)
    if (this.#options.unavailable) this.#step = { kind: "unavailable", why: this.#options.unavailable }
    else if (!this.#on) this.#step = { kind: "off" }
    else {
      // A build of its own an earlier host made and kept (`LocalUpdates` keeps a ready build across a restart) waits again.
      this.#builderChanged()
      if (this.#step.kind === "watching") this.#schedule(this.#failed ? Math.max(this.#failed.retryAt - this.#now(), this.#timing.firstAfterMs) : this.#timing.firstAfterMs + this.#random() * this.#timing.spreadMs / 4)
    }
    this.#options.changed()
  }

  /** Stops looking and building; resolves once every save asked for has been written, so a host started after reads them. */
  async stop(): Promise<void> {
    this.#stopped = true
    this.#clear()
    await this.#saving
  }

  /**
   * Its last install, read at start: the running build has its revision, so it went in, and the window says so once,
   * within a day of it. Either way it's settled: an install that didn't go in is retried as any build is.
   */
  async #readInstall(install: Install | null): Promise<void> {
    if (!install) return
    const went = await this.#options.builder.runningHas(install.revision).catch(() => false)
    if (went && this.#now() - Date.parse(install.at) < INSTALLED_SAID_MS) this.#installed = install
    if (went) hostLog("updates", "running the automatic update", { revision: install.revision.slice(0, 12), handedOff: install.handedOff })
    this.#install = null
    await this.#save()
  }

  state(): AutoUpdateState {
    const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
    return {
      on: this.#on,
      step: this.#step,
      lookedAt: iso(this.#lookedAt),
      nextAt: this.#step.kind === "watching" ? iso(this.#nextAt) : null,
      failed: this.#failed && { revision: this.#failed.revision, at: this.#failed.at, count: this.#failed.count, message: this.#failed.message },
      ...this.#installed && { installed: { ...this.#installed } },
    }
  }

  /** The person's switch in Settings › Maintenance. Off, a build of its own already under way finishes but isn't installed. */
  async setOn(on: boolean): Promise<void> {
    this.#on = on
    await this.#save()
    if (this.#options.unavailable) return
    if (!on) {
      this.#clear()
      this.#step = { kind: "off" }
      hostLog("updates", "building and installing by itself is off")
    } else {
      this.#step = { kind: "watching" }
      hostLog("updates", "building and installing by itself is on")
      this.#builderChanged()
      if (this.#step.kind === "watching") this.#schedule(0)
    }
    this.#options.changed()
  }

  /** Settings' builder moved: a build of its own started, ended or failed, or the person's replaced it. */
  builderChanged(): void {
    if (!this.#on || this.#options.unavailable || this.#stopped) return
    const before = JSON.stringify(this.#step)
    this.#builderChanged()
    if (JSON.stringify(this.#step) !== before) this.#options.changed()
  }

  #builderChanged(): void {
    const local = this.#options.builder.snapshot().local
    const step = this.#step
    if (local.kind === "ready" && local.automatic) {
      const revision = local.build.revision ?? (step.kind === "building" ? step.revision : "")
      if (step.kind === "waiting" || step.kind === "installing") return
      hostLog("updates", "the automatic update is built; it installs once agents are quiet, or at a safe point", { revision: revision.slice(0, 12) })
      const since = this.#waitingSince ?? this.#now()
      this.#waitingSince = since
      this.#step = { kind: "waiting", revision, for: "turns", since: new Date(since).toISOString(), safeAt: new Date(since + this.#timing.safePointMs).toISOString() }
      this.#tickSoon()
      // It keeps looking while it waits: an upstream that moves past it is built in its place (`#look`).
      this.#schedule(this.#interval())
      return
    }
    if (local.kind === "building" && local.automatic) {
      if (step.kind !== "building" && local.revision) this.#step = { kind: "building", revision: local.revision }
      return
    }
    if (step.kind === "building" && local.kind === "error") {
      void this.#fail(step.revision, local.message, this.#options.builder.failedAsleep === true)
      this.#step = { kind: "watching" }
      this.#waitingSince = null
      return
    }
    if (step.kind === "building" && local.kind === "building") return
    // Nothing to build after all, or the person's own build replaced this one.
    if (step.kind === "building" || step.kind === "waiting") {
      this.#step = { kind: "watching" }
      this.#waitingSince = null
      this.#stopTicking()
      this.#schedule(this.#interval())
    }
  }

  /** Fetch the upstream and build its newest commit when the running build lacks it; a look under way is the one answered. */
  look(): Promise<void> {
    if (this.#looking) return this.#looking
    if (!this.#on || this.#options.unavailable || this.#stopped) return Promise.resolve()
    if (this.#lookTimer) clearTimeout(this.#lookTimer)
    this.#lookTimer = null
    const looking = this.#look().then((next) => {
      if (next !== null) this.#schedule(next)
    }, (error: Error) => {
      hostWarn("updates", "the automatic update couldn't look at the upstream; it looks again later", { error: errorMessage({ error }) })
      this.#schedule(this.#interval())
    }).finally(() => {
      this.#looking = null
      this.#options.changed()
    })
    this.#looking = looking
    return looking
  }

  /**
   * Another of the person's devices asked for this Mac's update (`mako:place-update`): it looks now rather than at its
   * next hour, unless a build of its own already runs or waits to install. A failure's backoff still holds, so a
   * device that asks again and again doesn't build a broken commit again and again. Answers how it stands after.
   */
  async ask(): Promise<AutoUpdateAnswer> {
    if (this.#step.kind === "watching") {
      hostLog("updates", "another device asked for this Mac's update; the automatic update looks now")
      await this.look()
    }
    return this.answer()
  }

  /** How it stands, read without starting anything, beside the upstream commit the running build was last found to have. */
  answer(): AutoUpdateAnswer {
    return { state: this.state(), current: this.#step.kind === "watching" ? this.#current : null }
  }

  /** One look; answers when to look next, or null when a build of its own now runs or waits. */
  async #look(): Promise<number | null> {
    const { builder, lifecycle } = this.#options
    const local = builder.snapshot()
    if (!local.source) return this.#interval()
    if (builder.building) return local.local.kind === "building" && local.local.automatic ? null : this.#interval()
    // A build the person made from their checkout is theirs to install. Its own waits for quiet, and one the person
    // made from the upstream waits for them; both are looked past below once the upstream moves on.
    if (local.local.kind === "ready" && !local.local.automatic && !fromUpstream(local.local)) {
      hostLog("updates", "a build the person made is ready; the automatic update waits for it to be installed")
      return this.#interval()
    }
    if (this.#step.kind === "installing") return this.#interval()
    if (lifecycle.pending()) return this.#interval()
    if (this.#failed && this.#now() < this.#failed.retryAt) return this.#failed.retryAt - this.#now()
    const reading = await builder.check({ fetch: true, force: true })
    this.#lookedAt = this.#now()
    this.#current = null
    if (!reading || reading.kind === "unreadable") {
      hostWarn("updates", "the automatic update couldn't read the source checkout; it looks again later", { reason: reading?.reason ?? "no source" })
      return this.#interval()
    }
    if (!reading.upstream) return this.#interval()
    const commit = reading.upstream.commit
    if (reading.fetch.kind === "failed") hostLog("updates", "the upstream couldn't be fetched; the automatic update reads the last fetch", { reason: reading.fetch.reason })
    if (await builder.runningHas(commit)) {
      this.#current = commit
      if (this.#failed) {
        this.#failed = null
        await this.#save()
      }
      return this.#interval()
    }
    const machine = await this.#options.machine().catch(() => ({ memory: "normal" as const }))
    if (machine.memory !== "normal") {
      hostLog("updates", "the Mac's memory is under pressure; the automatic update builds later", { memory: machine.memory, revision: commit.slice(0, 12) })
      return this.#timing.busyRetryMs
    }
    if (await this.#options.asleep?.().catch(() => false)) {
      hostLog("updates", "the Mac is asleep; the automatic update builds once it's awake", { revision: commit.slice(0, 12) })
      return this.#timing.busyRetryMs
    }
    if (this.#stopped || !this.#on || builder.building) return this.#interval()
    const waiting = builder.snapshot().local
    if (waiting.kind === "ready") {
      if (await builder.readyHas(commit)) {
        if (!waiting.automatic) hostLog("updates", "a build the person made from the upstream is ready and has its newest commit; the automatic update waits for it to be installed")
        return this.#interval()
      }
      // Read again after every wait above: an install asked meanwhile, or another build of the person's, keeps the one waiting.
      const now = builder.snapshot().local
      if (this.#stopped || !this.#on || lifecycle.pending() || builder.building || now.kind !== "ready") return this.#interval()
      if (now.automatic) {
        if (this.#step.kind !== "waiting") return this.#interval()
        hostLog("updates", "the upstream moved past the automatic update waiting to install; building the newest in its place", { waiting: this.#step.revision.slice(0, 12), revision: commit.slice(0, 12) })
      } else {
        // The person built the upstream as it was and hasn't installed it. Waiting for that build held every update
        // after it, for good: a Build on 2026-12-22 left a Mac 254 commits behind two days later, its harness updates
        // with them. Built from the upstream, it's what this would have built, so the newest takes its place.
        if (!fromUpstream(now)) return this.#interval()
        hostLog("updates", "the upstream moved past a build the person made from it; building the newest in its place", { waiting: now.build.revision?.slice(0, 12) ?? "", revision: commit.slice(0, 12) })
      }
    } else hostLog("updates", "the upstream has a commit the running build lacks; building it by itself", { revision: commit.slice(0, 12), upstream: reading.upstream.name })
    this.#step = { kind: "building", revision: commit }
    builder.start("upstream", { automatic: true })
    // Turns that run while it builds count toward the quiet period after it.
    this.#tickSoon()
    return null
  }

  /**
   * Reads whether it's quiet enough to install, and asks the install once it is. While its build runs, it only notes
   * whether a turn does, so one that ends just before the build does still holds the install for the quiet period.
   */
  async tick(): Promise<void> {
    if (this.#ticking || this.#stopped) return
    this.#ticking = true
    this.#tickTimer = null
    const before = JSON.stringify(this.#step)
    try {
      const step = this.#step
      if (step.kind === "building") this.#working()
      if (!this.#on || step.kind !== "waiting") return
      const verdict = await this.#waitingFor(step)
      if (this.#stopped || !this.#on || this.#step !== step) return
      if ("wait" in verdict) {
        if (verdict.wait !== step.for) this.#step = { ...step, for: verdict.wait }
        return
      }
      const handedOff = verdict.install === "hand-off" ? verdict.turns : 0
      this.#step = { kind: "installing", revision: step.revision, ...handedOff && { handingOff: handedOff } }
      this.#options.changed()
      this.#install = { revision: step.revision, at: new Date(this.#now()).toISOString(), handedOff }
      await this.#save()
      if (this.#stopped || !this.#on) return
      if (handedOff) hostLog("updates", "agents kept working past the safe point and nobody is at the Mac; installing the automatic update, their turns going on after it", { revision: step.revision.slice(0, 12), turns: handedOff })
      else hostLog("updates", "agents are quiet and nobody is at the Mac; installing the automatic update", { revision: step.revision.slice(0, 12) })
      const { lifecycle } = this.#options
      const outcome = await (handedOff ? lifecycle.installHandingOff() : lifecycle.install()).catch((error: Error) => ({ failed: errorMessage({ error }) }))
      // Installed, the host has left by now. Still here, the install was refused or failed: it waits, and tries later.
      if (outcome.failed) {
        await this.#fail(step.revision, outcome.failed)
        this.#installAfter = this.#failed ? this.#failed.retryAt : this.#now() + this.#timing.retryMs
      }
      if (this.#step.kind === "installing") this.#step = { ...step, for: "turns" }
    } finally {
      this.#ticking = false
      if (!this.#stopped && JSON.stringify(this.#step) !== before) this.#options.changed()
      if (this.#step.kind === "waiting" || this.#step.kind === "building") this.#tickSoon()
    }
  }

  /**
   * What a ready build of its own still waits on, or how it installs now: once quiet, or, past its safe point with
   * agents still at work, handing their turns to the next start when every one goes on by itself.
   */
  async #waitingFor(step: Extract<Step, { kind: "waiting" }>): Promise<Verdict> {
    const { lifecycle, builder } = this.#options
    const now = this.#now()
    this.#working()
    if (lifecycle.pending()) return { wait: "pending" }
    if (now < this.#installAfter) return { wait: "turns" }
    const quiet = now - this.#workAt >= this.#timing.quietMs
    if (!quiet && now < Date.parse(step.safeAt)) return { wait: "turns" }
    const local = builder.snapshot().local
    if (local.kind === "ready" && local.performance) return { wait: "performance" }
    if (!this.#options.harnessBuildsReady()) return { wait: "harness-builds" }
    const idle = await this.#options.idleSeconds().catch(() => undefined)
    if (this.#stopped || !this.#on || this.#step !== step) return { wait: "pending" }
    if (idle !== undefined && idle < this.#timing.awaySeconds) return { wait: "person" }
    // Read last: the person may have started a turn while the Mac was read.
    if (quiet && !this.#working()) return { install: "quiet" }
    const turns = lifecycle.handsOff()
    // Nothing to hand off: the turns ended between the readings, and the quiet period after them runs.
    if (turns === 0) return { wait: "turns" }
    return turns === null ? { wait: "held" } : { install: "hand-off", turns }
  }

  /** Reads whether work runs, moving `#workAt` while it does and once more on the first reading that finds it gone. */
  #working(): boolean {
    const working = this.#options.lifecycle.working()
    if (working || this.#sawWork) this.#workAt = this.#now()
    this.#sawWork = working
    return working
  }

  async #fail(revision: string, message: string, asleep = false): Promise<void> {
    const earlier = this.#failed?.revision === revision ? this.#failed.count : 0
    // A build the Mac slept through says nothing of the commit: it isn't counted, and the next try is once it's awake.
    const count = asleep ? Math.max(earlier, 1) : earlier + 1
    const wait = asleep ? this.#timing.busyRetryMs : Math.min(this.#timing.retryMs * 2 ** (count - 1), this.#timing.retryMaxMs)
    const at = this.#now()
    this.#failed = { revision, at: new Date(at).toISOString(), count, message, retryAt: at + wait }
    if (asleep) hostLog("updates", "the Mac slept through the automatic update's build; it builds again once the Mac is awake", { revision: revision.slice(0, 12), count, retryInMs: wait })
    else hostWarn("updates", "the automatic update failed; it tries again later", { revision: revision.slice(0, 12), count, retryInMs: wait, error: message })
    this.#schedule(wait)
    await this.#save()
  }

  #interval(): number {
    return this.#timing.everyMs + this.#random() * this.#timing.spreadMs
  }

  #schedule(afterMs: number): void {
    if (this.#stopped || !this.#on) return
    if (this.#lookTimer) clearTimeout(this.#lookTimer)
    this.#nextAt = this.#now() + afterMs
    const timer = setTimeout(() => void this.look(), Math.max(0, afterMs))
    timer.unref()
    this.#lookTimer = timer
  }

  #tickSoon(): void {
    if (this.#tickTimer || this.#stopped) return
    const timer = setTimeout(() => void this.tick(), this.#timing.tickMs)
    timer.unref()
    this.#tickTimer = timer
  }

  #stopTicking(): void {
    if (this.#tickTimer) clearTimeout(this.#tickTimer)
    this.#tickTimer = null
  }

  #clear(): void {
    if (this.#lookTimer) clearTimeout(this.#lookTimer)
    this.#lookTimer = null
    this.#nextAt = null
    this.#stopTicking()
  }

  /**
   * Saves one at a time, each writing the state as it is when its turn comes: two at once would share the one `.part`
   * file, and the later rename could put an earlier state in place. `stop` waits for the last.
   */
  #save(): Promise<void> {
    const saved = this.#saving.then(() => this.#write())
    this.#saving = saved
    return saved
  }

  async #write(): Promise<void> {
    const file = this.#options.file
    const part = `${file}.${process.pid}.part`
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(part, JSON.stringify({ on: this.#on, failed: this.#failed, install: this.#install } satisfies z.infer<typeof SavedSchema>), { mode: 0o600 })
      await rename(part, file)
    } catch (error) {
      hostWarn("updates", "the automatic update's state couldn't be saved", { error: errorMessage({ error }) })
    }
  }
}
