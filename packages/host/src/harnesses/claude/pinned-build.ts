import { npmTarball, type PinnedBuildSource } from "../pinned-builds.js"
import { CLAUDE_VERSIONS } from "./versions.js"

/**
 * Mako's own Claude Code: the build the Agent SDK in Mako's lockfile ships for each platform, the one the app carries.
 * A host made without it (a Linux device's image without Claude) downloads the same build. `version` is Claude Code's;
 * the package is the SDK's, released with it.
 */
export const claudePinnedBuild: PinnedBuildSource = {
  async artifact(version, target, signal) {
    const sdk = CLAUDE_VERSIONS.bundled
    if (!sdk || version !== CLAUDE_VERSIONS.tested) throw new Error(`Claude Code ${version} isn't the build the SDK in Mako's lockfile ships (${CLAUDE_VERSIONS.tested})`)
    const { url } = await npmTarball(`${sdk.package}-${target}`, sdk.version, signal)
    return { url, archive: "tar.gz", executable: `package/${target.startsWith("win32") ? "claude.exe" : "claude"}` }
  },
  environment: { DISABLE_AUTOUPDATER: "1" },
}
