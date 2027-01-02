import type { ReactNode } from "react"
import { ACCOUNT_ROW, QUIET_USE, accountOrigin, accountRowKeys, meterName, rowEnd, type RowEnd } from "@/lib/account-rows"
import { EllipsisIcon } from "lucide-react"
import { accounts as accountActions, useAccounts, usageKey, type ProviderAccount } from "@/state/accounts"
import type { AccountProviderInfo, UsageWindow } from "@/lib/types"
import { Action, Chip } from "@/components/ui/kit"
import { Shimmer } from "@/components/ui/shimmer"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu"
import { AccountFooter } from "@/components/identity/account-usage"
import { accountIdentity, isSignedOut } from "@/lib/account-identity"
import { accountHealth, accountLabel, limitTime, WARN_AT_PERCENT_LEFT, type AccountHealth } from "@/lib/account-health"
import { meterLeft, meterTone } from "@/lib/meter-left"
import { spanWords } from "@/lib/usage-pool"
import { planText } from "@/lib/usage-window"
import { useMinuteClock } from "@/lib/minute-clock"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { cn } from "@/lib/utils"

/**
 * One harness's accounts in its Settings block, every one in view: a dot on the one new Threads use, who it is and where
 * it came from, its plan, a meter for each window and, at the end, the one thing it says or offers (`rowEnd`).
 * Signing in again, the warning level and removing a login Mako keeps sit in the row's menu.
 */
export function AccountRows({ provider, accounts, renewable }: { provider: AccountProviderInfo; accounts: readonly ProviderAccount[]; renewable: boolean }) {
  const now = useMinuteClock()
  const selectable = provider.mode === "selectable"
  const several = selectable && accounts.length > 1
  const usage = useAccounts((state) => state.usage)
  const cooldowns = useAccounts((state) => state.cooldowns)
  const warnAt = usePrefs((prefs) => prefs.accountWarnAt)
  const healthOf = (account: ProviderAccount) => {
    const key = usageKey(account.harness, account.name)
    return accountHealth({ account, usage: usage[key], cooldowns: cooldowns[key], warnAt: warnAt[key], now })
  }
  const inUse = accounts.find((account) => account.active)
  const inUseHealth = inUse ? healthOf(inUse) : undefined
  // Out, near its limit, or gone: another account with room is then the one thing worth pressing.
  const inUseShort = inUse?.missing === true || inUseHealth?.kind === "out" || inUseHealth?.kind === "near"
  return (
    <div role="list" aria-label={`${provider.label} accounts`} className="flex flex-col">
      {accounts.map((account) => (
        <AccountRow
          key={account.name}
          account={account}
          label={provider.label}
          peers={accounts}
          health={healthOf(account)}
          several={several}
          selectable={selectable}
          renewable={renewable && account.authType !== "api"}
          inUseShort={inUseShort}
          now={now}
        />
      ))}
    </div>
  )
}

function AccountRow({ account, label, peers, health, several, selectable, renewable, inUseShort, now }: {
  account: ProviderAccount
  label: string
  peers: readonly ProviderAccount[]
  health: AccountHealth
  several: boolean
  selectable: boolean
  renewable: boolean
  inUseShort: boolean
  now: number
}) {
  const key = usageKey(account.harness, account.name)
  const usage = useAccounts((state) => state.usage[key])
  const busy = useAccounts((state) => state.busy)
  const added = useAccounts((state) => state.added === key)
  const renewing = useAccounts((state) =>
    state.signIn !== undefined && state.signIn.phase !== "failed" &&
    state.signIn.harness === account.harness && state.signIn.renew === account.name
  )
  const end = rowEnd({ account, health, usage, renewable, several, inUseShort, switching: busy === key, renewing, now })
  const signedOut = isSignedOut(account, usage)
  const plan = signedOut ? undefined : (usage?.plan ?? account.plan)
  const origin = accountOrigin(account, label)
  const windows = !signedOut && usage?.status === "ok" ? usage.windows : []
  const use = end.kind === "use" && !busy ? () => void accountActions.select(account.harness, account.name) : undefined
  const menu = selectable && account.source === "mako" && !account.missing && !account.removing
  return (
    <AccountRowFrame
      rowKey={key}
      label={`${accountLabel(account, peers)}${account.active && several ? ", used for new Threads" : ""}`}
      endKind={end.kind}
      marked={Boolean(account.active && several && !account.missing)}
      current={Boolean(account.active && !account.missing)}
      dimmed={Boolean(busy && busy !== key)}
      fresh={added}
      identity={
        <>
          <span className={cn("truncate text-ui", account.missing ? "text-muted-foreground" : "text-foreground")}>
            {accountIdentity(account)}
          </span>
          {added ? <Chip tone="positive" className="shrink-0 animate-enter">New</Chip> : null}
        </>
      }
      origin={origin}
      originTone={account.missing ? "caution" : "faint"}
      plan={plan ? planText(plan) : undefined}
      meters={windows.length ? <WindowMeters windows={windows} now={now} /> : null}
      end={<End end={end} account={account} use={use} />}
      menu={menu ? <RowMenu account={account} renewable={renewable && !signedOut} /> : null}
      use={use}
      footer={usage && !signedOut ? (
        <AccountFooter usage={usage} account={account} label={label} density="page" />
      ) : null}
    />
  )
}

