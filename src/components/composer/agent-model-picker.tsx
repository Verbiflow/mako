import { usePickerFeedback } from "./composer-motion"
import { isSwitch } from "@/lib/inline-options"
import { InlineControls } from "./inline-controls"
import { matchesFavorite, type Favorite } from "@/lib/model-favorites"
import { useModelFavorites } from "@/state/model-favorites"
import { useHarnessIdentity } from "@/lib/harness-label"
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type ReactNode } from "react"
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  BrainIcon,
  ChevronRightIcon,
  SearchIcon,
  StarIcon,
  XIcon,
  NotebookPenIcon,
  PinIcon,
  PinOffIcon,
  RulerIcon,
  Settings2Icon,
  SlidersHorizontalIcon,
  UserRoundIcon,
  ZapIcon,
} from "lucide-react"
import type { ModelIssue, ModelOption, ResolvedSessionSettings, ResolvedSetting, SettingValue } from "@mako/sessions/settings"
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@/components/ui/menu"
import { Keys } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { harnessLabel } from "@/components/rail/harness-meta"
import {
  chooseComposerModel,
  composerAccount,
  composerProfile,
  chooseComposerOption,
  replaceUnusableModel,
  stepComposerReasoning,
  settingsTargetKey,
  type ComposerTarget,
} from "@/state/composer-settings"
import {
  listedModel,
  pinModel,
  readyModel,
  rowAvailability,
  unpinModel,
  useModelOrder,
  useModelRows,
  type ModelRow as ListedRow,
} from "@/state/model-order"
import { SHORTCUT_SLOTS } from "@mako/host/contracts/model-order"
import { useHarnessOrder } from "@/state/harness-order"
import { openAccountRow } from "@/state/account-row"
import { accounts, usageKey, useAccounts, type ProviderAccount } from "@/state/accounts"
import { switchThreadAccount } from "@/state/account-room"
import { useThreadAccount } from "@/state/thread-account"
import { useMinuteClock } from "@/lib/minute-clock"
import { accountHealth, accountLabel, healthAction, healthLoud, healthWords, limitTime } from "@/lib/account-health"
import { chooseStartAccount } from "@/state/start-account"
import { readDeviceHarnesses, useDeviceHarnesses } from "@/state/device-harnesses"
import type { AccountConfirmation } from "@mako/host/contracts/execution-context"
import { usePrefs } from "@/state/prefs"
import { profileUnread, providerProfileKey, providers, useProviders } from "@/state/providers"
import { shallowEqual } from "@/state/store"
import { setComposerHarness } from "@/state/threads"
import { useThreads } from "@/state/thread-store"
import { descriptorFor } from "@/state/descriptors"
import { useRunPlace } from "@/state/run-place"
import { CodePiece } from "@/components/ui/code-piece"
import { cloudStartCode, meterBarCode } from "@/desk/pieces"
import { formatTokens, upperFirst } from "@/lib/format"
import { accountQuota, modelPrice, modelQuota, quotaLow, quotaWords, type ModelQuota } from "@/lib/model-readings"
import { rankModels } from "./model-rank"
import { cn } from "@/lib/utils"
import { missingHarness, pickerInstallWord } from "@/lib/harness-install"
import { installPicked } from "@/state/harness-install"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { toast } from "sonner"
import type { AccountUsage, HarnessModel, HarnessProfile } from "@/lib/types"
import { settingSourceLabel, settingValueLabel } from "./settings-source"
import { useComposerSettings, type ComposerSettingsView } from "./use-composer-settings"
import { flipPlan, PLAN_KEYS, planDetail } from "./plan-actions"
import { usePlanContext } from "@/state/plan-mode"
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

type PickerView = ComposerSettingsView & { picked(scope: string, model: string): void }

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
      <MenuContent ref={panel} side="top" align="start" className="w-[22rem]">
        {advanced ? (
          <>
            <YourModelRows view={view} />
            <MenuSeparator />
            <HarnessRows view={view} />
            <ModelOptionRows choice={composerChoice(view)} />
            <PlanModeRow view={view} />
            <MenuSeparator />
            <MenuItem
              onSelect={() => openSettings("models")}
              className="text-muted-foreground"
            >
              <Settings2Icon className="size-3.5 shrink-0" />
              <span className="flex-1">Edit your models</span>
            </MenuItem>
          </>
        ) : <ComposerModels view={view} advanced={() => setAdvanced(true)} />}
      </MenuContent>
    </Menu>
  )
}

/**
 * A harness's selected model and its options, and what choosing an option
 * does: the composer changes its conversation, Settings a harness's default.
 */
export interface ModelChoice {
  harness: string
  /** Every model the harness offers, to tell a missing option from one this model lacks. */
  models: readonly HarnessModel[]
  model: HarnessModel | undefined
  options: ModelOption[]
  resolved: ResolvedSessionSettings
  chooseOption(id: string, value: SettingValue): void
  /** Move off a chosen model that can't start, onto the one it was covering. */
  replaceModel(issue: ModelIssue): void
  /** Where a value came from, in this place's words. */
  source(setting: ResolvedSetting): string
}

function composerChoice(view: ComposerSettingsView): ModelChoice {
  return {
    harness: view.target.harness,
    models: view.profile?.models ?? [],
    model: view.model,
    options: view.options,
    resolved: view.resolved,
    chooseOption: (id, value) => chooseComposerOption(view.target, id, value),
    replaceModel: (issue) => replaceUnusableModel(view.target, issue),
    source: settingSourceLabel,
  }
}

