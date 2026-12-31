import { join } from "node:path"
import { grokHome } from "@mako/sessions"
import { normalizeGrokModels, type GrokModelCache } from "@mako/sessions/model-catalog"
import type { DiscoveryProcesses } from "../discovery-process.js"
import { availableProviderProfile, type ProviderProfileLoader } from "../profile-loader.js"
import { readJson, runDiscovery } from "../profile-transport.js"
import { fileStamps } from "../sign-in-watch.js"
import { grokAuthPath } from "./accounts.js"
import { grokExecutable } from "./executable.js"
import { GROK_VERSIONS } from "./versions.js"

function catalogKey(env: NodeJS.ProcessEnv): string {
  return JSON.stringify([
    GROK_VERSIONS.tested, grokHome(env), grokAuthPath(env), Boolean(env.XAI_API_KEY),
    ...[env.GROK_MODELS_BASE_URL, env.GROK_XAI_API_BASE_URL, env.GROK_CLI_CHAT_PROXY_BASE_URL]
      .map((url) => url && URL.parse(url)?.origin),
  ])
}

function stamp(env: NodeJS.ProcessEnv): Promise<string> {
  return fileStamps([grokAuthPath(env), join(grokHome(env), "config.toml")])
}

export function grokProfileLoader(processes: DiscoveryProcesses): ProviderProfileLoader {
  async function discover(env: NodeJS.ProcessEnv, cwd?: string, signal?: AbortSignal) {
    const executable = grokExecutable(env)
    if (!executable) throw new Error("Grok Build is not installed")
    const output = await runDiscovery(processes, executable, ["models"], env, undefined, cwd, signal)
    const cached = await readJson<GrokModelCache>(join(grokHome(env), "models_cache.json"))
    const catalog = normalizeGrokModels(output, cached)
    if (!catalog.models.length) throw new Error("Grok Build returned no models. Check the selected account and refresh the model list.")
    return availableProviderProfile(loader, catalog)
  }

  // HarnessProfiles joins requests for one folder. Grok lists the account's models across folders.
  // Share only until discovery finishes. Key accounts have no auth file to distinguish a rotated key.
  const listing = new Map<string, { signal: AbortSignal; result: ReturnType<typeof discover> }>()
  const loader: ProviderProfileLoader = {
    provider: "grok",
    label: "Grok Build",
    defaults: {
      work: [{ model: "grok-4.7", options: { effort: "high" } }],
    },
    transport: "acp",
    cacheKey: catalogKey,
    signIn: {
      where: "Its auth file and the model configuration in GROK_HOME/config.toml, by size and time.",
      stamp,
    },
    async load(env, cwd, context) {
      if (!context || env.XAI_API_KEY) return discover(env, cwd, context?.signal)
      const { signal } = context
      const before = await stamp(env)
      signal.throwIfAborted()
      const key = JSON.stringify([loader.cacheKey(env), before])
      const pending = listing.get(key)
      if (pending && !pending.signal.aborted) {
        const profile = await pending.result
        signal.throwIfAborted()
        return profile
      }
      const result = discover(env, cwd, signal).then(async (profile) => {
        if (await stamp(env) !== before) throw new Error("Grok Build settings changed. Refresh the model list.")
        signal.throwIfAborted()
        return profile
      }).finally(() => {
        if (listing.get(key)?.result === result) listing.delete(key)
      })
      listing.set(key, { signal, result })
      return result
    },
  }
  return loader
}
