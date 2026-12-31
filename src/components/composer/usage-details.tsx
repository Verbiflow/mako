import { useMinuteClock } from "@/lib/minute-clock"
import { useHarnessIdentity } from "@/lib/harness-label"
import { ChevronRightIcon } from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { CompactionControl } from "./compaction-control"
import { formatUsd, formatTokens, upperFirst } from "@/lib/format"
import { formatPercent } from "@mako/sessions/amount-shares"
import { harnessLabel } from "@/lib/harness-label"
import type { Capability, ContextBreakdown, ContextCategory, HarnessUsage, LiveRequest, LiveSessionUsage, TokenCounts } from "@/lib/types"
import { settledTurns, useThreadChanges } from "@/state/thread-changes"
import { conversationSpend, PRICE_TABLES, type ChangeCounts, type ConversationSpend, type CostEstimate, type TurnSpend } from "@mako/host/contracts/usage-ledger"
import { OWN_PRICE_TABLE, ownEstimate, type OwnPrices } from "@mako/host/contracts/own-prices"
import { useOwnPrices } from "@/state/usage-prices"
import { cn } from "@/lib/utils"
import { billedWithDollars, billedWords } from "@/lib/billed-units"
import { usePrefs } from "@/state/prefs"
import { acp, useAcp } from "@/state/acp"
import { UNSURE, UNSURE_MEANING, unsureWords } from "@/lib/turn-changes"
import { scopedLiveAcp, useConversationScope } from "@/state/conversation-scope"
import { useThreadAccount } from "@/state/thread-account"
import { useUsageShown } from "@/state/usage-shown"
import { usageKey, useAccounts } from "@/state/accounts"
import { accountLabel } from "@/lib/account-health"
import { UsageMeter } from "@/components/usage/usage-meter"
import { windowsAt } from "@mako/host/contracts/account-usage"
import { compactedFrom, fractionOf, reports, toneOf, useDeclaredUsage, type Tone } from "./usage-readings"
import type { SpendFigure, ThreadSpend } from "@mako/host/contracts/agent-tools"
import { FIN_WORD, finsWord } from "@mako/host/contracts/agents"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { threadRollup } from "@/state/fin-rollup"
import { useThreadSpend } from "@/state/thread-spend"

/*
 * The context meter's popover (`context-meter.tsx`): what the context holds, what the conversation spent turn by turn,
 * and the harness's own total. Code of its own, read as the popover first opens or on idle once the desk has settled
 * (`desk/pieces.ts`).
 */

const FILL = {
  neutral: "bg-foreground/55",
  caution: "bg-caution",
  negative: "bg-negative",
} satisfies Record<Tone, string>

/** Used categories, largest first, in steps of one ink so the bar reads as one thing. */
const INK = ["bg-foreground/75", "bg-foreground/55", "bg-foreground/40", "bg-foreground/28", "bg-foreground/20", "bg-foreground/14"]

const NO_REQUESTS: readonly LiveRequest[] = []

/** The popover's body for the conversation in scope: its context reading and the requests whose spend it sums. */
export function ConversationUsageDetails(props: { usage: LiveSessionUsage; harness: string; conversationId: string; onCompact?: () => void }) {
  const scope = useConversationScope()
  const requests = useAcp((state) => scopedLiveAcp(state, scope)?.requests) ?? NO_REQUESTS
  const sideQuestions = useAcp((state) => scopedLiveAcp(state, scope)?.side?.exchanges.length ?? 0)
  const thread = useAcp((state) => scopedLiveAcp(state, scope)?.threadId)
  const harnessTurns = useAcp((state) => scopedLiveAcp(state, scope)?.harnessTurns)
  const spentThrough = useAcp((state) => scopedLiveAcp(state, scope)?.spentThrough)
  const running = useAcp((state) => scopedLiveAcp(state, scope)?.session.status === "running")
  const settled = useAcp((state) => {
    const live = scopedLiveAcp(state, scope)
    return settledTurns(live?.requests, live?.history?.omittedSettled)
  })
  const changes = useThreadChanges(thread, settled)
  const hasFins = useAcp((state) => threadRollup(state, thread).total > 0)
  return <UsageDetails {...props} requests={requests} outside={{ harnessTurns, spentThrough, running }} sideQuestions={sideQuestions} changes={changes} withFins={hasFins || undefined} />
}

