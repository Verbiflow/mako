import { z } from "zod"
import { machineCall, NOT_THE_PERSON } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { AccessTier } from "../contracts/access.js"
import type { AgentCaller } from "../contracts/agents.js"
import type { JsonValue } from "../contracts/json.js"
import { settingValue, type Setting } from "../contracts/agent-asks.js"
import { harnessOrder } from "../contracts/harness-defaults.js"
import { entryFromWords, entryWords, harnessesOf, ModelOrderSchema, modelOrder, savedModelOrder, type ModelEntry } from "../contracts/model-order.js"
import { RunOutSchema } from "../contracts/fin-tuning.js"
import { AFTER_ACT, type SettingsInput, type SettingsResult } from "../contracts/thread-tools.js"
import type { AgentAskGate } from "./agent-ask-gate.js"

export interface SettingsToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  tier(conversationId: string): AccessTier | undefined
  /** A host call through the table every client calls, decoded: each read and change as Settings makes it. */
  invoke(channel: string, args: unknown[]): Promise<JsonValue | undefined>
  /** Every harness this host knows, in Mako's own order. */
  harnesses(): readonly string[]
  gate: AgentAskGate
}

const HandOffSchema = z.object({ onSleep: z.boolean(), unavailable: z.string().optional() }).loose()
const ContinuingSchema = z.object({ continueAfterRestart: z.boolean() }).loose()
const OrderSchema = z.array(z.string())
const CommitAttributionSchema = z.object({ on: z.boolean() }).loose()
const ThemeSchema = z.object({ theme: z.enum(["system", "light", "dark"]) }).loose()
const SavedListSchema = z.object({ "models.order": ModelOrderSchema.optional().catch(undefined) }).loose()
const RunOutReadingSchema = z.object({ onRunOut: RunOutSchema }).loose()
const KeepAwakeSchema = z.object({ settings: z.object({ on: z.boolean(), lidClosed: z.boolean() }), unavailable: z.string().optional() }).loose()

/** The settings an agent may read and change for the person, each by the host calls Settings makes. Their own decisions (sign-ins, access, spend, rules for Fins) aren't here. */
export class SettingsTool {
  readonly #deps: SettingsToolDeps

  constructor(deps: SettingsToolDeps) {
    this.#deps = deps
  }

  async call(caller: AgentCaller, input: SettingsInput): Promise<SettingsResult> {
    if (input.action === "read") return this.#read().catch((error: Error) => ({ refused: "failed", why: error.message }))
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (caller.kind === "agent" && !own) return { refused: "no-thread", why: "No conversation here has that Session. Call it from a Thread's mako tools, or its shell, where MAKO_SESSION_ID names it." }
    const parsed = input.setting ? settingValue(input.setting, input.value) : undefined
    if (!parsed) return { refused: "bad-value", why: "Name a setting and its value: hand-off-on-sleep, continue-after-restart, keep-awake, keep-awake-lid-closed and commit-attribution take true or false, models a list of harness or harness:model, run-out continue, wait or ask, commit-model a model, theme system, light or dark." }
    if (own && this.#deps.tier(own) !== "full") {
      const ask = this.#deps.gate.ask(own, { kind: "setting", setting: parsed })
      return { outcome: "asked", ask: ask.id, next: AFTER_ACT.asked }
    }
    return this.run(parsed).catch((error: Error) => ({ refused: "failed", why: error.message }))
  }

