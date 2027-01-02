import { type ReactNode } from "react"
import { verifiedLimit } from "@/lib/reported-limits"
import { useAccountReports, useUsageReports } from "@/state/usage-reports"
import { LimitReport } from "@/components/usage/limit-report"
import { openAccountRow } from "@/state/account-row"
import { useMinuteClock } from "@/lib/minute-clock"
import { CheckIcon, ChevronDownIcon, RotateCcwIcon } from "lucide-react"
import { Action, Chip } from "@/components/ui/kit"
import { UsageMeter } from "@/components/usage/usage-meter"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { Shimmer } from "@/components/ui/shimmer"
import { Skeleton } from "@/components/ui/skeleton"
import {
  accounts as accountActions,
  accountGroups,
  useAccounts,
  usageKey,
  type AccountGroup,
  type ProviderAccount,
} from "@/state/accounts"
import type { AccountUsage, UsageWindow } from "@/lib/types"
import { accountIdentity, authName, isSignedOut, providerName } from "@/lib/account-identity"
import { bindingWindow, windowsAt } from "@mako/host/contracts/account-usage"
import { balanceText, planText, readingAgeText, resetCreditsText, usageWindowShortName } from "@/lib/usage-window"
import { meterReading } from "@/lib/usage-meter"
import { TONE_TEXT } from "@/lib/usage-meter-words"
import { cn } from "@/lib/utils"
import { descriptorFor } from "@/state/descriptors"
import { useThreads } from "@/state/threads"
import { useUsageShown } from "@/state/usage-shown"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu"
import { prepaidRoom, resetClears, resetOptions, spentWindows } from "@mako/host/contracts/reset-credits"
import type { ResetCreditOption } from "@/lib/types"
import { limitTime } from "@/lib/account-health"

/**
 * Plan limits for every account Mako can see, grouped by the harness that
 * spends them. The identity menu and Settings render the same rows at two
 * densities, so a limit reads the same wherever it is checked.
 *
 * Every window is one meter (`UsageMeter`) in fixed columns — name, bar, left, reset — so
 * bars line up across accounts and a harness with one window does not draw a
 * wider bar than one with three.
 */

type Density = "menu" | "page"

function needsReport(account: ProviderAccount, usage: AccountUsage | undefined) {
  return account.portableIdentity && !account.missing && !account.removing && !account.signedOut &&
    (usage?.status === "missing-credentials" || usage?.status === "error")
}

function OtherDevice({ account }: { account: ProviderAccount }) {
  const { snapshot, access, now } = useUsageReports(state => state)
  const ambiguous = useAccounts(state => state.accounts.some(other => other !== account &&
    other.harness === account.harness && other.portableIdentity === account.portableIdentity))
  const reading = ambiguous ? undefined : verifiedLimit(snapshot, access, account, now)
  if (!reading || !snapshot) return null
  const sources = snapshot.answer.places.filter(place => place.id === reading.source)
  const source = sources.length === 1 ? sources[0] : undefined
  return source?.kind === "device" ? <LimitReport reading={reading} source={source.digest.name} now={now} /> : null
}