/** The picker chip's reading: the model, its reasoning, a bolt while the fast lane is on. */
export function ModelSummary({ choice, label }: { choice: Pick<ModelChoice, "resolved" | "options">; label: string }) {
  const reasoning = choice.options.find((option) => option.role === "reasoning")
  const speed = choice.options.find((option) => option.role === "speed")
  const effort = reasoning ? knownValueLabel(choice, reasoning) : undefined
  const fast = speed ? knownValueLabel(choice, speed) === "Fast" : false
  return (
    <>
      <span className="truncate">{label}</span>
      {effort ? <span className="shrink-0 font-normal text-faint">{effort}</span> : null}
      {fast ? <ZapIcon aria-label="Fast" className="size-3 shrink-0 fill-current text-foreground/70" /> : null}
      {choice.resolved.issues.length ? (
        <AlertCircleIcon aria-label="Check model settings" className="size-3 shrink-0 text-caution" />
      ) : null}
    </>
  )
}

function knownValueLabel(choice: Pick<ModelChoice, "resolved">, option: ModelOption) {
  const current = choice.resolved.options[option.id]
  return current?.kind === "known" ? settingValueLabel(option, current.value) : undefined
}

/** Where a choice in `harness` lands: the composer's own target, or a new conversation's when the harness changes. */
function harnessTarget(view: ComposerSettingsView, harness: string): ComposerTarget {
  return harness === view.target.harness ? view.target : { kind: "new", harness, cwd: view.target.cwd }
}

/** Pick `model` in `harness`, retargeting the composer when the harness changes. */
function chooseHarnessModel(view: PickerView, harness: string, model: string) {
  if (harness !== view.target.harness) setComposerHarness(harness)
  const target = harnessTarget(view, harness)
  chooseComposerModel(target, model)
  view.picked(settingsTargetKey(target), model)
}

/**
 * ←/→ on a model's row: its reasoning a level down or up, the model first made the composer's when it isn't (moving
 * the composer to its harness as choosing it would). False when the model has no level that way, so the menu keeps the
 * key (in a harness's list, ArrowLeft then closes it).
 */
function stepHarnessModel(view: PickerView, harness: string, model: string, step: -1 | 1, profile: HarnessProfile | undefined): boolean {
  const target = harnessTarget(view, harness)
  const stepped = stepComposerReasoning(target, model, step, profile)
  if (stepped && harness !== view.target.harness) setComposerHarness(harness)
  if (stepped) view.picked(settingsTargetKey(target), model)
  return stepped
}