  /** The change as Settings makes it, read back: what's said is what the host kept. */
  async run(setting: Setting): Promise<Extract<SettingsResult, { outcome: "set" }>> {
    const { invoke } = this.#deps
    const set = { outcome: "set", setting: setting.name, value: setting.value } as const
    if (setting.name === "hand-off-on-sleep") {
      const kept = HandOffSchema.safeParse(await invoke("mako:handoff-settings-set", [setting.value])).data
      if (kept?.onSleep !== setting.value) throw new Error(kept?.unavailable ?? "Mako kept this setting as it was.")
      return { ...set, ...(kept.unavailable && { note: kept.unavailable }) }
    }
    if (setting.name === "continue-after-restart") {
      const kept = ContinuingSchema.safeParse(await invoke("mako:conversation-settings-set", [{ continueAfterRestart: setting.value }])).data
      if (kept?.continueAfterRestart !== setting.value) throw new Error("Mako kept this setting as it was.")
      return set
    }
    if (setting.name === "models" || setting.name === "harness-order") {
      const asked = setting.value.map(entryFromWords)
      const unknown = asked.filter((entry) => !this.#deps.harnesses().includes(entry.harness))
      if (unknown.length) throw new Error(`Mako has no harness ${unknown.map((entry) => entry.harness).join(", ")}. Read the settings for the ones it has.`)
      const list = await this.#saveModels(withRest(asked, await this.#models(), setting.name === "harness-order"))
      const kept = harnessesOf(list)
      if (harnessesOf(asked).some((harness, index) => kept[index] !== harness)) throw new Error("Mako kept your models as they were.")
      return set
    }
    if (setting.name === "run-out") {
      const kept = RunOutReadingSchema.safeParse(await invoke("mako:fin-on-run-out", [setting.value])).data
      if (kept?.onRunOut !== setting.value) throw new Error("Mako kept this setting as it was.")
      return set
    }
    if (setting.name === "keep-awake" || setting.name === "keep-awake-lid-closed") {
      const field = setting.name === "keep-awake" ? "on" : "lidClosed"
      const kept = KeepAwakeSchema.safeParse(await invoke("mako:keep-awake-set", [{ [field]: setting.value }])).data
      if (kept?.unavailable) throw new Error(kept.unavailable)
      if (kept?.settings[field] !== setting.value) throw new Error("Mako kept this setting as it was.")
      return set
    }
    if (setting.name === "commit-attribution") {
      const kept = CommitAttributionSchema.safeParse(await invoke("mako:commit-attribution-set", [{ on: setting.value }])).data
      if (kept?.on !== setting.value) throw new Error("Mako kept this setting as it was.")
      return set
    }
    if (setting.name === "theme") {
      await invoke("mako:preference-set", ["theme", setting.value])
      return set
    }
    // It refuses a model that isn't connected; what it saves it answers nothing about.
    await invoke("mako:utility-choice", ["commit", setting.value])
    return set
  }

  async #read(): Promise<SettingsResult> {
    const { invoke } = this.#deps
    const [handOff, conversations, models, fins, awake, commits, preferences] = await Promise.all([invoke("mako:handoff-settings", []), invoke("mako:conversation-settings", []), this.#models(), invoke("mako:fin-defaults", []), invoke("mako:keep-awake", []), invoke("mako:commit-attribution", []), invoke("mako:preferences", [])])
    const keepAwake = KeepAwakeSchema.safeParse(awake).data
    return { outcome: "read", settings: { handOff: handOff ?? null, conversations: conversations ?? null, models: models.map(entryWords), runOut: RunOutReadingSchema.safeParse(fins).data?.onRunOut ?? null, keepAwake: keepAwake ? { ...keepAwake.settings, ...(keepAwake.unavailable && { unavailable: keepAwake.unavailable }) } : null, commitAttribution: commits ?? null, theme: ThemeSchema.safeParse(preferences).data?.theme ?? "system" } }
  }

  /** Your models as Settings › Models shows them: the saved list over the person's harness order. */
  async #models(): Promise<ModelEntry[]> {
    const [order, preferences] = await Promise.all([this.#deps.invoke("mako:harness-order-saved", []), this.#deps.invoke("mako:preferences", [])])
    return modelOrder(SavedListSchema.safeParse(preferences).data?.["models.order"], harnessOrder(OrderSchema.catch([]).parse(order), this.#deps.harnesses()))
  }

  /** Saves `list` as Settings does (`savedModelOrder`), and reads it back. */
  async #saveModels(list: readonly ModelEntry[]): Promise<ModelEntry[]> {
    const { harnessOrder: order, models } = savedModelOrder(list, this.#deps.harnesses())
    await this.#deps.invoke("mako:harness-order", [order ?? []])
    await this.#deps.invoke("mako:preference-set", ["models.order", models])
    return this.#models()
  }

}

/**
 * `asked` at the top of `current`, and the rows of harnesses it leaves out after it as they were. A harness named
 * keeps only the rows named; for `harness-order`, which names harnesses alone, its pinned rows follow it.
 */
function withRest(asked: readonly ModelEntry[], current: readonly ModelEntry[], keepPins: boolean): ModelEntry[] {
  const named = new Set(asked.map((entry) => entry.harness))
  const pinsOf = (entry: ModelEntry) => (keepPins ? current.filter((held) => held.harness === entry.harness && held.model !== undefined) : [])
  return [...asked.flatMap((entry) => [entry, ...pinsOf(entry)]), ...current.filter((entry) => !named.has(entry.harness))]
}

/** `mako:settings-act`. */
export function declareSettingsMethods(methods: MethodTable, tool: () => Pick<SettingsTool, "call"> | undefined): void {
  methods.handle("mako:settings-act", (caller: AgentCaller, input: SettingsInput) =>
    caller.kind === "person" && machineCall() ? { refused: "no-thread" as const, why: NOT_THE_PERSON } : tool()?.call(caller, input) ?? { refused: "unavailable", why: "This host has no settings to change." })
}
