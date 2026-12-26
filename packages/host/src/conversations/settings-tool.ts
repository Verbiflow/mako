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

interface SettingsToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  tier(conversationId: string): AccessTier | undefined
  /** A host call through the table every client calls, decoded: each read and change as Settings makes it. */
  invoke(channel: string, args: unknown[]): Promise<JsonValue | undefined>
  /** Every harness this host knows, in Mako's own order. */
  harnesses(): readonly string[]
  gate: AgentAskGate
  /** How long a free-space call waits before it answers and lets Free up finish behind it; tests shorten it. */
  storageWait?: { answerMs: number; pollMs: number }
}

const HandOffSchema = z.lazy(() => z.object({ onSleep: z.boolean(), unavailable: z.string().optional() }).loose())
const ContinuingSchema = z.lazy(() => z.object({ continueAfterRestart: z.boolean() }).loose())
const OrderSchema = z.lazy(() => z.array(z.string()))
const CommitAttributionSchema = z.lazy(() => z.object({ on: z.boolean() }).loose())
const ThemeSchema = z.lazy(() => z.object({ theme: z.enum(["system", "light", "dark"]) }).loose())
const SavedListSchema = z.lazy(() => z.object({ "models.order": ModelOrderSchema.optional().catch(undefined) }).loose())
const RunOutReadingSchema = z.lazy(() => z.object({ onRunOut: RunOutSchema }).loose())
const KeepAwakeSchema = z.lazy(() => z.object({ settings: z.object({ on: z.boolean(), lidClosed: z.boolean() }), unavailable: z.string().optional() }).loose())
const RetentionSchema = z.lazy(() => z.object({ settings: z.object({ days: z.number() }).loose() }).loose())
const StorageSchema = z.lazy(() => z.object({
  disk: z.object({ freeBytes: z.number(), totalBytes: z.number() }).nullable(),
  parts: z.array(z.object({ bytes: z.number() }).loose()),
  plan: z.object({ at: z.string(), items: z.array(z.object({ id: z.string(), class: z.enum(["now", "approve", "keep"]), bytes: z.number().nullable() }).loose()) }).nullable(),
  planning: z.boolean(),
  reclaiming: z.boolean(),
  reclaims: z.array(z.object({
    at: z.string(), trigger: z.string(), consent: z.string(), freedBytes: z.number(),
    removed: z.array(z.object({ id: z.string() })), kept: z.array(z.object({ id: z.string() })),
  })),
}).loose())
type StorageReading = z.infer<typeof StorageSchema>
/**
 * How long a free-space call waits for Free up before it answers and lets it finish behind the answer. A look at each
 * store has taken 4 to 15 minutes on a Mac with hundreds of worktrees, and a removal longer, so the call never waits
 * for the whole of it.
 */
const STORAGE_ANSWER_MS = 4 * 60_000
const STORAGE_POLL_MS = 1_000
/** How long Free up behind an answer keeps waiting for the look and the removal before it gives up. */
const STORAGE_FINISH_MS = 2 * 60 * 60_000
/** A look this recent is used as it is: each store looks at an item again as it removes it. */
const PLAN_FRESH_MS = 15 * 60_000

/** The settings an agent may read and change for the person, each by the host calls Settings makes. Their own decisions (sign-ins, access, spend, rules for Fins) aren't here. */
export class SettingsTool {
  readonly #deps: SettingsToolDeps
  /** The Free up under way, which a second call joins. */
  #freeing: Promise<string> | undefined
  /** How the last Free up ended, for the next read once it finished behind an answer. */
  #freed: { at: string; line: string } | undefined

  constructor(deps: SettingsToolDeps) {
    this.#deps = deps
  }

