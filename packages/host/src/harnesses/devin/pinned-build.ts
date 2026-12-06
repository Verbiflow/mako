import { z } from "zod"
import type { BuildTarget } from "../../contracts/harness-builds.js"
import type { PinnedBuildSource } from "../pinned-builds.js"

/** Devin's names for Mako's targets, as its per-version manifest lists them. */
const DEVIN_TARGETS = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-x64": "x86_64-unknown-linux",
  "linux-arm64": "aarch64-unknown-linux",
  "win32-x64": "x86_64-pc-windows",
  "win32-arm64": "aarch64-pc-windows",
} as const satisfies Record<BuildTarget, string>
const ManifestSchema = z.lazy(() => z.object({ version: z.string(), platforms: z.record(z.string(), z.object({ url: z.url(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })) }))

/**
 * Mako's own Devin CLI: the archive Devin's per-version manifest names for the target, with the sha256 it gives.
 * Devin withdraws each build a day or so after the next ships, so the manifest also names Mako's kept copy
 * (`scripts/pin-harness-builds.ts` adds it from `vendor/harness-builds/sources.json`).
 */
export const devinPinnedBuild: PinnedBuildSource = {
  async artifact(version, target, signal) {
    const listed = await fetch(`https://static.devin.ai/cli/${encodeURIComponent(version)}/manifest.json`, { signal })
    if (!listed.ok) throw new Error(`Devin's manifest for ${version} answered ${listed.status}`)
    const build = ManifestSchema.parse(await listed.json()).platforms[DEVIN_TARGETS[target]]
    if (!build) return null
    const windows = target.startsWith("win32")
    return { url: build.url, sha256: build.sha256, archive: windows ? "zip" : "tar.gz", executable: windows ? "bin/devin.exe" : "bin/devin" }
  },
}
