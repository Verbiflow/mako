import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { testScratch } from "./lib/test-scratch.mjs"
import { buildTarget, type HarnessBuilds } from "@mako/host/contracts/harness-builds"
import { newThreadRoute } from "@mako/host/contracts/new-thread-route"
import type { HarnessDescriptor } from "@mako/host/contracts/providers-acp"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { describeHarnesses } from "@mako/host/harnesses/harness-descriptors"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { nativeHarnesses } from "@mako/host/harnesses/native-runner"
import { fetchOwnCopies, PinnedBuilds, pinnedArtifact } from "@mako/host/harnesses/pinned-builds"
import { RuntimeUpdates } from "@mako/host/harnesses/runtime-updates"
import type { ProviderUpdateSource } from "@mako/host/harnesses/update-source"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { personNow } from "../src/state/screen-origin"

/** The vendor's feed, never asked in a test: it names nothing newer than any build here. */
const noNewerRelease = async () => "0.0.0"

/**
 * A new Thread starts through the live driver even while Mako's copy of its harness isn't in place (2026-12-03: a
 * window opened before agy 1.5.22 landed kept `live: false` for Antigravity, and its first message went to the
 * headless start, which has no runner for it). A start gets the copy first: at once, after the download under way, or
 * after one it begins; every window hears when the copy lands; and a send reads the host's truth, not the window's.
 */
const target = buildTarget(process.platform, process.arch)
assert.ok(target, "this machine is one Mako pins builds for")
const scratch = testScratch("mako-startable-")
const PINNED = ["claude", "codex", "opencode", "grok", "devin", "antigravity"] as const

