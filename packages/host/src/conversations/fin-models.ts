import { hostLog, hostWarn } from "../base/host-log.js"
import type { AgentsStartInput } from "../contracts/agent-tools.js"
import { errorMessage } from "../base/error-message.js"
import type { AccessTier } from "../contracts/access.js"
import { childMode, modeWithin, type ChildRole, type AgentRefused, FIN_WORD } from "../contracts/agents.js"
import { resetWords, type HarnessLimit } from "../contracts/account-usage.js"
import { savedFinLogin, finPolicyNote, roleRule, finTuningLine, finTuningWords, resolveFinTuning, type FinPolicy, type FinRule, type FinTarget } from "../contracts/fin-tuning.js"
import type { ThreadStore } from "../threads/index.js"
import type { AgentsDeps, FinChoices } from "./agent-deps.js"
import type { Apex, Tuned } from "./queued-starts.js"
import { offered } from "./fin-words.js"
import type { FinCallers } from "./fin-callers.js"

/** How long a start waits to read whether a harness's account is at its limit before taking it as having room. */
const LIMIT_READ_MS = 3_000

/** The person's rule a spawn follows, or their choice for work no rule fits: where it sends the Fin, and its words. */
export interface Ruled {
  target: FinTarget
  who: string
  rule: { n?: number; when: string }
}

/** What `FinModels` is built on. */
interface FinModelsParts {
  deps: Pick<AgentsDeps, "accounts" | "finLoginName" | "finAccount" | "catalogOf" | "finChoices" | "finPolicy" | "harnessLabel" | "harnessOrder" | "harnesses" | "limited" | "live" | "modes">
  store: () => ThreadStore | undefined
  now: () => number
  callers: FinCallers
}

/** The harness, model and access a Fin starts on, from what was asked, the person's rules and what each harness has room for. */
export class FinModels {
  private readonly deps: FinModelsParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly now: () => number
  private readonly callers: FinCallers

  constructor(parts: FinModelsParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.now = parts.now
    this.callers = parts.callers
  }

  /**
   * The person's rule for a Fin's role (`roleRule`), with its number: this device's rules, else the ones that reached
   * this Apex when it was placed here (a cloud machine keeps none), which have no number here.
   */
  roleRuleOf(apex: Apex, role: ChildRole | undefined, policy: FinPolicy | undefined): { rule: FinRule; n?: number } | undefined {
    const own = roleRule(policy, role)
    if (own) return own
    const placed = this.store()?.edges().of(apex.thread)?.remote?.rules?.roleRules
    const rule = role ? placed?.find((each) => each.role === role) : undefined
    return rule && { rule }
  }

  /** The person's rules as an Apex reads them, each target in its catalog's words. */
  policyLines(): string[] {
    const policy = this.deps.finPolicy?.()
    if (!policy) return []
    return finPolicyNote(policy, (target) => {
      const label = this.deps.harnessLabel(target.harness)
      const catalog = this.deps.catalogOf?.(target.harness)
      const words = catalog && target.settings ? finTuningWords(catalog, target.settings) : undefined
      return words ? `${label} · ${finTuningLine(words)}` : target.settings?.model ? `${label} · ${target.settings.model}` : `${label}, on the model the person uses there`
    })
  }

