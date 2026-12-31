import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import { mkdir, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { testScratch } from "./lib/test-scratch.mjs"
import { join } from "node:path"
import { brotliCompressSync } from "node:zlib"
import { buildTarget, harnessBuildsFromSource, HarnessBuildsSchema, type HarnessBuilds } from "@mako/host/contracts/harness-builds"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"
import { fetchOwnCopies, PinnedBuilds, pinnedExecutable, type PinnedProgress } from "@mako/host/harnesses/pinned-builds"
import { PINNED_INSTALL, RuntimeUpdates } from "@mako/host/harnesses/runtime-updates"
import type { ProviderUpdateSource } from "@mako/host/harnesses/update-source"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { runtimeRowView } from "../src/lib/runtime-updates.ts"

/** The vendor's feed, never asked in a test: it names nothing newer than any build here. */
const noNewerRelease = async () => "0.0.0"

/**
 * Mako's own harness builds (`docs/pinned-harness-builds.md`): a download is held to its sha256, unpacked, and put in
 * place whole or not at all; the resolvers find it only in a host; Settings' rows are Mako's copy, installed by that
 * download, and the person's own install beside it, never updated; a restore weighs the copy's version; the next
 * release's builds are fetched only for harnesses Mako keeps; and copies nobody runs go.
 */
const target = buildTarget(process.platform, process.arch)
assert.ok(target, "this machine is one Mako pins builds for")
const scratch = testScratch("mako-own-builds-")
{
  // The release's manifest is the harnesses' own: every entry is one of Mako's targets, and parses from its source.
  const source = await readFile(join(import.meta.dirname, "../packages/host/src/harnesses/harness-builds.ts"), "utf8")
  assert.deepEqual(harnessBuildsFromSource(source), HarnessBuildsSchema.parse(HARNESS_BUILDS), "the manifest reads back from its file, as a prefetch reads a release's")
  for (const harness of ["claude", "codex", "opencode", "grok", "devin", "antigravity"])
    assert.ok(HARNESS_BUILDS.builds[harness]?.targets["darwin-arm64"] && HARNESS_BUILDS.builds[harness]?.targets["linux-x64"], `${harness} has a build for the Mac and the cloud`)
  assert.equal(HARNESS_BUILDS.builds.cursor, undefined, "Cursor runs on the SDK Mako bundles")

  // An archive as npm's per-platform packages are: the executable under package/, and one shipped brotli'd.
  const stage = join(scratch, "stage")
  await mkdir(join(stage, "package", "bin"), { recursive: true })
  await writeFile(join(stage, "package", "bin", "fake"), "#!/bin/sh\necho fake 1.2.3\n", { mode: 0o755 })
  await writeFile(join(stage, "package", "bin", "packed.br"), brotliCompressSync(Buffer.from("#!/bin/sh\necho packed 4.5.6\n")))
  const archive = join(scratch, "fake.tgz")
  execFileSync("tar", ["-czf", archive, "-C", stage, "package"])
  const bytes = await readFile(archive)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  const manifest = (version: string): HarnessBuilds => ({
    format: 1,
    builds: {
      fake: { version, targets: { [target]: { url: "https://vendor.example/fake.tgz", mirror: "https://mirror.example/fake.tgz", sha256, size: bytes.length, archive: "tar.gz", executable: "package/bin/fake" } } },
      packed: { version, targets: { [target]: { url: "https://vendor.example/fake.tgz", sha256, size: bytes.length, archive: "tar.gz", brotli: "package/bin/packed.br", executable: "package/bin/packed" } } },
    },
  })
  const served: string[] = []
  let vendor: "right" | "wrong" | "gone" = "right"
  // SAFETY: the stand-in answers only the one call PinnedBuilds makes, a GET of a URL.
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input)
    served.push(url)
    if (url.startsWith("https://vendor.example/") && vendor === "gone") return new Response("gone", { status: 404 })
    if (url.startsWith("https://vendor.example/") && vendor === "wrong") return new Response(Buffer.from("other bytes"))
    return new Response(bytes)
  }) as typeof fetch
  const root = join(scratch, "harness-builds")
  const progress: PinnedProgress[] = []
  const builds = new PinnedBuilds({ root, deviceDownloads: true, manifest: manifest("1.2.3"), target, fetch: fetcher, progress: (each) => progress.push(each) })
  assert.deepEqual(builds.harnesses(), ["fake", "packed"])

  // Two asks share one download, which lands whole: checked, unpacked, executable, with its record.
  const [first, second] = await Promise.all([builds.install("fake"), builds.install("fake")])
  assert.equal(first.executable, second.executable)
  assert.equal(served.length, 1, "one download for both asks")
  assert.equal(execFileSync(first.executable, { encoding: "utf8" }).trim(), "fake 1.2.3")
  assert.equal(first.folder, join(root, "fake", "1.2.3"))
  assert.ok(existsSync(join(first.folder, "build.json")))
  assert.equal(progress.at(-1)?.received, bytes.length, "progress ends at the archive's size")
  const packed = await builds.install("packed")
  assert.equal(execFileSync(packed.executable, { encoding: "utf8" }).trim(), "packed 4.5.6", "a brotli'd executable unpacks into its folder")
  assert.ok(!existsSync(join(packed.folder, "package", "bin", "packed.br")))

  // Other bytes than the pinned ones never land; Mako's kept copy is tried, and serves them.
  vendor = "wrong"
  served.length = 0
  const mirrored = await builds.install("fake", manifest("1.2.4"))
  assert.deepEqual(served, ["https://vendor.example/fake.tgz", "https://mirror.example/fake.tgz"])
  assert.equal(mirrored.version, "1.2.4")
  await assert.rejects(builds.install("packed", manifest("1.2.4")), /couldn't be downloaded.*other bytes than the pinned ones/)
  assert.ok(!existsSync(join(root, "packed", "1.2.4")), "nothing of a refused download is left in place")
  vendor = "right"

  // The resolvers find Mako's copy only in a host: undefined elsewhere, null in a host before it lands.
  const realBuild = Object.keys(HARNESS_BUILDS.builds).find((harness) => HARNESS_BUILDS.builds[harness]?.targets[target])!
  assert.equal(pinnedExecutable(realBuild, {}), undefined, "a script looks where it always did")
  assert.equal(pinnedExecutable(realBuild, { MAKO_HARNESS_BUILDS: "none" }), undefined, "none turns the copies off")
  assert.equal(pinnedExecutable(realBuild, { MAKO_HARNESS_BUILDS: root }), null, "a host whose copy isn't in place has none")
  assert.equal(pinnedExecutable("cursor", { MAKO_HARNESS_BUILDS: root }), undefined, "Mako pins no build of Cursor")

  // A launch names Mako's copy first on its PATH and turns its vendor's updater off; a start waits for a download.
  const launched = await builds.launch("fake", { PATH: "/usr/bin" }, true, { FAKE_DISABLE_AUTOUPDATER: "1" })
  assert.equal(launched.PATH, `${join(first.folder, "package", "bin")}:/usr/bin`)
  assert.equal(launched.FAKE_DISABLE_AUTOUPDATER, "1")
  assert.deepEqual(await builds.launch("unknown", { PATH: "/usr/bin" }, true), { PATH: "/usr/bin" })

  // The next release's builds come only for harnesses Mako keeps a copy of.
  const next = manifest("2.0.0")
  next.builds.other = next.builds.fake!
  const fetched = await builds.prefetch(next)
  assert.deepEqual(fetched.placed.sort(), ["fake 2.0.0", "packed 2.0.0"])
  assert.ok(!existsSync(join(root, "other")), "a harness Mako has no copy of waits for its Install")

  // Copies no manifest here names, unused for two weeks, go; this release's and recently run ones stay.
  const old = new Date(Date.now() - 20 * 24 * 60 * 60_000)
  await utimes(join(root, "fake", "1.2.4", "used"), old, old)
  await utimes(join(root, "fake", "1.2.3", "used"), old, old)
  assert.deepEqual(await builds.collect(), ["fake/1.2.4"])
  assert.ok(existsSync(join(root, "fake", "1.2.3")) && existsSync(join(root, "fake", "2.0.0")))

  // Settings: the harness's row is Mako's copy, installed by downloading it; the person's install beside it is theirs.
  const own = join(scratch, "theirs", "fake")
  await mkdir(join(scratch, "theirs"))
  await writeFile(own, "#!/bin/sh\necho fake 1.0.0\n", { mode: 0o755 })
  const hostEnv = { PATH: "/usr/bin:/bin", MAKO_HARNESS_BUILDS: root }
  const fake: ProviderUpdateSource = {
    provider: "fake",
    binary: (env) => env.MAKO_HARNESS_BUILDS === "none" ? own : (existsSync(join(root, "fake", "1.2.3", "build.json")) ? join(root, "fake", "1.2.3", "package", "bin", "fake") : null),
    npmPackage: "fake-cli",
    versions: { tested: "1.2.3", oldest: "1.0.0", interchangeable: { from: "1.1.0", through: "1.2.3", how: "test" }, feed: { npm: "fake-cli" }, checked: { on: "2026-12-02", how: "test" } },
    pinned: { artifact: async () => null },
    install: [{ label: "Install with npm", command: "npm", args: ["install", "-g", "fake-cli@1.2.3"] }],
  }
  await rm(join(root, "fake", "1.2.3"), { recursive: true, force: true })
  const emitted: unknown[] = []
  const updates = new RuntimeUpdates({ served: noNewerRelease,
    sources: () => [fake],
    processes: new DiscoveryProcesses(),
    path: join(scratch, "readings.json"),
    emit: (state) => emitted.push(state),
    env: () => hostEnv,
    latest: async () => { throw new Error("no registry here") },
  })
  updates.useBuilds(builds)
  const before = await updates.refresh()
  assert.equal(before.fake?.binary, undefined, "Mako's copy isn't in place")
  assert.equal(before.fake?.install?.command, PINNED_INSTALL, "its Install downloads Mako's copy, never npm")
  assert.match(before.fake?.install?.summary ?? "", /Mako's own copy of fake 1\.2\.3 \(\d+ MB\).*Installs of your own stay as they are/)
  assert.equal(before.fake?.installs, "1.2.3", "the version it puts in place, said before it runs")
  const theirs = before["fake:own"]
  assert.equal(theirs?.binary, own)
  assert.equal(theirs?.installed, "1.0.0")
  assert.equal(theirs?.theirs, true)
  assert.equal(theirs?.update, undefined, "Mako never updates the person's install")
  assert.equal(runtimeRowView(theirs!).detail, "Yours · older than Mako’s copy")
  assert.equal(runtimeRowView(theirs!).action, undefined)
  assert.equal(updates.restoreRuntime("fake").version, "1.2.3", "a restore weighs Mako's copy, even before it lands")
  assert.deepEqual(updates.restoreRuntime("fake").offer, { kind: "owner", owner: "Mako" })
  assert.equal(updates.restoreRuntime("fake").sole, true)

  // The harness the person uses gets Mako's copy without asking: theirs is installed.
  await fetchOwnCopies(builds, updates)
  const after = updates.snapshot()
  assert.equal(after.fake?.binary, join(root, "fake", "1.2.3", "package", "bin", "fake"))
  assert.equal(after.fake?.installed, "1.2.3")
  assert.equal(after.fake?.result?.outcome, "installed")
  assert.equal(after.fake?.channel, "managed")
  assert.equal(after.fake?.managedBy, "Mako")
  assert.equal(after.fake?.update, undefined, "Mako's copy moves only with Mako")
  assert.equal(runtimeRowView(after.fake!).detail, "Installed")
  assert.match(runtimeRowView(after.fake!, Date.now() + 60 * 60_000).detail, /Mako’s own copy/)
  // A resume on Mako's copy weighs what else could have written a session since Mako's last launch: the person's install, never Mako's copy.
  const weighed = updates.restoreRuntime("fake")
  assert.deepEqual(weighed.theirs?.map((install) => install.version), ["1.0.0"], "the person's install is among what a resume weighs, Mako's copy isn't")
  assert.ok(weighed.theirs?.every((install) => install.since === undefined || install.since === statSync(own).mtimeMs), "with when its binary was put there, while that reading holds")
  assert.equal(after.fake?.download, "removable")
  assert.equal(after["fake:own"]?.download, undefined)
  const peer = new PinnedBuilds({ root, deviceDownloads: true, manifest: manifest("1.2.3"), target, fetch: fetcher })
  const image = new PinnedBuilds({ root, manifest: manifest("1.2.3"), target, fetch: fetcher })
  await assert.rejects(image.remove("fake", first.executable), /Check the installation/)
  await assert.rejects(peer.remove("fake", own), /Check the installation/)
  await assert.rejects(updates.removeDownload("fake", "9.9.9"), /changed/)
  const record = join(first.folder, "build.json")
  const original = await readFile(record, "utf8")
  await writeFile(record, original.replace(sha256, "wrong"))
  await assert.rejects(peer.remove("fake", first.executable), /Check the installation/)
  await writeFile(record, original)
  const elsewhere = join(scratch, "elsewhere")
  await rename(first.folder, elsewhere)
  await symlink(elsewhere, first.folder, "dir")
  await assert.rejects(peer.remove("fake", first.executable), /Check the installation/)
  await rm(first.folder)
  await rename(elsewhere, first.folder)
  const entering = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const fetching = new PinnedBuilds({ root, deviceDownloads: true, manifest: manifest("1.2.3"), target, fetch: async () => {
    entering.resolve()
    await finish.promise
    return new Response(bytes)
  } })
  const future = fetching.install("fake", manifest("3.0.0"))
  await entering.promise
  try {
    await assert.rejects(peer.remove("fake", first.executable), /in use/)
  } finally {
    finish.resolve()
    await future
  }
  const release = peer.hold("fake")!
  const releaseHere = builds.hold("fake")!
  releaseHere()
  await assert.rejects(updates.removeDownload("fake", "1.2.3"), /in use/)
  release()
  const removed = await updates.removeDownload("fake", "1.2.3")
  assert.equal(removed.download, "removed")
  assert.equal(removed.binary, undefined)
  assert.equal(existsSync(first.folder), false)
  assert.equal(existsSync(own), true)
  assert.equal(existsSync(packed.executable), true)
  const restarted = new PinnedBuilds({ root, deviceDownloads: true, manifest: next, target, fetch: fetcher })
  assert.equal(restarted.placed("fake"), undefined, "even a prefetched release respects removal")
  await assert.rejects(peer.install("fake"), /Reinstall/)
  await assert.rejects(updates.ready("fake"), /Reinstall/)
  await assert.rejects(updates.install("fake"), /reinstalling/)
  await fetchOwnCopies(builds, updates)
  assert.equal((await peer.prefetch(next)).placed.some((row) => row.startsWith("fake ")), false)
  assert.equal(existsSync(first.folder), false)
  const broken = new PinnedBuilds({ root, deviceDownloads: true, manifest: manifest("1.2.3"), target, fetch: async () => new Response("bad") })
  await assert.rejects(broken.install("fake", undefined, true), /downloaded/)
  assert.equal(builds.removed("fake"), true)
  const reinstalled = await updates.install("fake", true)
  assert.equal(reinstalled.result?.outcome, "installed")
  assert.equal(reinstalled.download, "removable")
  assert.equal(restarted.removed("fake"), false)
  assert.equal(peer.placed("fake")?.executable, first.executable)
  assert.equal(await readFile(own, "utf8"), "#!/bin/sh\necho fake 1.0.0\n")
  console.log("own harness builds: downloads held to their sha256, resolvers, Settings rows, restores, prefetch and collection")
}