/**
 * One account's row as every form draws it, the desk's and a browser's or phone's alike: the dot on the one new Threads
 * use, who it is and where it came from, its plan, its meters and its one end. A row is focusable; ↑ and ↓ move along
 * the page's rows and Return or Space presses its use (`accountRowKeys`). Two columns under a finger or in a narrow
 * pane, the meters under the name; five on a laptop.
 */
export function AccountRowFrame({ rowKey, label, endKind, marked, current, dimmed = false, fresh = false, identity, origin, originTone = "faint", plan, meters, end, menu, use, footer }: {
  rowKey: string
  label: string
  endKind: string
  marked: boolean
  current: boolean
  dimmed?: boolean
  fresh?: boolean
  identity: ReactNode
  origin?: string
  originTone?: "faint" | "caution"
  plan?: string
  meters?: ReactNode
  end?: ReactNode
  menu?: ReactNode
  use?: () => void
  footer?: ReactNode
}) {
  return (
    <div
      role="listitem"
      tabIndex={0}
      {...{ [ACCOUNT_ROW]: rowKey }}
      data-account-end={endKind}
      aria-current={current ? "true" : undefined}
      aria-label={label}
      onKeyDown={(event) => accountRowKeys(event, use)}
      className={cn(
        "group/account relative flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 pr-3 pl-4 outline-none",
        "transition-colors duration-100 hover:bg-fill-hover focus-visible:bg-fill-selected",
        fresh && "animate-enter",
        dimmed && "opacity-60"
      )}
    >
      <span aria-hidden className="flex w-4 shrink-0 justify-center">
        {marked ? <span className="size-1.5 rounded-full bg-foreground" /> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">{identity}</span>
        {origin ? <span className={cn("block truncate text-label", originTone === "caution" ? "text-caution" : "text-faint")}>{origin}</span> : null}
      </span>
      <span className="hidden w-20 shrink-0 truncate text-label text-faint @[34rem]:block">{plan}</span>
      {/* Under a finger or in a narrow pane the meters take their own line under the name; on a laptop, a column. */}
      <span className="order-last basis-full pl-7 @[34rem]:order-none @[34rem]:w-40 @[34rem]:shrink-0 @[34rem]:basis-auto @[34rem]:pl-0">
        {meters}
      </span>
      <span className="flex min-w-0 shrink-0 items-center justify-end gap-1 whitespace-nowrap @[34rem]:w-48">
        {end}
        {menu}
      </span>
      {footer ? <span className="order-last basis-full pl-7">{footer}</span> : null}
    </div>
  )
}

/** Each window's share left as a short bar and its number, tightest first, as every meter says it ("% left"). */
export function WindowMeters({ windows, now }: { windows: readonly UsageWindow[]; now: number }) {
  return (
    <span className="flex flex-col gap-1">
      {windows.map((window) => {
        const left = meterLeft(window, now)
        return (
          <span key={`${window.windowMinutes}:${window.scope ?? ""}`} className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.25rem] items-center gap-2 text-label text-faint tabular" aria-label={`${meterName(window)}: ${left}% left`}>
            <span className="truncate">{meterName(window)}</span>
            <span className="relative h-1 bg-fill-selected">
              <span className={cn("absolute inset-y-0 left-0", meterTone(left) === "caution" ? "bg-caution" : "bg-muted-foreground")} style={{ width: `${left}%` }} />
            </span>
            <span className="text-right">{left}%</span>
          </span>
        )
      })}
    </span>
  )
}

