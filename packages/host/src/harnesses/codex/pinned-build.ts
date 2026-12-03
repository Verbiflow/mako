import { npmTarball, type PinnedBuildSource } from "../pinned-builds.js"
import { CODEX_BUILDS } from "./executable.js"

/**
 * Mako's own Codex: npm's per-platform package of the version (`@openai/codex@<version>-<target>`), whose native build
 * runs directly, as `codexLaunch` runs npm's. Its `codex-path` folder beside it holds the `rg` it searches with.
 */
export const codexPinnedBuild: PinnedBuildSource = {
  async artifact(version, target, signal) {
    const build = CODEX_BUILDS.get(target)
    if (!build) return null
    const { url } = await npmTarball("@openai/codex", `${version}-${target}`, signal)
    return { url, archive: "tar.gz", executable: `package/vendor/${build.target}/bin/${target.startsWith("win32") ? "codex.exe" : "codex"}` }
  },
}