/**
 * The popover's body: what the context holds now, what this conversation
 * spent turn by turn, and the harness's own total for its session. Three
 * numbers for three questions, each read only where the harness declares it.
 */
export function UsageDetails({
  usage,
  harness,
  conversationId,
  requests,
  outside,
  sideQuestions = 0,
  changes,
  withFins,
  onCompact,
}: {
  usage: LiveSessionUsage
  harness: string
  conversationId: string
  requests: readonly LiveRequest[]
  /** The turns the harness ran without a request, and where the next turn counts from (`conversationSpend`). */
  outside?: Parameters<typeof conversationSpend>[3]
  /** Side questions asked beside the conversation: their spend is the harness's, outside its turns. */
  sideQuestions?: number
  /** What the conversation's turns changed, once the attribution journal counts it; nothing is shown without it. */
  changes?: ChangeCounts
  /** A Thread with Fins: what it and its Fins spent (`ThreadSpend`), read from its host, or handed in by a fixture. */
  withFins?: true | ThreadSpend
  onCompact?: () => void
}) {
  useHarnessIdentity()
  const declared = useDeclaredUsage(harness)
  const itemizes = declared ? reports(declared.contextBreakdown) : false
  const breakdown = useBreakdown(conversationId, usage.used, itemizes)
  const own = useOwnPrices()
  const price = useMemo(() => ownTurnPrice(own), [own])
  if (!declared) return null
  const measures = reports(declared.context)
  const fraction = measures ? fractionOf(usage) : undefined
  const before = measures ? compactedFrom(usage) : undefined
  const spend = conversationSpend(requests, usage, harness, price ? { ...outside, price } : outside)
  return (
    <div className="flex min-h-0 flex-col" data-usage-details>
      <section className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-ui">Context</span>
          <span className="text-label text-faint tabular-nums">
            {fraction !== undefined ? formatPercent(fraction * 100) : before !== undefined ? "Compacted" : measures ? "After the first reply" : "Not reported"}
          </span>
        </div>
        {fraction !== undefined && usage.used !== undefined && usage.size ? (
          <>
            <ContextBar fraction={fraction} breakdown={breakdown} />
            <span className="text-label text-faint tabular-nums">
              {formatTokens(usage.used)} of {formatTokens(usage.size)} tokens in the window now
            </span>
          </>
        ) : before !== undefined && usage.size ? (
          <span className="text-label text-faint tabular-nums" data-context-compacted>
            Held {formatTokens(before)} of {formatTokens(usage.size)} tokens before compacting. {compactionReason(declared.compaction, harness)}
          </span>
        ) : (
          <span className="text-label text-faint" data-context-unmeasured>
            {measures ? `${harnessLabel(harness)} reports how full the context is after each reply.` : absentReason(declared.context)}
          </span>
        )}
      </section>
      {/* The reading above and Compact below stay put; what a long session grows scrolls between them. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-usage-scroll>
        <AccountWindows harness={harness} />
        {breakdown && fraction !== undefined ? <Categories breakdown={breakdown} /> : null}
        {reports(declared.tokens) || reports(declared.cost) ? <Spent spend={spend} declared={declared} harness={harness} sideQuestions={sideQuestions} changes={changes} /> : null}
        {withFins ? <WithFins conversationId={conversationId} spend={withFins === true ? undefined : withFins} /> : null}
        {usage.native ? <HarnessTotal native={usage.native} declared={declared} harness={harness} /> : null}
      </div>
      <div className="shrink-0 p-1">
        <CompactionControl onStart={onCompact} />
      </div>
    </div>
  )
}

/**
 * The account this Thread runs on and its plan's windows (5-hour, weekly and any one model's): how much of each is
 * used and when it resets, so the limit is no surprise. Nothing for an account with no plan to read.
 */
function AccountWindows({ harness }: { harness: string }) {
  useUsageShown()
  const { account } = useThreadAccount(harness)
  const usage = useAccounts((state) => account ? state.usage[usageKey(account.harness, account.name)] : undefined)
  const several = useAccounts((state) => state.accounts.filter((entry) => entry.harness === harness && !entry.missing).length > 1)
  const now = useMinuteClock()
  if (!account || usage?.status !== "ok" || !usage.windows.length) return null
  const windows = windowsAt(usage.windows, now)
  return (
    <section className="flex flex-col gap-2 px-3 pt-1 pb-2.5" data-account-windows={account.name}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-ui">{several ? accountLabel(account) : "Plan"}</span>
        {usage.plan ? <span className="text-label text-faint">{upperFirst(usage.plan)}</span> : null}
      </div>
      {windows.map((window) => (
        <UsageMeter key={`${window.windowMinutes}:${window.scope ?? ""}`} window={window} now={now} layout="stack" />
      ))}
    </section>
  )
}

/** Why the meter waits after a compaction: the harness's own declaration, or the plain fact. */
function compactionReason(capability: Capability, harness: string): string {
  return capability.state === "default" ? capability.reason : `${harnessLabel(harness)} measures it again at the next reply.`
}

/** A harness that declares a breakdown itemizes its context on request; asked once each time the popover opens and the reading moves. */
function useBreakdown(conversationId: string, used: number | undefined, itemizes: boolean): ContextBreakdown | null {
  const [breakdown, setBreakdown] = useState<ContextBreakdown | null>(null)
  useEffect(() => {
    if (!itemizes) return
    let current = true
    acp
      .contextBreakdown(conversationId)
      .then((value) => {
        if (current) setBreakdown(value)
      })
      .catch(() => {
        if (current) setBreakdown(null)
      })
    return () => {
      current = false
    }
  }, [conversationId, used, itemizes])
  return itemizes ? breakdown : null
}

function ContextBar({ fraction, breakdown }: { fraction: number; breakdown: ContextBreakdown | null }) {
  const used = breakdown ? usedCategories(breakdown) : []
  if (!breakdown || !used.length)
    return (
      <span className="flex h-1.5 w-full overflow-hidden bg-raised">
        <span
          className={cn("h-full transition-[width] duration-500 ease-out", FILL[toneOf(fraction)])}
          style={{ width: `${Math.min(100, fraction * 100)}%` }}
        />
      </span>
    )
  const buffer = breakdown.categories.find((category) => category.kind === "buffer")
  return (
    <span className="flex h-1.5 w-full gap-px overflow-hidden bg-raised">
      {used.map((category, index) => (
        <span
          key={category.name}
          title={`${category.name}: ${formatTokens(category.tokens)}`}
          className={cn("h-full transition-[width] duration-500 ease-out", INK[Math.min(index, INK.length - 1)])}
          style={{ width: `${(category.tokens / breakdown.size) * 100}%` }}
        />
      ))}
      {buffer ? (
        <span
          title={`${buffer.name}: ${formatTokens(buffer.tokens)}`}
          className="ml-auto h-full bg-[repeating-linear-gradient(135deg,var(--color-foreground)_0_1px,transparent_1px_4px)] opacity-25"
          style={{ width: `${(buffer.tokens / breakdown.size) * 100}%` }}
        />
      ) : null}
    </span>
  )
}

function usedCategories(breakdown: ContextBreakdown): ContextCategory[] {
  return breakdown.categories.filter((category) => category.kind === "used").sort((a, b) => b.tokens - a.tokens)
}

const GROUP = {
  mcp: "MCP servers",
  memory: "Memory files",
  agents: "Agents",
  skills: "Skills",
} satisfies Record<ContextBreakdown["items"][number]["group"], string>

function Categories({ breakdown }: { breakdown: ContextBreakdown }) {
  const used = usedCategories(breakdown)
  const rest = breakdown.categories.filter((category) => category.kind !== "used")
  const groups = Object.entries(GROUP).flatMap(([group, label]) => {
    const items = breakdown.items.filter((item) => item.group === group)
    return items.length ? [{ label, items }] : []
  })
  return (
    <section className="flex flex-col gap-1 px-3 py-2.5" data-context-categories>
      {used.map((category, index) => (
        <Row key={category.name} label={category.name} value={formatTokens(category.tokens)}>
          <span className={cn("size-2 shrink-0", INK[Math.min(index, INK.length - 1)])} />
        </Row>
      ))}
      {rest.map((category) => (
        <Row key={category.name} label={category.name} value={formatTokens(category.tokens)} faint>
          <span
            className={cn(
              "size-2 shrink-0",
              category.kind === "buffer"
                ? "bg-[repeating-linear-gradient(135deg,var(--color-foreground)_0_1px,transparent_1px_3px)] opacity-40"
                : "bg-raised ring-1 ring-hairline"
            )}
          />
        </Row>
      ))}
      {groups.map((group) => (
        <details key={group.label} className="group/items mt-1 flex flex-col" data-context-group>
          <summary className="pressable -mx-1 flex cursor-pointer list-none items-center gap-1.5 px-1 py-0.5 text-label text-faint tabular-nums hover:bg-fill-hover hover:text-muted-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon aria-hidden className="size-3 shrink-0 transition-transform duration-150 ease-(--ease-out) group-open/items:rotate-90" />
            <span className="min-w-0 flex-1 truncate">
              {group.label} · {group.items.length}
            </span>
            <span>{formatTokens(group.items.reduce((sum, item) => sum + item.tokens, 0))}</span>
          </summary>
          <div className="flex flex-col gap-0.5 pt-0.5 pl-[1.125rem]">
            {group.items.map((item) => (
              <Row key={item.name} label={basename(item.name)} title={item.name} value={formatTokens(item.tokens)} faint />
            ))}
          </div>
        </details>
      ))}
    </section>
  )
}

/** A declared-absent capability's reason, which the declaration guarantees. */
function absentReason(capability: Capability): string | undefined {
  return capability.state === "absent" ? capability.reason : undefined
}

/**
 * What this conversation spent, summed from each turn's own record, so a
 * reopened conversation reads the same. A cost the harness reported and one
 * Mako estimated are separate rows: an estimate is marked and names its
 * price table, and neither is a bill.
 */
function Spent({ spend, declared, harness, sideQuestions, changes }: { spend: ConversationSpend; declared: HarnessUsage; harness: string; sideQuestions: number; changes?: ChangeCounts }) {
  const tokens = reports(declared.tokens) ? spend.tokens : undefined
  const cost = reports(declared.cost) && spend.cost ? spend.cost : undefined
  const prices = usePrefs((prefs) => prefs.unitPrices)
  const billed = reports(declared.cost) ? billedWithDollars(spend.billed, prices) : ""
  const estimate = spend.estimate && spend.estimate.amount > 0 ? spend.estimate : undefined
  const unrecorded = reports(declared.missedCalls) ? spend.unrecorded : undefined
  const missed = tokens && unrecorded?.tokens
    ? `${harnessLabel(harness)} left some calls out of its usage count, so these totals may be low.`
    : cost && unrecorded?.cost
      ? `${harnessLabel(harness)} didn't report the cost of every call, so the cost may be low.`
      : undefined
  const turns = spend.turns === 1 ? "1 turn" : `${spend.turns} turns`
  return (
    <section className="flex flex-col gap-1 px-3 py-2.5" data-session-spend>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-label text-faint">Spent in this conversation</span>
        {spend.turns ? <span className="text-label text-faint tabular-nums">{spend.running ? `${turns}, one running` : spend.since ? `${turns}, plus work since` : turns}</span> : null}
      </div>
      {tokens ? (
        <>
          <Row label="Input" value={formatTokens(tokens.input)} />
          <Row label="Cache read" value={formatTokens(tokens.cacheRead)} />
          {tokens.cacheWrite ? <Row label="Cache write" value={formatTokens(tokens.cacheWrite)} /> : null}
          <Row
            label="Output"
            value={formatTokens(tokens.output)}
            detail={tokens.reasoning ? `${formatTokens(tokens.reasoning)} reasoning` : undefined}
          />
          <Row label="Total" value={formatTokens(total(tokens))} strong />
        </>
      ) : null}
      {cost ? <Row label={`Cost, as ${harnessLabel(harness)} priced it`} value={formatUsd(cost)} strong /> : null}
      {billed ? <Row label={`Billed by ${harnessLabel(harness)}`} value={billed} title="In the unit the harness bills in; in dollars only at a price per unit you set in Settings › Usage." strong={!cost} data-billed-units /> : null}
      {estimate ? (
        <Row
          label={estimateLabel(estimate.tables)}
          value={`≈ ${formatUsd(estimate.amount)}`}
          title={estimateTitle(estimate.tables)}
          strong={!cost}
          data-cost-estimate
        />
      ) : null}
      {spend.last && spend.turns > 1 ? <LastTurn spend={spend.last} declared={declared} /> : null}
      {spend.since?.tokens && tokens ? (
        <span className="mt-0.5 text-label text-faint" data-spend-since>
          Includes {formatTokens(total(spend.since.tokens))} tokens a subagent or background work spent since the last turn; the next turn counts them.
        </span>
      ) : null}
      {changes?.files ? <Row label={changes.scope === "thread" ? "Changes made by the thread" : "Changes made"} value={`${changes.files === 1 ? "1 file" : `${changes.files} files`} · +${changes.added} −${changes.removed}`} title={changes.kinds ? kindsTitle(changes.kinds) : undefined} data-changes /> : null}
      {changes?.maybe ? (
        <span className="text-label text-faint tabular-nums" data-changes-unsure title={`${UNSURE_MEANING} They aren't counted above.`}>
          {changes.files ? `${changes.maybe === 1 ? "1 more file" : `${changes.maybe} more files`} ${UNSURE}` : unsureWords({ lines: 0, files: changes.maybe })}
        </span>
      ) : null}
      {changes?.commands || changes?.outside ? (
        <span className="text-label text-faint tabular-nums" data-changes-beyond>
          {[changes.commands ? `${changes.commands} ${changes.commands === 1 ? "command" : "commands"} run` : "", changes.outside ? `${changes.outside} ${changes.outside === 1 ? "path" : "paths"} touched outside its checkouts` : ""].filter(Boolean).join(" · ")}
        </span>
      ) : null}
      {!tokens && !cost && !billed && !estimate ? <span className="text-label text-faint">Counted after the first reply.</span> : null}
      {missed ? <span className="mt-0.5 text-label text-faint" data-unrecorded-spend>{missed}</span> : null}
      {sideQuestions ? (
        <span className="mt-0.5 text-label text-faint" data-side-spend>
          {sideQuestions === 1 ? "The side question isn't" : `The ${sideQuestions} side questions aren't`} in these totals; {harnessLabel(harness)}&rsquo;s own records count {sideQuestions === 1 ? "it" : "them"}.
        </span>
      ) : null}
      {tokens && !reports(declared.cost) ? (
        <span className="mt-0.5 text-label text-faint" data-cost-unreported>
          {absentReason(declared.cost)}{estimate ? (estimate.tables.every((table) => table === OWN_PRICE_TABLE) ? " The estimate is at the price you set." : " The estimate is Mako's, from list prices.") : ""}
        </span>
      ) : null}
    </section>
  )
}

/** The newest turn's spend in one line, so a costly turn stands out from the sum. */
function LastTurn({ spend, declared }: { spend: TurnSpend; declared: HarnessUsage }) {
  const parts = [
    reports(declared.tokens) && spend.tokens ? `${formatTokens(total(spend.tokens))} tokens` : undefined,
    reports(declared.cost) && spend.cost !== undefined ? formatUsd(spend.cost) : spend.estimate ? `≈ ${formatUsd(spend.estimate.amount)}` : undefined,
    reports(declared.cost) && spend.billed ? billedWords({ [spend.billed.unit]: spend.billed.amount }) : undefined,
  ].filter(Boolean)
  return parts.length ? <Row label="Last turn" value={parts.join(" · ")} faint /> : null
}

/** The harness's own count for its native session, which outlives a process and counts turns outside Mako. */
function HarnessTotal({ native, declared, harness }: { native: NonNullable<LiveSessionUsage["native"]>; declared: HarnessUsage; harness: string }) {
  const tokens = reports(declared.tokens) ? total(native.tokens) : undefined
  if (!tokens && native.cost === undefined) return null
  return (
    <section className="flex flex-col gap-1 px-3 py-2.5" data-harness-total>
      <span className="text-label text-faint">{harnessLabel(harness)}&rsquo;s own count for this session</span>
      {tokens ? <Row label="Tokens" value={formatTokens(tokens)} /> : null}
      {native.cost !== undefined && reports(declared.cost) ? <Row label="Cost" value={formatUsd(native.cost)} /> : null}
      <span className="text-label text-faint">It includes turns run outside Mako.</span>
    </section>
  )
}

/** The files a Thread changed, by what happened to each. */
function kindsTitle(kinds: NonNullable<ChangeCounts["kinds"]>): string {
  return [`${kinds.created} created`, `${kinds.changed} changed`, `${kinds.deleted} deleted`, `${kinds.renamed} renamed`].join(", ")
}

/** Fins named one by one before the rest are summed in a row: a Shiver can run dozens. */
const FINS_NAMED = 6

/**
 * What the Thread and every Fin under it spent (`ThreadSpend`): its own, each Fin with the Fins under it, the whole, and
 * the whole by model. From what the host holding them has in memory: a Fin it holds no spend of is counted as not yet
 * counted, never read in for this.
 */
function WithFins({ conversationId, spend: given }: { conversationId: string; spend?: ThreadSpend }) {
  const read = useThreadSpend(conversationId, !given)
  const spend = given ?? read
  return spend ? <FinsSpend spend={spend} /> : null
}

function FinsSpend({ spend }: { spend: ThreadSpend }) {
  const prices = usePrefs((prefs) => prefs.unitPrices)
  const figure = (part: SpendFigure) => spendWords(part, billedWithDollars(part.billed, prices))
  const named = spend.fins.slice(0, FINS_NAMED)
  const rest = spend.fins.slice(FINS_NAMED)
  const restFigure: SpendFigure = { usd: rest.reduce((sum, fin) => sum + fin.usd, 0), tokens: rest.reduce((sum, fin) => sum + fin.tokens, 0), ...(rest.some((fin) => fin.estimated) && { estimated: true }) }
  return (
    <section className="flex flex-col gap-1 px-3 py-2.5" data-thread-spend>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-label text-faint">With its {FIN_WORD}s</span>
        <span className="text-label text-faint" title={SPEND_BASIS}>At API prices</span>
      </div>
      <Row label="This Thread" value={figure(spend.own)} />
      {named.map((fin) => (
        <Row key={fin.name} label={fin.name} detail={fin.under ? `and ${finsWord(fin.under)} under it` : undefined} value={figure(fin)} data-thread-spend-fin />
      ))}
      {rest.length ? <Row label={`${rest.length} more ${FIN_WORD}${rest.length === 1 ? "" : "s"}`} value={figure(restFigure)} faint /> : null}
      <Row label="Total" value={figure(spend)} strong />
      {spend.models.length > 1 ? (
        <>
          <span className="mt-1.5 text-label text-faint">By model</span>
          {spend.models.map((model) => (
            <Row key={`${model.harness}\u0000${model.model}\u0000${model.route}`} label={model.model} title={`${model.model} through ${harnessLabel(model.harness)}`} value={figure(model)} data-thread-spend-model>
              <HarnessIcon harness={model.harness} className="size-3 shrink-0" />
            </Row>
          ))}
        </>
      ) : null}
      {spend.unread ? (
        <span className="mt-0.5 text-label text-faint" data-thread-spend-unread title="Placed on another device, or no longer in memory here with no total of their harness's.">
          {finsWord(spend.unread)} not counted yet
        </span>
      ) : null}
    </section>
  )
}

/** What every figure of `WithFins` is, and isn't. */
const SPEND_BASIS = "Each harness's own cost where it reports one, else Mako's estimate from API list prices, marked ≈. A subscription is billed by its plan, so none of this is a bill."

/** A figure in one line: dollars at API prices, "≈" where Mako estimated, else its tokens; units a harness billed after. */
function spendWords(part: Pick<SpendFigure, "usd" | "tokens" | "estimated">, billed: string): string {
  const amount = part.usd > 0 ? `${part.estimated ? "≈ " : ""}${formatUsd(part.usd)}` : part.tokens ? `${formatTokens(part.tokens)} tokens` : ""
  return [amount, billed].filter(Boolean).join(" · ") || "Nothing yet"
}

/** Prices a turn its record left unpriced at the person's own price (`conversationSpend`'s `price`). */
function ownTurnPrice(own: OwnPrices): ((model: string | undefined, tokens: TokenCounts & { summed: true }, at: number) => CostEstimate | undefined) | undefined {
  return Object.keys(own).length ? (model, tokens, at) => ownEstimate(model, tokens, own, at) : undefined
}

/** An estimate's row: at list prices, at the person's own price for a model no list names, or both. */
function estimateLabel(tables: readonly string[]): string {
  const own = tables.includes(OWN_PRICE_TABLE)
  return !own ? "Cost at API list prices" : tables.length > 1 ? "Cost at list prices and your price" : "Cost at your price"
}

/** Where an estimate came from, in a sentence: the table's date and its sources, and the person's own price. */
function estimateTitle(tables: readonly string[]): string {
  const listed = tables.filter((table) => table !== OWN_PRICE_TABLE)
  const sources = PRICE_TABLES.filter((table) => listed.includes(table.id)).flatMap((table) => table.sources)
  const list = listed.length ? `Estimated by Mako from API list prices read ${listed.join(", ")}${sources.length ? ` (${sources.join(", ")})` : ""}. ` : ""
  const own = tables.includes(OWN_PRICE_TABLE) ? `${listed.length ? "A model with no list price is" : "Estimated"} at the price you set in Settings › Usage. ` : ""
  return `${list}${own}Subscriptions and discounts aren't included, so this is not what you were billed.`
}

function Row({
  label,
  value,
  detail,
  title,
  faint,
  strong,
  children,
  ...data
}: {
  label: string
  value: string
  detail?: string
  title?: string
  faint?: boolean
  strong?: boolean
  children?: ReactNode
  "data-cost-estimate"?: boolean
  "data-changes"?: boolean
  "data-billed-units"?: boolean
  "data-thread-spend-fin"?: boolean
  "data-thread-spend-model"?: boolean
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-label tabular-nums" title={title} {...data}>
      {children}
      <span className={cn("min-w-0 flex-1 truncate", faint ? "text-faint" : "text-muted-foreground", strong && "text-foreground")}>
        {label}
        {detail ? <span className="text-faint"> · {detail}</span> : null}
      </span>
      <span className={cn(faint ? "text-faint" : "text-muted-foreground", strong && "text-foreground")}>{value}</span>
    </div>
  )
}

function total(tokens: TokenCounts): number {
  return tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output
}

function basename(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path
}
