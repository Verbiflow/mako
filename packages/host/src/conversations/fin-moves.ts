import type { AgentsDeps } from "./agent-deps.js"
import { routingSettings, type LimitApproval } from "../contracts/limit-policy.js"
import { hostWarn } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import type { AccessTier } from "../contracts/access.js"
import type { RunOut, RunOutChoice } from "../contracts/fin-tuning.js"
import { fallbackOrder, fallbackSpent, placeKey, type AccountContinuation, type FallbackAccount, type FallbackConnection, type FallbackInput, type FallbackStep } from "../contracts/fin-fallback.js"

/** What a Fin's fallback order reads of the host (`contracts/fin-fallback.ts`), each through its existing store. */
interface FinMovesDeps {
  /** When a plan runs out mid-work (Settings › Models): wait or ask; an older build's continue reads ask. */
  runOut(): RunOut
  approval: AgentsDeps["limitApproval"]
  verify: AgentsDeps["verifyLimitAccount"]
  login: AgentsDeps["finLoginName"]
  choices: AgentsDeps["finChoices"]
  /** The harness's accounts in the person's order; `on` is the one the Fin runs on, `all` reads every one's room. */
  accounts(harness: string, on?: string, all?: boolean, model?: string): Promise<readonly FallbackAccount[]>
  /** The limit `account` is out on, as every line names it ("5-hour limit", `HarnessAccounts.limitWindow`). */
  window?(harness: string, account: string, model?: string, until?: number): Promise<string | undefined>
  /** The person's model connections as `harness`'s declared routes take them. */
  connections?(harness: string): Promise<readonly FallbackConnection[]>
  continuation(harness: string): AccountContinuation | undefined
  /** The person's harnesses, most preferred first (Settings › Models), and those with a live driver here. */
  harnessOrder(): Promise<readonly string[]>
  harnesses(): readonly string[]
  /** Whether `harness` offers a mode at or below `tier` (`childMode`). */
  fits(harness: string, tier: AccessTier): boolean
  signedIn(harness: string, cwd: string | undefined): Promise<boolean>
  /** Whether `harness`'s account in use is at its limit. */
  spent(harness: string): Promise<boolean>
}

/** Where a Fin is: its harness, the account it runs on there and its model. */
export interface FinPlace {
  harness: string
  account?: string
  model?: string
}

/** The order from a place, the account there as it stands, and the steps closed only by limits and this turn's visits. */
interface FinOrder {
  steps: FallbackStep[]
  spent: FallbackStep[]
  accounts: readonly FallbackAccount[]
  /** The account the Fin runs on, when the harness lists one. */
  from?: FallbackAccount
}

/**
 * A Fin's fallback order, built from the person's setup as the host reads it now. What its logical turn already ran
 * on is the store's (`FinTurn`), so a restart never sends it back; this only reads.
 */
export class FinMoves {
  private readonly deps: FinMovesDeps

  constructor(deps: FinMovesDeps) {
    this.deps = deps
  }

  /**
   * The person's choice for when a plan runs out: ask, the default, raises the notice in Needs you; wait holds the work
   * quietly. These choices apply when there is no approved move. A store that cannot be read,
   * or an older build's continue, is ask.
   */
  runOut(): RunOutChoice {
    try {
      return this.deps.runOut() === "wait" ? "wait" : "ask"
    } catch {
      return "ask"
    }
  }

  accountRouting(): boolean {
    return this.deps.approval?.().accountRouting ?? true
  }

  async canRecover(harness: string, account: string, login: string, model: string, cwd?: string): Promise<boolean> {
    if (!cwd || !this.accountRouting() || !login.startsWith("login:") || await this.deps.login?.(harness, login) !== account) return false
    const catalog = await this.deps.choices?.(harness, cwd, account)
    if (!catalog?.models.some(entry => entry.id === model && !entry.unavailable)) return false
    const target = (await this.deps.accounts(harness, account, false, model)).find(entry => entry.name === account)
    return !!target && !target.unusable && !target.spent
  }

  approval(): LimitApproval | undefined {
    const policy = this.deps.approval?.()
    if (!policy) return
    const { accountRouting, modelRouting } = routingSettings(policy)
    const interchangeable = accountRouting ? policy.interchangeable : []
    const fins = modelRouting ? policy.fins : []
    if (interchangeable.length || fins.length) return { ...policy, interchangeable, fins }
  }

