import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { BUILD_TARGETS, HarnessBuildsSchema, type BuildTarget, type HarnessBuilds, type PinnedArtifact, type PinnedBuild } from "@mako/host/contracts/harness-builds"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { HARNESS_BUILDS } from "@mako/host/harnesses/harness-builds"

/**
 * Writes the builds this Mako release runs from its own copies (`packages/host/src/harnesses/harness-builds.ts`,
 * `docs/pinned-harness-builds.md`): for each harness whose updates source says where its builds are published
 * (`pinned`), its `versions.tested`, and for every target, the archive's URL, size and sha256, read off the bytes
 * themselves. A digest the vendor publishes (Devin's) or npm's integrity must agree with them. A Devin archive Mako
 * keeps (`vendor/harness-builds/sources.json`) is named as the mirror.
 *
 *   npx tsx scripts/pin-harness-builds.ts             every harness whose entry isn't its tested version
 *   npx tsx scripts/pin-harness-builds.ts codex grok  those harnesses, whatever the file says
 *   npx tsx scripts/pin-harness-builds.ts --check     no network: fails when an entry isn't its harness's tested
 */
const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { check: { type: "boolean", default: false } } })
const REPO = join(import.meta.dirname, "..")
const FILE = join(REPO, "packages/host/src/harnesses/harness-builds.ts")
const KEPT = join(REPO, "vendor/harness-builds/sources.json")
const KEPT_REPOSITORY = "Verbiflow/mako"

const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const pinned = host.updateSources.list().filter((source) => source.pinned && source.versions)

const stale = pinned.filter((source) => HARNESS_BUILDS.builds[source.provider]?.version !== source.versions!.tested)
const extra = Object.keys(HARNESS_BUILDS.builds).filter((harness) => !pinned.some((source) => source.provider === harness))
if (options.check) {
  const problems = [
    ...stale.map((source) => `${source.provider}: the manifest has ${HARNESS_BUILDS.builds[source.provider]?.version ?? "no build"}, its tested is ${source.versions!.tested}`),
    ...extra.map((harness) => `${harness}: the manifest pins it, but no harness declares where its builds are`),
  ]
  if (problems.length) {
    console.error(`harness-builds.ts is behind the harnesses' declarations. Run npx tsx scripts/pin-harness-builds.ts:\n${problems.join("\n")}`)
    process.exit(1)
  }
  console.log(`harness-builds.ts pins ${pinned.map((source) => `${source.provider} ${source.versions!.tested}`).join(", ")}`)
  process.exit(0)
}

const chosen = positionals.length ? pinned.filter((source) => positionals.includes(source.provider)) : stale
for (const name of positionals) if (!pinned.some((source) => source.provider === name)) throw new Error(`${name} declares no pinned builds`)

const KeptSchema = z.object({ builds: z.array(z.object({ harness: z.string(), version: z.string(), archive: z.string(), sha256: z.string() })) })
const kept = existsSync(KEPT) ? KeptSchema.parse(JSON.parse(readFileSync(KEPT, "utf8"))).builds : []

/** `url`'s bytes, hashed as they stream: sha256, sha512 (npm's integrity) and size. Nothing is kept on disk. */
async function digest(url: string): Promise<{ sha256: string; sha512: string; size: number }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) })
  if (!response.ok || !response.body) throw new Error(`${url} answered ${response.status}`)
  const sha256 = createHash("sha256")
  const sha512 = createHash("sha512")
  let size = 0
  for await (const chunk of response.body) {
    sha256.update(chunk)
    sha512.update(chunk)
    size += chunk.length
  }
  return { sha256: sha256.digest("hex"), sha512: sha512.digest("base64"), size }
}

async function pin(source: (typeof pinned)[number]): Promise<PinnedBuild> {
  const version = source.versions!.tested
  const targets: Partial<Record<BuildTarget, PinnedArtifact>> = {}
  await Promise.all(BUILD_TARGETS.map(async (target) => {
    const found = await source.pinned!.artifact(version, target, AbortSignal.timeout(60_000))
    if (!found) return
    const read = await digest(found.url)
    if (found.sha256 && found.sha256 !== read.sha256) throw new Error(`${source.provider} ${version} ${target}: ${found.url} isn't the build its vendor's digest names`)
    const npm = found.url.startsWith("https://registry.npmjs.org/") ? await integrity(found.url) : undefined
    if (npm && npm !== `sha512-${read.sha512}`) throw new Error(`${source.provider} ${version} ${target}: ${found.url} isn't the tarball npm's integrity names`)
    const mirror = kept.find((build) => build.harness === source.provider && build.version === version && build.sha256 === read.sha256)
    const { sha256: _vendor, ...rest } = found
    targets[target] = {
      ...rest,
      ...mirror && { mirror: `https://github.com/${KEPT_REPOSITORY}/releases/download/harness-builds-${mirror.harness}-${mirror.version}/${mirror.archive}` },
      sha256: read.sha256,
      size: read.size,
    }
    console.log(`${source.provider} ${version} ${target}: ${(read.size / 1e6).toFixed(0)} MB, sha256 ${read.sha256.slice(0, 12)}…`)
  }))
  // Targets in a stable order, so a bump's diff shows only what moved.
  return { version, targets: Object.fromEntries(BUILD_TARGETS.flatMap((target) => (targets[target] ? [[target, targets[target]]] : []))) }
}

const NpmIntegritySchema = z.object({ dist: z.object({ integrity: z.string().optional() }) })

/** npm's integrity for a tarball, read from the version's metadata the tarball URL names. */
async function integrity(url: string): Promise<string | undefined> {
  const match = /^https:\/\/registry\.npmjs\.org\/((?:@[^/]+\/)?[^/]+)\/-\/[^/]+?-(\d[^/]*)\.tgz$/.exec(url)
  if (!match) return undefined
  const response = await fetch(`https://registry.npmjs.org/${match[1]!.replaceAll("/", "%2f")}/${match[2]}`)
  if (!response.ok) return undefined
  return NpmIntegritySchema.parse(await response.json()).dist.integrity
}

const builds: HarnessBuilds = { format: 1, builds: { ...HARNESS_BUILDS.builds } }
for (const harness of extra) delete builds.builds[harness]
for (const source of chosen) builds.builds[source.provider] = await pin(source)
const ordered: HarnessBuilds = HarnessBuildsSchema.parse({ format: 1, builds: Object.fromEntries(pinned.map((source) => source.provider).filter((harness) => builds.builds[harness]).map((harness) => [harness, builds.builds[harness]])) })
writeFileSync(FILE, [
  "// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each",
  "// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.",
  'import type { HarnessBuilds } from "../contracts/harness-builds.js"',
  "",
  `export const HARNESS_BUILDS: HarnessBuilds = ${JSON.stringify(ordered, null, 2)}`,
  "",
].join("\n"))
console.log(`Wrote ${FILE}: ${chosen.map((source) => `${source.provider} ${source.versions!.tested}`).join(", ") || "nothing moved"}`)
