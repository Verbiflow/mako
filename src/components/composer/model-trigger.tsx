import type { PickerView } from "./agent-model-picker"
import { usePickerFeedback } from "./composer-motion"
import { InlineControls } from "./inline-controls"
import { useHarnessIdentity } from "@/lib/harness-label"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, Settings2Icon, UserRoundIcon } from "lucide-react"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { harnessLabel } from "@/components/rail/harness-meta"
import { settingsTargetKey } from "@/state/composer-settings"
import { accounts, usageKey, useAccounts, type ProviderAccount } from "@/state/accounts"
import { switchThreadAccount } from "@/state/account-room"
import { useThreadAccount } from "@/state/thread-account"
import { useMinuteClock } from "@/lib/minute-clock"
import { accountHealth, accountLabel, healthAction, healthLoud, healthWords, limitTime } from "@/lib/account-health"
import { chooseStartAccount } from "@/state/start-account"
import { readDeviceHarnesses, useDeviceHarnesses } from "@/state/device-harnesses"
import type { AccountConfirmation } from "@mako/host/contracts/execution-context"
import { usePrefs } from "@/state/prefs"
import { providers } from "@/state/providers"
import { shallowEqual } from "@/state/store"
import { useRunPlace } from "@/state/run-place"
import { CodePiece } from "@/components/ui/code-piece"
import { cloudStartCode, meterBarCode, modelMenuCode } from "@/desk/pieces"
import { upperFirst } from "@/lib/format"
import { accountQuota, quotaWords, type ModelQuota } from "@/lib/model-readings"
import { cn } from "@/lib/utils"
import type { AccountUsage } from "@/lib/types"
import type { ComposerSettingsView } from "./use-composer-settings"
import { Shimmer } from "@/components/ui/shimmer"
import { openSettings } from "@/lib/open-settings"

/**
 * The composer's harness and model chip. A new Thread to start on another of the person's devices lists that device's
 * harnesses, models and accounts (`DeviceAgentModelPicker`), once that device answers.
 */
export function AgentModelPicker({ view }: { view: ComposerSettingsView }) {
  const fresh = view.target.kind === "new"
  const device = useRunPlace((state) => (fresh ? state.device : undefined))
  if (!device) return (
    <>
      <HereAgentModelPicker view={view} />
      <AccountPicker harness={view.target.harness} />
      <InlineControls view={view} />
    </>
  )
  return (
    <CodePiece code={cloudStartCode} what="The device's harnesses" fallback={null}>
      {({ DeviceChip }) => <DeviceChip device={device} />}
    </CodePiece>
  )
}

function readModels() {
  void modelMenuCode.read().catch(() => undefined)
}

function HereAgentModelPicker({ view: settings }: { view: ComposerSettingsView }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const picked = usePickerFeedback(trigger, settingsTargetKey(settings.target), settings.resolved.issues.length ? undefined : settings.model?.id)
  const view: PickerView = { ...settings, picked }
  const [open, setOpen] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (advanced) panel.current?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus()
  }, [advanced])
  const harness = view.target.harness
  const issues = view.resolved.issues

  return (
    <Menu
      open={open}
      modal={false}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setAdvanced(false)
          // Opening the picker is the person asking what each harness lists now.
          void providers.askShown(view.target.cwd, harness)
          void view.refresh().catch(() => {})
        }
      }}
    >
      <MenuTrigger asChild>
        <button
          type="button"
          ref={trigger}
          onPointerEnter={readModels}
          onFocus={readModels}
          data-model-picker
          data-harness={harness}
          aria-label={`Model: ${view.modelLabel}`}
          title={issues.length ? issues.map((issue) => issue.message).join(" ") : undefined}
          className={cn(
            "pressable no-drag relative flex h-8 max-w-[16rem] min-w-0 items-center gap-1.5 px-2",
            "text-ui font-medium text-foreground/85",
            "[transition:transform_var(--duration-press)_var(--ease-out),background-color_120ms_ease]",
            "hover:bg-fill-hover data-[state=open]:bg-fill-selected"
          )}
        >
          <HarnessIcon harness={harness} tinted={false} className="size-3.5" />
          <i aria-hidden data-pick-sweep />
          <span className="truncate">{view.modelLabel}</span>
          {issues.length > 0 && <AlertCircleIcon className="size-3.5 text-caution" aria-label="Check model settings" />}
          <ChevronDownIcon className="size-3 shrink-0 text-faint/70" />
        </button>
      </MenuTrigger>
      {/* Keep the loaded menu mounted so Radix can finish its exit and restore focus. */}
      {open || modelMenuCode.here() ? (
        <CodePiece code={modelMenuCode} what="Models">
          {({ ModelMenu }) => <ModelMenu view={view} panel={panel} advanced={advanced} onAdvanced={() => setAdvanced(true)} />}
        </CodePiece>
      ) : null}
    </Menu>
  )
}

