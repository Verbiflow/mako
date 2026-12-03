import { npmTarball, type PinnedBuildSource } from "../pinned-builds.js"

/**
 * Mako's own Grok: npm's per-platform package, which ships the binary brotli-compressed (`bin/grok.br`) for its
 * postinstall to unpack into `~/.grok/bin`, the person's; Mako unpacks it into its own folder instead.
 */
export const grokPinnedBuild: PinnedBuildSource = {
  async artifact(version, target, signal) {
    const exe = target.startsWith("win32") ? "grok.exe" : "grok"
    const { url } = await npmTarball(`@xai-official/grok-${target}`, version, signal)
    return { url, archive: "tar.gz", brotli: `package/bin/${exe}.br`, executable: `package/bin/${exe}` }
  },
  environment: { GROK_DISABLE_AUTOUPDATER: "1" },
}
