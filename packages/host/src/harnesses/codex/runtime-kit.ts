import { join } from "node:path"
import { namedBy, npmRuntimeInstall, type RuntimeKit } from "../runtime-pins.js"
import { codexPlatformPackages } from "./platform-packages.js"

/** Codex's builds on a cloud machine: npm's package and its platform build, its launcher run as `CODEX_EXECUTABLE`. */
export const codexRuntimeKit: RuntimeKit = {
  async install(version, dir, signal) {
    await npmRuntimeInstall([`@openai/codex@${version}`, ...codexPlatformPackages(version)], dir, signal)
    return join("node_modules", ".bin", "codex")
  },
  apply: namedBy("CODEX_EXECUTABLE"),
}
