import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fetchBuilds, keptRelease, readBuilds, sha256 } from "./lib/harness-builds.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * The harness builds Mako keeps (scripts/lib/harness-builds.mjs): a kept copy whose checksum matches is used as
 * is, else the vendor's bytes are fetched and checked; bytes that aren't the pinned build are refused, and a build
 * in neither place fails saying the vendor withdrew it and to move the pin. The repository's own pins name every field.
 *
 *   node scripts/test-harness-builds.mjs
 */
const root = testScratch("mako-harness-builds-")
{
  for (const build of await readBuilds(".")) assert.match(build.sha256, /^[0-9a-f]{64}$/, `${build.archive} is pinned by a sha256`)

  // A build: a tarball holding bin/devin, as Devin's archives do.
  const staged = join(root, "staged")
  await mkdir(join(staged, "bin"), { recursive: true })
  await writeFile(join(staged, "bin", "devin"), "#!/bin/sh\necho devin 9.9.9\n", { mode: 0o755 })
  const archive = join(root, "devin-9.9.9-target.tar.gz")
  execFileSync("tar", ["czf", archive, "-C", staged, "bin"])
  const bytes = await readFile(archive)
  const target = { x64: "x86_64-unknown-linux", arm64: "aarch64-unknown-linux" }[process.arch]
  const build = {
    harness: "devin", version: "9.9.9", target, archive: "devin-9.9.9-target.tar.gz", url: "https://example.invalid/devin.tar.gz", sha256: sha256(bytes),
    unpack: ".local/share/devin/cli/_versions/9.9.9",
    links: { ".local/share/devin/cli/_versions/current": "9.9.9", ".local/bin/devin": "~/.local/share/devin/cli/_versions/current/bin/devin" },
    files: { ".local/share/devin/cli/_versions/9.9.9/distribution": "curl-bash\n" },
  }

  // Fetched from its URL and checked; a kept copy is then used without a download.
  const downloads = join(root, "downloads")
  let fetched = 0
  await fetchBuilds([build], downloads, async (_url, file) => { fetched++; await writeFile(file, bytes) })
  await fetchBuilds([build], downloads, async () => { throw new Error("a kept copy is used without a download") })
  assert.equal(fetched, 1)
  // Withdrawn by its vendor, it comes from its kept release; other bytes than the pinned build are refused anywhere, and
  // a build in no place names each one and what to do.
  const withdrawn = async () => { throw new Error("curl: (22) The requested URL returned error: 403") }
  let asked
  await fetchBuilds([build], join(root, "released"), withdrawn, async (kept, file) => { asked = keptRelease(kept); await writeFile(file, bytes) })
  assert.equal(asked, "harness-builds-devin-9.9.9", "a kept build's release is a prerelease tag no Mako version can be")
  assert.equal(sha256(await readFile(join(root, "released", build.archive))), build.sha256)
  await assert.rejects(fetchBuilds([build], join(root, "other"), async (_url, file) => writeFile(file, "not the build"), async (_kept, file) => writeFile(file, "nor this")), /served other bytes than its pinned sha256/)
  await assert.rejects(fetchBuilds([build], join(root, "gone"), withdrawn, async () => { throw new Error("release not found") }),
    /devin 9\.9\.9 \(devin-9\.9\.9-target\.tar\.gz\) is in no kept copy: https:\/\/example\.invalid\/devin\.tar\.gz didn't serve it \(curl: \(22\) The requested URL returned error: 403\); release harness-builds-devin-9\.9\.9 didn't serve it \(release not found\)\. Publish it with the harness-builds workflow/)
  console.log("PASS: kept harness builds come from a checked copy, the vendor's checked bytes or their kept release, and say where each was missing")
}
