import { join } from "node:path"
import { z } from "zod"
import { hostPlatform } from "../../base/platform.js"
import { jsoncSettings, placed, text, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"
import { MANAGED } from "./authoring.js"

const CLOUDS = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]
/** A settings file's `env`, each variable as text (one that isn't reads as unset). */
const ClaudeSettings = z.lazy(() => z.object({ env: z.record(z.string(), z.string().catch("")).optional().catch(undefined) }).catch({}))

/**
 * Claude Code's model: the Anthropic API unless `ANTHROPIC_BASE_URL` says otherwise, or a cloud's when one is turned
 * on. Each settings file's `env` goes over the process's, as Claude applies them: managed settings first, then the
 * project's local and shared settings, then the user's.
 */
export const claudeModelEndpoint: ModelEndpoint = {
  via: "`ANTHROPIC_BASE_URL` or a cloud's switch, from the launch's environment under the `env` of its managed, project and user settings, as Claude Code applies them.",
  read(launch: SealedLaunch): ModelPlace {
    const platform = hostPlatform()
    const files = [
      platform === "other" ? undefined : MANAGED[platform],
      launch.cwd && join(launch.cwd, ".claude", "settings.local.json"),
      launch.cwd && join(launch.cwd, ".claude", "settings.json"),
      join(launch.env.CLAUDE_CONFIG_DIR || join(launch.home, ".claude"), "settings.json"),
    ]
    const layers = files.map((file) => jsoncSettings(file || undefined, ClaudeSettings).env ?? {})
    const value = (name: string) => layers.map((layer) => text(layer[name])).find(Boolean) ?? text(launch.env[name])
    const cloud = CLOUDS.find((name) => { const on = value(name); return on !== undefined && on !== "0" && on !== "false" })
    if (cloud) return placed(`the cloud ${cloud} turns on`)
    return placed(value("ANTHROPIC_BASE_URL") ?? "https://api.anthropic.com")
  },
}