/** A row's ←/→, as `stepHarnessModel` takes them: the key held from the menu only when it changed something. */
function reasoningKeys(step: (by: -1 | 1) => boolean) {
  return (event: ReactKeyboardEvent) => {
    if ((event.key !== "ArrowLeft" && event.key !== "ArrowRight") || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (!step(event.key === "ArrowRight" ? 1 : -1)) return
    event.preventDefault()
    event.stopPropagation()
  }
}

function ComposerModels({ view, advanced }: { view: PickerView; advanced(): void }) {
  useHarnessIdentity()
  const [catalog, setCatalog] = useState(false)
  const allModels = useRef<HTMLDivElement>(null)
  const returning = useRef(false)
  const [query, setQuery] = useState("")
  const { favorites, toggle } = useModelFavorites()
  const order = useHarnessOrder()
  const profiles = useProviders((state) => state.profiles)
  const contexts = useProviders((state) => state.contexts)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useModelSearch(list, search, catalog)
  useLayoutEffect(() => {
    if (catalog) search.current?.focus()
    else if (returning.current) allModels.current?.focus()
  }, [catalog])

  function showCatalog(event: Event) {
    event.preventDefault()
    returning.current = true
    setCatalog(true)
  }

  const current = view.model && { harness: view.target.harness, model: view.model.id }
  const starred = (entry: Favorite) => favorites.some((item) => matchesFavorite(item, entry))
  const includeCurrent = current && !starred(current)
  function profileFor(harness: string) {
    if (harness === view.target.harness) return view.profile
    const target = harnessTarget(view, harness)
    const account = composerAccount(target)
    return composerProfile(contexts[providerProfileKey(harness, target.cwd, account)], account ? undefined : profiles[harness])
  }
  function row(entry: Favorite, label: string, profile: HarnessProfile | undefined, reason?: string) {
    const { harness, model } = entry
    const active = current && matchesFavorite(current, entry)
    const favorite = starred(entry)
    const name = harnessLabel(harness)
    return (
      <div key={JSON.stringify([harness, model])} className={cn("flex items-center", active && !catalog && "bg-fill-selected")}>
        <MenuItem
          className="min-w-0 flex-1"
          data-model-choice={model}
          title={reason ?? label + " · " + name}
          disabled={Boolean(reason)}
          onKeyDown={reasoningKeys((step) => stepHarnessModel(view, harness, model, step, profile))}
          onSelect={() => {
            if (readyModel(entry, harnessTarget(view, harness))) chooseHarnessModel(view, harness, model)
          }}
        >
          <HarnessIcon harness={harness} tinted={false} className="size-3.5 shrink-0" />
          <span className={cn("truncate", active && "font-medium")}>{label}</span>
          <span className="min-w-0 flex-1 truncate text-faint">{name}</span>
          {active && <CheckIcon className="size-3.5 shrink-0" aria-label="Selected" />}
        </MenuItem>
        {catalog && toggle && (
          <MenuItem role="menuitemcheckbox" aria-checked={favorite} aria-label={`Favorite ${label} in ${name}`}
            onSelect={(event) => {
              event.preventDefault()
              toggle(entry)
            }}>
            <StarIcon className={cn("size-3.5", favorite ? "fill-current" : "text-faint")} />
          </MenuItem>
        )}
      </div>
    )
  }
  if (!catalog) return (
    <>
      <div className="flex items-center justify-between px-2 text-label text-faint">
        {includeCurrent ? (favorites.length ? "Current and favorites" : "Current model") : "Favorites"}
        <MenuItem className="font-medium text-muted-foreground" onSelect={showCatalog}>Edit</MenuItem>
      </div>
      {(includeCurrent ? [current, ...favorites] : favorites).map((entry) => {
        const profile = profileFor(entry.harness)
        const status = rowAvailability(entry, profile)
        return row(entry, status.label, profile, status.kind === "unavailable" ? status.reason : undefined)
      })}
      <MenuSeparator />
      <MenuItem ref={allModels} data-all-models className="text-muted-foreground" onSelect={showCatalog}>
        <SearchIcon className="size-4" />
        <span className="flex-1">All models</span>
        <ChevronRightIcon className="size-3.5" />
      </MenuItem>
    </>
  )
  const rows = [...new Set([...order, ...Object.keys(profiles)])].flatMap((harness) => {
    const profile = profileFor(harness)
    if (!profile?.available) return []
    const term = harnessLabel(harness).toLowerCase().includes(query.trim().toLowerCase()) ? "" : query
    return rankModels(profile.models, term).map((model) => row({ harness, model: model.id }, model.label, profile, model.unavailable))
  })
  // A retired or signed-out model can still be unstarred.
  for (const entry of favorites) {
    const profile = profileFor(entry.harness)
    if (profile?.available && profile.models.some((model) => model.id === entry.model)) continue
    if ((entry.model + " " + harnessLabel(entry.harness)).toLowerCase().includes(query.trim().toLowerCase()))
      rows.push(row(entry, entry.model, profile, "Unavailable"))
  }
  return (
    <>
      <div className="flex items-center gap-1.5 pl-2">
        <SearchIcon className="size-4 shrink-0" />
        <input ref={search} value={query} placeholder="Search models or harnesses" aria-label="Search models or harnesses"
          className="h-10 min-w-0 flex-1 placeholder:text-faint focus:outline-none"
          onChange={(event) => { setQuery(event.target.value); list.current?.scrollTo(0, 0) }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === "ArrowDown" || event.key === "Enter") {
              event.preventDefault()
              const first = list.current?.querySelector<HTMLElement>("[data-model-choice]:not([data-disabled])")
              if (event.key === "Enter") first?.click()
              else first?.focus()
            }
            if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation()
          }} />
        <MenuItem aria-label="Back to favorites" onSelect={(event) => { event.preventDefault(); setCatalog(false); setQuery("") }}>
          <XIcon className="size-4" />
        </MenuItem>
      </div>
      <MenuSeparator />
      <div ref={list} data-model-list="" className="h-56 overflow-y-auto overscroll-contain pr-3">
        {rows.length ? rows : <MenuLabel>No matching models</MenuLabel>}
      </div>
      <MenuSeparator />
      <MenuItem data-model-settings className="text-muted-foreground" onSelect={(event) => { event.preventDefault(); advanced() }}>
        <Settings2Icon className="size-3.5" />Harnesses and model settings
      </MenuItem>
    </>
  )
}

/* --------------------------------------------------------- your models */

function YourModelRows({ view }: { view: PickerView }) {
  const rows = useModelRows()
  const list = useModelOrder()
  const current = view.model?.id
  const harness = view.target.harness
  const listed = current ? listedModel(list, harness, current) : undefined
  return (
    <>
      <MenuLabel>
        <span className="flex items-center gap-2">
          <span className="flex-1">Your models</span>
          <span data-effort-keys className="flex items-center gap-1 font-normal">
            <Keys keys={["←", "→"]} />
            effort
          </span>
        </span>
      </MenuLabel>
      {rows.map((row) => (
        <YourModelRow
          key={`${row.entry.harness}:${row.entry.model ?? ""}`}
          row={row}
          cwd={view.target.cwd}
          composer={view}
          current={row.entry.harness === harness ? current : undefined}
          effort={row.entry.harness === harness ? currentEffort(view) : undefined}
          onStep={(model, step, profile) => stepHarnessModel(view, row.entry.harness, model, step, profile)}
          onChoose={() => {
            const ready = readyModel(row.entry, harnessTarget(view, row.entry.harness))
            if (!ready) return
            if (ready.model) chooseHarnessModel(view, row.entry.harness, ready.model)
            else if (row.entry.harness !== harness) setComposerHarness(row.entry.harness)
          }}
        />
      ))}
      {current && !listed ? (
        <MenuItem
          onSelect={(event) => {
            event.preventDefault()
            pinModel(harness, current)
          }}
          className="text-muted-foreground"
        >
          <PinIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Add {view.modelLabel}</span>
          {rows.length < SHORTCUT_SLOTS ? <Keys keys={["⌃", "⌘", String(rows.length + 1)]} /> : null}
        </MenuItem>
      ) : null}
    </>
  )
}

function currentEffort(view: Pick<ModelChoice, "resolved" | "options">) {
  const reasoning = view.options.find((option) => option.role === "reasoning")
  return reasoning ? knownValueLabel(view, reasoning) : undefined
}