  /** Only named logins participate. The source must itself belong to each rule that could move it. */
  async approved(policy: LimitApproval, from: Required<FinPlace>, cwd: string, tier: AccessTier, fin: boolean, visited: readonly string[]) {
    const { login, verify, choices, continuation, harnesses, fits, accounts } = this.deps
    if (!login || !verify || !choices || !continuation(from.harness) || continuation(from.harness)?.kind === "unsupported") return
    const pool = policy.interchangeable.filter(item => item.harness === from.harness)
    const route = fin ? policy.fins : []
    const sources = [...pool, ...route.filter(item => item.harness === from.harness && item.model === from.model)]
    let source: string | undefined
    for (const item of sources) {
      if (await login(from.harness, item.login) === from.account) {
        source = item.login
        break
      }
    }
    if (!source) return
    const exact = async (harness: string, account: string, model: string) => {
      const catalog = await choices(harness, cwd, account)
      return catalog.models.filter(entry => entry.id === model && !entry.unavailable).length === 1 &&
        !(await this.deps.connections?.(harness))?.some(connection => connection.models.some(entry => entry.harnessModel === model))
    }
    if (!await exact(from.harness, from.account, from.model)) return
    const sourceValid = await verify(from.harness, from.account, source, from.model, true)
    if (!sourceValid) return
    const own = await accounts(from.harness, from.account, true, from.model)
    const spent = own.find(entry => entry.name === from.account)
    if (!spent?.spent || spent.unusable || spent.unread) return
    const start = route.findIndex(item => item.harness === from.harness && item.login === source && item.model === from.model)
    const later = start < 0 ? [] : route.slice(start + 1).filter(item => item.harness !== from.harness && harnesses().includes(item.harness))
    const ordering: FallbackInput = {
      from, when: "mid-run", on: true, visited, accounts: pool.some(item => item.login === source) ? own : [],
      continuation: continuation(from.harness), connections: [], harnesses: [],
    }
    const destination = async (step: FallbackStep, item: { login: string; model: string }, target: FallbackAccount) => {
      if (visited.includes(item.login) || target.unread || target.unusable || target.spent) return
      const { harness } = step
      const account = target.name
      const key = placeKey({ harness, account })
      if (visited.includes(key) || !await exact(harness, account, item.model)) return
      const targetValid = await verify(harness, account, item.login, item.model, false)
      if (!targetValid || !sourceValid()) return
      return { step, spent, account, login: item.login, model: item.model, label: target.label, visited: [source, item.login, key],
        recheck: async () => await login(from.harness, source) === from.account && await login(harness, item.login) === account,
        valid: () => sourceValid() && targetValid() && this.approval()?.revision === policy.revision }
    }
    const permitted = new Map<string, string>()
    for (const item of pool) {
      if (item.login === source || visited.includes(item.login)) continue
      const name = await login(from.harness, item.login)
      if (name) permitted.set(name, item.login)
    }
    for (const step of fallbackOrder(ordering)) {
      if (step.why !== "account") continue
      const id = permitted.get(step.account)
      const target = own.find(entry => entry.name === step.account)
      if (!id || !target) continue
      const next = await destination(step, { login: id, model: from.model }, target)
      if (next) return next
    }
    for (const item of later) {
      const { harness, model } = item
      if (visited.includes(harness) || visited.includes(item.login) || !fits(harness, tier)) continue
      const account = await login(harness, item.login)
      if (!account) continue
      const target = (await accounts(harness, account, false, model)).find(entry => entry.name === account)
      if (!target) continue
      const [step] = fallbackOrder({ ...ordering, accounts: [], harnesses: [
        { harness, fits: true, signedIn: !target.unusable, spent: !!target.spent },
      ] })
      if (!step) continue
      const next = await destination(step, item, target)
      if (next) return next
    }
  }

  /** The accounts of `harness` as they stand, the one the Fin runs on read first (`HarnessAccounts.standing`). */
  async accounts(harness: string, on?: string, all = false): Promise<readonly FallbackAccount[]> {
    return this.deps.accounts(harness, on, all).catch((error) => {
      hostWarn("agents", "a harness's accounts couldn't be read; it's taken as having room", { harness, error: errorMessage({ error }) })
      return []
    })
  }

  /** The limit `account` is out on ("5-hour limit"), or none where nothing names it or it can't be read. */
  async window(harness: string, account: string, model?: string, until?: number): Promise<string | undefined> {
    return this.deps.window?.(harness, account, model, until).catch(() => undefined)
  }

  /** The steps from `from`, at a Fin's start or mid-run, for a Fin at `tier` in `cwd`, past `visited` (`placeKey`). */
  async order(input: { from: FinPlace; when: "start" | "mid-run"; tier: AccessTier; cwd?: string; visited?: readonly string[]; accounts?: readonly FallbackAccount[] }): Promise<FinOrder> {
    const { from, when, tier, cwd } = input
    const live = this.deps.harnesses()
    const ordered = [...new Set([...((await this.deps.harnessOrder().catch(() => undefined)) ?? []), ...live])].filter((harness) => live.includes(harness))
    const [accounts, connections, harnesses] = await Promise.all([
      input.accounts ?? this.accounts(from.harness, from.account, when === "mid-run"),
      this.deps.connections?.(from.harness).catch(() => []) ?? [],
      Promise.all(ordered.filter((harness) => harness !== from.harness).map(async (harness) => {
        const fits = this.deps.fits(harness, tier)
        const [signedIn, spent] = fits ? await Promise.all([this.deps.signedIn(harness, cwd).catch(() => false), this.deps.spent(harness).catch(() => false)]) : [false, false]
        return { harness, fits, signedIn, spent }
      })),
    ])
    const account = from.account ?? accounts.find((each) => each.active)?.name
    const continuation = this.deps.continuation(from.harness)
    const ordering: FallbackInput = {
      from: { ...from, ...(account !== undefined && { account }) },
      when,
      on: true,
      accounts: this.accountRouting() ? accounts : [],
      ...(continuation && { continuation }),
      connections,
      harnesses,
      visited: [placeKey({ harness: from.harness, ...(account !== undefined && { account }) }), ...(input.visited ?? [])],
    }
    const standing = accounts.find((each) => each.name === account)
    return { steps: fallbackOrder(ordering), spent: fallbackSpent(ordering), accounts, ...(standing && { from: standing }) }
  }
}