export function AccountLimits({
  density,
  pool,
}: {
  density: Density
  /** Settings › Usage: each harness's windows read together, above its accounts (`HarnessPool`). */
  pool?: (group: AccountGroup) => ReactNode
}) {
  useUsageShown()
  const groups = useAccounts(accountGroups)
  const needed = useAccounts(state => density === "menu" && state.accounts.some(account =>
    needsReport(account, state.usage[usageKey(account.harness, account.name)])))
  useAccountReports("menu", needed)
  const loaded = useAccounts((state) => state.loadedAt !== undefined)
  if (groups.length === 0)
    return loaded ? (
      <p className="px-2 py-2 text-label text-faint">
        Sign in to an agent to see its plan limits here.
      </p>
    ) : (
      <div className="flex flex-col gap-2 px-2 py-2" aria-hidden>
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-1.5 w-full" />
      </div>
    )
  if (density === "menu")
    return (
      <div className="flex flex-col">
        {groups.map((group) => (
          <MenuHarness key={group.provider.provider} group={group} />
        ))}
      </div>
    )
  // Settings › Usage: the meters alone, each harness's accounts managed in its row in Accounts.
  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <HarnessAccounts key={group.provider.provider} group={group} meters pool={pool?.(group)} />
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

/** One harness's logins as a single recessed list, one divided row each. */
export function HarnessAccounts({
  group,
  heading = true,
  quietUsage = false,
  meters = false,
  pool,
  actions,
}: {
  group: AccountGroup
  /** Off where the surrounding row already names the harness. */
  heading?: boolean
  /**
   * Only what each account has left (Settings › Usage): no switching or signing in, which are the harness's row's in
   * Accounts, linked from the heading.
   */
  meters?: boolean
  /** Usage not read yet draws nothing, and arrives when it's read: where usage is beside the point, as a harness's row. */
  quietUsage?: boolean
  /** The harness's windows read across its accounts, above them; each account's row then has no meters of its own. */
  pool?: ReactNode
  /** Per-account controls a surface adds, such as removing a saved login. */
  actions?: (account: ProviderAccount) => ReactNode
}) {
  const { provider, accounts } = group
  const several = provider.mode === "selectable" && accounts.length > 1
  const switchable = several && !meters
  return (
    <section aria-label={`${provider.label} accounts`} className="flex flex-col gap-2">
      {heading ? (
        <h3 className="flex items-center gap-2 text-label font-medium text-muted-foreground">
          <HarnessIcon harness={provider.provider} className="size-3.5" />
          {provider.label}
          {accounts.length > 1 ? (
            <span className="font-normal text-faint">{accounts.length} accounts</span>
          ) : null}
          {meters ? (
            <Action size="xs" data-account-row-link={provider.provider} onClick={() => openAccountRow(provider.provider)} className="ml-auto -mr-1.5 font-normal text-faint">
              Manage accounts
            </Action>
          ) : null}
        </h3>
      ) : null}
      {pool}
      <div className={LIST}>
        {accounts.map((account) => (
          <PageAccount
            key={account.name}
            account={account}
            label={provider.label}
            switchable={switchable}
            inUse={several && meters}
            meters={meters}
            renewable={provider.nativeLogin === true}
            quietUsage={quietUsage}
            pooled={pool !== undefined && pool !== null}
            actions={actions?.(account)}
          />
        ))}
      </div>
    </section>
  )
}

/**
 * The recessed list Settings groups rows in: a tone below the page, no outline
 * and no line between rows.
 */
const LIST =
  "relative overflow-hidden bg-shell/55"

/**
 * One login. With several to choose from the row is a radio: the whole row
 * picks it, the ring says which is in use. A row's own action (removing a
 * saved login) takes the plan's place while the row is pointed at, so a
 * list of logins does not read as a list of delete buttons.
 */
function PageAccount({
  account,
  label,
  switchable,
  inUse = false,
  meters = false,
  renewable,
  quietUsage,
  pooled = false,
  actions,
}: {
  account: ProviderAccount
  label: string
  switchable: boolean
  /** Says which account is in use without offering to switch (Usage's meters). */
  inUse?: boolean
  /** Meters only: what fixes an account opens its row in Accounts. */
  meters?: boolean
  /** The provider can sign this account in again from here. */
  renewable: boolean
  quietUsage: boolean
  /** Its windows are drawn in the harness's pool above: the row keeps who it is, its balances, age and errors. */
  pooled?: boolean
  actions?: ReactNode
}) {
  const key = usageKey(account.harness, account.name)
  const usage = useAccounts((state) => state.usage[key])
  const busy = useAccounts((state) => state.busy)
  const added = useAccounts((state) => state.added === key)
  const renewed = useAccounts((state) => state.renewed === key)
  const renewing = useAccounts((state) =>
    state.signIn !== undefined && state.signIn.phase !== "failed" &&
    state.signIn.harness === account.harness && state.signIn.renew === account.name
  )
  const busyText = useAccounts((state) => state.busyText)
  const signedOut = isSignedOut(account, usage)
  const plan = signedOut ? undefined : (usage?.plan ?? account.plan)
  const detail = accountDetail(account, "page", label)
  const choosable = switchable && !account.active && !account.removing
  const heading = (
    <span className="flex min-w-0 items-start gap-3">
      {switchable ? <ChoiceMark active={account.active} /> : null}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("truncate text-ui", account.missing ? "text-muted-foreground" : "text-foreground")}>
            {accountIdentity(account)}
          </span>
          {account.removing ? (
            <Chip tone="negative" className="shrink-0 animate-enter">Removing</Chip>
          ) : added || (renewed && !signedOut) ? (
            <Chip tone="positive" className="shrink-0 animate-enter">{added ? "New" : "Signed in"}</Chip>
          ) : signedOut ? (
            <Chip tone="caution" className="shrink-0">{account.signedOut ? "Signed out" : "Check sign-in"}</Chip>
          ) : null}
        </span>
        {detail ? (
          <span className={cn("block truncate text-label", account.missing ? "text-caution" : "text-faint")}>{detail}</span>
        ) : null}
      </span>
      <span
        className={cn(
          "flex h-5 shrink-0 items-center gap-2 text-label text-faint",
          actions && "transition-opacity duration-100 group-focus-within/account:opacity-0 group-hover/account:opacity-0"
        )}
      >
        {busy === key ? (
          <Shimmer text={busyText ?? "Switching…"} />
        ) : renewing ? (
          <Shimmer text="Signing in…" />
        ) : (switchable || inUse) && account.active && !account.missing ? (
          <span className="text-muted-foreground">In use</span>
        ) : null}
        {plan ? planText(plan) : null}
      </span>
    </span>
  )
  return (
    <div
      className={cn(
        "group/account relative px-4 py-3",
        added && "animate-enter",
        account.missing && "bg-caution/5",
        choosable &&
          "transition-colors duration-100 hover:bg-fill-hover has-[>button:active:not(:disabled)]:bg-fill-selected",
        busy && busy !== key && "opacity-60"
      )}
    >
      {switchable ? (
        <SwitchButton account={account} label={label} disabled={Boolean(busy)}>
          {heading}
        </SwitchButton>
      ) : (
        heading
      )}
      {actions ? (
        <span className="absolute top-2.5 right-3 z-10 flex items-center opacity-0 transition-opacity duration-100 group-focus-within/account:opacity-100 group-hover/account:opacity-100">
          {actions}
        </span>
      ) : null}
      {account.removing && meters ? null : account.removing ? (
        <div className={cn("mt-2.5 flex items-center gap-3", switchable && "pl-7")}>
          <span className="min-w-0 flex-1 text-label leading-snug text-faint">
            Mako removes it when the sessions using it finish. Until then it can't be selected.
          </span>
          <Action
            size="xs"
            tone="tonal"
            disabled={Boolean(busy)}
            onClick={() => void accountActions.keep(account.harness, account.name)}
            className="relative z-10"
          >
            Keep
          </Action>
        </div>
      ) : account.missing || (renewing && signedOut) ? null : signedOut && renewable && account.source === "mako" ? (
        <div className={cn("mt-2.5 flex items-center gap-3", switchable && "pl-7")}>
          <span className="min-w-0 flex-1 text-label leading-snug text-faint">
            This {label} {account.signedOut ? "login expired or was signed out." : "sign-in is unavailable on this device."}
          </span>
          {meters ? (
            <Action size="xs" tone="tonal" onClick={() => openAccountRow(account.harness)} className="relative z-10">
              Sign in again
            </Action>
          ) : (
            <Action
              size="xs"
              tone="tonal"
              disabled={Boolean(busy)}
              onClick={() => void accountActions.signIn(account.harness, account.name)}
              className="relative z-10"
            >
              Sign in again
            </Action>
          )}
        </div>
      ) : quietUsage && !usage ? null : (
        <div className={cn(switchable && "pl-7", quietUsage && "animate-enter")}>
          {pooled && usage?.status === "ok" && usage.windows.length ? null : <UsageLines usage={usage} label={label} account={account} density="page" className="mt-3" />}
          <AccountFooter usage={usage} account={account} label={label} density="page" className={pooled ? "mt-1.5" : "mt-2.5"} />
        </div>
      )}
      {meters && needsReport(account, usage) ? <OtherDevice account={account} /> : null}
    </div>
  )
}

