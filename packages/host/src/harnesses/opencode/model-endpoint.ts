import { join } from "node:path"
import { jsoncFile, jsoncText, onThisComputer, table, text, placed, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"
import { z } from "zod"

const Names = z.lazy(() => z.array(z.string()))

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
    const inFolder = (folder: string | undefined) => folder ? ["opencode.json", "opencode.jsonc"].map((name) => jsoncFile(join(folder, name))) : []
    const sources = [
      jsoncFile(join(user, "opencode", "config.json")),
      ...inFolder(join(user, "opencode")),
      jsoncFile(launch.env.OPENCODE_CONFIG || undefined),
      ...inFolder(launch.env.OPENCODE_CONFIG_DIR || undefined),
      ...inFolder(launch.cwd),
      ...inFolder(launch.cwd && join(launch.cwd, ".opencode")),
      jsoncText(launch.env.OPENCODE_CONFIG_CONTENT || undefined),
    ]
    // The last config that lists them decides: OpenCode replaces a list, never merges it.
    const enabled = sources.map((source) => Names.safeParse(source.enabled_providers).data).filter((names) => names !== undefined).at(-1)
    if (!enabled?.length) return placed("OpenCode Zen's hosted free models")
    const named = sources.flatMap((source) => [text(source.model), text(source.small_model)]).filter((model) => model !== undefined)
    const elsewhere = named.find((model) => !enabled.includes(model.split("/")[0] ?? ""))
    if (elsewhere) return placed(`OpenCode's ${elsewhere.split("/")[0]} provider, for ${elsewhere}`)
    const providers: Record<string, unknown> = Object.assign({}, ...sources.map((source) => table(source.provider)))
    const urls = enabled.map((name) => ({ name, url: text(table(table(providers[name]).options).baseURL) }))
    const off = urls.find(({ url }) => !url || !onThisComputer(url))
    if (off) return placed(off.url ?? `OpenCode's ${off.name} provider`)
    return placed(urls[0]?.url ?? "OpenCode Zen's hosted free models")
  },
}
