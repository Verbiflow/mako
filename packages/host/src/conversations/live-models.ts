import { createHash } from "node:crypto"
import { modelByIdentity, resolveSessionSettings, type SessionModel, type SessionSettings } from "@mako/sessions/settings"
import { findModel } from "../contracts/fin-tuning.js"
import { modelOrder, type ModelEntry } from "../contracts/model-order.js"
import { foldedParts, type LiveRequest } from "../contracts/live-conversations.js"
import type { ThreadActResult } from "../contracts/thread-tools.js"
import type { LiveAccess, Resident } from "./live-runtime.js"

interface ModelAccess {
  owner(): string
  routing(): boolean
  catalog(id: string): Promise<{ models: SessionModel[]; order?: ModelEntry[]; preferred?: string }>
  login(id: string): Promise<string>
  validate(id: string, settings: SessionSettings): Promise<boolean>
}

const refuse = (why: string): ThreadActResult => ({ refused: "unavailable", why })
const changed = "This turn or its settings changed. Check the current model before choosing again."

/** The agent interprets the request. Only words from the person's current message can override routing off. */
function named(request: LiveRequest, asked: string, target: SessionModel): boolean {
  if (request.actor?.kind !== "person") return false
  const words = (text: string) => " " + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " "
  const text = words(foldedParts(request.text)?.[0]?.text ?? request.text)
  const names = [target.id, target.label, ...target.aliases ?? []]
  const match = words(asked)
  return names.some(name => {
    const full = words(name)
    return full.trim() && (text.includes(full) || match.trim() && full.includes(match) && text.includes(match))
  })
}

export class LiveModels {
  access?: ModelAccess
  private readonly host: LiveAccess
  constructor(host: LiveAccess) { this.host = host }

  private state(resident: Resident) {
    const { session } = resident.snapshot
    const control = this.host.control(resident)
    const binding = control.bindings.find(item => item.id === control.activeBindingId)
    const settings = session.settings ?? binding?.tuning
    const generation = this.host.moves.idleOwner(resident)
    if (generation === undefined || this.host.moves.ownerCheck(resident) !== undefined) return { settings, scope: undefined }
    const scope = createHash("sha256").update(JSON.stringify([
      this.access?.owner(), generation, session.id, session.harness, binding?.id, binding?.account, binding?.approvedLogin,
      session.executionContext?.account, session.currentMode, session.launchMode, settings, binding?.tuning,
    ])).digest("hex")
    return { settings, scope }
  }

