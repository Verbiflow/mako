import { join } from "node:path"
import { z } from "zod"
import { onThisComputer } from "../../base/sealed-host.js"
import { placed, Setting, text, tomlSettings, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

export const GROK_ENDPOINT_VARIABLES = ["GROK_XAI_API_BASE_URL", "GROK_CLI_CHAT_PROXY_BASE_URL", "GROK_MODELS_BASE_URL"] as const

/** What of `config.toml` says where Grok's models are: each model's base URL. */
const GrokConfig = z.lazy(() => z.object({
  model: z.record(z.string(), z.object({ base_url: Setting }).catch({})).optional().catch(undefined),
}).catch({}))

/**
 * Grok's model: xAI's API unless `GROK_XAI_API_BASE_URL` points elsewhere. Its config's default model isn't enough:
 * Mako picks a session's model after it starts (`session/set_model`, `--model`), and any of xAI's own goes to that base
 * URL. Every URL it may use must be on this computer: the API's, the chat proxy's and the model list's, and each model
 * its `config.toml` declares.
 */
export const grokModelEndpoint: ModelEndpoint = {
  via: "`GROK_XAI_API_BASE_URL`, with `GROK_CLI_CHAT_PROXY_BASE_URL`, `GROK_MODELS_BASE_URL` and each model's `base_url` in `config.toml` under `GROK_HOME` when they're set.",
  read(launch: SealedLaunch): ModelPlace {
    const api = text(launch.env.GROK_XAI_API_BASE_URL) ?? "https://api.x.ai"
    const config = tomlSettings(join(launch.env.GROK_HOME || join(launch.home, ".grok"), "config.toml"), GrokConfig)
    const declared = Object.values(config.model ?? {}).map((model) => model.base_url)
    const urls = [api, text(launch.env.GROK_CLI_CHAT_PROXY_BASE_URL), text(launch.env.GROK_MODELS_BASE_URL), ...declared].filter((url) => url !== undefined)
    return placed(urls.find((url) => !onThisComputer(url)) ?? api)
  },
}
