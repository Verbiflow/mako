import { arch, platform } from "node:os"
import { join } from "node:path"
import { namedBy, npmRuntimeInstall, runnablePlatformBuild, type RuntimeKit } from "../runtime-pins.js"

/** OpenCode's builds on a cloud machine: npm's platform build, which the package's postinstall would only link, run as `OPENCODE_BIN_PATH`. */
export const openCodeRuntimeKit: RuntimeKit = {
  async install(version, dir, signal) {
    await npmRuntimeInstall([`@opencode/cli@${version}`], dir, signal)
    const os = platform() === "win32" ? "windows" : platform()
    return runnablePlatformBuild(dir, "@opencode", `cli-${os}-${arch()}`, join("bin", os === "windows" ? "opencode.exe" : "opencode"), signal)
  },
  apply: namedBy("OPENCODE_BIN_PATH"),
}