function YourModelRow({
  composer,
  row,
  cwd,
  current,
  effort,
  onStep,
  onChoose,
}: {
  composer: ComposerSettingsView
  row: ListedRow
  cwd: string
  /** The composer's model, when it's on this row's harness. */
  current: string | undefined
  effort?: string
  /** ←/→: the row's model's reasoning a level down or up; false when nothing changed. */
  onStep(model: string, step: -1 | 1, profile: HarnessProfile | undefined): boolean
  onChoose(): void
}) {
  useHarnessIdentity()
  const { entry, slot } = row
  const profile = useProviders((state) => entry.harness === composer.target.harness ? composer.profile : state.contexts[providerProfileKey(entry.harness, cwd)] ?? state.profiles[entry.harness])
  const availability = rowAvailability(entry, profile)
  const failed = entry.harness === composer.target.harness && composer.error && availability.kind === "loading"
  const label = availability.label
  const active = current !== undefined && availability.kind === "ready" && availability.model === current
  const model = availability.kind === "ready" ? availability.model : undefined
  return (
    <MenuItem
      onSelect={onChoose}
      onKeyDown={reasoningKeys((step) => model !== undefined && onStep(model, step, profile))}
      data-your-model={model}
      data-active={active || undefined}
      title={availability.kind === "ready" ? undefined : availability.reason}
      className="group/listed"
    >
      <HarnessIcon harness={entry.harness} className="size-3.5" />
      <span className={cn("min-w-0 truncate", active ? "font-medium text-foreground" : "text-foreground/90")}>
        {label}
      </span>
      <span data-row-effort={(active && effort) || undefined} className="min-w-0 flex-1 truncate text-label text-faint">
        {availability.kind === "ready" ? ((active && effort) || harnessLabel(entry.harness)) : availability.kind === "loading" && !failed ? "Checking…" : "Unavailable"}
      </span>
      {model !== undefined ? <ModelReadings harness={entry.harness} model={{ id: model, label }} /> : null}
      {entry.model !== undefined ? (
        <button
          type="button"
          aria-label={`Remove ${label} from your models`}
          onClick={(event) => {
            event.stopPropagation()
            unpinModel(entry)
          }}
          className="p-0.5 text-faint opacity-0 transition-opacity duration-150 group-data-[highlighted]/listed:opacity-100 hover:text-foreground"
        >
          <PinOffIcon className="size-3" />
        </button>
      ) : null}
      {active ? <CheckIcon className="size-3.5 shrink-0" /> : slot ? <Keys keys={["⌃", "⌘", String(slot)]} /> : <span className="w-3.5 shrink-0" />}
    </MenuItem>
  )
}

/* ----------------------------------------------------------- harnesses */

function HarnessRows({ view }: { view: PickerView }) {
  const listed = useProviders((state) => Object.keys(state.profiles), shallowEqual)
  // In the person's order, as Your models lists them.
  const order = useHarnessOrder()
  const harnesses = [...order.filter((harness) => listed.includes(harness)), ...listed.filter((harness) => !order.includes(harness))]
  return (
    <>
      <MenuLabel>Harnesses</MenuLabel>
      {harnesses.map((harness) => (
        <HarnessRow key={harness} harness={harness} composer={view} />
      ))}
    </>
  )
}

function HarnessRow({ harness, composer }: { harness: string; composer: PickerView }) {
  useHarnessIdentity()
  const view = useComposerSettings(harness)
  const profile = view.profile
  const active = composer.target.harness === harness
  const updates = useProviders((state) => state.runtimeUpdates)
  const missing = missingHarness(updates, harness)
  // Under Cloud, a new Thread's harness a cloud machine doesn't run says so, its reason on hover (`HarnessDescriptor.cloud`).
  const inCloud = useRunPlace((state) => state.cloud) && composer.target.kind === "new"
  const notInCloud = useThreads((state) => {
    const cloud = descriptorFor(state, harness)?.cloud
    return cloud?.kind === "unavailable" ? cloud.reason : undefined
  })
  const cloudBlocked = inCloud ? notInCloud : undefined
  if (missing?.install) {
    // Not installed: one click picks it and installs it. A new thread's composer takes the harness, so the line
    // above it follows the install through to signing in; a conversation on screen keeps its own, so the outcome is
    // said once it's known.
    const install = async () => {
      const label = harnessLabel(harness)
      const next = await installPicked(harness)
      if (composer.target.kind === "new") return
      if (next.result?.outcome === "installed") toast.success(`${label} is installed`)
      else
        toast.error(`${label} wasn't installed`, {
          description: next.result?.message,
          duration: ACTION_TOAST_MS,
          action: { label: "Try again", onClick: () => void install() },
        })
    }
    return (
      <MenuItem
        disabled={missing.installing}
        data-harness-install={harness}
        title={missing.failure ?? (missing.installs ? `Installs ${missing.installs}, the version Mako is tested with` : undefined)}
        onSelect={() => void install()}
      >
        <HarnessIcon harness={harness} className="size-3.5" tinted={false} />
        <span className="flex-1 truncate text-foreground/70">{harnessLabel(harness)}</span>
        <span className={cn("text-label", missing.failure && !missing.installing ? "text-caution" : "text-faint")}>
          {missing.installing ? <Shimmer text={pickerInstallWord(missing)} /> : pickerInstallWord(missing)}
        </span>
      </MenuItem>
    )
  }
  // Keep the submenu mounted on a failed listing so the query survives a retry.
  const failed = view.error || profile?.listingFailed
  if (profile && !profile.pending && !profile.available && !failed) {
    return (
      <MenuItem onSelect={() => openAccountRow(harness)}>
        <HarnessIcon harness={harness} className="size-3.5" tinted={false} />
        <span className="flex-1 truncate text-foreground/70">{harnessLabel(harness)}</span>
        <span className="text-label text-faint">Set up</span>
      </MenuItem>
    )
  }
  return (
    <MenuSub>
      {/* A click takes the harness on its own defaults; the submenu beside
          it still offers the rest of its models. */}
      <MenuSubTrigger onClick={() => { if (!active) setComposerHarness(harness) }}>
        <HarnessIcon harness={harness} className="size-3.5" />
        <span className={cn("truncate", active ? "font-medium text-foreground" : "text-foreground/90")}>
          {harnessLabel(harness)}
        </span>
        <span data-harness-cloud-blocked={cloudBlocked ? harness : undefined} title={cloudBlocked} className="min-w-0 flex-1 truncate text-right text-label text-faint">
          {cloudBlocked
            ? "Not in the cloud yet"
            : failed && !profile?.models.length
            ? "Retry loading models"
            : profileUnread(profile)
            ? "Search models"
            : [view.modelLabel, currentEffort(view)].filter(Boolean).join(" · ")}
        </span>
      </MenuSubTrigger>
      <MenuSubContent className="w-[21rem]">
        <HarnessModels view={view} active={active} composer={composer} />
      </MenuSubContent>
    </MenuSub>
  )
}

