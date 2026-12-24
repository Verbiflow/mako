import { join } from "node:path"
import { z } from "zod"
import { onThisComputer } from "../../base/sealed-host.js"
import { flag, foldersDownTo, jsoncContent, jsoncSettings, placed, Setting, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/** What of an OpenCode config says where its model is: the providers it enables, their base URLs, and its models. */
const OpenCodeConfig = z.lazy(() => z.object({
  enabled_providers: z.array(z.string()).optional().catch(undefined),
  model: Setting,
  small_model: Setting,
  provider: z.record(z.string(), z.object({ options: z.object({ baseURL: Setting }).optional().catch(undefined) }).catch({})).optional().catch(undefined),
}).catch({}))
type OpenCodeConfig = z.infer<typeof OpenCodeConfig>

const read = (path: string | undefined) => jsoncSettings(path, OpenCodeConfig)
/** A folder's configs, as OpenCode reads one: `opencode.json` and `opencode.jsonc`. */
const inFolder = (folder: string | undefined) => (folder ? ["opencode.json", "opencode.jsonc"].map((name) => read(join(folder, name))) : [])

/**
 * Every config an OpenCode launch reads: the user's (`config.json`, `opencode.json(c)`), `~/.opencode`,
 * `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, each folder's and its `.opencode`'s from the repository's root down to the
 * launch's folder, and `OPENCODE_CONFIG_CONTENT`.
 */
function configs(launch: SealedLaunch): OpenCodeConfig[] {
  const user = launch.env.XDG_CONFIG_HOME || join(launch.home, ".config")
  const project = launch.cwd ? foldersDownTo(launch.cwd) : []
  return [
    read(join(user, "opencode", "config.json")),
    ...inFolder(join(user, "opencode")),
    ...inFolder(join(launch.home, ".opencode")),
    read(launch.env.OPENCODE_CONFIG || undefined),
    ...inFolder(launch.env.OPENCODE_CONFIG_DIR || undefined),
    ...project.flatMap((folder) => [...inFolder(folder), ...inFolder(join(folder, ".opencode"))]),
    jsoncContent(launch.env.OPENCODE_CONFIG_CONTENT || undefined, OpenCodeConfig),
  ]
}

/**
 * OpenCode's model: every provider it may use. Unless `enabled_providers` lists them, that includes OpenCode Zen's
 * hosted free models, which need no sign-in. Which config's list wins depends on an order OpenCode may change, so every
 * provider any config enables counts, each must name base URLs on this computer only, and a model or small model on a
 * provider none enables means the config isn't what it looks like.
 */
export const openCodeModelEndpoint: ModelEndpoint = {
  via: "`enabled_providers` and each one's `options.baseURL`, with `model`, `small_model` and `--model`, across every config it reads (the user's, `~/.opencode`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_DIR`, the project's from its repository's root down, `OPENCODE_CONFIG_CONTENT`).",
  read(launch: SealedLaunch): ModelPlace {
    const sources = configs(launch)
    const lists = sources.map((source) => source.enabled_providers).filter((names) => names !== undefined)
    // An empty list enables no provider at all (OpenCode's `isProviderAllowed`), so it adds none; with no list, every one is on.
    if (!lists.length) return placed("OpenCode Zen's hosted free models")
    const enabled = [...new Set(lists.flat())]
    const named = [flag(launch.args, "--model", "-m"), ...sources.flatMap((source) => [source.model, source.small_model])].filter((model) => model !== undefined)
    const elsewhere = named.find((model) => !enabled.includes(model.split("/")[0] ?? ""))
    if (elsewhere) return placed(`OpenCode's ${elsewhere.split("/")[0]} provider, for ${elsewhere}`)
    for (const name of enabled) {
      const urls = sources.map((source) => source.provider?.[name]?.options?.baseURL).filter((url) => url !== undefined)
      const off = urls.find((url) => !onThisComputer(url))
      if (off || !urls.length) return placed(off ?? `OpenCode's ${name} provider`)
    }
    return placed(sources.map((source) => source.provider?.[enabled[0] ?? ""]?.options?.baseURL).find((url) => url !== undefined) ?? "OpenCode Zen's hosted free models")
  },
}
