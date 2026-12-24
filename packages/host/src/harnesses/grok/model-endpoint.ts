import { join } from "node:path"
import { z } from "zod"
import { onThisComputer, placed, Setting, text, tomlSettings, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/** What of `config.toml` says where Grok's model is: its default model and each model's base URL. */
const GrokConfig = z.lazy(() => z.object({
  models: z.object({ default: Setting }).optional().catch(undefined),
  model: z.record(z.string(), z.object({ base_url: Setting }).catch({})).optional().catch(undefined),
}).catch({}))

/** Grok's model: xAI's API unless its base URLs, or the default model in its `config.toml`, point elsewhere. */
export const grokModelEndpoint: ModelEndpoint = {
  via: "`GROK_XAI_API_BASE_URL` and `GROK_CLI_CHAT_PROXY_BASE_URL`, else the default model's `base_url` in `config.toml` under `GROK_HOME`.",
  read(launch: SealedLaunch): ModelPlace {
    const urls = [text(launch.env.GROK_XAI_API_BASE_URL), text(launch.env.GROK_CLI_CHAT_PROXY_BASE_URL)].filter((url) => url !== undefined)
    // Both must be the stand-in: one left on xAI's would take the turn's requests that go through it.
    const fromEnv = urls.find((url) => !onThisComputer(url)) ?? urls.at(0)
    if (fromEnv) return placed(fromEnv)
    const config = tomlSettings(join(launch.env.GROK_HOME || join(launch.home, ".grok"), "config.toml"), GrokConfig)
    return placed(config.model?.[config.models?.default ?? ""]?.base_url ?? "https://api.x.ai")
  },
}
