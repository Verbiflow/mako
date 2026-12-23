import {
  claudeDiscoveryArgs,
  claudeDiscoveryControl,
  claudeModelRefusal,
  ClaudeEffectiveSettingsSchema,
} from "./settings.js"
import { createHash } from "node:crypto"
import { stat } from "node:fs/promises"
import type { SessionModel, SessionSettings } from "@mako/sessions/settings"
import { normalizeClaudeModels } from "@mako/sessions/model-catalog"
import {
  availableProviderProfile,
  type ProviderProfileLoader,
} from "../profile-loader.js"
import { DiscoveryEndedError, withDiscoveryStream } from "../profile-transport.js"
import type { DiscoveryProcesses } from "../discovery-process.js"
import { hostWarn } from "../../base/host-log.js"
import { claudeRuntime } from "./runtime.js"
import { claudeSignInStores } from "./accounts.js"

import { z } from "zod"

const ModelsSchema = z.lazy(() => z.object({
  models: z.array(
    z.object({
      value: z.string(),
      resolvedModel: z.string().optional(),
      displayName: z.string().optional(),
      description: z.string().optional(),
      supportsEffort: z.boolean().optional(),
      supportedEffortLevels: z.array(z.string()).optional(),
      supportsFastMode: z.boolean().optional(),
    })
  ),
}))

type Catalog = ReturnType<typeof normalizeClaudeModels>

/** Claude Code's own variables that choose the endpoint, its sign-in and its models, and the clouds it runs on. */
const ACCOUNT_VARIABLE = /^(?:ANTHROPIC_|CLAUDE_CODE_USE_|CLAUDE_CONFIG_DIR$|CLAUDE_SECURESTORAGE_CONFIG_DIR$|AWS_REGION$|AWS_PROFILE$|CLOUD_ML_REGION$|VERTEX_REGION_)/
/** A variable holding a secret: only whether it is set names the account. */
const SECRET_VARIABLE = /KEY|TOKEN|SECRET/

/**
 * The account and endpoint a discovery reads (`ProviderProfileLoader.cacheKey`): the config folder, which holds the
 * sign-in and settings, and Claude Code's variables for its endpoint, its auth and its model aliases, a key's or
 * token's by whether it is set. An account Mako keeps a key for has a config folder of its own. The whole environment
 * was hashed before, so every host start, with variables of its own, listed the same account under a new key.
 */
function claudeAccountKey(env: NodeJS.ProcessEnv): string {
  const selecting = Object.entries(env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== "" && ACCOUNT_VARIABLE.test(entry[0]))
    .map(([name, value]): [string, string] => [name, SECRET_VARIABLE.test(name) ? "set" : value])
    .sort(([left], [right]) => left.localeCompare(right))
  return createHash("sha256").update(JSON.stringify(selecting)).digest("hex")
}
const discoveryKey = (env: NodeJS.ProcessEnv, cwd?: string) =>
  `${claudeAccountKey(env)}:${cwd ?? process.cwd()}`

/**
 * Whether an earlier discovery heard Claude Code on `model`: it refused it, or reported a value for one of its
 * options. One it couldn't confirm then reads as unheard and is asked again.
 */
function answered(model: SessionModel): boolean {
  return model.unavailable !== undefined
    || model.options.some((option) => (option.id === "effort" || option.id === "fast") && !option.disabledReason && option.current !== undefined)
}

/** What Claude Code said of `from` last time, on the same model as it lists it now. */
function carryAnswers(model: SessionModel, from: SessionModel): void {
  if (from.unavailable !== undefined) model.unavailable = from.unavailable
  for (const option of model.options) {
    const before = from.options.find((candidate) => candidate.id === option.id && candidate.kind === option.kind)
    if (!before || option.disabledReason) continue
    if (option.kind === "select" && before.kind === "select" && before.current !== undefined) option.current = before.current
    if (option.kind === "boolean" && before.kind === "boolean" && before.current !== undefined) option.current = before.current
  }
}