function HarnessModels({
  view,
  active,
  composer,
}: {
  view: ComposerSettingsView
  active: boolean
  composer: PickerView
}) {
  const harness = view.target.harness
  return (
    <>
      <ModelList
        harness={harness}
        profile={view.profile}
        failure={view.error}
        retry={() => void view.refresh().catch(() => {})}
        selected={active ? view.model?.id : undefined}
        effort={active ? currentEffort(view) : undefined}
        onChoose={(model) => chooseHarnessModel(composer, harness, model)}
        onStep={(model, step) => stepHarnessModel(composer, harness, model, step, view.profile)}
      />
      <ModelOptionRows choice={composerChoice(view)} />
    </>
  )
}

/**
 * A harness's models, searchable once there are many, each with its
 * description, context window and a pin for your models.
 *
 * Its list is the part of the menu that gives way: the panel is bounded by the
 * window (`MenuContent`), and the list shrinks inside it and scrolls, so its
 * end and whatever follows it (the model's options) stay in view. The chosen
 * model is checked and scrolled into view as the list opens. A letter typed
 * anywhere in the menu goes to the search, ArrowDown in the search moves to the
 * first model and Enter there chooses it.
 */
export function ModelList({
  harness,
  profile,
  failure: loadFailure,
  retry,
  selected,
  effort,
  named = true,
  onChoose,
  onStep,
}: {
  harness: string
  profile: HarnessProfile | undefined
  failure?: string
  retry?(): void
  selected: string | undefined
  /** The selected model's reasoning, said on its row. */
  effort?: string
  /** Heads a short list with the harness's name; off where the menu already says whose models these are. */
  named?: boolean
  onChoose(model: string): void
  /** ←/→ on a row: its model's reasoning a level down or up; false when nothing changed. Without it the keys are the menu's. */
  onStep?(model: string, step: -1 | 1): boolean
}) {
  useHarnessIdentity()
  const [query, setQuery] = useState("")
  const yours = useModelOrder()
  const models = useMemo(() => rankModels(profile?.models ?? [], query), [profile?.models, query])
  // Accept a query while the account is being checked. Keep it when a short list arrives.
  const [searching, setSearching] = useState(false)
  const searchable = !profile?.models.length || searching || Boolean(query) || (profile?.models.length ?? 0) > 8
  const failure = loadFailure ?? profile?.configurationError ?? profile?.error
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listed = models.length > 0
  // While a search narrows the list, it keeps the height it had: a panel placed above its button would otherwise
  // move under a resting pointer as the list shrinks, and the row that lands beneath it would take focus from the field.
  const [floor, setFloor] = useState<number | undefined>(undefined)

  // The chosen model in view, within the list alone: scrollIntoView would scroll the panel and the page too. Again
  // once the panel is placed, since the room Radix finds for it can shrink the list after the first layout.
  useLayoutEffect(() => {
    const reveal = () => {
      const box = list.current
      const row = box?.querySelector<HTMLElement>("[aria-checked=true]")
      if (!box || !row) return
      const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
      if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight)
        box.scrollTop = top - (box.clientHeight - row.offsetHeight) / 2
    }
    reveal()
    let frame = requestAnimationFrame(() => (frame = requestAnimationFrame(reveal)))
    return () => cancelAnimationFrame(frame)
  }, [harness, selected, listed])

  useModelSearch(list, search, searchable)

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]:not([data-disabled])") ?? [])]
  return (
    <>
      {searchable ? (
        <div className="flex shrink-0 items-center gap-2 px-1 pt-1 pb-1.5">
          <input
            ref={search}
            value={query}
            aria-label={`Search ${harnessLabel(harness)} models`}
            onFocus={() => setSearching(true)}
            onBlur={() => setSearching(false)}
            onChange={(event) => {
              setFloor(event.target.value ? (floor ?? list.current?.clientHeight) : undefined)
              setQuery(event.target.value)
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault()
                rows()[0]?.focus()
              } else if (event.key === "Enter" && query) {
                event.preventDefault()
                rows()[0]?.click()
              } else if (event.key.length === 1 || event.key === "Backspace") event.stopPropagation()
            }}
            placeholder={`Search ${harnessLabel(harness)} models`}
            className="h-7 min-w-0 flex-1 bg-raised px-2 text-ui placeholder:text-faint focus:outline-none"
          />
          <HarnessQuota harness={harness} />
        </div>
      ) : named ? (
        <MenuLabel>
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate">{harnessLabel(harness)}</span>
            <HarnessQuota harness={harness} />
          </span>
        </MenuLabel>
      ) : null}
      {failure && retry && (loadFailure || profile?.stale || !profile?.available) ? (
        <MenuItem title={failure} data-harness-retry={harness} onSelect={(event) => { event.preventDefault(); retry() }}>
          <span className="flex-1 text-label text-caution">{profile?.models.length ? "Showing saved models" : "Couldn’t load models"}</span>
          Retry
        </MenuItem>
      ) : failure ? <p className="px-2 pb-1.5 text-label text-caution">{failure}</p> : profile?.stale ? (
        <p role="status" className="px-2 pb-1.5 text-label text-faint">Refreshing saved models…</p>
      ) : null}
      <div ref={list} data-model-list="" style={floor ? { minHeight: floor } : undefined} className="max-h-[22rem] min-h-16 overflow-y-auto overscroll-contain">
        {models.map((model) => {
          const listed = listedModel(yours, harness, model.id)
          return (
            <ModelRow
              key={model.id}
              model={model}
              harness={harness}
              selected={selected === model.id}
              effort={selected === model.id ? effort : undefined}
              listed={listed}
              onChoose={() => onChoose(model.id)}
              onStep={onStep && ((step) => onStep(model.id, step))}
              onPin={() => (listed === "pinned" ? unpinModel({ harness, model: model.id }) : pinModel(harness, model.id))}
            />
          )
        })}
        {!profileUnread(profile) && (!failure || Boolean(profile?.models.length)) && models.length === 0 ? (
          <p className="px-2 py-4 text-center text-ui text-faint">
            {query ? "No models match." : "This harness reported no models."}
          </p>
        ) : null}
        {profileUnread(profile) && !failure ? (
          <p role="status" className="px-2 py-2 text-label text-faint">
            {query ? "Matches will appear when the models load." : "You can search while the models load."}
          </p>
        ) : null}
      </div>
    </>
  )
}