/** A radio's ring, drawn rather than native so it sits on the row's text line. */
function ChoiceMark({ active }: { active: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full ring-1 ring-inset",
        "[transition:box-shadow_120ms_ease]",
        active
          ? "ring-foreground/80"
          : "ring-foreground/20 group-hover/account:ring-foreground/45"
      )}
    >
      <span
        className={cn(
          "size-2 rounded-full bg-foreground [transition:transform_160ms_var(--ease-out),opacity_120ms_ease]",
          active ? "scale-100 opacity-100" : "scale-50 opacity-0"
        )}
      />
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* Identity menu                                                       */
/* ------------------------------------------------------------------ */

/**
 * One harness in the menu. A single login sits under the harness's own
 * name; with several, the one in use shows its limits and the rest are one
 * line each — the window closest to its limit — and pressing one switches.
 */
function MenuHarness({ group }: { group: AccountGroup }) {
  const { provider, accounts } = group
  const switchable = provider.mode === "selectable" && accounts.length > 1
  const sole = accounts.length === 1 ? accounts[0] : undefined
  const soleUsage = useAccounts((state) =>
    sole ? state.usage[usageKey(sole.harness, sole.name)] : undefined
  )
  const solePlan = sole ? (soleUsage?.plan ?? sole.plan) : undefined
  return (
    <section aria-label={`${provider.label} accounts`} className="py-2 first:pt-1 last:pb-1">
      <h3 className="flex h-6 min-w-0 items-center gap-2 px-2 text-label">
        <HarnessIcon harness={provider.provider} className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/85">{provider.label}</span>
        <span className="min-w-0 flex-1 truncate text-faint">
          {sole ? accountIdentity(sole) : `${accounts.length} accounts`}
        </span>
        {solePlan ? <span className="shrink-0 text-faint">{planText(solePlan)}</span> : null}
      </h3>
      {sole ? (
        <div className="px-2">
          <UsageLines usage={soleUsage} label={provider.label} account={sole} density="menu" className="mt-1" />
          {needsReport(sole, soleUsage) ? <OtherDevice account={sole} /> : null}
          <AccountFooter usage={soleUsage} account={sole} label={provider.label} density="menu" className="mt-1" />
        </div>
      ) : (
        <div className="mt-0.5 flex flex-col gap-px">
          {accounts.map((account) =>
            switchable && !account.active ? (
              <MenuChoice key={account.name} account={account} label={provider.label} />
            ) : (
              <MenuAccount
                key={account.name}
                account={account}
                label={provider.label}
                switchable={switchable}
              />
            )
          )}
        </div>
      )}
    </section>
  )
}

