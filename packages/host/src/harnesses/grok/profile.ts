import { grokExecutable } from "./executable.js"
import { join } from "node:path"
import {
  normalizeGrokModels,
  type GrokModelCache,
} from "@mako/sessions/model-catalog"
import {
  availableProviderProfile,
  type ProviderProfileLoader,
} from "../profile-loader.js"
import { readJson, runDiscovery } from "../profile-transport.js"
import type { DiscoveryProcesses } from "../discovery-process.js"
import { grokHome } from "@mako/sessions"
import { fileStamps } from "../sign-in-watch.js"
import { grokAuthPath } from "./accounts.js"

export function grokProfileLoader(processes: DiscoveryProcesses): ProviderProfileLoader {
  const loader: ProviderProfileLoader = {
    provider: "grok",
    label: "Grok",
    defaults: {
      work: [{ model: "grok-4.7", options: { effort: "high" } }],
    },
    transport: "acp",
    cacheKey: (env) => `${env.GROK_HOME ?? ""}\0${env.GROK_AUTH_PATH ?? ""}`,
    signIn: {
      where: "Its `auth.json` (`GROK_AUTH_PATH`, else in `GROK_HOME`), by size and time.",
      stamp: (env) => fileStamps([grokAuthPath(env)]),
    },
    async load(env, cwd, context) {
      const executable = grokExecutable(env)
      if (!executable) throw new Error("Grok is not installed")
      const output = await runDiscovery(
        processes,
        executable,
        ["models"],
        env,
        undefined,
        cwd,
        context?.signal
      )
      const cached = await readJson<GrokModelCache>(
        join(grokHome(env), "models_cache.json")
      )
      return availableProviderProfile(
        loader,
        normalizeGrokModels(output, cached)
      )
    },
  }
  return loader
}
