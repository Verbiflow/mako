import { GROK_ENDPOINT_VARIABLES } from "./model-endpoint.js"
import { join } from "node:path"
import { grokHome } from "@mako/sessions"
import { normalizeGrokModels, type GrokModelCache } from "@mako/sessions/model-catalog"
import { apiKeyRevision } from "../api-key-accounts.js"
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
    ...GROK_ENDPOINT_VARIABLES.map((name) => env[name]).map((url) => url && URL.parse(url)?.origin),
  ])
}

async function stamp(env: NodeJS.ProcessEnv): Promise<string> {
  const files = await fileStamps([grokAuthPath(env), join(grokHome(env), "config.toml")])
  return JSON.stringify([files, apiKeyRevision(env)])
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
  interface Listing {
    controller: AbortController
    result: ReturnType<typeof discover>
    waiting: number
  }
  const listing = new Map<string, Listing>()
  function joinListing(shared: Listing, signal: AbortSignal): ReturnType<typeof discover> {
    shared.waiting++
    return new Promise((resolve, reject) => {
      const leave = () => {
        // The final caller owns draining the process. Other callers can leave immediately.
        if (--shared.waiting === 0) shared.controller.abort(signal.reason)
        else reject(signal.reason)
      }
      signal.addEventListener("abort", leave, { once: true })
      shared.result.finally(() => signal.removeEventListener("abort", leave)).then(resolve, reject)
    })
  }

  const loader: ProviderProfileLoader = {
    provider: "grok",
    label: "Grok Build",
    defaults: {
      work: [{ model: "grok-4.7", options: { effort: "high" } }],
    },
    transport: "acp",
    cacheKey: catalogKey,
    signIn: {
      where: "Its auth file and GROK_HOME/config.toml by size and time, and the selected key’s revision.",
      stamp,
    },
    async load(env, cwd, context) {
      if (!context || env.XAI_API_KEY) return discover(env, cwd, context?.signal)
      const { signal } = context
      const before = await stamp(env)
      signal.throwIfAborted()
      const key = JSON.stringify([loader.cacheKey(env), before])
      const pending = listing.get(key)
      if (pending && !pending.controller.signal.aborted) return joinListing(pending, signal)
      const controller = new AbortController()
      const result = discover(env, cwd, controller.signal).then(async (profile) => {
        if (await stamp(env) !== before) throw new Error("Grok Build settings changed. Refresh the model list.")
        controller.signal.throwIfAborted()
        return profile
      }).finally(() => {
        if (listing.get(key)?.controller === controller) listing.delete(key)
      })
      const shared = { controller, result, waiting: 0 }
      listing.set(key, shared)
      return joinListing(shared, signal)
    },
  }
  return loader
}
