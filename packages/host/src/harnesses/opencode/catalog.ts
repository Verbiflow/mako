import type { OpenCodeClient } from "@opencode/client"
import { normalizeOpenCodeModels } from "@mako/sessions/model-catalog"
import type { SessionModel, SessionSettings } from "@mako/sessions/settings"
import type { LiveSessionCommand } from "../../contracts/providers-acp.js"
import { readFile } from "node:fs/promises"
import { setTimeout as sleep } from "node:timers/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"

export interface OpenCodeModelRef { id: string; providerID: string; variant?: string }

export interface OpenCodeCatalog {
  zenOnly?: true
  models: SessionModel[]
  /** Context window per launch id, for the usage reading. */
  limits: Map<string, number>
  defaultModel?: OpenCodeModelRef
  agents: Array<{ id: string; name: string; description?: string }>
  commands: LiveSessionCommand[]
  /** Slash names that invoke a skill rather than a command template. */
  skills: Map<string, { id: string; name: string }>
}

/**
 * Waits until OpenCode has activated the plugins of `directory`, which add
 * its agents, commands and skills: lists read before then answer short. A
 * folder's first request starts its activation, which fills the plugin
 * inventory, built-in plugins included, and then reports `plugin.updated`.
 * `activated` resolves on that event; it must already be listening, so the
 * event cannot pass between the read and the wait.
 */
export async function awaitOpenCodePlugins(client: OpenCodeClient, directory: string, activated: Promise<void>, signal: AbortSignal): Promise<void> {
  const plugins = await client.plugin.list({ location: { directory } }, { signal })
  if (!plugins.data.length) await activated
}

/** OpenCode's answer that a folder's plugins are still activating (a 503), which a moment later it no longer gives. */
const PluginsActivating = z.lazy(() => z.object({ _tag: z.literal("ServiceUnavailableError"), service: z.literal("plugin") }))
/** How long a read refused while a cold server's plugins activate is tried again; OpenCode 2.2 refuses for about a minute. */
const PLUGIN_ACTIVATION_DEADLINE_MS = 60_000
const PLUGIN_ACTIVATION_RETRY_MS = 1_000

/**
 * `read`, tried again each second while OpenCode answers that the folder's plugins are still activating, until
 * `deadlineMs` has passed; any other failure, or that one past the deadline, is thrown. Each try is a read of its own,
 * so a startup watch around one sees it answer.
 */
export async function whilePluginsActivate<T>(read: () => Promise<T>, signal: AbortSignal, deadlineMs = PLUGIN_ACTIVATION_DEADLINE_MS): Promise<T> {
  const deadline = Date.now() + deadlineMs
  for (;;) {
    try {
      return await read()
    } catch (error) {
      if (!PluginsActivating.safeParse(error).success || Date.now() + PLUGIN_ACTIVATION_RETRY_MS > deadline) throw error
      await sleep(PLUGIN_ACTIVATION_RETRY_MS, undefined, { signal })
    }
  }
}

/** OpenCode's own default variant is its unnamed configuration, not a value to choose. */
const NATIVE_DEFAULT_VARIANT = "default"

