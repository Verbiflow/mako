import { join } from "node:path"
import { jsoncFile, table, text, tomlFile, placed, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/**
 * Codex's model: its provider's base URL from `config.toml` (its profile's first), OpenAI's API by default, and
 * ChatGPT's backend when the sign-in is ChatGPT's. Not `OPENAI_BASE_URL`: the built-in provider takes its base URL from
 * the config alone. Its built-in local providers (`ollama`, `lmstudio`) are a model server that may relay to a hosted
 * model, so they aren't a stand-in.
 */
export const codexModelEndpoint: ModelEndpoint = {
  via: "`model_provider` and its `base_url`, `openai_base_url` or `chatgpt_base_url` in `config.toml` under `CODEX_HOME` (a profile's first), by the sign-in in its `auth.json`.",
  read(launch: SealedLaunch): ModelPlace {
    const folder = launch.env.CODEX_HOME || join(launch.home, ".codex")
    const config = tomlFile(join(folder, "config.toml"))
    const profile = table(table(config.profiles)[text(config.profile) ?? ""])
    const setting = (key: string) => text(profile[key]) ?? text(config[key])
    const provider = setting("model_provider") ?? "openai"
    if (provider === "openai") {
      if (jsoncFile(join(folder, "auth.json")).tokens) return placed(setting("chatgpt_base_url") ?? "https://chatgpt.com/backend-api")
      return placed(setting("openai_base_url") ?? "https://api.openai.com/v1")
    }
    const declared = text(table(table(profile.model_providers)[provider]).base_url) ?? text(table(table(config.model_providers)[provider]).base_url)
    return placed(declared ?? `Codex's ${provider} provider`)
  },
}
