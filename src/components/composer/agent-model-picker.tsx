import { useHarnessIdentity } from "@/lib/harness-label"
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  BrainIcon,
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
  chooseComposerOption,
  replaceUnusableModel,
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
import { accounts, usageKey, useAccounts } from "@/state/accounts"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { accountIdentity } from "@/lib/account-identity"
import type { AccountConfirmation } from "@mako/host/contracts/execution-context"
import { usePrefs } from "@/state/prefs"
import { profileUnread, providerProfileKey, providers, useProviders } from "@/state/providers"
import { shallowEqual } from "@/state/store"
import { setComposerHarness } from "@/state/threads"
import { formatTokens } from "@/lib/format"
import { rankModels } from "./model-rank"
import { cn } from "@/lib/utils"
import { missingHarness } from "@/lib/harness-install"
import { installHarness } from "@/state/harness-install"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { toast } from "sonner"
import type { HarnessModel, HarnessProfile } from "@/lib/types"
import { settingSourceLabel, settingValueLabel } from "./settings-source"
import { useComposerSettings, type ComposerSettingsView } from "./use-composer-settings"
import { flipPlan, PLAN_KEYS, planDetail } from "./plan-actions"
import { usePlanContext } from "@/state/plan-mode"
import { ActivityMark } from "@/components/ui/activity-mark"
import { Shimmer } from "@/components/ui/shimmer"
import { Skeleton } from "@/components/ui/skeleton"

/**
 * Harness, model, reasoning and speed in one control.
 *
 * The chip reads what the next turn runs on: the harness's mark, the model
 * and its reasoning, and a bolt while the fast lane is on. Opening it puts
 * your models first (Settings › Models, the first five a chord away), then
 * every harness with its models a hover away, then the selected model's own
 * options. Choosing a
 * model in another harness moves the conversation there on send, exactly as
 * choosing the harness alone did when these were three controls.
 */