/** The login in use, or one of several a harness reads at once. */
function MenuAccount({
  account,
  label,
  switchable,
}: {
  account: ProviderAccount
  label: string
  switchable: boolean
}) {
  const key = usageKey(account.harness, account.name)
  const usage = useAccounts((state) => state.usage[key])
  const busy = useAccounts((state) => state.busy)
  const plan = usage?.plan ?? account.plan
  const detail = accountDetail(account, "menu", label)
  const heading = (
    <span className="flex h-6 min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-ui text-foreground">
        {accountIdentity(account)}
        {detail ? <span className="text-label text-faint"> · {detail}</span> : null}
      </span>
      {plan ? <span className="shrink-0 text-label text-faint">{planText(plan)}</span> : null}
      {switchable ? <SwitchMark account={account} busy={busy === key} /> : null}
    </span>
  )
  return (
    <div className="relative px-2 py-0.5">
      {switchable ? (
        <SwitchButton account={account} label={label} disabled={Boolean(busy)}>
          {heading}
        </SwitchButton>
      ) : (
        heading
      )}
      <UsageLines usage={usage} label={label} account={account} density="menu" className="mt-0.5" />
      {needsReport(account, usage) ? <OtherDevice account={account} /> : null}
      <AccountFooter usage={usage} account={account} label={label} density="menu" className="mt-1" />
    </div>
  )
}