export async function loadOpenCodeCatalog(
  client: OpenCodeClient,
  directory: string,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env
): Promise<OpenCodeCatalog> {
  const location = { directory }
  const options = { signal }
  const [models, fallback, agents, commands, skills, config, state] = await Promise.all([
    client.model.list({ location }, options),
    client.model.default({ location }, options),
    client.agent.list({ location }, options),
    client.command.list({ location }, options),
    client.skill.list({ location }, options),
    client.config.get({ location }, options).catch(() => []),
    openCodeModelState(env),
  ])
  const zenOnly = env.MAKO_OPENCODE_ZEN === "1"
  const enabled = models.data.filter(model => (!zenOnly || model.providerID === "opencode") && model.enabled && model.status !== "deprecated")
  // OpenCode starts a model on the variant its interface last used for it,
  // else on its unnamed default when the model has one.
  const startingVariant = (model: (typeof enabled)[number]) => {
    const offered = new Set(model.variants.map(variant => variant.id))
    const remembered = state.variants.get(openCodeLaunchId(model))
    if (remembered !== undefined && offered.has(remembered)) return remembered
    return offered.has(NATIVE_DEFAULT_VARIANT) ? NATIVE_DEFAULT_VARIANT : undefined
  }
  const catalog = normalizeOpenCodeModels(enabled.map(model => ({
    id: model.id,
    providerID: model.providerID,
    name: model.name,
    family: model.family,
    status: model.status,
    variants: model.variants.length ? Object.fromEntries(model.variants.map(variant => [variant.id, {}])) : undefined,
    defaultVariant: startingVariant(model),
    limit: model.limit,
    capabilities: { input: { text: model.capabilities.input.includes("text"), image: model.capabilities.input.includes("image") } },
  })))
  const limits = new Map(enabled.map(model => [`${model.providerID}/${model.id}`, model.limit.context]))
  const names = new Set(commands.data.map(command => command.name))
  const slashSkills = skills.data.filter(skill => !names.has(skill.id))
  // OpenCode's own order for a new session: a configured `model`, then the
  // newest recent model it still offers, then its provider default. The
  // server's default skips the recent list, which can land on a provider the
  // account has credentials for but can't use.
  const configured = config.some(entry => entry.type === "document" && entry.info.model !== undefined)
  const used = configured ? undefined : state.recent.find(ref => limits.has(openCodeLaunchId(ref)))
  const defaultRef = used ?? (fallback.data && (!zenOnly || fallback.data.providerID === "opencode") ? { id: fallback.data.id, providerID: fallback.data.providerID } : undefined)
  const defaultEntry = defaultRef && enabled.find(model => openCodeLaunchId(model) === openCodeLaunchId(defaultRef))
  const defaultVariant = defaultEntry && startingVariant(defaultEntry)
  return {
    ...(zenOnly && { zenOnly: true }),
    models: catalog.models,
    limits,
    defaultModel: defaultRef && defaultVariant && defaultVariant !== NATIVE_DEFAULT_VARIANT
      ? { ...defaultRef, variant: defaultVariant }
      : defaultRef,
    agents: agents.data.filter(agent => agent.mode !== "subagent" && !agent.hidden)
      .map(agent => ({ id: agent.id, name: agent.name, description: agent.description })),
    commands: [
      { name: "compact", description: "Summarize the conversation to free context" },
      ...commands.data.map(command => ({ name: command.name, description: command.description })),
      ...slashSkills.map(skill => ({ name: skill.id, description: skill.description ?? skill.name })),
    ],
    skills: new Map(slashSkills.map(skill => [skill.id, { id: skill.id, name: skill.name }])),
  }
}

const ModelStateSchema = z.lazy(() => z.object({
  recent: z.array(z.object({ providerID: z.string().min(1), modelID: z.string().min(1) })).catch([]),
  variant: z.record(z.string(), z.string().min(1)).catch({}),
}))

interface OpenCodeModelState {
  /** Newest first. */
  recent: OpenCodeModelRef[]
  /** The variant OpenCode last used per `provider/model`. */
  variants: Map<string, string>
}

/** The models and variants OpenCode's own interface last used, from its state file. */
async function openCodeModelState(env: NodeJS.ProcessEnv): Promise<OpenCodeModelState> {
  const state = env.XDG_STATE_HOME || join(homedir(), ".local", "state")
  try {
    const parsed = ModelStateSchema.safeParse(JSON.parse(await readFile(join(state, "opencode", "model.json"), "utf8")))
    if (!parsed.success) return { recent: [], variants: new Map() }
    return {
      recent: parsed.data.recent.map(entry => ({ id: entry.modelID, providerID: entry.providerID })),
      variants: new Map(Object.entries(parsed.data.variant)),
    }
  } catch {
    return { recent: [], variants: new Map() }
  }
}

/** The effort a request names; other setting values aren't an effort. */
function requestedEffort(settings: SessionSettings | undefined): string | undefined {
  return z.string().safeParse(settings?.options?.effort).data
}