/** The account beside the model belongs to this composer. Settings owns the default. */
function AccountPicker({ harness }: { harness: string }) {
  useHarnessIdentity()
  const thread = useThreadAccount(harness)
  const { device, elsewhere, conversation, unavailable } = thread
  const listed = useAccounts((state) => state.accounts.filter((entry) => entry.harness === harness && !entry.missing), shallowEqual)
  const selectable = useAccounts((state) => state.providers.some((entry) => entry.provider === harness && entry.mode === "selectable"))
  const busy = useAccounts((state) => state.busy)
  const usage = useAccounts((state) => state.usage)
  const cooldowns = useAccounts((state) => state.cooldowns)
  const warnAt = usePrefs((state) => state.accountWarnAt)
  const remote = useDeviceHarnesses((state) => device ? state.byDevice[device]?.harnesses.find((entry) => entry.harness === harness)?.accounts : undefined)
  const now = useMinuteClock()
  const [moving, setMoving] = useState<string>()
  useEffect(() => {
    if (unavailable) return
    if (device) void readDeviceHarnesses(device)
    else if (!elsewhere) accounts.load()
  }, [device, elsewhere, unavailable])
  const there = remote?.find((entry) => thread.pinned !== undefined ? entry.name === thread.pinned : entry.active)
  const account = there?.name ?? thread.account?.name
  const scope = JSON.stringify([harness, conversation])
  const trigger = useRef<HTMLButtonElement>(null)
  const picked = usePickerFeedback(trigger, scope, account)
  if (unavailable) return null
  const choices = elsewhere ? remote : listed
  const named = thread.pinned ?? thread.chosen
  const withdrawn = named !== undefined && !choices?.some((entry) => entry.name === named)
  if (!choices || choices.length < (withdrawn ? 1 : 2)) return null
  if (elsewhere ? choices.filter((entry) => entry.active).length !== 1 : !selectable) return null
  const inUse = thread.account
  const selected = listed.find((entry) => entry.active)
  const label = harnessLabel(harness)
  const confirmation = confirmationText(label, thread.confirmation)
  const key = inUse && usageKey(harness, inUse.name)
  const health = key && inUse ? accountHealth({ account: inUse, usage: usage[key], cooldowns: cooldowns[key], warnAt: warnAt[key], now }) : undefined
  const title = conversation ? "Switch account for this Thread" : "Choose account for the next Thread"
  const identity = there?.label ?? (inUse ? accountLabel(inUse, listed) : "Choose account")
  const move = (id: string, name: string) => {
    setMoving(name)
    void switchThreadAccount(id, name).then((confirmed) => {
      setMoving(undefined)
      if (confirmed) picked(scope, name)
    })
  }
  return (
    <Menu modal={false} onOpenChange={(open) => {
      if (!open) return
      if (device) void readDeviceHarnesses(device)
      else accounts.load()
    }}>
      <MenuTrigger asChild>
        <button ref={trigger} type="button" data-account-picker data-picker-account={account} data-account-health={health?.kind}
          aria-label={`${title}, ${identity}`} title={`${title} · ${identity}`} disabled={moving !== undefined}
          className={cn("pressable no-drag relative flex h-7 min-w-0 max-w-[12rem] items-center gap-1 px-1.5 text-ui hover:bg-fill-hover data-[state=open]:bg-fill-selected", health && healthLoud(health) ? "text-caution" : "text-muted-foreground")}>
          <UserRoundIcon className="size-3.5 shrink-0" />
          <i aria-hidden data-pick-sweep />
          <span className="truncate">{moving ? "Switching…" : identity}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-faint" />
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" className="w-[20rem]" data-accounts-table>
        <MenuLabel>{conversation ? "Account for this Thread" : "Account for the next Thread"}</MenuLabel>
        {remote && conversation ? (
          <>
            {remote.map((entry) => (
              <MenuItem key={entry.name} disabled={thread.running || entry.signedOut || entry === there} onSelect={() => move(conversation, entry.name)}>
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry === there && <CheckIcon aria-label="In use" className="size-3.5" />}
              </MenuItem>
            ))}
            <p className="px-2 py-1 text-label text-faint">{thread.running ? "Switch accounts when this turn finishes." : `Only this Thread switches on ${elsewhere}.`}</p>
          </>
        ) : (
          <>
            {listed.map((account) => {
              const key = usageKey(account.harness, account.name)
              const health = accountHealth({ account, usage: usage[key], cooldowns: cooldowns[key], warnAt: warnAt[key], now })
              const quota = accountQuota(usage[key], now)
              const signIn = healthAction(health) === "sign-in"
              const using = account.name === inUse?.name
              const working = busy === key || moving === account.name
              return (
                <MenuItem
                  key={account.name}
                  data-account-row={account.name}
                  data-account-health={health.kind}
                  data-account-in-use={using || undefined}
                  disabled={thread.running || Boolean(busy) || moving !== undefined || account.removing}
                  onSelect={(event) => {
                    if (signIn) return void accounts.signIn(account.harness, account.name)
                    if (using) return event.preventDefault()
                    if (!thread.conversation) {
                      chooseStartAccount(harness, { name: account.name, label: accountLabel(account, listed) })
                      picked(scope, account.name)
                      return
                    }
                    move(thread.conversation, account.name)
                  }}
                  className="flex-col items-stretch gap-1 py-1.5"
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{accountWithPlan(account, usage[key], listed)}</span>
                    {working ? <Shimmer text="Moving…" className="text-label" />
                      : signIn ? <span className="shrink-0 text-label text-foreground/80">Sign in again</span> : null}
                    <CheckIcon aria-label={using ? "In use" : undefined} className={cn("size-3.5 shrink-0", using ? "opacity-100" : "opacity-0")} />
                  </span>
                  {quota ? <UsageBar quota={quota} now={now} /> : null}
                  {signIn ? null : (
                    <span data-account-left className={cn("truncate text-label tabular-nums", healthLoud(health) ? "text-caution" : "text-faint")}>
                      {health.kind === "connected" ? quota ? roomWords(quota, now) : "Connected" : healthWords(health, (at) => limitTime(at, now))}
                    </span>
                  )}
                </MenuItem>
              )
            })}
            <p className="px-2 pt-1 pb-1.5 text-label text-faint">
              {thread.running ? "Switch accounts when this turn finishes." : thread.conversation
                ? "Only this Thread switches. Its conversation stays with it."
                : "This choice applies to the next Thread only."}
              {selected && ` New ${label} Threads default to ${accountLabel(selected, listed)}.`}
            </p>
            {confirmation && <p className="px-2 pb-1.5 text-label text-faint">{confirmation}</p>}
            <MenuItem onSelect={() => openSettings("agents")} className="text-muted-foreground">
              <Settings2Icon className="size-3.5 shrink-0" />
              <span className="flex-1">Manage accounts</span>
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  )
}

/** "work@example.com · Team": an account as the person knows it and, where it's known, its plan. */
function accountWithPlan(account: ProviderAccount, usage: AccountUsage | undefined, peers: readonly ProviderAccount[] = []): string {
  const raw = account.plan ?? (usage && "plan" in usage ? usage.plan : undefined)
  const plan = raw && upperFirst(raw)
  const label = accountLabel({ ...account, ...(plan && { plan }) }, peers)
  return plan && !label.endsWith(` · ${plan}`) ? `${label} · ${plan}` : label
}

/**
 * "58% left · resets in 2h 13m": a row's room, and when its window gives it back, as its meter says it. The reset is
 * read with the row's bar (`meterBarCode`); until then, the room alone.
 */
function roomWords(quota: ModelQuota, now: number): ReactNode {
  const words = quotaWords(quota, now).text
  if (quota.kind !== "left" || quota.window.resetsAt === null) return words
  return (
    <CodePiece code={meterBarCode} what="The account's plan meter" fallback={words}>
      {(meter) => <>{words} · <meter.WindowResets window={quota.window} now={now} /></>}
    </CodePiece>
  )
}

/**
 * The window that stops the account first, as every meter draws it (`MeterBar`): what's left, and the pace's gap. Its
 * code is read on idle after the first paint (`meterBarCode`); until then, its empty track holds the row's height.
 */
function UsageBar({ quota, now }: { quota: ModelQuota; now: number }) {
  return (
    <CodePiece code={meterBarCode} what="The account's plan meter" fallback={<span aria-hidden className="block h-1.5 w-full bg-foreground/8" />}>
      {(meter) => <meter.WindowBar window={quota.window} now={now} />}
    </CodePiece>
  )
}

function confirmationText(label: string, confirmation: AccountConfirmation | undefined): string | undefined {
  if (confirmation?.kind === "matches") return `${label} confirmed this session runs as ${confirmation.principal}.`
  if (confirmation?.kind === "differs") return `${label} reports ${confirmation.principal}, not ${confirmation.expected}.`
  if (confirmation?.kind === "unavailable")
    return `${label} doesn’t say which account it runs as, so Mako can’t confirm it.`
  return undefined
}