/** Another login of the harness: who, and how close it is to a limit. */
function MenuChoice({ account, label }: { account: ProviderAccount; label: string }) {
  const key = usageKey(account.harness, account.name)
  const usage = useAccounts((state) => state.usage[key])
  const busy = useAccounts((state) => state.busy)
  const busyText = useAccounts((state) => state.busyText)
  const now = useMinuteClock()
  const window = usage?.status === "ok" ? bindingWindow(windowsAt(usage.windows, now)) : undefined
  const age = usage?.status === "ok" ? readingAgeText(usage.readAt, now) : null
  return (
    <>
      <div
        className={cn(
          "relative flex h-7 items-center gap-3 px-2 transition-colors duration-100 hover:bg-fill-hover has-[>button:active:not(:disabled)]:bg-fill-selected",
          busy && busy !== key && "opacity-60"
        )}
      >
        <SwitchButton account={account} label={label} disabled={Boolean(busy)} className="min-w-0 flex-1">
          <span className="block truncate text-ui text-foreground/75">
            {busy === key ? <Shimmer text={busyText ?? "Switching…"} /> : accountIdentity(account)}
          </span>
        </SwitchButton>
        <span
          className="shrink-0 text-label text-faint tabular"
          title={!account.signedOut && usage && usage.status !== "ok" ? statusText(usage, label, Boolean(account.active)) : undefined}
        >
          {account.removing ? (
            "Removing"
          ) : account.signedOut ? (
            "Signed out here"
          ) : window ? (
            <>
              <MenuChoiceLeft window={window} now={now} />
              {age ? ` · ${age}` : null}
            </>
          ) : usage ? (
            shortStatus(usage)
          ) : null}
        </span>
      </div>
      {needsReport(account, usage) ? <div className="px-2"><OtherDevice account={account} /></div> : null}
    </>
  )
}

