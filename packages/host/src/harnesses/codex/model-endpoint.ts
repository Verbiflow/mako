import { join } from "node:path"
import { z } from "zod"
import { flag, jsoncSettings, placed, Setting, tomlOverrides, tomlSettings, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

const Providers = z.lazy(() => z.record(z.string(), z.object({ base_url: Setting }).catch({})).optional().catch(undefined))
const Profile = z.lazy(() => z.object({ model_provider: Setting, openai_base_url: Setting, chatgpt_base_url: Setting, model_providers: Providers }).catch({}))
/** What of `config.toml` (or `-c` overrides) says where Codex's model is: its provider and base URLs, top-level and in its profiles. */
const CodexConfig = z.lazy(() => z.object({
  profile: Setting, model_provider: Setting, openai_base_url: Setting, chatgpt_base_url: Setting, model_providers: Providers,
  profiles: z.record(z.string(), Profile).optional().catch(undefined),
}).catch({}))
/** Whether `auth.json` holds ChatGPT's sign-in (its tokens) rather than an API key. */
const CodexAuth = z.lazy(() => z.object({ tokens: z.object({}).loose().optional().catch(undefined) }).catch({}))

type CodexSetting = "model_provider" | "openai_base_url" | "chatgpt_base_url"

/** Codex's `-c key=value` overrides (`--config`), as the config they'd make. */
function overrides(args: readonly string[] | undefined): z.infer<typeof CodexConfig> {
  const pairs: [string, string][] = []
  for (const [index, arg] of (args ?? []).entries()) {
    const pair = arg === "-c" || arg === "--config" ? args?.[index + 1] : arg.startsWith("--config=") ? arg.slice("--config=".length) : undefined
    const split = pair?.indexOf("=") ?? -1
    if (pair && split > 0) pairs.push([pair.slice(0, split).trim(), pair.slice(split + 1).trim()])
  }
  return tomlOverrides(pairs, CodexConfig)
}

/**
 * Codex's model: its provider's base URL from `-c` overrides, then its profile's (`--profile`, else the config's), then
 * `config.toml`'s; OpenAI's API by default, and ChatGPT's backend when the sign-in is ChatGPT's. Not `OPENAI_BASE_URL`:
 * the built-in provider takes its base URL from the config alone. Its built-in local providers (`ollama`, `lmstudio`)
 * are a model server that may relay to a hosted model, and a provider that names no base URL is one Codex knows by
 * name, so neither is a stand-in.
 */
export const codexModelEndpoint: ModelEndpoint = {
  via: "`model_provider` and its `base_url`, `openai_base_url` or `chatgpt_base_url`, from `-c` overrides, the profile, then `config.toml` under `CODEX_HOME`, by the sign-in in its `auth.json`.",
  read(launch: SealedLaunch): ModelPlace {
    const folder = launch.env.CODEX_HOME || join(launch.home, ".codex")
    const config = tomlSettings(join(folder, "config.toml"), CodexConfig)
    const passed = overrides(launch.args)
    const profileName = flag(launch.args, "--profile", "-p") ?? passed.profile ?? config.profile ?? ""
    const profile = passed.profiles?.[profileName] ?? config.profiles?.[profileName] ?? {}
    const setting = (key: CodexSetting) => passed[key] ?? profile[key] ?? config[key]
    const provider = setting("model_provider") ?? "openai"
    if (provider === "openai") {
      if (jsoncSettings(join(folder, "auth.json"), CodexAuth).tokens) return placed(setting("chatgpt_base_url") ?? "https://chatgpt.com/backend-api")
      return placed(setting("openai_base_url") ?? "https://api.openai.com/v1")
    }
    const declared = passed.model_providers?.[provider]?.base_url ?? profile.model_providers?.[provider]?.base_url ?? config.model_providers?.[provider]?.base_url
    return placed(declared ?? `Codex's ${provider} provider`)
  },
}
