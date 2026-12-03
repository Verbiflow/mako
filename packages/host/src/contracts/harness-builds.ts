import { z } from "zod"

/**
 * The builds of each harness one Mako release runs, from its own copies (`docs/pinned-harness-builds.md`): the
 * version, and for each machine Mako runs on, the vendor's archive with its sha256. Written by
 * `scripts/pin-harness-builds.ts` into `harnesses/harness-builds.ts`; read by every host, the Mac's and a cloud
 * machine's, and fetched at a release's tag before an update installs (`PinnedBuilds.prefetch`).
 */

/** The machines a build is pinned for, as Node names them (`<platform>-<arch>`). */
export const BUILD_TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64", "win32-arm64"] as const
export const BuildTargetSchema = z.enum(BUILD_TARGETS)
export type BuildTarget = z.infer<typeof BuildTargetSchema>

/** The target of a machine on `platform` and `arch` (`nodePlatform()`, `process.arch`), or none where Mako pins no build. */
export function buildTarget(platform: string, arch: string): BuildTarget | undefined {
  return BuildTargetSchema.safeParse(`${platform}-${arch}`).data
}

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)

/** One target's build: where it is, the bytes it must be, and how it unpacks into an executable. */
export const PinnedArtifactSchema = z.lazy(() => z.object({
  url: z.url(),
  /**
   * Mako's kept copy of the same bytes, for a vendor that withdraws builds (Devin): tried when `url` doesn't serve
   * them. `harness-builds.yml` publishes it.
   */
  mirror: z.url().optional(),
  sha256: Sha256Schema,
  size: z.number().int().positive(),
  /** A gzipped tar (npm's packages, Devin's and agy's archives), a zip (Devin on Windows), or the executable itself. */
  archive: z.enum(["tar.gz", "zip", "file"]),
  /** The executable once unpacked, relative to the build's folder. */
  executable: z.string().min(1),
  /** A brotli-compressed file in the archive that unpacks into `executable` (Grok's npm build ships `bin/grok.br`). */
  brotli: z.string().min(1).optional(),
}).strict())
export type PinnedArtifact = z.infer<typeof PinnedArtifactSchema>

export const PinnedBuildSchema = z.lazy(() => z.object({
  /** The harness's `versions.tested`. */
  version: z.string().min(1),
  /** Each target the vendor builds for. */
  targets: z.partialRecord(BuildTargetSchema, PinnedArtifactSchema),
}).strict())
export type PinnedBuild = z.infer<typeof PinnedBuildSchema>

export const HarnessBuildsSchema = z.lazy(() => z.object({
  format: z.literal(1),
  builds: z.record(z.string().min(1).max(64), PinnedBuildSchema),
}))
export type HarnessBuilds = z.infer<typeof HarnessBuildsSchema>

/**
 * The manifest in `harnesses/harness-builds.ts` as text (fetched at a release's tag): the JSON between its
 * declaration and its last line. Throws on anything else.
 */
export function harnessBuildsFromSource(text: string): HarnessBuilds {
  const start = text.indexOf("= {")
  const end = text.lastIndexOf("}")
  if (start < 0 || end < start) throw new Error("this isn't a harness builds manifest")
  return HarnessBuildsSchema.parse(JSON.parse(text.slice(start + 2, end + 1)))
}
