import { resolveCodexExecutable, type CodexExecutables } from "./executable.js"
import {
  normalizeCodexModels,
  type CodexModelListResponse,
} from "@mako/sessions/model-catalog"
import {
  availableProviderProfile,
  type ProviderProfileLoader,
} from "../profile-loader.js"
import { withDiscoveryRpc } from "../profile-transport.js"
import type { DiscoveryProcesses } from "../discovery-process.js"
import { z } from "zod"
import { CodexConfigSchema, codexConfiguredSettings } from "./settings.js"
import { codexSignInStores } from "./credentials.js"

const ModelPageSchema = z.lazy(() => z.object({
  data: z.array(
    z.object({
      model: z.string(),
      displayName: z.string().optional(),
      description: z.string().optional(),
      isDefault: z.boolean().optional(),
      defaultReasoningEffort: z.string().optional(),
      supportedReasoningEfforts: z
        .array(z.object({ reasoningEffort: z.string() }))
        .optional(),
      defaultServiceTier: z
        .string()
        .nullish()
        .transform((value) => value ?? undefined),
      serviceTiers: z
        .array(
          z.object({
            id: z.string(),
            name: z.string().optional(),
            description: z.string().optional(),
          })
        )
        .optional(),
      additionalSpeedTiers: z.array(z.string()).optional(),
    })
  ),
  nextCursor: z.string().nullish(),
}))

type ModelListParams = { limit: number; cursor?: string }
type ConfigReadParams = { includeLayers: boolean; cwd?: string }

export function codexProfileLoader(processes: DiscoveryProcesses, executables?: CodexExecutables): ProviderProfileLoader {
  const loader: ProviderProfileLoader = {
    provider: "codex",
    label: "Codex",
    defaults: {
      work: [{ model: "gpt-6.1-sol", options: { effort: "medium", serviceTier: "default" } }],
    },
    transport: "app-server",
    cacheKey: (env) => `${env.CODEX_HOME ?? ""}\0${env.CODEX_EXECUTABLE ?? ""}`,
    signIn: codexSignInStores,
    // `config/read` layers the project's file over the person's, under Codex's own trust and profile rules, so only
    // Codex resolves it: nothing here parses it.
    folder: { files: [".codex/config.toml"], configuredModel: true },
    async load(env, cwd, context) {
      const executable = await resolveCodexExecutable(env, executables)
      if (!executable)
        throw new Error("The selected Codex executable is not available")
      return withDiscoveryRpc(
        processes,
        { command: executable, args: ["app-server"], env, cwd, jsonrpc: false, signal: context?.signal },
        async (rpc) => {
          const result: CodexModelListResponse = { data: [] }
          let cursor: string | undefined
          const seen = new Set<string>()
          do {
            const params: ModelListParams = { limit: 100 }
            if (cursor) params.cursor = cursor
            const page = ModelPageSchema.parse(
              await rpc.request("model/list", params)
            )
            result.data?.push(...page.data)
            cursor = page.nextCursor ?? undefined
            if (cursor && seen.has(cursor))
              throw new Error("Codex repeated its model catalog cursor")
            if (cursor) seen.add(cursor)
          } while (cursor)
          const catalog = normalizeCodexModels(result)
          try {
            const params: ConfigReadParams = { includeLayers: false }
            if (cwd) params.cwd = cwd
            const config = CodexConfigSchema.parse(
              await rpc.request("config/read", params)
            )
            catalog.settings = codexConfiguredSettings(catalog, config)
            catalog.configuredModel = config.config.model ?? undefined
          } catch {
            catalog.configurationError =
              "Codex configuration could not be read. Settings will be confirmed when the session opens."
          }
          return availableProviderProfile(loader, catalog)
        }
      )
    },
  }
  return loader
}
