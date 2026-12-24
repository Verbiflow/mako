import { join } from "node:path"
import { z } from "zod"
import { jsoncContent, jsoncSettings, onThisComputer, placed, Setting, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/** What of an OpenCode config says where its model is: the providers it enables, their base URLs, and its models. */
const OpenCodeConfig = z.lazy(() => z.object({
  enabled_providers: z.array(z.string()).optional().catch(undefined),
  model: Setting,
  small_model: Setting,
  provider: z.record(z.string(), z.object({ options: z.object({ baseURL: Setting }).optional().catch(undefined) }).catch({})).optional().catch(undefined),
}).catch({}))

/**
 * OpenCode's model: every provider it may use. Unless `enabled_providers` lists them, that includes OpenCode Zen's
 * hosted free models, which need no sign-in; so each enabled provider must name a base URL, and a model or small model
 * on a provider that isn't enabled means the config isn't what it looks like. Its configs merge in OpenCode's order:
 * the user's, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, the project's, then `OPENCODE_CONFIG_CONTENT`.
 */
export const openCodeModelEndpoint: ModelEndpoint = {
  via: "`enabled_providers` and each one's `options.baseURL`, with `model` and `small_model`, across its configs merged in OpenCode's order (user, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, project, `OPENCODE_CONFIG_CONTENT`).",
  read(launch: SealedLaunch): ModelPlace {
    const user = launch.env.XDG_CONFIG_HOME || join(launch.home, ".config")
    const inFolder = (folder: string | undefined) => folder ? ["opencode.json", "opencode.jsonc"].map((name) => jsoncSettings(join(folder, name), OpenCodeConfig)) : []
    const sources = [
      jsoncSettings(join(user, "opencode", "config.json"), OpenCodeConfig),
      ...inFolder(join(user, "opencode")),
      jsoncSettings(launch.env.OPENCODE_CONFIG || undefined, OpenCodeConfig),
      ...inFolder(launch.env.OPENCODE_CONFIG_DIR || undefined),
      ...inFolder(launch.cwd),
      ...inFolder(launch.cwd && join(launch.cwd, ".opencode")),
      jsoncContent(launch.env.OPENCODE_CONFIG_CONTENT || undefined, OpenCodeConfig),
    ]
    // The last config that lists them decides: OpenCode replaces a list, never merges it.
    const enabled = sources.map((source) => source.enabled_providers).filter((names) => names !== undefined).at(-1)
    if (!enabled?.length) return placed("OpenCode Zen's hosted free models")
    const named = sources.flatMap((source) => [source.model, source.small_model]).filter((model) => model !== undefined)
    const elsewhere = named.find((model) => !enabled.includes(model.split("/")[0] ?? ""))
    if (elsewhere) return placed(`OpenCode's ${elsewhere.split("/")[0]} provider, for ${elsewhere}`)
    const baseURL = (name: string) => sources.map((source) => source.provider?.[name]?.options?.baseURL).filter((url) => url !== undefined).at(-1)
    const urls = enabled.map((name) => ({ name, url: baseURL(name) }))
    const off = urls.find(({ url }) => !url || !onThisComputer(url))
    if (off) return placed(off.url ?? `OpenCode's ${off.name} provider`)
    return placed(urls[0]?.url ?? "OpenCode Zen's hosted free models")
  },
}