/** `provider/model` and an effort variant, resolved against the catalog. */
function openCodeModelRef(catalog: Pick<OpenCodeCatalog, "models">, settings: SessionSettings | undefined, fallback: OpenCodeModelRef | undefined): OpenCodeModelRef {
  const requested = settings?.model
  if (!requested) {
    if (!fallback) throw new Error("OpenCode reported no default model. Choose a model for this conversation.")
    const effort = requestedEffort(settings)
    return effort !== undefined && effort !== NATIVE_DEFAULT_VARIANT ? { ...fallback, variant: effort } : fallback
  }
  const model = catalog.models.find(candidate => candidate.id === requested)
  if (!model) throw new Error(`OpenCode does not offer the model "${requested}" in this workspace`)
  const separator = requested.indexOf("/")
  const ref: OpenCodeModelRef = { providerID: requested.slice(0, separator), id: requested.slice(separator + 1) }
  const effort = requestedEffort(settings)
  const option = model.options.find(candidate => candidate.id === "effort")
  if (effort !== undefined && effort !== NATIVE_DEFAULT_VARIANT && option?.kind === "select" && option.values.some(value => value.value === effort))
    ref.variant = effort
  return ref
}

/** OpenCode can resolve a model outside its current list, including a different provider's paid model. */
export function requireZenModel(model: string | undefined): void {
  if (!model?.startsWith("opencode/") || model === "opencode/")
    throw new Error("Choose an OpenCode Zen model or switch to the terminal account.")
}

/**
 * The model a request asks for. OpenCode resolves models when a turn runs,
 * from a catalog that refreshes after startup, so a model the current list
 * lacks is passed through for OpenCode to accept or fail natively.
 */
export function openCodeRequestedModel(catalog: Pick<OpenCodeCatalog, "models" | "zenOnly">, settings: SessionSettings | undefined, current: OpenCodeModelRef | undefined): OpenCodeModelRef {
  const model = settings?.model ?? (current && openCodeLaunchId(current))
  if (catalog.zenOnly) requireZenModel(model)
  if (model === undefined || catalog.models.some(candidate => candidate.id === model)) return openCodeModelRef(catalog, { ...settings, model }, current)
  const separator = model.indexOf("/")
  if (separator <= 0 || separator === model.length - 1) throw new Error(`"${model}" is not an OpenCode provider/model id`)
  const variant = requestedEffort(settings) ?? (current && model === openCodeLaunchId(current) ? current.variant : undefined)
  const ref: OpenCodeModelRef = { providerID: model.slice(0, separator), id: model.slice(separator + 1) }
  if (variant && variant !== NATIVE_DEFAULT_VARIANT) ref.variant = variant
  return ref
}

export function openCodeLaunchId(ref: Pick<OpenCodeModelRef, "id" | "providerID">): string {
  return `${ref.providerID}/${ref.id}`
}

interface OpenCodeReportedSettings { settings: SessionSettings; configOptions: SessionModel["options"] }

/** The settings and composer options a native model selection means. */
export function openCodeReportedSettings(catalog: Pick<OpenCodeCatalog, "models">, ref: OpenCodeModelRef): OpenCodeReportedSettings {
  const model = catalog.models.find(candidate => candidate.id === openCodeLaunchId(ref))
  const variant = ref.variant && ref.variant !== NATIVE_DEFAULT_VARIANT ? ref.variant : undefined
  const configOptions = (model?.options ?? []).map(option =>
    option.id === "effort" && option.kind === "select" ? { ...option, current: variant } : option)
  return {
    settings: { model: openCodeLaunchId(ref), options: variant ? { effort: variant } : {} },
    configOptions,
  }
}

export function sameOpenCodeModel(left: OpenCodeModelRef | undefined, right: OpenCodeModelRef): boolean {
  const variant = (ref: OpenCodeModelRef | undefined) => ref?.variant && ref.variant !== NATIVE_DEFAULT_VARIANT ? ref.variant : undefined
  return left?.id === right.id && left.providerID === right.providerID && variant(left) === variant(right)
}
