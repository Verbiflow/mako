import type { BuildTarget } from "../../contracts/harness-builds.js"
import type { PinnedBuildSource } from "../pinned-builds.js"
import { builds, version as built } from "./builds.js"

/** Google's names for Mako's targets, as `builds.ts` keeps them. */
const AGY_TARGETS = {
  "darwin-arm64": "darwin_arm64",
  "darwin-x64": "darwin_amd64",
  "linux-x64": "linux_amd64",
  "linux-arm64": "linux_arm64",
  "win32-x64": "windows_amd64",
  "win32-arm64": "windows_arm64",
} as const satisfies Record<BuildTarget, keyof typeof builds>

/** Mako's own agy: Google's release file of the version `builds.ts` keeps, an archive holding `antigravity` (an `.exe` on Windows). */
export const antigravityPinnedBuild: PinnedBuildSource = {
  async artifact(version, target) {
    if (version !== built) throw new Error(`agy ${version} isn't the build builds.ts keeps (${built})`)
    const { url } = builds[AGY_TARGETS[target]]
    return target.startsWith("win32") ? { url, archive: "file", executable: "agy.exe" } : { url, archive: "tar.gz", executable: "antigravity" }
  },
  // agy's interactive CLI spawns an updater that replaces the binary in place, whatever folder it runs from
  // ("Spawned background update process"; seen 2026-12-02 on 1.5.22): this turns it off.
  environment: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
}
