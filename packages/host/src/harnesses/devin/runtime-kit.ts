import { hostCommand } from "../../base/host-command.js"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { rm, writeFile } from "node:fs/promises"
import { arch, platform } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { namedBy, type RuntimeKit } from "../runtime-pins.js"

/** Devin's manifest of one version: each platform's archive and its SHA-256. */
const manifestUrl = (version: string) => `https://static.devin.ai/cli/${encodeURIComponent(version)}/manifest.json`
const ManifestSchema = z.object({ version: z.string(), platforms: z.record(z.string(), z.object({ url: z.url(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })) })

/**
 * Devin's builds on a cloud machine: the archive its per-version manifest names for this platform, held to the
 * SHA-256 the manifest gives, run as `DEVIN_CLI_PATH`. Devin withdraws old builds (3000.12.57 back to 3000.10.23 were
 * gone by 2026-12-02), and one it no longer serves can't be installed.
 */
export const devinRuntimeKit: RuntimeKit = {
  // A cloud machine's build: Linux, on the machine's own architecture, which a device asking ahead doesn't know.
  async available(version, signal) {
    const listed = await fetch(manifestUrl(version), { signal })
    if (!listed.ok) return false
    const platforms = ManifestSchema.parse(await listed.json()).platforms
    return platforms["x86_64-unknown-linux"] !== undefined || platforms["aarch64-unknown-linux"] !== undefined
  },
  async install(version, dir, signal) {
    const target = `${arch() === "arm64" ? "aarch64" : "x86_64"}-${platform() === "darwin" ? "apple-darwin" : "unknown-linux"}`
    const listed = await fetch(manifestUrl(version), { signal })
    if (!listed.ok) throw new Error(`Devin's manifest for ${version} answered ${listed.status}: Devin no longer serves that build`)
    const build = ManifestSchema.parse(await listed.json()).platforms[target]
    if (!build) throw new Error(`Devin ${version} has no build for ${target}`)
    const archive = await fetch(build.url, { signal })
    if (!archive.ok) throw new Error(`Devin ${version}'s archive answered ${archive.status}: Devin no longer serves that build`)
    const bytes = Buffer.from(await archive.arrayBuffer())
    const sha256 = createHash("sha256").update(bytes).digest("hex")
    if (sha256 !== build.sha256) throw new Error(`Devin ${version}'s archive isn't the one its manifest names (sha256 ${sha256})`)
    const file = join(dir, "devin.tar.gz")
    await writeFile(file, bytes)
    await hostCommand("tar", ["-xzf", file, "-C", dir], { signal })
    await rm(file)
    const executable = join("bin", "devin")
    if (!existsSync(join(dir, executable))) throw new Error(`Devin ${version}'s archive has no ${executable}`)
    return executable
  },
  apply: namedBy("DEVIN_CLI_PATH"),
}