{
  // `ready`: a start's wait for Mako's copy, on a fake vendor.
  const stage = join(scratch, "stage")
  await mkdir(join(stage, "package", "bin"), { recursive: true })
  await writeFile(join(stage, "package", "bin", "fake"), "#!/bin/sh\necho fake 1.2.3\n", { mode: 0o755 })
  const archive = join(scratch, "fake.tgz")
  execFileSync("tar", ["-czf", archive, "-C", stage, "package"])
  const bytes = await readFile(archive)
  const manifest: HarnessBuilds = {
    format: 1,
    builds: { fake: { version: "1.2.3", targets: { [target]: { url: "https://vendor.example/fake.tgz", sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, archive: "tar.gz", executable: "package/bin/fake" } } } },
  }
  let served = 0
  let vendor: "up" | "down" = "up"
  /** Its resolver finds a build Mako ships first, as Claude Code's finds the Agent SDK's. */
  let bundled = false
  /** Held open while set: a download under way. */
  let gate: Promise<void> | undefined
  // SAFETY: the stand-in answers only the one call PinnedBuilds makes, a GET of a URL.
  const fetcher = (async (_input: string | URL | Request) => {
    served++
    await gate
    return vendor === "up" ? new Response(bytes) : new Response("gone", { status: 404 })
  }) as typeof fetch
  // The person's own install, which is what has the host fetch Mako's copy without being asked (`fetchOwnCopies`).
  const own = join(scratch, "theirs-fake")
  await writeFile(own, "#!/bin/sh\necho fake 1.0.0\n", { mode: 0o755 })
  const root = join(scratch, "builds")
  const builds = new PinnedBuilds({ root, manifest, target, fetch: fetcher, progress: (progress) => updates.progressed(progress) })
  const binary = join(root, "fake", "1.2.3", "package", "bin", "fake")
  const fake: ProviderUpdateSource = {
    provider: "fake",
    binary: (env) => env.MAKO_HARNESS_BUILDS === "none" || bundled ? own : existsSync(join(root, "fake", "1.2.3", "build.json")) ? binary : null,
    versions: { tested: "1.2.3", oldest: "1.0.0", interchangeable: { from: "1.2.3", through: "1.2.3", how: "test" }, feed: { npm: "fake-cli" }, checked: { on: "2026-12-03", how: "test" } },
    pinned: { artifact: async () => null },
    install: [],
  }
  const changed: string[] = []
  const phases: Array<string | undefined> = []
  const updates = new RuntimeUpdates({ served: noNewerRelease,
    sources: () => [fake],
    processes: new DiscoveryProcesses(),
    path: join(scratch, "readings.json"),
    emit: (state) => phases.push(state.fake?.phase),
    env: () => ({ PATH: "/usr/bin:/bin", MAKO_HARNESS_BUILDS: root }),
    latest: async () => { throw new Error("no registry here") },
    onRuntimeChanged: ({ provider }) => changed.push(provider),
  })
  updates.useBuilds(builds)
  await updates.refresh()
  assert.equal(updates.fetchesOwnCopy("fake"), true, "Mako runs its own copy of a pinned harness")
  assert.equal(updates.fetchesOwnCopy("cursor"), false, "nor of one it pins no build of")
  await updates.ready("cursor")

  // No copy and no download: the start begins one, and the reading after it says the harness runs.
  await updates.ready("fake")
  assert.equal(served, 1)
  assert.ok(builds.placed("fake"), "the start's copy is in place when it launches")
  assert.ok(phases.includes("installing"), "the row said the copy was coming while it came")
  assert.deepEqual(changed, ["fake"], "the landing is a runtime change, which every window hears as descriptors")
  await updates.ready("fake")
  assert.equal(served, 1, "a copy in place is never fetched again")

  // A start while the host's own fetch is under way, and a second start beside it, share that one download.
  await rm(join(root, "fake"), { recursive: true, force: true })
  await updates.refresh()
  let open!: () => void
  gate = new Promise<void>((resolve) => { open = resolve })
  const background = fetchOwnCopies(builds, updates)
  const starts = Promise.all([updates.ready("fake"), updates.ready("fake")])
  for (let waited = 0; served < 2 && waited < 500; waited++) await new Promise((resolve) => setTimeout(resolve, 10))
  open()
  gate = undefined
  await Promise.all([starts, background])
  assert.equal(served, 2, "one download for the background fetch and both starts")
  assert.ok(builds.placed("fake"))

  // A harness whose launch finds a build already (Claude Code on the Agent SDK's) has nothing fetched for a start.
  await rm(join(root, "fake"), { recursive: true, force: true })
  bundled = true
  await updates.ready("fake")
  assert.equal(served, 2, "nothing downloaded for a harness that runs a bundled build")
  assert.equal(builds.placed("fake"), undefined)
  bundled = false

  // A copy that can't come fails the start with why, never a start that finds nothing.
  await updates.refresh()
  vendor = "down"
  await assert.rejects(updates.ready("fake"), /Mako couldn't get fake ready/)
  console.log("startable before its copy: a start waits for Mako's copy, begins its download, shares one, and says why one failed")
}

{
  // Every pinned harness, on its real definition, in a host whose copies haven't landed yet.
  const root = join(scratch, "host-builds")
  await mkdir(root, { recursive: true })
  process.env.MAKO_HARNESS_BUILDS = root
  const context = detachedHarnessContext(new NativeStores(false), join(scratch, "data"))
  const host = createHarnessHost(context)
  const describe = () => describeHarnesses(host, {
    live: (provider) => host.liveDrivers.startable(provider, context.appRoot),
    resumable: new Set(nativeHarnesses(host.nativeRunners)),
  })
  for (const harness of PINNED) assert.ok(pinnedArtifact(harness), `${harness} is pinned for this machine`)

  // What a window opened before the copy landed was told: Antigravity, with no copy and no headless runner, had no way
  // to start, and its first message went to the headless start that refused it.
  const before = describe()
  const antigravity = before.find((entry) => entry.provider === "antigravity")
  assert.equal(host.liveDrivers.get("antigravity")?.available(context.appRoot), false, "agy isn't in place yet")
  assert.equal(antigravity?.live, false, "unbound, a missing copy reads as unstartable: the 2026-12-03 window")
  assert.equal(antigravity?.resumable, false, "and Antigravity has no headless runner to fall back on")

  // Bound as a host binds it: a start fetches the copy, so every pinned harness can start before it lands.
  host.liveDrivers.fetchOwnCopies((provider) => pinnedArtifact(provider) !== undefined)
  const now: HarnessDescriptor[] = describe()
  for (const harness of [...PINNED, "cursor"]) {
    assert.equal(host.liveDrivers.startable(harness, context.appRoot), true, `${harness} can start while its copy comes`)
    assert.deepEqual(newThreadRoute(now.find((entry) => entry.provider === harness), harness), { kind: "live" }, `a new ${harness} Thread starts live`)
  }
  assert.equal(host.liveDrivers.startable("nobody", context.appRoot), false, "a harness with no driver never is")
  assert.deepEqual(newThreadRoute(undefined, "nobody"), { kind: "unavailable", harness: "nobody" })

  // The copy lands: the driver runs now, by its own reading.
  const agy = pinnedArtifact("antigravity")!
  const folder = join(root, "antigravity", agy.version)
  await mkdir(join(folder, agy.artifact.executable, ".."), { recursive: true })
  await writeFile(join(folder, agy.artifact.executable), "#!/bin/sh\n", { mode: 0o755 })
  await writeFile(join(folder, "build.json"), "{}")
  assert.equal(host.liveDrivers.get("antigravity")?.available(context.appRoot), true, "agy in place runs now")
  assert.equal(HARNESS_BUILDS.builds.cursor, undefined, "Cursor runs on the SDK Mako bundles, and starts live without a copy")
  console.log("startable before its copy: every pinned harness and Cursor start a new Thread live before and after the copy lands")
}

{
  // A window: opened before the copy landed, then the copy lands, then a send. The send reads the host's truth.
  /** What the host says each harness can do; the route and the start read only `provider` and `live` of it. */
  const described = (live: boolean): HarnessDescriptor[] => PINNED.map((provider) => {
    // SAFETY: nothing on this path reads a descriptor's other fields (`newThreadRoute`, `startNewThread`).
    return { provider, live } as HarnessDescriptor
  })
  let host = described(false)
  let failing = false
  const started: string[] = []
  Object.assign(globalThis, {
    window: {
      mako: { harnessDescriptors: async () => { if (failing) throw new Error("host away"); return host } },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      setInterval() {},
      clearInterval() {},
      location: { search: "" },
    },
  })
  const { threadsStore } = await import("../src/state/thread-store.ts")
  const { acp } = await import("../src/state/acp.ts")
  const { startNewThread, currentDescriptor } = await import("../src/state/new-thread-start.ts")
  acp.startThread = async (_by, harness) => { started.push(harness); return true }
  threadsStore.set({ descriptors: host })
  // The copies land; the window hasn't heard (its push went to a window still loading).
  host = described(true)
  for (const harness of PINNED) assert.equal(await startNewThread(personNow(), harness, "/repo", "hi", []), true, `${harness}'s send started`)
  assert.deepEqual(started, [...PINNED], "every send went through the live start")
  // A host that can't answer leaves what the window holds, never an empty list that routes nothing.
  failing = true
  assert.equal((await currentDescriptor("antigravity"))?.live, true)
  console.log("startable before its copy: a window that read before the copy landed sends every new Thread live")
}
