import { arch, platform } from "node:os"
import { namedBy, npmRuntimeInstall, runnablePlatformBuild, type RuntimeKit } from "../runtime-pins.js"

/**
 * Claude Code's builds on a cloud machine, for a device whose Mako ships another than the image's: npm's platform
 * build of the CLI, run as a configured executable (`CLAUDE_CODE_EXECUTABLE`) instead of the Agent SDK's.
 */
export const claudeRuntimeKit: RuntimeKit = {
  async install(version, dir, signal) {
    await npmRuntimeInstall([`@anthropic-ai/claude-code@${version}`], dir, signal)
    return runnablePlatformBuild(dir, "@anthropic-ai", `claude-code-${platform()}-${arch()}`, platform() === "win32" ? "claude.exe" : "claude", signal)
  },
  apply: namedBy("CLAUDE_CODE_EXECUTABLE"),
}