function ModelRow({
  model,
  harness,
  selected,
  effort,
  listed,
  onChoose,
  onStep,
  onPin,
}: {
  model: HarnessModel
  harness: string
  selected: boolean
  effort?: string
  listed: "pinned" | "default" | undefined
  onChoose(): void
  onStep?(step: -1 | 1): boolean
  onPin(): void
}) {
  const pinned = listed !== undefined
  const note = model.unavailable ?? model.description
  return (
    <MenuItem
      role="menuitemradio"
      aria-checked={selected}
      onSelect={onChoose}
      onKeyDown={onStep && !model.unavailable ? reasoningKeys(onStep) : undefined}
      data-model-row={model.id}
      disabled={Boolean(model.unavailable)}
      data-model-unavailable={model.unavailable ? "" : undefined}
      title={model.unavailable}
      className="group/model py-1.5"
    >
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className={cn("truncate", selected ? "font-medium text-foreground" : "text-foreground/90")}>
            {model.label}
          </span>
          {effort ? <span data-row-effort={effort} className="shrink-0 text-label text-faint">{effort}</span> : null}
        </span>
        {note ? <span className="block truncate text-label text-faint">{note}</span> : null}
      </span>
      {model.unavailable ? null : <ModelReadings harness={harness} model={model} scopedOnly />}
      {model.contextWindow ? (
        <span className="shrink-0 text-label text-faint tabular">
          {formatTokens(model.contextWindow)}
        </span>
      ) : null}
      <button
        type="button"
        disabled={listed === "default"}
        aria-label={listed === "default" ? `${model.label} is ${harnessLabel(harness)}'s default` : pinned ? `Remove ${model.label} from your models` : `Add ${model.label} to your models`}
        title={listed === "default" ? `${harnessLabel(harness)}'s default, in your models` : pinned ? "In your models" : "Add to your models"}
        onClick={(event) => {
          event.stopPropagation()
          onPin()
        }}
        className={cn(
          "p-0.5 text-faint transition-opacity duration-150 hover:text-foreground disabled:hover:text-faint",
          pinned ? "text-foreground/70" : "opacity-0 group-data-[highlighted]/model:opacity-100"
        )}
      >
        <PinIcon className="size-3.5" />
      </button>
      <CheckIcon className={cn("size-3.5 shrink-0", selected ? "opacity-100" : "opacity-0")} />
    </MenuItem>
  )
}

/* ------------------------------------------------------------ readings */

/**
 * Beside a model's name: how much of its plan's limit is left for it on the harness's account in use (Settings › Usage
 * reads the same windows), and how dear it is on one scale across harnesses. Faint, and in the warning hue only once
 * the limit is nearly spent. Nothing for a reading Mako doesn't have.
 */
function ModelReadings({ harness, model, scopedOnly = false }: {
  harness: string
  model: { id: string; label: string }
  /** In one harness's list, whose heading says the account's room once: only a limit of this model's own. */
  scopedOnly?: boolean
}) {
  const usage = useActiveUsage(harness)
  const now = useMinuteClock()
  const reading = modelQuota(usage, model, now)
  const quota = scopedOnly && reading?.window.scope === undefined ? undefined : reading
  const price = modelPrice(model.id)
  if (!quota && !price) return null
  return (
    <span className="flex shrink-0 items-center gap-2 text-label">
      {quota ? <QuotaText quota={quota} now={now} /> : null}
      {price ? (
        <span data-model-price={price.tier} title={price.title} aria-label={`Price ${price.tier} of 4`} className="tabular text-faint">
          {"$".repeat(price.tier)}
          <span aria-hidden className="text-faint/35">{"$".repeat(4 - price.tier)}</span>
        </span>
      ) : null}
    </span>
  )
}

