import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { getPriority, tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { Git } from "@mako/git"
import { AUTO_UPDATE_TIMING, autoUpdateTiming, LocalAutoUpdates, type AutoUpdateBuilder, type AutoUpdateLifecycle } from "@mako/host/application/local-auto-updates"
import { AUTOMATIC_BUILD_NICENESS, LocalUpdates } from "@mako/host/application/local-updates"
import { APPLICATIONS_TARGET, desktopLaunchEnvironment, localInstallTarget, proofLaunchEnvironment } from "@mako/host/application/local-update-installer"
import { niceIncrement, runProcessGroup } from "@mako/host/application/process-group"
import { DeviceFollow } from "@mako/host/application/device-follow"
import { localPlaceUpdate, placeUpdate, placeUpdateState } from "@mako/host/application/place-update"
import type { BuildIdentity, LocalBuildState, UpdateSource } from "@mako/host/contracts/app-lifecycle"
import type { AutoUpdateState } from "@mako/host/contracts/auto-update"
import { autoUpdateText } from "@mako/host/contracts/update-source-text"

/**
 * A locally signed install building the upstream by itself and installing it once agents are quiet
 * (`local-auto-updates.ts`, docs/updates-and-exit.md "Building and installing by itself"):
 *
 *   - the scheduler, against a builder and lifecycle that only record: it builds a commit the running build lacks, never
 *     one it has, never while memory is tight or the person's own build waits; it waits through a turn, the quiet
 *     period after it, the person at the Mac, harness builds downloading and a pending install; failures back off,
 *     doubling, and survive a restart; off stays off; a copy outside the install target never runs;
 *   - end to end with Settings' own builder (`LocalUpdates`) against real repositories: a dirty checkout behind its
 *     upstream, the automatic build takes the upstream's commit clean (the dirty files never in it), its checks run nice
 *     and the bundle is told it was automatic and from the upstream; a commit landing while it waits is built in its
 *     place; and the install is asked once a running turn ends and the quiet period passes;
 *   - a build step's niceness, the words under the switch, and the install target a proof may name.
 */

const JsonSchema = z.json()
/** What a Mac's automatic update answers a device that asks, in `PlaceUpdate`'s words. */
const localPlaceAsk = async (auto: LocalAutoUpdates) => localPlaceUpdate({ ...await auto.ask(), source: true }) ?? { kind: "checking" }

const root = await realpath(await mkdtemp(join(tmpdir(), "mako-auto-updates-")))
const timing = { ...AUTO_UPDATE_TIMING, firstAfterMs: 3_600_000, everyMs: 3_600_000, spreadMs: 0, tickMs: 3_600_000 }

/** A clock the test moves. */
let clock = Date.parse("2026-12-09T12:00:00Z")
const now = () => clock
const advance = (ms: number) => {
  clock += ms
}

function fakeBuilder(first: string, has: (commit: string) => boolean) {
  let local: LocalBuildState = { kind: "idle" }
  let upstream = first
  const started: string[] = []
  const builder: AutoUpdateBuilder & { set(state: LocalBuildState): void; move(commit: string): void; started: string[] } = {
    started,
    set(state) {
      local = state
    },
    /** The upstream gets a new commit (a pull request lands). */
    move(commit) {
      upstream = commit
    },
    async check() {
      // SAFETY: the scheduler reads only a reading's kind, upstream and fetch; the rest of a checkout's reading is Settings'.
      return { kind: "checkout", upstream: { name: "origin/main", commit: upstream, branch: "main" }, fetch: { kind: "fetched" } } as UpdateSource
    },
    start(from) {
      started.push(from)
      local = { kind: "building", phase: "copying", from, revision: upstream, automatic: true }
    },
    snapshot: () => ({ source: "/Users/someone/mako", local }),
    get building() {
      return local.kind === "building"
    },
    runningHas: async (commit) => has(commit),
    // Commits here are unrelated stand-ins: a ready build has only its own revision.
    readyHas: async (commit) => local.kind === "ready" && local.build.revision === commit,
  }
  return builder
}

interface FakeLifecycle {
  working: boolean
  pending: boolean
  installs: number
  failure: string | null
  /** What `handsOff` answers: turns the next start would continue, or null when some work wouldn't go on. */
  handsOff: number | null
  handedOff: number
}
const SavedSchema = z.object({ on: z.boolean() }).passthrough()
const CheckSchema = z.object({ script: z.string(), cwd: z.string(), app: z.string(), draft: z.boolean(), nice: z.number() })

/** What a waiting automatic update waits on, or its step when it isn't waiting. */
const waitingFor = (auto: LocalAutoUpdates) => {
  const step = auto.state().step
  return step.kind === "waiting" ? step.for : step.kind
}

function fakeLifecycle() {
  const lifecycle: FakeLifecycle = { working: false, pending: false, installs: 0, failure: null, handsOff: 0, handedOff: 0 }
  const hooks: AutoUpdateLifecycle = {
    working: () => lifecycle.working,
    pending: () => lifecycle.pending,
    install: async () => {
      lifecycle.installs += 1
      return lifecycle.failure ? { failed: lifecycle.failure } : {}
    },
    handsOff: () => lifecycle.working ? lifecycle.handsOff : 0,
    installHandingOff: async () => {
      lifecycle.handedOff += 1
      return lifecycle.failure ? { failed: lifecycle.failure } : {}
    },
  }
  return { lifecycle, hooks }
}

const built = (revision: string): BuildIdentity => ({ id: "b".repeat(16), builtAt: new Date(clock).toISOString(), revision, dirty: false, from: "upstream", automatic: true })

function make(builder: AutoUpdateBuilder, hooks: AutoUpdateLifecycle, file: string, overrides: Partial<{ idle: number; memory: "normal" | "warning"; harness: boolean; unavailable: string | null }> = {}) {
  const machine = { idle: overrides.idle ?? 600, memory: overrides.memory ?? "normal", harness: overrides.harness ?? true }
  const auto = new LocalAutoUpdates({
    builder,
    lifecycle: hooks,
    file,
    idleSeconds: async () => machine.idle,
    machine: async () => ({ memory: machine.memory }),
    harnessBuildsReady: () => machine.harness,
    unavailable: overrides.unavailable ?? null,
    changed: () => {},
    timing,
    now,
    random: () => 0,
  })
  return { auto, machine }
}

try {
  {
    const revision = "a".repeat(40)
    const builder = fakeBuilder(revision, () => false)
    const { lifecycle, hooks } = fakeLifecycle()
    const { auto, machine } = make(builder, hooks, join(root, "closing/auto.json"))
    await auto.start()
    await auto.look()
    builder.set({ kind: "ready", build: built(revision), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()
    advance(timing.quietMs + 1)
    let closed = false
    hooks.working = () => {
      assert.equal(closed, false, "a late idle result cannot read the closed work store")
      return false
    }
    Object.defineProperty(machine, "idle", { get() {
      closed = true
      void auto.stop()
      return 600
    } })
    await auto.tick()
    assert.ok(closed)
    assert.equal(lifecycle.installs, 0)
  }
  // ── The scheduler ─────────────────────────────────────────────────────────
  {
    const upstream = "1".repeat(40)
    const builder = fakeBuilder(upstream, () => false)
    const { lifecycle, hooks } = fakeLifecycle()
    const file = join(root, "a/auto.json")
    const { auto, machine } = make(builder, hooks, file)
    await auto.start()
    assert.equal(auto.state().on, true, "on unless the person turned it off")
    assert.deepEqual(auto.state().step, { kind: "watching" })
    assert.ok(auto.state().nextAt, "the first look is scheduled")

    // Memory under pressure: no build now.
    machine.memory = "warning"
    await auto.look()
    assert.deepEqual(builder.started, [])
    machine.memory = "normal"

    await auto.look()
    assert.deepEqual(builder.started, ["upstream"], "builds the upstream the running build lacks")
    assert.deepEqual(auto.state().step, { kind: "building", revision: upstream })
    await auto.look()
    assert.deepEqual(builder.started, ["upstream"], "one build at a time")

    // A turn that runs and ends while it builds holds the install for the quiet period after it.
    advance(timing.quietMs * 3)
    lifecycle.working = true
    await auto.tick()
    lifecycle.working = false
    advance(timing.quietMs / 2)
    await auto.tick()

    builder.set({ kind: "ready", build: built(upstream), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()
    assert.equal(auto.state().step.kind, "waiting")

    // Built half a quiet period after that turn: it waits out the rest.
    await auto.tick()
    assert.equal(lifecycle.installs, 0)
    assert.equal(waitingFor(auto), "turns")

    // A turn runs: it waits through it, then the whole quiet period after.
    advance(timing.quietMs)
    lifecycle.working = true
    await auto.tick()
    assert.equal(lifecycle.installs, 0, "never mid-turn")
    lifecycle.working = false
    // The quiet period counts from the first reading that finds the turn gone, never from the last that saw it: that
    // one can be a whole tick before the turn ended.
    advance(1000)
    await auto.tick()
    advance(timing.quietMs - 1000)
    await auto.tick()
    assert.equal(lifecycle.installs, 0, "the quiet period counts from the first reading that finds the turn ended")
    advance(1000)

    // Then each other wait in turn.
    lifecycle.pending = true
    await auto.tick()
    assert.equal(waitingFor(auto), "pending")
    lifecycle.pending = false
    machine.harness = false
    await auto.tick()
    assert.equal(waitingFor(auto), "harness-builds")
    machine.harness = true
    machine.idle = 30
    await auto.tick()
    assert.equal(waitingFor(auto), "person", "the person at the Mac")
    assert.equal(lifecycle.installs, 0)
    machine.idle = 600
    await auto.tick()
    assert.equal(lifecycle.installs, 1, "quiet and nobody at the Mac: it installs")

    // An install the lifecycle refused (here, the one above stayed: this host is a test) waits for its retry.
    lifecycle.failure = "Another Mako window opened during shutdown."
    await auto.tick()
    assert.equal(lifecycle.installs, 2)
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(auto.state().failed?.message, "Another Mako window opened during shutdown.")
    await auto.tick()
    assert.equal(lifecycle.installs, 2, "not again before its retry")
    advance(timing.retryMs)
    lifecycle.failure = null
    await auto.tick()
    assert.equal(lifecycle.installs, 3, "then again")
    builder.set({ kind: "idle" })
    auto.builderChanged()
    await auto.stop()
  }

  {
    // A harness bump lands while a build of its own waits for quiet: the next look builds the newest upstream in its
    // place, so the bump arrives in one install, not two (2026-12-11: a build of main from just before the Codex 0.177.1
    // bump held the install of the one after it). Never while an install is pending or under way, never while a build
    // runs, and the safe point still counts from when the first build began waiting.
    const [a, b, c, d] = ["7", "8", "9", "a"].map((digit) => digit.repeat(40))
    const builder = fakeBuilder(a, () => false)
    const { lifecycle, hooks } = fakeLifecycle()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<{ failed?: string }>()
    let holding = false
    const held: AutoUpdateLifecycle = {
      ...hooks,
      install: () => {
        if (!holding) return hooks.install()
        lifecycle.installs += 1
        entered.resolve()
        return release.promise
      },
    }
    const { auto } = make(builder, held, join(root, "newer/auto.json"))
    await auto.start()
    await auto.look()
    builder.set({ kind: "ready", build: built(a), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()
    const first = auto.state().step
    assert.ok(first.kind === "waiting" && first.revision === a)
    lifecycle.working = true
    lifecycle.handsOff = null
    await auto.tick()
    await auto.look()
    assert.deepEqual(builder.started, ["upstream"], "the upstream hasn't moved: the build waiting stays")

    builder.move(b)
    lifecycle.pending = true
    await auto.look()
    assert.deepEqual(builder.started, ["upstream"], "an install, quit or restart pending keeps the build waiting")
    lifecycle.pending = false
    await auto.look()
    assert.deepEqual(builder.started, ["upstream", "upstream"], "the upstream moved past the build waiting: the newest is built in its place")
    assert.deepEqual(auto.state().step, { kind: "building", revision: b })

    builder.move(c)
    await auto.look()
    assert.equal(builder.started.length, 2, "a build under way finishes; the next look starts from the newest after it")
    builder.set({ kind: "ready", build: built(b), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()
    const second = auto.state().step
    assert.ok(second.kind === "waiting" && second.revision === b, "the replacement waits in its place")
    assert.equal(second.safeAt, first.kind === "waiting" ? first.safeAt : "", "and keeps the safe point of the first, so a moving upstream never holds the install off")
    await auto.look()
    assert.equal(builder.started.length, 3, "c landed while b built: the next look builds it")
    builder.set({ kind: "ready", build: built(c), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()

    // Installing: a look meanwhile changes nothing, whatever lands.
    builder.move(d)
    lifecycle.working = false
    advance(timing.safePointMs)
    await auto.tick()
    advance(timing.quietMs)
    holding = true
    const installing = auto.tick()
    // The scheduler saves state before it invokes the installer. Wait for that handoff even on a busy disk.
    await entered.promise
    assert.equal(auto.state().step.kind, "installing")
    await auto.look()
    assert.equal(builder.started.length, 3, "never replaced while it installs")
    release.resolve({})
    await installing
    assert.equal(lifecycle.installs, 1, "quiet past the safe point: the newest built installs")
    await auto.stop()
  }

  {
    // Failures back off, doubling, and a restart keeps them; off stays off.
    const upstream = "2".repeat(40)
    const builder = fakeBuilder(upstream, () => false)
    const { hooks } = fakeLifecycle()
    const file = join(root, "b/auto.json")
    const { auto } = make(builder, hooks, file)
    await auto.start()
    await auto.look()
    builder.set({ kind: "error", message: "npm run build exited with 2." })
    auto.builderChanged()
    await new Promise((resolve) => setTimeout(resolve, 20))
    let state = auto.state()
    assert.equal(state.failed?.count, 1)
    assert.equal(state.nextAt, new Date(clock + timing.retryMs).toISOString(), "an hour after the first failure")
    await auto.look()
    assert.equal(builder.started.length, 1, "nothing before the retry")
    advance(timing.retryMs)
    builder.set({ kind: "idle" })
    await auto.look()
    assert.equal(builder.started.length, 2)
    builder.set({ kind: "error", message: "npm run build exited with 2." })
    auto.builderChanged()
    state = auto.state()
    assert.equal(state.failed?.count, 2)
    assert.equal(state.nextAt, new Date(clock + timing.retryMs * 2).toISOString(), "doubling")
    assert.match(autoUpdateText(state, "origin/main", (iso) => iso.slice(11, 16)), /^Updating to 22222222 failed at \d\d:\d\d \(2 times in a row\); it tries again at \d\d:\d\d\.$/)
    await auto.stop()

    const again = make(fakeBuilder(upstream, () => false), hooks, file).auto
    await again.start()
    assert.equal(again.state().failed?.count, 2, "a restart keeps the failure")
    await again.setOn(false)
    await again.stop()
    const off = make(builder, hooks, file).auto
    await off.start()
    assert.deepEqual(off.state().step, { kind: "off" })
    const before = builder.started.length
    await off.look()
    assert.equal(builder.started.length, before, "off never looks")
    await off.stop()
    assert.deepEqual(SavedSchema.parse(JSON.parse(readFileSync(file, "utf8"))).on, false)
  }

  {
    // Nothing to do when the running build has the commit; the person's own ready build is theirs; a copy outside the
    // install target never runs.
    const upstream = "3".repeat(40)
    const builder = fakeBuilder(upstream, (commit) => commit === upstream)
    const { lifecycle, hooks } = fakeLifecycle()
    const { auto } = make(builder, hooks, join(root, "c/auto.json"))
    await auto.start()
    await auto.look()
    assert.deepEqual(builder.started, [], "the running build has it")
    await auto.stop()

    const theirs = fakeBuilder(upstream, () => false)
    theirs.set({ kind: "ready", build: { ...built("4".repeat(40)), from: "checkout", automatic: undefined }, changes: null, from: "checkout" })
    const person = make(theirs, hooks, join(root, "d/auto.json")).auto
    await person.start()
    await person.look()
    person.builderChanged()
    await person.tick()
    assert.deepEqual(theirs.started, [], "a build the person made isn't replaced")
    assert.equal(lifecycle.installs, 0, "nor installed")
    await person.stop()

    // The person built the upstream as it was and didn't install it (2026-12-22): it waits for them while it has the
    // upstream's newest commit, and once the upstream moves past it, the newest is built in its place, by itself.
    const made = "5".repeat(40)
    const upstreamBuild = fakeBuilder(made, () => false)
    upstreamBuild.set({ kind: "ready", build: { ...built(made), automatic: undefined }, changes: null, from: "upstream" })
    const stale = make(upstreamBuild, hooks, join(root, "d2/auto.json")).auto
    await stale.start()
    await stale.look()
    assert.deepEqual(upstreamBuild.started, [], "the person's upstream build has the newest commit: it waits for them")
    upstreamBuild.move("6".repeat(40))
    await stale.look()
    assert.deepEqual(upstreamBuild.started, ["upstream"], "the upstream moved past the person's build: the newest is built in its place")
    assert.deepEqual(stale.state().step, { kind: "building", revision: "6".repeat(40) })
    assert.equal(lifecycle.installs, 0, "the person's build is never installed from here")
    // The newest fails to build: no build waits any more (the person's went with the build that replaced it), the
    // running app is unchanged, and the failure is retried as any is.
    upstreamBuild.set({ kind: "error", message: "npm run build exited with 2." })
    stale.builderChanged()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(stale.state().failed?.revision, "6".repeat(40))
    assert.equal(stale.state().step.kind, "watching")
    await stale.stop()

    // A ready build from before the choice was recorded says where it came from only in its bundle.
    const older = fakeBuilder("8".repeat(40), () => false)
    older.set({ kind: "ready", build: { ...built("9".repeat(40)), automatic: undefined }, changes: null })
    const bundle = make(older, hooks, join(root, "d4/auto.json")).auto
    await bundle.start()
    await bundle.look()
    assert.deepEqual(older.started, ["upstream"], "its bundle says the upstream: the newest is built in its place")
    await bundle.stop()

    // One from their checkout stays theirs however far the upstream moves.
    theirs.move("7".repeat(40))
    const still = make(theirs, hooks, join(root, "d3/auto.json")).auto
    await still.start()
    await still.look()
    assert.deepEqual(theirs.started, [], "a build the person made from their checkout isn't replaced")
    await still.stop()

    const elsewhere = make(fakeBuilder(upstream, () => false), hooks, join(root, "e/auto.json"), { unavailable: "This copy of Mako runs from outside /Applications/Mako.app, so it doesn't update itself." })
    await elsewhere.auto.start()
    await elsewhere.auto.look()
    assert.equal(elsewhere.auto.state().step.kind, "unavailable")
    await elsewhere.auto.stop()
  }

  {
    // Another of the person's Macs asks this one for its update (`mako:place-update`, as DeviceFollow does): a locally
    // signed Mac with its automatic update on looks now rather than at its next hour, builds the upstream, says so in
    // `PlaceUpdate`'s words, and installs once quiet, as it does by itself. The follower on the Mac that asked reads it
    // updating while it builds and waits, and current once it runs a new build.
    const upstream = "6".repeat(40)
    let has = false
    const builder = fakeBuilder(upstream, () => has)
    const { lifecycle, hooks } = fakeLifecycle()
    const { auto } = make(builder, hooks, join(root, "asked/auto.json"))
    await auto.start()
    const updates = {
      state: () => ({ status: "unsupported" as const, version: "0.0.1" }),
      check: async () => ({ status: "unsupported" as const, version: "0.0.1" }),
      localAsk: () => auto.ask().then((answer) => ({ ...answer, source: true })),
      localAnswer: () => ({ ...auto.answer(), source: true }),
    }
    const place = { updates, lifecycle: { snapshot: () => ({ work: [], revision: "", operation: { kind: "idle" as const } }), command: async () => { throw new Error("only the automatic update installs here") } } }
    let running = { build: "b".repeat(12), revision: "5".repeat(40) }
    const calls: string[] = []
    const followRoot = join(root, "follow")
    await mkdir(followRoot, { recursive: true })
    const follow = new DeviceFollow({
      self: () => ({ version: "0.0.1", build: "a".repeat(12) }),
      devices: async () => ({ devices: [{ id: "studio", name: "Studio", kind: "desktop", appVersion: "0.0.1", link: { up: true } }], current: "me" }),
      call: async (_device, channel) => {
        calls.push(channel)
        if (channel === "mako:place-version") {
          const update = placeUpdateState(place)
          return JsonSchema.parse(JSON.parse(JSON.stringify({ version: "0.0.1", ...running, ...update && { update } })))
        }
        return JsonSchema.parse(JSON.parse(JSON.stringify(await placeUpdate(place))))
      },
      file: join(followRoot, "device-follow.json"),
      changed: () => {},
      log: () => {},
      now,
    })
    assert.equal(placeUpdateState(place), undefined, "not looked at yet: nothing to say unasked")
    await follow.sweep()
    assert.deepEqual(builder.started, ["upstream"], "asked, it builds the upstream now, not at its next look an hour away")
    assert.deepEqual(follow.state().devices.studio?.update, { kind: "downloading", version: upstream.slice(0, 8) })
    assert.equal(follow.state().devices.studio?.state, "updating")
    calls.length = 0
    advance(60_000)
    await follow.sweep()
    assert.deepEqual(calls, ["mako:place-version"], "its own word says it's building: not asked again")
    assert.deepEqual(await placeUpdate(place), { kind: "downloading", version: upstream.slice(0, 8) }, "asked again, it answers how it stands")
    assert.deepEqual(builder.started, ["upstream"], "one build")
    builder.set({ kind: "ready", build: built(upstream), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()
    assert.deepEqual(placeUpdateState(place), { kind: "installing", version: upstream.slice(0, 8) })
    lifecycle.working = true
    await auto.tick()
    assert.equal(lifecycle.installs, 0, "never mid-turn")
    lifecycle.working = false
    advance(1_000)
    await auto.tick()
    advance(timing.quietMs)
    await auto.tick()
    assert.equal(lifecycle.installs, 1, "installed once quiet")
    await auto.stop()
    // It reopened on the new build: the follower reads it current, and asked again it has nothing newer.
    running = { build: "c".repeat(12), revision: upstream }
    has = true
    builder.set({ kind: "idle" })
    const reopened = make(builder, hooks, join(root, "asked/auto.json")).auto
    await reopened.start()
    updates.localAsk = () => reopened.ask().then((answer) => ({ ...answer, source: true }))
    updates.localAnswer = () => ({ ...reopened.answer(), source: true })
    await follow.sweep()
    assert.equal(follow.state().devices.studio?.state, "current")
    assert.deepEqual(await placeUpdate(place), { kind: "current", version: upstream.slice(0, 8) })
    assert.deepEqual(builder.started, ["upstream"], "nothing more to build")
    await reopened.setOn(false)
    assert.deepEqual(await placeUpdate(place), { kind: "unsupported", why: "Mako there builds its updates only when someone there asks it to." })
    await reopened.stop()
    // A failed build reads failed, and asking again within its backoff doesn't build it again.
    const broken = "7".repeat(40)
    const failing = fakeBuilder(broken, () => false)
    const again = make(failing, hooks, join(root, "failing/auto.json")).auto
    await again.start()
    assert.equal((await localPlaceAsk(again)).kind, "downloading")
    failing.set({ kind: "error", message: "Packaging failed on origin/main at 77777777." })
    again.builderChanged()
    assert.deepEqual(await localPlaceAsk(again), { kind: "failed", why: "Packaging failed on origin/main at 77777777." })
    assert.deepEqual(failing.started, ["upstream"], "backoff holds against a device that asks again")
    await again.stop()
    assert.deepEqual(localPlaceUpdate({ state: { on: true, step: { kind: "watching" }, lookedAt: null, nextAt: null, failed: null }, current: null, source: false }), { kind: "unsupported", why: "Mako there has no checkout to build its updates from." })
  }

  {
    // An Apex with Fins is never quiet for ten minutes: past its safe point, with nobody at the Mac, the build installs
    // anyway when every piece of work is a turn the next start continues, handing them to it. Work that wouldn't go on
    // keeps it waiting (`held`). The next host, running the revision, says what it did once.
    const upstream = "8".repeat(40)
    let has = false
    const builder = fakeBuilder(upstream, (commit) => has && commit === upstream)
    const { lifecycle, hooks } = fakeLifecycle()
    const file = join(root, "safe/auto.json")
    const { auto, machine } = make(builder, hooks, file)
    await auto.start()
    await auto.look()
    lifecycle.working = true
    lifecycle.handsOff = 3
    builder.set({ kind: "ready", build: built(upstream), changes: null, from: "upstream", automatic: true })
    auto.builderChanged()
    const step = auto.state().step
    assert.equal(step.kind === "waiting" && step.safeAt, new Date(clock + timing.safePointMs).toISOString(), "its safe point is an hour after it's ready")
    for (let minute = 0; minute < 59; minute += 1) {
      advance(60_000)
      await auto.tick()
    }
    assert.equal(waitingFor(auto), "turns", "agents at work hold it before its safe point")
    assert.equal(lifecycle.handedOff + lifecycle.installs, 0)
    advance(60_000)
    machine.idle = 30
    await auto.tick()
    assert.equal(waitingFor(auto), "person", "never under the person's hands")
    machine.idle = 600
    lifecycle.handsOff = null
    await auto.tick()
    assert.equal(waitingFor(auto), "held", "work a restart wouldn't continue holds it past the safe point")
    assert.equal(lifecycle.handedOff, 0)
    lifecycle.handsOff = 3
    await auto.tick()
    assert.equal(lifecycle.handedOff, 1, "past the safe point, away, every turn one the next start continues: it installs, handing them off")
    assert.equal(lifecycle.installs, 0, "not through the wait for quiet, which agents at work never end")
    assert.deepEqual(z.object({ install: z.object({ revision: z.string(), handedOff: z.number() }).passthrough() }).passthrough().parse(JSON.parse(readFileSync(file, "utf8"))).install, { revision: upstream, at: new Date(clock).toISOString(), handedOff: 3 }, "the install is written before it's asked")
    await auto.stop()

    // The next host runs that revision: it says so once, with the turns it handed off, and forgets the record.
    has = true
    const after = make(fakeBuilder(upstream, (commit) => commit === upstream), hooks, file).auto
    await after.start()
    assert.deepEqual(after.state().installed, { revision: upstream, at: new Date(clock).toISOString(), handedOff: 3 })
    await after.stop()
    const later = make(fakeBuilder(upstream, (commit) => commit === upstream), hooks, file).auto
    await later.start()
    assert.equal(later.state().installed, undefined, "said by the host that came from it, not by every one after")
    await later.stop()

    // A ready build of its own an earlier host kept (`LocalUpdates` takes it back) waits again from the start.
    const kept = fakeBuilder(upstream, () => false)
    kept.set({ kind: "ready", build: built(upstream), changes: null, from: "upstream", automatic: true })
    const resumed = make(kept, hooks, join(root, "kept/auto.json")).auto
    await resumed.start()
    assert.equal(resumed.state().step.kind, "waiting", "a kept build waits for quiet again, never dropped")
    await resumed.stop()
  }

  {
    // The words under the switch.
    const time = (iso: string) => iso.slice(11, 16)
    const base: AutoUpdateState = { on: true, step: { kind: "watching" }, lookedAt: "2026-12-09T12:00:00.000Z", nextAt: "2026-12-09T13:00:00.000Z", failed: null }
    assert.equal(autoUpdateText(base, "origin/main", time), "Builds origin/main in a clean copy when it moves, never your uncommitted files, and installs once agents are quiet or at a safe point. Looked at 12:00; next at 13:00.")
    const waiting = { kind: "waiting" as const, revision: "abcdef0123", since: base.lookedAt!, safeAt: "2026-12-09T13:00:00.000Z" }
    assert.equal(autoUpdateText({ ...base, step: { ...waiting, for: "person" } }, "origin/main", time), "Built origin/main at abcdef01; it installs once you step away from the Mac, and Mako reopens by itself.")
    assert.equal(autoUpdateText({ ...base, step: { ...waiting, for: "turns" } }, "origin/main", time), "Built origin/main at abcdef01; it installs once no agent has worked for a while, and Mako reopens by itself. If agents are still working at 13:00, it installs once you're away: their turns pause and go on after it.")
    assert.equal(autoUpdateText({ ...base, step: { ...waiting, for: "held" } }, "origin/main", time), "Built origin/main at abcdef01; it installs once work a restart wouldn't continue by itself ends, and Mako reopens by itself.")
    assert.equal(autoUpdateText({ ...base, step: { kind: "installing", revision: "abcdef0123", handingOff: 3 } }, "origin/main", time), "Installing abcdef01; 3 turns pause and go on once Mako reopens.")
    assert.equal(autoUpdateText({ ...base, installed: { revision: "abcdef0123", at: "2026-12-09T11:40:00.000Z", handedOff: 2 } }, "origin/main", time), "Installed abcdef01 by itself at 11:40; 2 turns working then went on after it. Builds origin/main in a clean copy when it moves, never your uncommitted files, and installs once agents are quiet or at a safe point. Looked at 12:00; next at 13:00.")
    assert.equal(autoUpdateText({ ...base, on: false, step: { kind: "off" } }, "origin/main", time), "Off. Mako builds and installs only when you choose.")
  }

  {
    // The install target: /Applications, unless a proof's scratch app names its own bundle.
    assert.equal(localInstallTarget({}), APPLICATIONS_TARGET)
    assert.equal(localInstallTarget({ MAKO_LOCAL_INSTALL_TARGET: "/tmp/proof/Mako.app" }), "/tmp/proof/Mako.app")
    assert.equal(localInstallTarget({ MAKO_LOCAL_INSTALL_TARGET: "relative/Mako.app" }), APPLICATIONS_TARGET)
    assert.equal(localInstallTarget({ MAKO_LOCAL_INSTALL_TARGET: "/tmp/proof/Other.app" }), APPLICATIONS_TARGET)
    // A scratch app reopens on its own profile and home; the person's app through LaunchServices, without them.
    const host = { HOME: "/tmp/proof/home", MAKO_DATA_ROOT: "/tmp/proof/profile", MAKO_CLIENT_ID: "probe", ELECTRON_RUN_AS_NODE: "1", MAKO_WEB_SOCKET: "/tmp/proof/socket" }
    assert.deepEqual(proofLaunchEnvironment(host), { HOME: "/tmp/proof/home", MAKO_DATA_ROOT: "/tmp/proof/profile", MAKO_CLIENT_ID: "probe" })
    assert.deepEqual(desktopLaunchEnvironment(host), { HOME: "/tmp/proof/home" })
    assert.equal(autoUpdateTiming({ MAKO_AUTO_UPDATE_TIMING: JSON.stringify({ quietMs: 5000 }) }).quietMs, 5000)
    assert.equal(autoUpdateTiming({ MAKO_AUTO_UPDATE_TIMING: "nonsense" }).quietMs, AUTO_UPDATE_TIMING.quietMs)
  }

  {
    // A step runs at its niceness, not that much nicer than the host, and what it starts inherits it. CI's macOS runner
    // starts its jobs at -10, where `nice -n 7` ran the step at -3; a host already nicer than the step keeps its own.
    let printed = ""
    await runProcessGroup("/bin/sh", ["-c", "/bin/sh -c 'ps -o nice= -p $$'"], { cwd: root, env: process.env, stdio: "pipe", niceness: 7, output: (_stream, text) => { printed += text } })
    assert.equal(printed.trim(), String(Math.max(7, getPriority())), `the step runs at 7 from a host at ${getPriority()}`)
    assert.deepEqual([niceIncrement(7, 0), niceIncrement(7, -10), niceIncrement(7, 7), niceIncrement(7, 12)], [7, 17, 0, 0])
  }

  // ── End to end with Settings' builder ────────────────────────────────────
  {
    Object.assign(process.env, {
      GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    })
    await writeFile(join(root, "gitconfig"), "")
    const git = new Git()
    const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
    const log = join(root, "checks.jsonl")
    const recorder = `const fs = require("fs"), os = require("os")
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ script: process.argv[2], cwd: process.cwd(), app: fs.readFileSync("app.txt", "utf8").trim(), draft: fs.existsSync("draft.md"), nice: os.getPriority() }) + "\\n")
`
    const scripts = JSON.stringify({
      name: "mako",
      scripts: { build: "node record.cjs build", "test:application": "node record.cjs test:application", "test:renderer-assets": "node record.cjs test:renderer-assets", "package:mac:local": "node -e 0", "test:performance": "node record.cjs test:performance", "test:update-performance": "node record.cjs test:update-performance" },
    })
    const remote = join(root, "remote.git")
    const writer = join(root, "writer")
    const person = join(root, "person")
    run(root, "init", "-q", "--bare", "-b", "main", remote)
    run(root, "clone", "-q", remote, writer)
    run(writer, "checkout", "-q", "-b", "main")
    await writeFile(join(writer, "record.cjs"), recorder)
    await writeFile(join(writer, "app.txt"), "old\n")
    await writeFile(join(writer, "package.json"), scripts)
    run(writer, "add", ".")
    run(writer, "commit", "-qm", "The installed build")
    run(writer, "push", "-q", "origin", "main")
    run(root, "clone", "-q", remote, person)
    const old = run(person, "rev-parse", "HEAD")
    await writeFile(join(writer, "app.txt"), "new\n")
    run(writer, "commit", "-qam", "Main moves on")
    run(writer, "push", "-q", "origin", "main")
    const upstream = run(writer, "rev-parse", "HEAD")
    // Other sessions' work in progress in the configured checkout.
    await writeFile(join(person, "app.txt"), "half-done edit\n")
    await writeFile(join(person, "draft.md"), "notes\n")

    let packagedWith: NodeJS.ProcessEnv = {}
    const candidate = {
      async package(_checkout: string, output: string, env: NodeJS.ProcessEnv) {
        packagedWith = env
        await mkdir(join(output, "mac-arm64/Mako.app/Contents"), { recursive: true })
        await writeFile(join(output, "mac-arm64/Mako.app/Contents/Info.plist"), "<plist/>\n")
      },
      async verify(): Promise<BuildIdentity> {
        return { id: "c".repeat(16), builtAt: new Date().toISOString(), revision: packagedWith.MAKO_BUILD_REVISION ?? null, dirty: packagedWith.MAKO_BUILD_DIRTY === "1", from: "upstream", automatic: packagedWith.MAKO_BUILD_AUTOMATIC === "1" }
      },
    }
    const installed = { id: "a".repeat(16), builtAt: new Date(Date.now() - 86_400_000).toISOString(), revision: old, dirty: false }
    const updatesRoot = join(root, "updates")
    let auto: LocalAutoUpdates | null = null
    const local = new LocalUpdates(git, updatesRoot, "A".repeat(40), () => auto?.builderChanged(), installed, { statfs: async () => ({ bavail: 1e12, bsize: 1 }), candidate })
    await local.load()
    await local.select(person)
    const { lifecycle, hooks } = fakeLifecycle()
    clock = Date.now()
    const made = make(local, hooks, join(updatesRoot, "auto.json"))
    auto = made.auto
    await auto.start()
    await auto.look()
    assert.equal(local.building, true, "it builds by itself")
    const deadline = Date.now() + 60_000
    while (local.building) {
      if (Date.now() > deadline) throw new Error("the automatic build never finished")
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const state = local.snapshot().local
    assert.equal(state.kind, "ready", JSON.stringify(state))
    assert.ok(state.kind === "ready" && state.automatic && state.from === "upstream")
    assert.equal(auto.state().step.kind, "waiting")

    const checks = (await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => CheckSchema.parse(JSON.parse(line)))
    assert.deepEqual(checks.map((check) => check.script), ["build"])
    for (const check of checks) {
      assert.equal(check.cwd, join(updatesRoot, "upstream.noindex"), "in Mako's own clean copy")
      assert.equal(check.app, "new", "the upstream's commit")
      assert.equal(check.draft, false, "no untracked file of the checkout's")
      assert.equal(check.nice, Math.max(AUTOMATIC_BUILD_NICENESS, getPriority()), `${check.script} yields to other work`)
    }
    assert.equal(packagedWith.MAKO_BUILD_REVISION, upstream)
    assert.equal(packagedWith.MAKO_BUILD_DIRTY, "0")
    assert.equal(packagedWith.MAKO_BUILD_FROM, "upstream")
    assert.equal(packagedWith.MAKO_BUILD_AUTOMATIC, "1")
    assert.equal(readFileSync(join(person, "app.txt"), "utf8"), "half-done edit\n", "the checkout keeps its work")
    assert.ok(existsSync(join(person, "draft.md")))

    // A harness bump lands on main while the build waits for agents to go quiet: the next look fetches it and Settings'
    // own builder makes the newest upstream in Mako's clean copy, in place of the build waiting.
    lifecycle.working = true
    await auto.tick()
    await writeFile(join(writer, "app.txt"), "bumped\n")
    run(writer, "commit", "-qam", "A harness bump lands")
    run(writer, "push", "-q", "origin", "main")
    const bumped = run(writer, "rev-parse", "HEAD")
    assert.equal(await local.readyHas(bumped), false, "the build waiting lacks it")
    assert.equal(await local.readyHas(upstream), true, "and has its own commit")
    await auto.look()
    assert.equal(local.building, true, "the newest upstream is built in place of the build waiting")
    const rebuilt = Date.now() + 60_000
    while (local.building) {
      if (Date.now() > rebuilt) throw new Error("the replacing build never finished")
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const replaced = local.snapshot().local
    assert.ok(replaced.kind === "ready" && replaced.automatic && replaced.build.revision === bumped, JSON.stringify(replaced))
    const waitingNow = auto.state().step
    assert.ok(waitingNow.kind === "waiting" && waitingNow.revision === bumped, "and waits for quiet in its place")
    assert.equal((await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => CheckSchema.parse(JSON.parse(line))).at(-1)?.app, "bumped", "its checks ran on the bump")
    assert.equal(packagedWith.MAKO_BUILD_REVISION, bumped)
    await auto.look()
    assert.equal(local.snapshot().local.kind, "ready", "with nothing newer, the build waiting stays")
    lifecycle.working = false

    // A turn runs: no install until it ends and the quiet period passes.
    lifecycle.working = true
    advance(timing.quietMs * 2)
    await auto.tick()
    assert.equal(lifecycle.installs, 0)
    lifecycle.working = false
    advance(timing.quietMs / 2)
    await auto.tick()
    assert.equal(lifecycle.installs, 0)
    advance(timing.quietMs / 2)
    await auto.tick()
    assert.equal(lifecycle.installs, 0, "a quiet period from the first reading that found the turn ended")
    advance(timing.quietMs / 2)
    await auto.tick()
    assert.equal(lifecycle.installs, 1, "installed once quiet")
    await auto.stop()

    // The host restarts before the install happens (the person's restart, a crash): the next host takes the ready
    // build back as it was, and its automatic update waits for quiet again. It used to delete every build as it
    // started, and the update was gone with no word.
    const ready = local.snapshot().local
    const restarted = new LocalUpdates(git, updatesRoot, "A".repeat(40), () => {}, installed, { statfs: async () => ({ bavail: 1e12, bsize: 1 }), candidate })
    await restarted.load()
    assert.deepEqual(restarted.snapshot().local, ready, "the ready build is the next host's, as it was")
    assert.equal(restarted.ready, true)
    assert.deepEqual(restarted.builtFrom(), local.builtFrom(), "its harness builds are named in the same copy")
    const resumed = make(restarted, hooks, join(updatesRoot, "auto-restarted.json")).auto
    await resumed.start()
    assert.equal(resumed.state().step.kind, "waiting", "and its automatic update waits for quiet again")
    await resumed.stop()

    // The host that runs that very build lets the kept one go.
    assert.ok(ready.kind === "ready")
    const running = new LocalUpdates(git, updatesRoot, "A".repeat(40), () => {}, ready.build, { statfs: async () => ({ bavail: 1e12, bsize: 1 }), candidate })
    await running.load()
    assert.equal(running.snapshot().local.kind, "idle", "the build now running isn't offered again")
    assert.equal(existsSync(join(updatesRoot, "ready.json")), false, "nor kept")
    git.close()
  }
  console.log("local auto updates: scheduler, waits, backoff, switch and an end-to-end clean build passed")
} finally {
  await rm(root, { recursive: true, force: true })
}