function End({ end, account, use }: { end: RowEnd; account: ProviderAccount; use: (() => void) | undefined }) {
  const now = useMinuteClock()
  const busy = useAccounts((state) => Boolean(state.busy))
  switch (end.kind) {
    case "removing":
      return (
        <>
          <span className="text-label text-faint">Removing when its sessions finish</span>
          <Action size="xs" tone="tonal" disabled={busy} onClick={() => void accountActions.keep(account.harness, account.name)}>Keep</Action>
        </>
      )
    case "choose":
      return <span className="text-label text-caution">Choose another</span>
    case "switching":
      return <Shimmer text="Switching…" className="text-label" />
    case "signing-in":
      return <Shimmer text="Signing in…" className="text-label" />
    case "sign-in-again":
      return (
        <Action size="xs" tone="tonal" disabled={busy} onClick={() => void accountActions.signIn(account.harness, account.name)}>
          Sign in again
        </Action>
      )
    case "signed-out":
      return <span className="text-label text-caution">{account.signedOut ? "Signed out" : "Check sign-in here"}</span>
    case "out":
      return <span className="text-label text-caution">{end.until !== null ? `Out until ${limitTime(end.until, now)}` : "Out of usage"}</span>
    case "resets":
      return <span className="text-label text-faint">resets in {spanWords(end.at - now)}</span>
    case "use":
      return (
        <Action
          size="xs"
          tone={end.loud ? "solid" : "ghost"}
          tabIndex={-1}
          disabled={!use}
          onClick={use}
          className={cn(!end.loud && QUIET_USE)}
        >
          Use for new Threads
        </Action>
      )
    case "quiet":
      return null
  }
}

const WARN_CHOICES = [5, 10, 25, 50] as const

/**
 * A login Mako keeps: signing it in again, the share left at which the composer warns about it (a tenth unless the
 * person picks another, kept on this device), and removing it. Removing the one new Threads use waits until another is
 * chosen.
 */
function RowMenu({ account, renewable }: { account: ProviderAccount; renewable: boolean }) {
  const key = usageKey(account.harness, account.name)
  const chosen = usePrefs((state) => state.accountWarnAt[key])
  const busy = useAccounts((state) => Boolean(state.busy))
  const signingIn = useAccounts((state) => state.signIn?.phase === "starting")
  const at = chosen ?? WARN_AT_PERCENT_LEFT
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Action size="xs" tone="ghost" tabIndex={-1} aria-label={`More for ${accountIdentity(account)}`} data-warn-at={at} className="text-faint">
          <EllipsisIcon />
        </Action>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-52">
        {renewable ? (
          <MenuItem disabled={busy || signingIn} onSelect={() => void accountActions.signIn(account.harness, account.name)}>
            Sign in again
          </MenuItem>
        ) : null}
        <MenuLabel>Warn me when it has</MenuLabel>
        <MenuRadioGroup value={String(at)} onValueChange={(value) => {
          const next = { ...prefsStore.get().accountWarnAt }
          if (Number(value) === WARN_AT_PERCENT_LEFT) delete next[key]
          else next[key] = Number(value)
          setPref("accountWarnAt", next)
        }}>
          {WARN_CHOICES.map((choice) => (
            <MenuRadioItem key={choice} value={String(choice)}>{`${choice}% left${choice === WARN_AT_PERCENT_LEFT ? " (default)" : ""}`}</MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {account.active ? null : (
          <>
            <MenuSeparator />
            <MenuItem disabled={busy} onSelect={() => void accountActions.remove(account.harness, account.name)} className="text-negative">
              Remove {accountIdentity(account)}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

/** A block's content when a harness keeps no accounts Mako lists: why, and what signs it in. */
export function NoAccounts({ children }: { children: ReactNode }) {
  return <p className="px-4 py-2.5 text-label leading-relaxed text-muted-foreground">{children}</p>
}