/** What the harness's account in use for the Thread in view (its pin, else the selection) last read of its limits. */
function useActiveUsage(harness: string) {
  const { account } = useThreadAccount(harness)
  return useAccounts((state) => account ? state.usage[usageKey(account.harness, account.name)] : undefined)
}

function QuotaText({ quota, now }: { quota: ModelQuota; now: number }) {
  const words = quotaWords(quota, now)
  return (
    <span data-model-quota={quota.kind} title={words.title} className={cn("tabular", quotaLow(quota) ? "text-caution" : "text-faint")}>
      {words.text}
    </span>
  )
}

/** A harness's list says the room its account has once, at its head, rather than on every row. */
function HarnessQuota({ harness }: { harness: string }) {
  const usage = useActiveUsage(harness)
  const now = useMinuteClock()
  const quota = accountQuota(usage, now)
  return quota ? <span data-harness-quota className="shrink-0 text-label font-normal"><QuotaText quota={quota} now={now} /></span> : null
}

/* ------------------------------------------------------------- options */

/** The selected model's effort, fast lane, context window and other options. */
export function ModelOptionRows({ choice }: { choice: ModelChoice }) {
  const ordered = choice.options
    .filter((option) => option.role !== "plan")
    .sort((left, right) => roleOrder(left) - roleOrder(right))
  const issues = choice.resolved.issues
  const missing = missingRoles(choice)
  if (ordered.length === 0 && issues.length === 0 && missing.length === 0) return null
  return (
    <>
      <MenuLabel>{choice.model?.label ?? "Model"} options</MenuLabel>
      {ordered.map((option) =>
        isSwitch(option) ? (
          <SwitchOption key={option.id} picker={choice} option={option} />
        ) : (
          <SelectOption key={option.id} picker={choice} option={option} />
        )
      )}
      {missing.map((role) => (
        <MenuItem key={role} disabled title={`${choice.model?.label ?? "This model"} has no ${ROLE_NAMES[role].toLowerCase()} setting.`}>
          <OptionGlyph role={role} />
          <span className="flex-1 truncate">{ROLE_NAMES[role]}</span>
          <span className="text-label text-faint">Not on this model</span>
        </MenuItem>
      ))}
      {issues.map((issue) => (
        <Fragment key={issue.kind === "model" ? "model" : issue.option}>
          <p className="flex items-start gap-2 px-2 py-1.5 text-label text-caution">
            <AlertCircleIcon className="mt-px size-3 shrink-0" />
            {issue.message}
          </p>
          {issue.kind === "model" && issue.instead ? (
            <MenuItem data-model-instead={issue.instead} onSelect={() => choice.replaceModel(issue)}>
              <ArrowRightIcon className="size-3.5 shrink-0" />
              <span className="flex-1 truncate">Use {modelName(choice, issue.instead)}</span>
            </MenuItem>
          ) : null}
        </Fragment>
      ))}
    </>
  )
}

function modelName(choice: Pick<ModelChoice, "models">, id: string) {
  return choice.models.find((model) => model.id === id)?.label ?? id
}

type OptionRole = NonNullable<ModelOption["role"]>

const ROLE_ORDER: readonly OptionRole[] = ["reasoning", "speed", "context", "plan"]

const ROLE_NAMES = {
  reasoning: "Effort",
  speed: "Fast",
  context: "Context window",
  plan: "Plan mode",
} satisfies Record<OptionRole, string>

const ROLE_KEYS = {
  reasoning: ["⌘", "⇧", "/"],
  speed: ["⌘", "⇧", "."],
} satisfies Partial<Record<OptionRole, string[]>>

function roleOrder(option: ModelOption) {
  return option.role ? ROLE_ORDER.indexOf(option.role) : ROLE_ORDER.length
}

/**
 * Effort and the fast lane where this harness offers them on other models
 * but not the selected one, so switching to such a model reads as the
 * control going away rather than the menu losing a row.
 */
function missingRoles(choice: ModelChoice): OptionRole[] {
  if (!choice.model) return []
  return ROLE_ORDER.filter(
    (role) =>
      role !== "context" && role !== "plan" &&
      choice.models.some((model) => model.options.some((option) => option.role === role)) &&
      !choice.options.some((option) => option.role === role)
  )
}

function optionName(option: ModelOption) {
  if (option.role === "speed" && !isSwitch(option)) return "Speed"
  return option.role ? ROLE_NAMES[option.role] : option.label
}

function SwitchOption({ picker, option }: { picker: ModelChoice; option: ModelOption }) {
  const current = picker.resolved.options[option.id]
  const on =
    current?.kind === "known" &&
    (option.kind === "boolean"
      ? current.value === true
      : option.booleanValues
        ? current.value === option.booleanValues.on
        : settingValueLabel(option, current.value) === "Fast")
  const next = (): SettingValue | undefined => {
    if (option.kind === "boolean") return !on
    if (option.booleanValues) return on ? option.booleanValues.off : option.booleanValues.on
    const values = option.values.map((choice) => choice.value)
    const index = values.findIndex((value) => current?.kind === "known" && value === current.value)
    return values[(index + 1) % values.length]
  }
  return (
    <MenuItem
      role="menuitemcheckbox"
      aria-checked={on}
      disabled={Boolean(option.disabledReason)}
      title={option.disabledReason ?? picker.source(current ?? { kind: "unknown" })}
      onSelect={(event) => {
        event.preventDefault()
        const value = next()
        if (value !== undefined) picker.chooseOption(option.id, value)
      }}
      className="group/option"
    >
      <OptionGlyph role={option.role} />
      <span className="flex-1 truncate">{optionName(option)}</span>
      {option.disabledReason ? (
        <span className="text-label text-faint">Not available</span>
      ) : (
        <RoleKeys role={option.role} />
      )}
      <SwitchMark on={on} />
    </MenuItem>
  )
}