  async call(caller: AgentCaller, input: SettingsInput): Promise<SettingsResult> {
    if (input.action === "read") return this.#read().catch((error: Error) => ({ refused: "failed", why: error.message }))
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (caller.kind === "agent" && !own) return { refused: "no-thread", why: "No conversation here has that Session. Call it from a Thread's mako tools, or its shell, where MAKO_SESSION_ID names it." }
    const parsed = input.setting ? settingValue(input.setting, input.value) : undefined
    if (!parsed) return { refused: "bad-value", why: "Name a setting and its value: hand-off-on-sleep, continue-after-restart, keep-awake, keep-awake-lid-closed and commit-attribution take true or false, models a list of harness or harness:model, run-out wait or ask, commit-model a model, theme system, light or dark, hot-days 3, 7, 14 or 30, free-space now." }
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
    if (setting.name === "hot-days") {
      const current = RetentionSchema.parse(await invoke("mako:worktree-retention", []))
      const days = Number(setting.value)
      const kept = RetentionSchema.safeParse(await invoke("mako:worktree-retention-set", [{ ...current.settings, days }])).data
      if (kept?.settings.days !== days) throw new Error("Mako kept this setting as it was.")
      return set
    }
    if (setting.name === "free-space") return { ...set, note: await this.#freeSpace() }
    // It refuses a model that isn't connected; what it saves it answers nothing about.
    await invoke("mako:utility-choice", ["commit", setting.value])
    return set
  }

  async #read(): Promise<SettingsResult> {
    const { invoke } = this.#deps
    const [handOff, conversations, models, fins, awake, commits, preferences, storage, retention] = await Promise.all([invoke("mako:handoff-settings", []), invoke("mako:conversation-settings", []), this.#models(), invoke("mako:fin-defaults", []), invoke("mako:keep-awake", []), invoke("mako:commit-attribution", []), invoke("mako:preferences", []), invoke("mako:storage", [false]).catch(() => undefined), invoke("mako:worktree-retention", []).catch(() => undefined)])
    const keepAwake = KeepAwakeSchema.safeParse(awake).data
    return { outcome: "read", settings: { handOff: handOff ?? null, conversations: conversations ?? null, models: models.map(entryWords), runOut: RunOutReadingSchema.safeParse(fins).data?.onRunOut ?? null, keepAwake: keepAwake ? { ...keepAwake.settings, ...(keepAwake.unavailable && { unavailable: keepAwake.unavailable }) } : null, commitAttribution: commits ?? null, theme: ThemeSchema.safeParse(preferences).data?.theme ?? "system", storage: await this.#storage(storage, RetentionSchema.safeParse(retention).data?.settings.days) } }
  }

  /** Settings › Maintenance in numbers: what Mako keeps, and what can go by itself or with the person's OK, as last looked. */
  async #storage(value: JsonValue | undefined, hotDays: number | undefined): Promise<JsonValue> {
    const report = StorageSchema.safeParse(value).data
    if (!report) return null
    // Read answers at once; a first look at each store starts behind it, for the next read.
    if (!report.plan && !report.planning) void this.#deps.invoke("mako:storage-plan", []).catch(() => undefined)
    const of = (kind: "now" | "approve") => report.plan?.items.reduce((sum, item) => sum + (item.class === kind ? item.bytes ?? 0 : 0), 0) ?? null
    return {
      freeBytes: report.disk?.freeBytes ?? null, totalBytes: report.disk?.totalBytes ?? null,
      makoBytes: report.parts.reduce((sum, part) => sum + part.bytes, 0),
      canGoNowBytes: of("now"), withPersonsOkBytes: of("approve"), lookedAt: report.plan?.at ?? null,
      hotDays: hotDays ?? null,
      freeUp: this.#freeing ? "under way" : this.#freed ?? null,
    }
  }

  /**
   * Settings › Maintenance's Free up: what may go by itself, each looked at again as it goes. One at a time: a second
   * call joins the first. Past `answerMs` it answers that Free up is under way and finishes behind the answer, its result
   * read as `storage.freeUp`.
   */
  async #freeSpace(): Promise<string> {
    const answerMs = this.#deps.storageWait?.answerMs ?? STORAGE_ANSWER_MS
    let freeing = this.#freeing
    if (!freeing) {
      const started = this.#freeUp().then(
        (line) => (this.#freed = { at: new Date().toISOString(), line }, line),
        (error: Error) => {
          this.#freed = { at: new Date().toISOString(), line: `Free up stopped: ${error.message}` }
          throw error
        },
      ).finally(() => {
        if (this.#freeing === started) this.#freeing = undefined
      })
      // Nobody may be waiting by the time it ends; its result is kept in `#freed`.
      started.catch(() => undefined)
      this.#freeing = freeing = started
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const answered = await Promise.race([freeing, new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), answerMs) })]).finally(() => clearTimeout(timer))
    return answered ?? "Free up is under way and finishes by itself: Mako is still looking through its folders or removing what can go. Read settings later for its result in storage.freeUp; calling free-space again joins this one."
  }

  /** A look at each store (the one under way, or one from the last minutes), then the removal of what may go by itself. */
  async #freeUp(): Promise<string> {
    const { invoke } = this.#deps
    const pollMs = this.#deps.storageWait?.pollMs ?? STORAGE_POLL_MS
    const deadline = Date.now() + STORAGE_FINISH_MS
    const settled = async (reading: StorageReading, busy: (report: StorageReading) => boolean): Promise<StorageReading> => {
      let report = reading
      while (busy(report)) {
        if (Date.now() > deadline) throw new Error("Mako is still looking through its folders after two hours; read storage before trying again.")
        await new Promise((resolve) => setTimeout(resolve, pollMs))
        report = StorageSchema.parse(await invoke("mako:storage", [false]))
      }
      return report
    }
    // A removal under way finishes first, so the receipt matched below is this one's.
    const current = await settled(StorageSchema.parse(await invoke("mako:storage", [false])), (report) => report.reclaiming)
    const fresh = current.plan !== null && Date.now() - Date.parse(current.plan.at) < PLAN_FRESH_MS
    // A look under way is joined and a recent one used; only an old or missing one starts another.
    const looked = current.planning || fresh ? current : StorageSchema.parse(await invoke("mako:storage-plan", []))
    const planned = await settled(looked, (report) => report.planning)
    const ids = planned.plan?.items.filter((item) => item.class === "now").map((item) => item.id) ?? []
    if (!ids.length) return "Nothing can go by itself now; what's left is in use, holds work, or needs the person's OK in Settings › Maintenance."
    // The history stops growing after eight passes. Wait for the queue to drain and match the new receipt.
    const done = await settled(StorageSchema.parse(await invoke("mako:storage-reclaim", ["now", ids])), (report) => report.reclaiming)
    const before = new Set(planned.reclaims.map((pass) => pass.at))
    const wanted = new Set(ids)
    const outcome = done.reclaims.find((pass) =>
      pass.trigger === "person" && pass.consent === "now" && !before.has(pass.at) &&
      pass.removed.every((item) => wanted.has(item.id)) && pass.kept.every((item) => wanted.has(item.id)))
    if (!outcome) throw new Error("Mako couldn't confirm how much space was freed. Read storage again before taking any further action.")
    const gigabytes = (outcome.freedBytes / 1024 ** 3).toFixed(1)
    return `Freed ${gigabytes} GB: ${outcome.removed.length} folders removed${outcome.kept.length ? `, ${outcome.kept.length} kept as a fresh look found them in use` : ""}.`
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