/** Another login's tightest window in a few words: "Weekly 56% left", "Weekly out". */
function MenuChoiceLeft({ window, now }: { window: UsageWindow; now: number }) {
  const reading = meterReading(window, now)
  return (
    <>
      {usageWindowShortName(window)}{" "}
      <span className={TONE_TEXT[reading.tone]}>{reading.out ? "out" : `${reading.left}% left`}</span>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Shared pieces                                                       */
/* ------------------------------------------------------------------ */

function SwitchButton({
  account,
  label,
  disabled,
  className,
  children,
}: {
  account: ProviderAccount
  label: string
  disabled: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={account.active}
      disabled={disabled || account.removing}
      title={
        account.removing
          ? "This account is being removed"
          : account.active
            ? `New ${label} Threads use this account`
            : `Use ${accountIdentity(account)} for new ${label} Threads`
      }
      onClick={() => {
        if (!account.active && !account.removing) void accountActions.select(account.harness, account.name)
      }}
      // The press covers the whole row; actions in the row sit above it.
      className={cn(
        "block w-full text-left after:absolute after:inset-0 disabled:cursor-default",
        className
      )}
    >
      {children}
    </button>
  )
}

function SwitchMark({ account, busy }: { account: ProviderAccount; busy: boolean }) {
  if (busy) return <Shimmer text="Switching…" className="text-label" />
  return account.active ? (
    <CheckIcon className="size-3.5 text-foreground" aria-label="In use" />
  ) : (
    <span className="size-3.5" />
  )
}

function UsageLines({
  usage,
  label,
  account,
  density,
  className,
}: {
  usage: AccountUsage | undefined
  label: string
  account: ProviderAccount
  density: Density
  className?: string
}) {
  const now = useMinuteClock()
  if (account.missing || account.removing) return null
  if (account.signedOut)
    return <span className={cn("block text-label text-faint", className)}>Signed out on this device</span>
  if (!usage)
    return (
      <span className={cn("flex h-5 items-center gap-3", className)} aria-label="Loading usage">
        <Skeleton className={cn("h-3", density === "page" ? "w-32" : "w-13")} />
        <Skeleton className="h-1.5 flex-1" />
      </span>
    )
  if (usage.status !== "ok")
    return (
      <span
        className={cn("block text-label text-faint", className)}
        title={usage.status === "error" ? usage.detail : undefined}
      >
        {statusText(usage, label, Boolean(account.active))}
      </span>
    )
  if (usage.windows.length === 0)
    return (
      <span className={cn("block text-label text-faint", className)}>
        No usage limits reported for this plan
      </span>
    )
  return (
    <span className={cn("flex flex-col", className)}>
      {usage.windows.map((window) => (
        <UsageMeter
          key={`${window.windowMinutes}:${window.scope ?? ""}`}
          window={window}
          now={now}
          density={density}
        />
      ))}
    </span>
  )
}

/** Balances, reset credits (for a harness that declares them) and a kept reading's age, then the row's actions. */
export function AccountFooter({
  usage,
  account,
  label,
  density,
  actions,
  className,
}: {
  usage: AccountUsage | undefined
  account: ProviderAccount
  label: string
  density: Density
  actions?: ReactNode
  className?: string
}) {
  const now = useMinuteClock()
  const spendsCredits = useThreads((state) => descriptorFor(state, account.harness)?.usage.resetCredits.state === "implemented")
  const readsBalance = useThreads((state) => descriptorFor(state, account.harness)?.usage.balance.state === "implemented")
  const credits = spendsCredits && usage?.status === "ok" && (usage.resetCredits?.available ?? 0) > 0 ? usage.resetCredits : undefined
  const notes =
    usage?.status === "ok"
      ? [
          // Past a limit with prepaid credits left, the agent spends them by itself: the work hasn't stopped.
          ...(prepaidRoom(usage) && usage.windows.some((window) => window.usedPercent >= 100 && (window.resetsAt === null || window.resetsAt > now)) ? ["On prepaid credits"] : []),
          ...(readsBalance ? (usage.balances ?? []).map(balanceText) : []),
          ...(credits
            ? [density === "menu" ? resetCreditsText({ ...credits, expiresAt: null }) : resetCreditsText(credits)]
            : []),
          readingAgeText(usage.readAt, now),
        ].filter((note) => note !== null)
      : []
  // Offered whenever the account holds one, at any reading: the person decides when a reset is worth spending.
  const options = spendsCredits && usage?.status === "ok" ? resetOptions(usage.resetCredits) : []
  const reset = options.length > 0 && usage?.status === "ok" ? usage : undefined
  if (notes.length === 0 && !reset && !actions) return null
  return (
    <div className={cn("flex min-h-6 items-center gap-3", className)}>
      <span
        className="min-w-0 flex-1 text-label leading-snug text-faint"
        title={credits ? resetCreditsText(credits) : undefined}
      >
        {notes.join(" · ")}
      </span>
      {reset || actions ? (
        <span className="relative z-10 flex shrink-0 items-center gap-1">
          {reset ? <ResetCreditAction account={account} label={label} usage={reset} options={options} now={now} /> : null}
          {actions}
        </span>
      ) : null}
    </div>
  )
}

/**
 * "Use a reset": the one kind the account holds, or a menu of its kinds (a 5-hour, a weekly, a model's, a full reset),
 * each saying what it refills. One the provider takes only at a limit waits for one; while resets cool down, none goes.
 */
function ResetCreditAction({ account, label, usage, options, now }: { account: ProviderAccount; label: string; usage: Extract<AccountUsage, { status: "ok" }>; options: ResetCreditOption[]; now: number }) {
  const key = usageKey(account.harness, account.name)
  const resetting = useAccounts((state) => state.resetting === key)
  const other = useAccounts((state) => Boolean(state.resetting) && state.resetting !== key)
  const cooling = usage.resetCredits?.coolingUntil !== undefined && usage.resetCredits.coolingUntil > now ? usage.resetCredits.coolingUntil : undefined
  const spent = spentWindows(usage, now)
  const waits = (option: ResetCreditOption) => cooling !== undefined || (option.atLimitOnly === true && !spent.some((window) => resetClears(option, window)))
  const why = (option: ResetCreditOption) =>
    cooling !== undefined ? `Resets can be used again at ${limitTime(cooling, now)}`
      : waits(option) ? "Works only while this account is at a limit"
        : option.description ?? option.label
  const use = (option: ResetCreditOption) => void accountActions.useReset(account.harness, account.name, label, option.id ? option : undefined)
  const face = resetting ? <Shimmer text="Resetting…" /> : "Use a reset"
  if (options.length === 1) {
    const option = options[0]!
    return (
      <Action size="xs" tone="tonal" disabled={resetting || other || waits(option)} title={why(option)} onClick={() => use(option)} className="text-label" data-reset-kind={option.kind}>
        <RotateCcwIcon className="text-faint" aria-hidden />
        {face}
      </Action>
    )
  }
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Action size="xs" tone="tonal" disabled={resetting || other} className="text-label" data-reset-kinds={options.length}>
          <RotateCcwIcon className="text-faint" aria-hidden />
          {face}
          <ChevronDownIcon aria-hidden className="size-3 opacity-60" />
        </Action>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-64">
        {options.map((option) => (
          <MenuItem key={`${option.kind}:${option.scope ?? ""}`} data-reset-kind={option.kind} disabled={waits(option)} title={why(option)} onSelect={() => use(option)}>
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{option.label}</span>
              <span className="text-label text-faint">{waits(option) ? why(option) : option.description}</span>
            </span>
            <span className="text-label text-faint">{option.available === 1 ? "1 left" : `${option.available} left`}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

function statusText(usage: AccountUsage, label: string, active: boolean): string {
  if (usage.status === "stale-token")
    return usage.detail ?? `Usage appears the next time ${label} runs`
  if (usage.status === "missing-credentials")
    return "Check your sign-in on this device to see usage"
  if (usage.status === "unavailable")
    return usage.detail ?? "Usage isn't available for this login"
  return active ? "Usage unavailable on this device. Mako will retry while this is open." : "Usage unavailable on this device. Mako will retry when you reopen this."
}

/** The same states in the few words a one-line row has room for. */
function shortStatus(usage: AccountUsage): string {
  if (usage.status === "stale-token") return "Reads after its next run"
  if (usage.status === "missing-credentials") return "Check sign-in here"
  if (usage.status === "unavailable") return "No limits for this login"
  if (usage.status === "error") return "Usage unavailable"
  return "No limits reported"
}

/**
 * A second line saying where a login comes from, in the words a person
 * would use: the one their terminal uses, or one added here.
 */
function accountDetail(account: ProviderAccount, density: Density, label: string): string | null {
  if (account.missing)
    return density === "menu" ? "choose another" : `New ${label} sessions won't start until you choose another account`
  if (account.source === "model-provider")
    return account.email
      ? `${providerName(account.providerId ?? account.name)} ${authName(account.authType)}`
      : null
  if (density === "menu") return null
  if (account.name === "default")
    return account.route ? "Same login as your terminal" : `${label}’s own login`
  if (account.source === "mako") return "Added in Mako"
  return null
}