/** Plan mode beside the model’s own options. */
function PlanModeRow({ view }: { view: ComposerSettingsView }) {
  const context = usePlanContext(view)
  const { control } = context
  if (control.kind === "none") return null
  return (
    <>
      <MenuSeparator />
      <MenuItem
        role="menuitemcheckbox"
        aria-checked={control.active}
        disabled={Boolean(control.locked)}
        title={control.locked ?? planDetail(context)}
        onSelect={(event) => {
          event.preventDefault()
          flipPlan(context)
        }}
        className="group/option"
      >
        <OptionGlyph role="plan" />
        <span className="flex-1 truncate">{ROLE_NAMES.plan}</span>
        <span className="opacity-0 transition-opacity duration-100 group-data-[highlighted]/option:opacity-100">
          <Keys keys={PLAN_KEYS} />
        </span>
        <SwitchMark on={control.active} />
      </MenuItem>
    </>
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

function SelectOption({ picker, option }: { picker: ModelChoice; option: ModelOption }) {
  if (option.kind !== "select") return null
  const current = picker.resolved.options[option.id]
  const value = current?.kind === "known" ? String(current.value) : ""
  return (
    <MenuSub>
      <MenuSubTrigger disabled={Boolean(option.disabledReason)} title={option.disabledReason} className="group/option">
        <OptionGlyph role={option.role} />
        <span className="flex-1 truncate">{optionName(option)}</span>
        <RoleKeys role={option.role} />
        <span className="truncate text-label text-faint">
          {current?.kind === "known" ? settingValueLabel(option, current.value) : "Not reported"}
        </span>
      </MenuSubTrigger>
      <MenuSubContent className="w-[14rem]">
        <MenuLabel>{option.label}</MenuLabel>
        <MenuRadioGroup
          value={value}
          onValueChange={(picked) => {
            const choice = option.values.find((entry) => String(entry.value) === picked)
            if (choice) picker.chooseOption(option.id, choice.value)
          }}
        >
          {option.values.map((choice) => (
            <MenuRadioItem key={choice.value} value={String(choice.value)} className="py-1.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate">{choice.label}</span>
                {choice.description ? (
                  <span className="block truncate text-label text-faint">{choice.description}</span>
                ) : null}
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <p className="px-2 pt-1 pb-1.5 text-label text-faint">
          {picker.source(current ?? { kind: "unknown" })}
        </p>
      </MenuSubContent>
    </MenuSub>
  )
}

const ROLE_GLYPHS = {
  reasoning: BrainIcon,
  speed: ZapIcon,
  context: RulerIcon,
  plan: NotebookPenIcon,
} satisfies Record<OptionRole, typeof ZapIcon>

function OptionGlyph({ role }: { role: ModelOption["role"] }) {
  const Glyph = role ? ROLE_GLYPHS[role] : SlidersHorizontalIcon
  return <Glyph aria-hidden className="size-3.5 shrink-0 text-faint" />
}

/** The role's shortcut, shown only on the highlighted row so the menu is not a wall of key caps. */
function RoleKeys({ role }: { role: ModelOption["role"] }) {
  const keys = role === "reasoning" || role === "speed" ? ROLE_KEYS[role] : undefined
  if (!keys) return null
  return (
    <span className="opacity-0 transition-opacity duration-100 group-data-[highlighted]/option:opacity-100">
      <Keys keys={keys} />
    </span>
  )
}

function SwitchMark({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-4 w-7 shrink-0 items-center rounded-full p-[2px] [transition:background-color_150ms_ease]",
        on ? "bg-foreground/80" : "bg-foreground/15"
      )}
    >
      <span
        className={cn(
          "block size-3 rounded-full bg-background [transition:transform_180ms_var(--ease-out)]",
          on ? "translate-x-3" : "translate-x-0"
        )}
      />
    </span>
  )
}

function useModelSearch(list: RefObject<HTMLDivElement | null>, search: RefObject<HTMLInputElement | null>, searchable: boolean) {
  // Type to search: a letter typed on any row goes to the search, ahead of the menu's own typeahead.
  useEffect(() => {
    const menu = list.current?.closest<HTMLElement>("[role=menu]")
    if (!searchable || !menu) return
    const redirect = (event: KeyboardEvent) => {
      const field = search.current
      if (!field || event.target === field || event.metaKey || event.ctrlKey || event.altKey) return
      const letter = event.key.length === 1 && event.key !== " "
      if (!letter && !(event.key === "Backspace" && field.value)) return
      event.stopPropagation()
      // Focus moves before the key's default action, so the letter lands in the field.
      field.focus()
    }
    // The pointer resting on the menu: Chromium repeats its last position as the rows move under it (a search
    // narrowing the list, the panel placed again), and Radix would move focus to the row beneath, or to the panel as
    // the pointer "leaves" a row, out of the field mid-word. Only a pointer that moved speaks for the person.
    const still = (event: PointerEvent) => {
      if (event.movementX === 0 && event.movementY === 0 && document.activeElement === search.current) event.stopPropagation()
    }
    menu.addEventListener("keydown", redirect, true)
    menu.addEventListener("pointermove", still, true)
    menu.addEventListener("pointerout", still, true)
    return () => {
      menu.removeEventListener("keydown", redirect, true)
      menu.removeEventListener("pointermove", still, true)
      menu.removeEventListener("pointerout", still, true)
    }
  }, [searchable, list, search])
}
