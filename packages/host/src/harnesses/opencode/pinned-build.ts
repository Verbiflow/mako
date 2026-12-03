import { npmTarball, type PinnedBuildSource } from "../pinned-builds.js"

/** Mako's own OpenCode: npm's per-platform package, the one build its launcher would pick here, never the others. */
export const openCodePinnedBuild: PinnedBuildSource = {
  async artifact(version, target, signal) {
    const [platform, arch] = target.split("-")
    const os = platform === "win32" ? "windows" : platform
    const { url } = await npmTarball(`@opencode/cli-${os}-${arch}`, version, signal)
    return { url, archive: "tar.gz", executable: `package/bin/${os === "windows" ? "opencode.exe" : "opencode"}` }
  },
  environment: { OPENCODE_DISABLE_AUTOUPDATE: "1" },
}