export function AgentModelPicker({ view }: { view: ComposerSettingsView }) {
  const [open, setOpen] = useState(false)
  const harness = view.target.harness
  const issues = view.resolved.issues

  return (
    <Menu
      open={open}
      modal={false}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          // Opening the picker is the person asking what each harness lists now.
          void providers.askShown(view.target.cwd)
          void view.refresh().catch(() => {})
        }
      }}
    >
      <MenuTrigger asChild>
        <button
          type="button"
          data-model-picker
          data-harness={harness}
          aria-label={`Model: ${view.modelLabel}`}
          title={issues.length ? issues.map((issue) => issue.message).join(" ") : undefined}
          className={cn(
            "pressable no-drag flex h-7 max-w-[22rem] min-w-0 items-center gap-1.5 px-2",
            "text-ui font-medium text-foreground/85",
            "[transition:transform_var(--duration-press)_var(--ease-out),background-color_120ms_ease]",
            "hover:bg-fill-hover data-[state=open]:bg-fill-selected"
          )}
        >
          <HarnessIcon harness={harness} tinted={false} className="size-3.5 text-muted-foreground" />
          <ModelSummary choice={composerChoice(view)} label={view.modelLabel} />
          <ChevronDownIcon className="size-3 shrink-0 text-faint/70" />
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start" className="w-[20rem]">
        <YourModelRows view={view} />
        <MenuSeparator />
        <HarnessRows view={view} />
        <ModelOptionRows choice={composerChoice(view)} />
        <PlanModeRow view={view} />
        <AccountRow harness={harness} />
        <MenuSeparator />
        <MenuItem
          onSelect={() =>
            window.dispatchEvent(new CustomEvent("mako:settings", { detail: "models" }))
          }
          className="text-muted-foreground"
        >
          <Settings2Icon className="size-3.5 shrink-0" />
          <span className="flex-1">Edit your models</span>
        </MenuItem>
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
export function ModelSummary({ choice, label }: { choice: ModelChoice; label: string }) {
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

/** Pick `model` in `harness`, retargeting the composer when the harness changes. */
function chooseHarnessModel(view: ComposerSettingsView, harness: string, model: string) {
  if (harness !== view.target.harness) setComposerHarness(harness)
  chooseComposerModel(
    harness === view.target.harness
      ? view.target
      : { kind: "new", harness, cwd: view.target.cwd },
    model
  )
}

/* --------------------------------------------------------- your models */

function YourModelRows({ view }: { view: ComposerSettingsView }) {
  const rows = useModelRows()
  const list = useModelOrder()
  const current = view.model?.id
  const harness = view.target.harness
  const listed = current ? listedModel(list, harness, current) : undefined
  return (
    <>
      <MenuLabel>Your models</MenuLabel>
      {rows.map((row) => (
        <YourModelRow
          key={`${row.entry.harness}:${row.entry.model ?? ""}`}
          row={row}
          cwd={view.target.cwd}
          current={row.entry.harness === harness ? current : undefined}
          effort={row.entry.harness === harness ? currentEffort(view) : undefined}
          onChoose={() => {
            const ready = readyModel(row.entry, view.target.cwd)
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
  row,
  cwd,
  current,
  effort,
  onChoose,
}: {
  row: ListedRow
  cwd: string
  /** The composer's model, when it's on this row's harness. */
  current: string | undefined
  effort?: string
  onChoose(): void
}) {
  useHarnessIdentity()
  const { entry, slot } = row
  const profile = useProviders((state) => state.contexts[providerProfileKey(entry.harness, cwd)] ?? state.profiles[entry.harness])
  const availability = rowAvailability(entry, profile)
  const label = availability.label
  const active = current !== undefined && availability.kind === "ready" && availability.model === current
  return (
    <MenuItem onSelect={onChoose} title={availability.kind === "ready" ? undefined : availability.reason} className="group/listed">
      <HarnessIcon harness={entry.harness} className="size-3.5" />
      <span className={cn("min-w-0 truncate", active ? "font-medium text-foreground" : "text-foreground/90")}>
        {label}
      </span>
      <span className="min-w-0 flex-1 truncate text-label text-faint">
        {availability.kind === "ready" ? ((active && effort) || harnessLabel(entry.harness)) : availability.kind === "loading" ? "Checking…" : "Unavailable"}
      </span>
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

function HarnessRows({ view }: { view: ComposerSettingsView }) {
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

function HarnessRow({ harness, composer }: { harness: string; composer: ComposerSettingsView }) {
  useHarnessIdentity()
  const view = useComposerSettings(harness)
  const profile = view.profile
  const active = composer.target.harness === harness
  const updates = useProviders((state) => state.runtimeUpdates)
  const missing = missingHarness(updates, harness)
  if (missing?.install) {
    // Not installed: one click picks it and installs it. A new thread's composer takes the harness, so the line
    // above it follows the install through to signing in; a conversation on screen keeps its own, so the outcome is
    // said once it's known.
    const install = async () => {
      const label = harnessLabel(harness)
      setComposerHarness(harness)
      if (composer.target.kind === "new") {
        await installHarness(harness)
        return
      }
      const next = await installHarness(harness)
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
          {missing.installing ? <Shimmer text="Installing…" /> : missing.failure ? "Retry install" : "Install"}
        </span>
      </MenuItem>
    )
  }
  if (profile && !profile.pending && !profile.available) {
    return (
      <MenuItem
        onSelect={() =>
          window.dispatchEvent(new CustomEvent("mako:settings", { detail: "agents" }))
        }
      >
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
        <span className="min-w-0 flex-1 truncate text-right text-label text-faint">
          {profileUnread(profile)
            ? "Checking…"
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
  composer: ComposerSettingsView
}) {
  const harness = view.target.harness
  return (
    <>
      <ModelList
        harness={harness}
        profile={view.profile}
        failure={view.error}
        selected={active ? view.model?.id : undefined}
        onChoose={(model) => chooseHarnessModel(composer, harness, model)}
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
  selected,
  named = true,
  onChoose,
}: {
  harness: string
  profile: HarnessProfile | undefined
  failure?: string
  selected: string | undefined
  /** Heads a short list with the harness's name; off where the menu already says whose models these are. */
  named?: boolean
  onChoose(model: string): void
}) {
  useHarnessIdentity()
  const [query, setQuery] = useState("")
  const favorites = usePrefs((prefs) => prefs.favoriteModels)
  const yours = useModelOrder()
  const models = useMemo(
    () => rankModels(profile?.models ?? [], query, favorites, harness),
    [favorites, harness, profile?.models, query]
  )
  const searchable = (profile?.models.length ?? 0) > 8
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
  }, [searchable])

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]:not([data-disabled])") ?? [])]
  return (
    <>
      {searchable ? (
        <div className="shrink-0 px-1 pt-1 pb-1.5">
          <input
            ref={search}
            value={query}
            aria-label={`Search ${harnessLabel(harness)} models`}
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
            className="h-7 w-full bg-raised px-2 text-ui placeholder:text-faint focus:outline-none"
          />
        </div>
      ) : named ? (
        <MenuLabel>{harnessLabel(harness)}</MenuLabel>
      ) : null}
      {failure ? <p className="px-2 pb-1.5 text-label text-caution">{failure}</p> : null}
      <div ref={list} data-model-list="" style={floor ? { minHeight: floor } : undefined} className="max-h-[22rem] min-h-16 overflow-y-auto overscroll-contain">
        {models.map((model) => {
          const listed = listedModel(yours, harness, model.id)
          return (
            <ModelRow
              key={model.id}
              model={model}
              harness={harness}
              selected={selected === model.id}
              listed={listed}
              onChoose={() => onChoose(model.id)}
              onPin={() => (listed === "pinned" ? unpinModel({ harness, model: model.id }) : pinModel(harness, model.id))}
            />
          )
        })}
        {!profileUnread(profile) && models.length === 0 ? (
          <p className="px-2 py-4 text-center text-ui text-faint">
            {query ? "No models match." : "This harness reported no models."}
          </p>
        ) : null}
        {profileUnread(profile) ? (
          <div role="status" className="px-2 py-1.5">
            <p className="flex h-7 items-center gap-2 text-ui">
              <ActivityMark state="connecting" size={20} />
              <Shimmer text={`Asking ${harnessLabel(harness)} for its models…`} />
            </p>
            {models.length === 0 ? (
              <div className="skeleton-rows flex flex-col">
                {["w-28", "w-36", "w-24", "w-32"].map((width) => (
                  <div key={width} className="flex h-8 items-center gap-2.5 pl-7">
                    <Skeleton className={`h-2.5 ${width}`} />
                    <Skeleton className="ml-auto h-2 w-8 opacity-60" />
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  )
}

function ModelRow({
  model,
  harness,
  selected,
  listed,
  onChoose,
  onPin,
}: {
  model: HarnessModel
  harness: string
  selected: boolean
  listed: "pinned" | "default" | undefined
  onChoose(): void
  onPin(): void
}) {
  const pinned = listed !== undefined
  const note = model.unavailable ?? model.description
  return (
    <MenuItem
      role="menuitemradio"
      aria-checked={selected}
      onSelect={onChoose}
      disabled={Boolean(model.unavailable)}
      data-model-unavailable={model.unavailable ? "" : undefined}
      title={model.unavailable}
      className="group/model py-1.5"
    >
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate", selected ? "font-medium text-foreground" : "text-foreground/90")}>
          {model.label}
        </span>
        {note ? <span className="block truncate text-label text-faint">{note}</span> : null}
      </span>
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

/** Two-valued options read as a switch: on/off, or a provider's fast/standard pair. */
function isSwitch(option: ModelOption) {
  return option.kind === "boolean" || Boolean(option.booleanValues) || option.presentation === "toggle"
}

function optionName(option: ModelOption) {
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

/** Plan mode beside the model's own options; the composer shows it only while it is on. */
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

/**
 * The account this harness runs as, switchable here. Selection is global:
 * every session of the harness follows it, an idle one with its next message
 * and a busy one once its work ends. Shown only when there's a choice.
 */
function AccountRow({ harness }: { harness: string }) {
  useHarnessIdentity()
  const listed = useAccounts(
    (state) => state.accounts.filter((account) => account.harness === harness && !account.missing),
    shallowEqual
  )
  const selectable = useAccounts((state) =>
    state.providers.some((provider) => provider.provider === harness && provider.mode === "selectable")
  )
  const busy = useAccounts((state) => state.busy)
  const confirmation = useAcp((state) => {
    const live = activeLiveAcp(state)
    return live?.harness === harness ? live.session.executionContext?.confirmation : undefined
  })
  useEffect(() => { accounts.load() }, [])
  if (!selectable || listed.length < 2) return null
  const selected = listed.find((account) => account.active)
  const label = harnessLabel(harness)
  return (
    <>
      <MenuSeparator />
      <MenuSub>
        <MenuSubTrigger data-account-picker>
          <UserRoundIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="flex-1 truncate">Account</span>
          <span className="min-w-0 truncate text-label text-faint">
            {selected ? accountIdentity(selected) : "Not chosen"}
          </span>
        </MenuSubTrigger>
        <MenuSubContent className="w-[18rem]">
          <MenuLabel>{label} accounts</MenuLabel>
          <MenuRadioGroup
            value={selected?.name ?? ""}
            onValueChange={(name) => void accounts.select(harness, name)}
          >
            {listed.map((account) => {
              const switching = busy === usageKey(account.harness, account.name)
              return (
                <MenuRadioItem
                  key={account.name}
                  value={account.name}
                  disabled={Boolean(busy) || account.signedOut || account.removing}
                  title={account.removing ? "This account is being removed"
                    : account.signedOut ? "Signed out. Sign it in again in Settings › Agents." : undefined}
                  className="py-1.5"
                >
                  <span className="min-w-0 flex-1 truncate">{accountIdentity(account)}</span>
                  {switching ? <Shimmer text="Switching…" className="text-label" />
                    : account.removing ? <span className="text-label text-faint">Removing</span>
                      : account.signedOut ? <span className="text-label text-faint">Signed out</span> : null}
                </MenuRadioItem>
              )
            })}
          </MenuRadioGroup>
          <p className="px-2 pt-1 pb-1.5 text-label text-faint">
            {confirmationText(label, confirmation) ?? `Every ${label} session switches: idle ones with their next message, busy ones when their work ends.`}
          </p>
          <MenuItem
            onSelect={() => window.dispatchEvent(new CustomEvent("mako:settings", { detail: "agents" }))}
            className="text-muted-foreground"
          >
            <Settings2Icon className="size-3.5 shrink-0" />
            <span className="flex-1">Manage accounts</span>
          </MenuItem>
        </MenuSubContent>
      </MenuSub>
    </>
  )
}

function confirmationText(label: string, confirmation: AccountConfirmation | undefined): string | undefined {
  if (confirmation?.kind === "matches") return `${label} confirmed this session runs as ${confirmation.principal}.`
  if (confirmation?.kind === "differs") return `${label} reports ${confirmation.principal}, not ${confirmation.expected}.`
  if (confirmation?.kind === "unavailable")
    return `${label} doesn’t say which account it runs as, so Mako can’t confirm it. Every session still uses the one chosen here.`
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
