import { join } from "node:path"
import { z } from "zod"
import { jsoncSettings, placed, Setting, tomlSettings, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

const Providers = z.lazy(() => z.record(z.string(), z.object({ base_url: Setting }).catch({})).optional().catch(undefined))
const Profile = z.lazy(() => z.object({ model_provider: Setting, openai_base_url: Setting, chatgpt_base_url: Setting, model_providers: Providers }).catch({}))
/** What of `config.toml` says where Codex's model is: its provider and base URLs, top-level and in its profiles. */
const CodexConfig = z.lazy(() => z.object({
  profile: Setting, model_provider: Setting, openai_base_url: Setting, chatgpt_base_url: Setting, model_providers: Providers,
  profiles: z.record(z.string(), Profile).optional().catch(undefined),
}).catch({}))
/** Whether `auth.json` holds ChatGPT's sign-in (its tokens) rather than an API key. */
const CodexAuth = z.lazy(() => z.object({ tokens: z.object({}).loose().optional().catch(undefined) }).catch({}))

type CodexSetting = "model_provider" | "openai_base_url" | "chatgpt_base_url"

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
    const config = tomlSettings(join(folder, "config.toml"), CodexConfig)
    const profile = config.profiles?.[config.profile ?? ""] ?? {}
    const setting = (key: CodexSetting) => profile[key] ?? config[key]
    const provider = setting("model_provider") ?? "openai"
    if (provider === "openai") {
      if (jsoncSettings(join(folder, "auth.json"), CodexAuth).tokens) return placed(setting("chatgpt_base_url") ?? "https://chatgpt.com/backend-api")
      return placed(setting("openai_base_url") ?? "https://api.openai.com/v1")
    }
    const declared = profile.model_providers?.[provider]?.base_url ?? config.model_providers?.[provider]?.base_url
    return placed(declared ?? `Codex's ${provider} provider`)
  },
}