  async select(id: string, key: string, model?: string): Promise<ThreadActResult> {
    const access = this.access
    const resident = this.host.require(id)
    const { requests, session } = resident.snapshot
    const asked = model?.trim()
    if (!access) return refuse("Model selection is unavailable on this host.")
    if (!key || key.length > 300 || model !== undefined && (!asked || asked.length > 300))
      return refuse("Provide a model name or omit model to list choices.")
    const source = requests.at(-1)
    const prior = asked && requests.find(row => row.nextModel?.key === key)
    if (prior && prior.nextModel) {
      if (prior.nextModel.asked !== asked) return refuse("This key already selected another model.")
      return { outcome: "selected", model: prior.nextModel.model, next: "Already recorded for that turn. No change was repeated." }
    }
    const { settings, scope } = this.state(resident)
    if (!scope) return refuse("Cannot confirm this Thread runs here. Check its current device before choosing a model.")
    const current = () => this.host.require(id) === resident && !resident.stopping && this.state(resident).scope === scope &&
      resident.snapshot.requests.at(-1)?.id === source?.id
    const catalog = await access.catalog(id).catch(() => undefined)
    if (!catalog) return refuse("Cannot verify this harness and account. Keep the current model.")
    const { models, order, preferred } = catalog
    if (!current()) return refuse(changed)
    const offered = models.filter(item => !item.unavailable && !item.variants?.length)
    if (!offered.length) return refuse("No compatible models are available on this harness and account.")
    if (!asked) {
      const preferredIds = new Set<string>()
      for (const entry of modelOrder(order, [session.harness])) {
        const item = modelByIdentity(offered, entry.model ?? preferred)
        if (item) preferredIds.add(item.id)
      }
      return { outcome: "choices", harness: session.harness, current: settings?.model, routing: access.routing(),
        preferred: [...preferredIds], other: offered.map(item => item.id).filter(item => !preferredIds.has(item)) }
    }
    const found = findModel(models, asked)
    if ("refused" in found) return refuse(session.harness + " " + found.refused)
    const target = found.model
    if (!target || !offered.includes(target)) return refuse("That model is unavailable with this login or the current settings.")
    if (settings?.model === target.id) return { outcome: "unchanged", model: target.id, next: "Already using this model." }
    if (!source || source.status !== "dispatching" || source.pause || source.nextModel ||
        requests.some(row => ["held", "queued", "uncertain"].includes(row.status)))
      return refuse("Choose once during your own running turn with no waiting or unconfirmed messages.")
    const automatic = !named(source, asked, target)
    if (automatic && !access.routing()) return refuse("Model routing is off. Only a model the person names in this message can be selected.")
    const resolved = resolveSessionSettings({ models, context: "existing", phase: "turn", session: settings, overrides: { model: target.id } })
    if (resolved.issues.length || resolved.settings.model !== target.id) return refuse("This session cannot use that exact model.")
    const login = await access.login(id).catch(() => undefined)
    if (!login || !await access.validate(id, resolved.settings).catch(() => false)) return refuse("This account cannot run the exact model within its current limits.")
    const last = resident.snapshot.requests.at(-1)
    if (!current() || !last || last.status !== "dispatching" || last.pause || last.nextModel || automatic && !access.routing())
      return refuse(changed)
    this.record(resident, last, { key, asked, model: target.id, options: resolved.settings.options, scope, login, automatic })
    return { outcome: "selected", model: target.id, next: "The next ordinary message after this turn finishes uses this model. This turn stays on its current model. Stop or a manual selection overrides it." }
  }

  private record(resident: Resident, source: LiveRequest, nextModel: LiveRequest["nextModel"]) {
    const previous = resident.snapshot
    resident.snapshot = { ...previous, requests: previous.requests.map(row => row === source ? { ...row, nextModel } : row) }
    try { this.host.flush(resident) } catch (error) {
      resident.snapshot = previous
      throw error
    }
  }

  cancel(resident: Resident) {
    const last = resident.snapshot.requests.at(-1)
    const source = last?.modelFrom ? resident.snapshot.requests.find(row => row.id === last.modelFrom) : last
    if (source?.nextModel?.scope) this.record(resident, source, { ...source.nextModel, scope: "" })
  }

  /** Bind after the caller's input digest has been computed. A replay finds that same receipt. */
  admit(resident: Resident, request: LiveRequest) {
    const source = resident.snapshot.requests.at(-1)
    if (source?.nextModel?.scope && source.status === "completed" && request.status === "queued" &&
        !request.tuning && !request.pause && !request.continues && !request.review && !request.wake && !request.verbatim)
      request.modelFrom = source.id
  }

  allowed(resident: Resident, source: string) {
    const pick = resident.snapshot.requests.find(row => row.id === source)?.nextModel
    return this.access && pick && pick.scope === this.state(resident).scope && (!pick.automatic || this.access.routing()) ? pick : undefined
  }

  async preflight(resident: Resident, source: string): Promise<SessionSettings | undefined> {
    const pick = this.allowed(resident, source)
    const id = resident.snapshot.session.id
    const access = this.access
    if (!pick || !access || await access.login(id) !== pick.login) return
    const settings = { model: pick.model, ...pick.options && { options: pick.options } }
    if (!await access.validate(id, settings)) return
    return await access.login(id) === pick.login && this.allowed(resident, source) ? settings : undefined
  }
}