  /**
   * What a Fin runs on (`resolveFinTuning`): what the spawn named, held to its
   * harness's catalog, else what the person uses there. The Apex's own model
   * counts only on the Apex's harness. Its folder doesn't change the catalog,
   * so the Apex's is read.
   */
  async tuningOf(apex: Apex, harness: string, input: Pick<AgentsStartInput, "cwd" | "account" | "model" | "reasoning" | "fast"> & { requireCatalog?: boolean }, ruled?: Ruled): Promise<Tuned | { refused: string }> {
    const cwd = input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined)
    const choices: FinChoices = (cwd && await this.deps.finChoices?.(harness, cwd, input.account).catch((error) => {
      hostWarn("agents", "a Fin's catalog couldn't be read", { harness, error: errorMessage({ error }) })
      return undefined
    })) || { models: [] }
    if (input.requireCatalog && input.model && !choices.models.length)
      return { refused: "The destination cannot verify that model for this login. Check its available models before moving." }
    // An Apex elsewhere counts as one here does: by its harness and model there, as its placed start said them.
    const lead = this.callers.leadTuning(apex)
    const apexSettings = lead?.harness === harness ? lead.settings : undefined
    const decided = resolveFinTuning({
      label: this.deps.harnessLabel(harness),
      models: choices.models,
      asked: { ...(input.model && { model: input.model }), ...(input.reasoning && { reasoning: input.reasoning }), ...(input.fast !== undefined && { fast: input.fast }) },
      // A rule's model is for its own harness: one named instead, or a harness at its limit, runs on its own choices.
      ...(ruled?.target.settings && ruled.target.harness === harness && { rule: { who: ruled.who, settings: ruled.target.settings } }),
      ...(choices.chosen && { chosen: choices.chosen }),
      ...(apexSettings && { apex: apexSettings }),
      ...(choices.used && { used: choices.used }),
      ...(choices.recommended && { recommended: choices.recommended }),
    })
    if ("refused" in decided) return decided
    const note = decided.notes.join(" ")
    hostLog("agents", "a Fin's model decided", { harness, source: decided.source, ...(decided.settings?.model && { model: decided.settings.model }), ...(note && { passedOver: true }) })
    const words = finTuningWords(choices.models, decided.settings)
    return { ...(decided.settings && { settings: decided.settings }), ...(words && { words }), source: decided.source, ...(note && { note }) }
  }

  /**
   * What a Fin's start says when `harness`'s account in use is at its limit: it starts there anyway and waits for the
   * reset, and its tree's notice offers the person the click to another account, model or harness. Mako never picks
   * one by itself, at a start or mid-run (`docs/multiple-accounts.md`). Undefined with room, or a limit that can't be
   * read in `LIMIT_READ_MS`.
   */
  async heldStart(harness: string): Promise<string | undefined> {
    const limit = await this.limitOf(harness)
    if (!limit) return undefined
    const label = this.deps.harnessLabel(harness)
    const until = limit.until ?? undefined
    hostLog("agents", "a Fin starts on an account at its limit; it waits for the reset or the person", { harness, ...(until !== undefined && { until }) })
    const instead = limit.instead ? ` ${limit.instead}, another ${label} account, has room: the person can move it there with one click in its tree's notice.` : " The person can move it with one click in its tree's notice."
    return `${this.spentWords(harness, limit)}, so this ${FIN_WORD} waits for ${until === undefined ? "room" : "the reset"} before it runs.${instead}`
  }

  /**
   * Where a Fin asked on `allowed` runs when `asked` offers no mode at or below
   * it, as Cursor offers only full: a start that named no harness, model or
   * rule goes to the person's next harness that offers `allowed`; otherwise,
   * or with none, it runs on `asked`'s least mode above `allowed` within its
   * Apex's own access (`modeWithin`). The start's note says which. Refused
   * only when every mode of the harness is wider than the Apex's own.
   */
  async fitAccess(apex: Apex, asked: string, allowed: AccessTier, own: AccessTier, input: Pick<AgentsStartInput, "cwd" | "harness" | "model">, ruled: Ruled | undefined): Promise<{ harness: string; tier: AccessTier; note?: string } | { refused: string }> {
    const modes = this.deps.modes(asked)
    if (childMode(modes, allowed)) return { harness: asked, tier: allowed }
    const label = this.deps.harnessLabel(asked)
    const offers = offered(modes)
    if (input.harness === undefined && input.model === undefined && !ruled) {
      const next = await this.nextHarness(asked, allowed, input.cwd ?? (apex.conversation ? this.deps.live.session(apex.conversation)?.cwd : undefined))
      if (next) {
        hostLog("agents", "a Fin's harness runs above its access; it starts on the next", { from: asked, to: next, access: allowed })
        return { harness: next, tier: allowed, note: `${label} runs only on ${offers}, above the ${allowed} it was asked on, so it runs on ${this.deps.harnessLabel(next)}, the person's next harness, on ${allowed}.` }
      }
    }
    const wider = modeWithin(modes, allowed, own)
    if (wider) {
      hostLog("agents", "a Fin's harness runs above its access; it runs on the harness's nearest", { harness: asked, asked: allowed, access: wider.tier })
      return { harness: asked, tier: wider.tier, note: `${label} runs only on ${offers}, so it runs on ${wider.tier} rather than the ${allowed} it was asked on, within this Thread's own ${own}.` }
    }
    return { refused: `${label} runs on ${offers}, each above ${allowed} and above this Thread's own ${own}, so a ${FIN_WORD} there would have more access than you. Name a harness that runs on ${allowed}, or leave harness out for the person's next one.` }
  }

  /** The first harness after `from` in the person's order that a Fin at `tier` can run on now. */
  private async nextHarness(from: string, tier: AccessTier, cwd: string | undefined): Promise<string | undefined> {
    const live = this.deps.harnesses()
    const order = (await this.deps.harnessOrder?.().catch(() => undefined)) ?? live
    for (const harness of [...order, ...live]) {
      if (harness === from || !live.includes(harness) || !childMode(this.deps.modes(harness), tier)) continue
      const signedIn = cwd ? ((await this.deps.finChoices?.(harness, cwd).catch(() => undefined))?.models.length ?? 0) > 0 : true
      if (signedIn && !(await this.limitOf(harness))) return harness
    }
    return undefined
  }

  /** A rule only names a login on its own harness. An explicit start overrides both saved choices. */
  startAccount(harness: string, input: AgentsStartInput, target?: FinTarget): string | undefined {
    if (input.account !== undefined) return input.account
    const saved = (target?.harness === harness ? target.account : undefined) ?? this.deps.finAccount?.(harness)
    // An older preference naming only a local slot cannot authorize a different login on another host.
    return savedFinLogin(saved)
  }

  /** Only destination slot names are tool arguments. Labels may be email addresses. */
  async accountOptions(harness: string, model?: string, pinned?: string, child?: string): Promise<string> {
    const rows = await this.deps.accounts?.(harness, undefined, true, model).catch(() => undefined)
    const choices = rows?.filter(row => !row.unusable && !row.spent && !row.unread && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(row.name))
    if (!choices?.length) return "Ask the person to check the sign-in where the Fin runs."
    const names = choices.map(row => row.name + (row.active ? " (active)" : "") + (row.name === pinned ? " (pinned)" : ""))
    const options = `After the person chooses, pass account with an exact name from this destination: ${names.join(", ")}.`
    if (!child || !pinned) return options
    const alternatives = choices.filter(row => row.name !== pinned)
      .map(row => `agents_move ${JSON.stringify({ child, harness, account: row.name })}`)
    return alternatives.length ? `${options} To keep this Fin’s model, use ${alternatives.join(" or ")}.` : options
  }

  /** Read the named login where the Fin runs. An absent login must never resolve to the active one. */
  async accountFor(harness: string, choice: string, model?: string): Promise<{ account: string } | AgentRefused> {
    const label = this.deps.harnessLabel(harness)
    const name = choice.trim() && (this.deps.finLoginName ? await this.deps.finLoginName(harness, choice).catch(() => undefined) : choice)
    const entries = name ? await this.deps.accounts?.(harness, name, false, model).catch(() => undefined) : undefined
    const entry = entries?.find(row => row.name === name)
    if (!entry || entry.unusable) return { refused: "unavailable", why: `The requested ${label} account is unavailable. ${await this.accountOptions(harness, model)}` }
    if (entry.spent) return { refused: "limited", why: this.spentWords(harness, { account: entry.name, until: entry.spent.until }) }
    return { account: entry.name }
  }

  async limitOf(harness: string): Promise<HarnessLimit | undefined> {
    if (!this.deps.limited) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), LIMIT_READ_MS) })
    try {
      return await Promise.race([this.deps.limited(harness).catch((error) => {
        hostWarn("agents", "a harness's limit couldn't be read; it's taken as having room", { harness, error: errorMessage({ error }) })
        return undefined
      }), late])
    } finally {
      clearTimeout(timer)
    }
  }

  /** A harness's account at its limit, in the words a start's refusal and a move's both say it. */
  spentWords(harness: string, limit: HarnessLimit): string {
    const until = limit.until ?? undefined
    return `${this.deps.harnessLabel(harness)} is at its limit on ${limit.account}${until === undefined ? "" : ` until ${resetWords(until, this.now())}`}`
  }
}
