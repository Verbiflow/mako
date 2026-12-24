import { join } from "node:path"
import { onThisComputer, table, text, tomlFile, placed, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/** Grok's model: xAI's API unless its base URLs, or the default model in its `config.toml`, point elsewhere. */
export const grokModelEndpoint: ModelEndpoint = {
  via: "`GROK_XAI_API_BASE_URL` and `GROK_CLI_CHAT_PROXY_BASE_URL`, else the default model's `base_url` in `config.toml` under `GROK_HOME`.",
  read(launch: SealedLaunch): ModelPlace {
    const urls = [text(launch.env.GROK_XAI_API_BASE_URL), text(launch.env.GROK_CLI_CHAT_PROXY_BASE_URL)].filter((url) => url !== undefined)
    // Both must be the stand-in: one left on xAI's would take the turn's requests that go through it.
    const fromEnv = urls.find((url) => !onThisComputer(url)) ?? urls.at(0)
    if (fromEnv) return placed(fromEnv)
    const config = tomlFile(join(launch.env.GROK_HOME || join(launch.home, ".grok"), "config.toml"))
    const model = text(table(config.models).default)
    return placed(text(table(table(config.model)[model ?? ""]).base_url) ?? "https://api.x.ai")
  },
}