function discover(
  processes: DiscoveryProcesses,
  env: NodeJS.ProcessEnv,
  cwd?: string,
  publish?: (catalog: Catalog) => void,
  signal?: AbortSignal,
  kept?: readonly SessionModel[]
) {
  // Only the executable sessions launch may name models: a newer `claude` on
  // PATH lists models the session runtime rejects.
  const runtime = claudeRuntime(env)
  if (!runtime)
    return Promise.reject(new Error("Claude Code is unavailable"))
  return withDiscoveryStream(
    processes,
    {
      command: runtime.executable,
      args: claudeDiscoveryArgs,
      env,
      cwd,
      priority: publish ? "background" : "launch",
      signal,
    },
    async (stream) => {
      const control = claudeDiscoveryControl(stream)
      const catalog = normalizeClaudeModels(
        ModelsSchema.parse(await control({ subtype: "list_models" })).models
      )
      if (!publish) return catalog
      // Sending can use the immutable catalog while this process reads defaults.
      publish(structuredClone(catalog))
      for (const model of catalog.models) {
        // Each model costs a `set_model`, which Claude Code checks with the
        // API, and a `get_settings`: thirteen models were 27 round-trips or
        // more in one process, and the discovery timed out at 30 s fifteen
        // times in eleven minutes. What it said of a model changes with its
        // version and the account, so a model the last discovery heard it on
        // under both keeps that answer; only the default model, whose
        // settings are this folder's, and a model listed since are asked.
        const before = model.id === catalog.defaultModel ? undefined : kept?.find((candidate) => candidate.id === model.id)
        if (before && answered(before)) {
          carryAnswers(model, before)
          continue
        }
        // Claude Code lists models its version doesn't describe and refuses
        // to switch to them; its check with the API also fails now and then,
        // which a second try usually passes.
        // A process that ended mid-check refused nothing: this discovery fails and the next one reads every model again.
        const switchTo = () => control({ subtype: "set_model", model: model.id }).then(
          () => undefined,
          (error: Error) => {
            if (error instanceof DiscoveryEndedError) throw error
            return error.message
          }
        )
        let refused = await switchTo()
        if (refused !== undefined && claudeModelRefusal(refused) === undefined) refused = await switchTo()
        if (refused !== undefined) {
          const reason = claudeModelRefusal(refused)
          if (reason) model.unavailable = reason
          hostWarn("discovery", reason ? "Claude Code refused a model it listed" : "Claude Code couldn't confirm a model; its defaults stay unread", { model: model.id, error: refused })
          continue
        }
        try {
          const settings = ClaudeEffectiveSettingsSchema.parse(
            await control({ subtype: "get_settings" })
          )
          for (const option of model.options) {
            if (option.id === "effort" && option.kind === "select")
              option.current = settings.effort
            if (option.id === "fast" && option.kind === "boolean")
              option.current = option.disabledReason ? false : settings.fast
          }
          if (model.id === catalog.defaultModel) {
            const options: NonNullable<SessionSettings["options"]> = {}
            if (settings.effort) options.effort = settings.effort
            const speed = model.options.find((option) => option.id === "fast")
            if (speed?.current !== undefined) options.fast = speed.current
            catalog.settings = { model: model.id, options }
          }
        } catch {
          catalog.configurationError =
            "Claude Code could not report all model defaults. Unreported values remain unknown."
        }
      }
      return catalog
    }
  )
}

/** Claude's settings, one discovery per environment and folder at a time. */
export function createClaudeProfileLoader(processes: DiscoveryProcesses): ProviderProfileLoader {
  const discoveries = new Map<
    string,
    { catalog: Promise<Catalog>; full: Promise<Catalog>; signal?: AbortSignal }
  >()
  const loader: ProviderProfileLoader = {
    provider: "claude",
    label: "Claude Code",
    defaults: {
      // Opus 5.6 is Claude Code's default Opus since 2.1.354. Claude Code starts it at medium effort and doesn't carry
      // a level saved for 5.5 over, so the pick names its effort rather than inherit one. Opus 5.5 is for an account
      // that doesn't offer 5.6 yet (Enterprise until an admin turns it on).
      work: [
        { model: "claude-opus-5-6", options: { effort: "high", fast: false } },
        { model: "claude-opus-5-5", options: { effort: "high", fast: false } },
      ],
    },
    transport: "sdk",
    nativeModelIds: true,
    cacheKey: claudeAccountKey,
    signIn: claudeSignInStores,
    // The effort and speed `get_settings` reports merge managed, user, project and local settings with the
    // environment, which only Claude Code resolves.
    folder: { files: [".claude/settings.json", ".claude/settings.local.json"] },
    async runtimeStamp(env) {
      const runtime = claudeRuntime(env)
      if (!runtime) return undefined
      // The binary's identity, as the installed version's reading is keyed: an update moves both.
      const file = await stat(runtime.executable)
      return `${runtime.executable}:${file.mtimeMs}:${file.size}`
    },
    async loadForSend(env, cwd, context) {
      const entry = discoveries.get(discoveryKey(env, cwd))
      const catalog = await (entry && !entry.signal?.aborted ? entry.catalog : discover(processes, env, cwd, undefined, context?.signal))
      context?.signal.throwIfAborted()
      return availableProviderProfile(loader, catalog)
    },
    async load(env, cwd, context) {
      const key = discoveryKey(env, cwd)
      let entry = discoveries.get(key)
      if (entry?.signal?.aborted) { discoveries.delete(key); entry = undefined }
      if (!entry) {
        let publish!: (catalog: Catalog) => void
        let rejectCatalog!: (error: Error) => void
        const catalog = new Promise<Catalog>((resolve, reject) => {
          publish = resolve
          rejectCatalog = reject
        })
        // The display caller awaits full; a send may never subscribe to catalog.
        void catalog.catch(() => {})
        const full = discover(processes, env, cwd, publish, context?.signal, context?.kept)
          .catch((error: Error) => {
            rejectCatalog(error)
            throw error
          })
          .finally(() => {
            if (discoveries.get(key)?.full === full) discoveries.delete(key)
          })
        entry = { catalog, full, signal: context?.signal }
        discoveries.set(key, entry)
      }
      return availableProviderProfile(
        loader,
        structuredClone(await entry.full)
      )
    },
  }
  return loader
}
