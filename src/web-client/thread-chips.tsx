import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { ArrowLeftRightIcon, CheckIcon, ChevronDownIcon, SearchIcon, ShieldAlertIcon, ShieldIcon } from "lucide-react"
import { toast } from "sonner"
import { errorMessage } from "@mako/host/contracts/error-message"
import type { LiveSessionMode } from "@mako/host/contracts/providers-acp"
import type { SettingValue } from "@mako/sessions/settings"
import { rankModels } from "@/components/composer/model-rank"
import { optionLabel } from "@/components/composer/settings-source"
import { useComposerSettings, type ComposerSettingsView } from "@/components/composer/use-composer-settings"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import { activeLiveAcp, useAcp } from "@/state/acp"
import { chooseComposerModel, chooseComposerOption, resolveComposerSettings, settingsTargetKey } from "@/state/composer-settings"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { accessInEffect, chooseAccess, orderedModes, readAccessChoices, type AccessChoices } from "./access"
import { switchedWords, type RecordedSwitch } from "./answered"
import { useWebClient } from "./client"
import { WebHarnessIcon } from "./harness-icon"
import { webHarnessLabel } from "./labels"
import { Sheet, SheetScroll } from "./sheet"
import { switchLiveMode, useSwitching } from "@/state/live-mode"
import { setComposerHarness } from "@/state/thread-tuning"
import { usePlaceHarnesses, useSwitchTo, type PlaceHarness } from "./harness-switch"
import { chipReading, effortControl, modeLabel, modeSummary, riskyMode, type SettingsReading } from "./thread-settings"

/** Past this many models the sheet offers a search, as the desk's picker does. */
const SEARCH_FROM = 8

/**
 * A Thread's model, effort and access in its composer, as the desktop's composer says them: the harness's mark, the
 * model and its effort in the control row (`chip`), and the access level in words on the status line under the box
 * (`access`), full access alone in the caution hue. Both open one sheet that changes any of it, the access row
 * already open when it's the access that was pressed.
 *
 * - The model and its effort are the desk's per-conversation choice (`composer-settings.ts`): kept for this Thread and
 *   sent with its next message, which switches the running Session to them, as the desk's composer does. A choice the
 *   harness can't take is put back at once, saying why.
 * - Access is the running Session's mode, changed on its owner now (`mako:live-mode`); Send waits while the change is
 *   on its way, so the next message runs under it. Refused, the line stays where the Session is and says why. Every new
 *   session's access is the account's choice (`access.ts`): offered under the Thread's, never changed by it.
 *
 * What each harness offers comes from its own catalog and ladder, so no harness has a branch here: a model without
 * effort has no effort control, a harness without a ladder no access row and nothing on the status line.
 */
export function ThreadChips({ conversation, harness, children }: { conversation: string; harness: string | undefined; children: (said: ChipsSaid) => ReactNode }) {
  return harness ? <ChipsOf conversation={conversation} harness={harness}>{children}</ChipsOf> : children({})
}

/** What the composer draws of a Thread's settings: the chip for its control row, the access for its status line. */
export interface ChipsSaid {
  chip?: ReactNode
  access?: ReactNode
}

function ChipsOf({ conversation, harness: own, children }: { conversation: string; harness: string; children: (said: ChipsSaid) => ReactNode }) {
  // The harness its next message goes on: its own, or another chosen here or by a move's fix (`useSwitchTo`).
  const switchTo = useSwitchTo(conversation)
  const harness = switchTo ?? own
  const view = useComposerSettings(harness)
  const [open, setOpen] = useState<"model" | "access" | undefined>(undefined)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const modes = useAcp((state) => (activeLiveAcp(state)?.key === conversation ? activeLiveAcp(state)?.session.modes : undefined))
  const current = useAcp((state) => (activeLiveAcp(state)?.key === conversation ? activeLiveAcp(state)?.session.currentMode : undefined))
  const switching = useSwitching((state) => state.pending.get(conversation))
  const shownMode = modes?.find((mode) => mode.id === (switching?.mode ?? current))
  const reading = readingOf(view)
  const said = chipReading(reading, shownMode)
  const opens = (which: "model" | "access") => (event: React.MouseEvent<HTMLElement>) => {
    setAnchor(event.currentTarget)
    setOpen(which)
  }
  const chip = (
    <button
      type="button"
      aria-label={said.spoken}
      aria-haspopup="dialog"
      aria-expanded={open !== undefined}
      data-thread-chip="settings"
      data-thread-chip-harness={harness}
      data-thread-chip-switch={switchTo ? true : undefined}
      className="web-chip web-chip-shrinks web-settings-chip"
      onClick={opens("model")}
    >
      <WebHarnessIcon harness={harness} className="size-3.5 shrink-0" />
      <span className="truncate font-semibold text-foreground">{said.model}</span>
      {said.effort ? <span className="web-settings-chip-effort">{said.effort}</span> : null}
      <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-50" />
    </button>
  )
  const access = (
    <>
      {shownMode && !switchTo ? (
        <button
          type="button"
          aria-label={`Access: ${modeLabel(shownMode)}`}
          aria-haspopup="dialog"
          data-thread-chip="access"
          data-access={shownMode.access ?? shownMode.id}
          className="web-chip"
          onClick={opens("access")}
        >
          {switching ? <Spinner aria-hidden className="size-3 shrink-0" /> : said.risky ? <ShieldAlertIcon aria-hidden data-risky-mark className="size-3 shrink-0" /> : <ShieldIcon aria-hidden className="size-3 shrink-0" />}
          <span className="truncate">{modeLabel(shownMode)}</span>
        </button>
      ) : null}
      <SettingsSheet anchor={anchor} open={open !== undefined} accessFirst={open === "access"} onDismiss={() => setOpen(undefined)} view={view} reading={reading} conversation={conversation} harness={harness} own={own} modes={switchTo ? undefined : modes} current={switching?.mode ?? current ?? undefined} switching={Boolean(switching)} />
    </>
  )
  return children({ chip, access })
}

function readingOf(view: ComposerSettingsView): SettingsReading {
  return { models: view.profile?.models ?? [], model: view.model, modelLabel: view.modelLabel, options: view.options, resolved: view.resolved }
}

/** A switch refused, said where it was asked: nothing changed, so the transcript has nothing to keep of it. */
function refused(what: string, why: string): void {
  toast.error(switchedWords({ what, refused: true }), { description: why })
}

/**
 * Where the model, its effort or the access changed after a turn, as the Session's record keeps it (`recordedSwitches`):
 * one line each, at the end of that turn, in the chip's own words.
 */
export function SwitchLines({ harness, switches }: { harness: string; switches: readonly RecordedSwitch[] }) {
  const view = useComposerSettings(harness)
  const modes = useAcp((state) => activeLiveAcp(state)?.session.modes)
  const lines = switches.flatMap((each): { key: string; what: string }[] => {
    if (each.kind === "model") return [{ key: `model:${each.model}`, what: view.profile?.models.find((model) => model.id === each.model)?.label ?? each.model }]
    if (each.kind === "mode") {
      const mode = modes?.find((candidate) => candidate.id === each.mode)
      return mode ? [{ key: `mode:${each.mode}`, what: modeLabel(mode) }] : []
    }
    const option = view.options.find((candidate) => candidate.id === each.option)
    return option ? [{ key: `option:${each.option}`, what: optionLabel(option, { kind: "known", value: each.value, source: "override" }) }] : []
  })
  return lines.map(({ key, what }) => (
    <p key={key} data-switched={key} className="web-answered">
      <ArrowLeftRightIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{switchedWords({ what, refused: false })}</span>
    </p>
  ))
}

/**
 * Makes a model or effort choice for this Thread, as the desk's composer does; one the harness refuses (an unavailable
 * model, an option it doesn't take) is put back as it was, saying why.
 */
function chooseSetting(view: ComposerSettingsView, choose: () => void, said: string): void {
  const key = settingsTargetKey(view.target)
  const before = prefsStore.get().settingsOverrides[key]
  choose()
  const issues = resolveComposerSettings(view.target).issues
  if (issues.length) {
    const overrides = { ...prefsStore.get().settingsOverrides }
    if (before) overrides[key] = before
    else delete overrides[key]
    setPref("settingsOverrides", overrides)
    refused(said, issues.map((issue) => issue.message).join(" "))
  }
}

interface SheetProps {
  anchor: HTMLElement | null
  open: boolean
  /** Opened from the access on the status line: its row is open from the start. */
  accessFirst: boolean
  onDismiss: () => void
  view: ComposerSettingsView
  reading: SettingsReading
  conversation: string
  /** The harness its next message goes on, whose models are listed. */
  harness: string
  /** The harness the Thread is on now. */
  own: string
  modes: readonly LiveSessionMode[] | undefined
  current: string | undefined
  switching: boolean
}

/**
 * The one sheet: the harness's models by name, the chosen one's effort under them, and the Session's access as the
 * last row, opened in place. It stays open while choices are made, each taking effect as it's tapped; a drag down, a
 * tap outside or Back closes it.
 */
function SettingsSheet({ anchor, open, accessFirst, onDismiss, view, reading, conversation, harness, own, modes, current, switching }: SheetProps) {
  const [accessOpen, setAccessOpen] = useState(false)
  const [query, setQuery] = useState("")
  // Each opening starts as the sheet first did, no search, the access row open only when the access was pressed.
  const [opened, setOpened] = useState(open)
  if (opened !== open) {
    setOpened(open)
    if (open) {
      setAccessOpen(accessFirst)
      setQuery("")
    }
  }
  const list = useRef<HTMLDivElement>(null)
  // The harness is asked for its models again each time the sheet opens, not each time the view changes.
  const refresh = useRef(view.refresh)
  useEffect(() => {
    refresh.current = view.refresh
  })
  useEffect(() => {
    if (open) void refresh.current().catch(() => undefined)
  }, [open])
  // Opened on a long list, the chosen model is in the middle of it.
  useLayoutEffect(() => {
    const row = open ? list.current?.querySelector<HTMLElement>("[aria-checked='true']") : null
    const scroller = row?.closest<HTMLElement>("[data-sheet-scroll]")
    if (!row || !scroller) return
    const at = row.getBoundingClientRect()
    const shown = scroller.getBoundingClientRect()
    if (at.top >= shown.top && at.bottom <= shown.bottom) return
    scroller.scrollTop += at.top - shown.top - (shown.height - at.height) / 2
  }, [open])
  const name = webHarnessLabel(harness)
  const harnesses = usePlaceHarnesses(conversation, own, open)
  return (
    <Sheet open={open} onDismiss={onDismiss} label="Model and access" anchor={anchor}>
      <div className="web-settings-head">
        <WebHarnessIcon harness={harness} className="size-4 shrink-0" />
        <h3 className="min-w-0 flex-1 truncate text-ui font-semibold">{name}</h3>
        <span className="shrink-0 text-label text-faint">{harness === own ? "Switches with your next message" : "Goes on here with your next message"}</span>
      </div>
      <HarnessRow harnesses={harnesses} harness={harness} own={own} />
      {reading.models.length > SEARCH_FROM ? (
        <label className="web-settings-search">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-faint" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${name} models`} aria-label={`Search ${name} models`} className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint" />
        </label>
      ) : null}
      <SheetScroll className="web-settings-models">
        <div ref={list} role="radiogroup" aria-label="Model">
          <ModelRows view={view} query={query} />
        </div>
      </SheetScroll>
      <div className="web-settings-foot">
        <EffortRow view={view} reading={reading} />
        {modes?.length ? <AccessRow open={accessOpen} onToggle={() => setAccessOpen((was) => !was)} onChosen={() => setAccessOpen(false)} conversation={conversation} harness={harness} modes={modes} current={current} switching={switching} sheetOpen={open} /> : null}
      </div>
    </Sheet>
  )
}

/**
 * The harnesses where the Thread runs, as the desk's picker lists them beside its models: the one it's on first, then
 * each other one that place has installed. Tapping another makes it the composer's (`setComposerHarness`, the desk's own
 * choice): the Thread's next message goes on there with its whole conversation, and its models are listed below. One
 * installed and not signed in there is listed and can't be chosen. Nothing shows while the place offers only its own.
 */
function HarnessRow({ harnesses, harness, own }: { harnesses: readonly PlaceHarness[] | undefined; harness: string; own: string }) {
  if (!harnesses || harnesses.length < 2) return null
  return (
    <div className="web-scroll web-fade-x flex shrink-0 gap-1.5 overflow-x-auto px-4 pb-3" role="radiogroup" aria-label="Harness" data-harness-row>
      {harnesses.map((each) => (
        <button
          key={each.harness}
          type="button"
          role="radio"
          aria-checked={each.harness === harness}
          disabled={!each.ready}
          data-harness={each.harness}
          title={each.ready ? undefined : `${webHarnessLabel(each.harness)} isn't signed in there`}
          onClick={() => setComposerHarness(each.harness)}
          className="web-chip web-chip-tab"
        >
          <WebHarnessIcon harness={each.harness} className="size-4" />
          {webHarnessLabel(each.harness)}
          {each.harness === own && harness !== own ? <span className="text-faint">· now</span> : null}
        </button>
      ))}
    </div>
  )
}

function ModelRows({ view, query }: { view: ComposerSettingsView; query: string }) {
  const harness = view.target.harness
  const favorites = usePrefs((prefs) => prefs.favoriteModels)
  const catalog = view.profile?.models
  const models = useMemo(() => rankModels(catalog ?? [], query, favorites, harness), [catalog, query, favorites, harness])
  const reading = !view.profile || view.profile.pending
  if (reading && !models.length)
    return (
      <p role="status" className="web-settings-quiet">
        <Spinner className="size-3.5" />
        Reading {webHarnessLabel(harness)}'s models…
      </p>
    )
  if (view.error && !models.length) return <p className="web-settings-quiet">{view.error}</p>
  if (!models.length) return <p className="web-settings-quiet">{query ? "No models match." : `${webHarnessLabel(harness)} reported no models.`}</p>
  return models.map((model) => {
    const chosen = view.model?.id === model.id
    const note = model.unavailable ?? model.description
    return (
      <button
        key={model.id}
        type="button"
        role="radio"
        aria-checked={chosen}
        data-model={model.id}
        disabled={Boolean(model.unavailable)}
        className="web-choice web-settings-model"
        onClick={() => {
          if (!chosen) chooseSetting(view, () => chooseComposerModel(view.target, model.id), model.label)
        }}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate", chosen && "font-medium")}>{model.label}</span>
          {note ? <span className="truncate text-label text-faint">{note}</span> : null}
        </span>
        <CheckIcon aria-hidden className={cn("size-[18px] shrink-0", !chosen && "invisible")} />
      </button>
    )
  })
}

/**
 * The chosen model's effort as one segmented control of the levels it offers. A model without effort, in a harness
 * whose other models have it, says so in the control's place; a harness without any draws nothing.
 */
function EffortRow({ view, reading }: { view: ComposerSettingsView; reading: SettingsReading }) {
  const control = effortControl(reading)
  if (control.kind === "none") return null
  return (
    <section className="web-settings-effort" aria-label="Effort" data-effort={control.kind}>
      <h4 className="web-settings-label">Effort</h4>
      {control.kind === "choose" ? (
        <Segmented
          label="Effort"
          choices={control.choices}
          current={control.current}
          onChoose={(value) => chooseSetting(view, () => chooseComposerOption(view.target, control.option.id, value), optionLabel(control.option, { kind: "known", value, source: "override" }))}
        />
      ) : (
        <p className="web-settings-effort-note">
          {control.kind === "absent" ? `${control.model} has no effort setting` : [control.label ?? "Not reported", control.reason].filter(Boolean).join(" · ")}
        </p>
      )}
    </section>
  )
}

/**
 * Choices side by side, the chosen one raised on a thumb that slides to the next one tapped, as iOS draws a segmented
 * control. The thumb is placed from the chosen segment's own box, so segments keep their words' widths.
 */
function Segmented({ label, choices, current, onChoose }: { label: string; choices: readonly { value: SettingValue; label: string }[]; current: SettingValue | undefined; onChoose: (value: SettingValue) => void }) {
  const track = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const index = choices.findIndex((choice) => choice.value === current)
  const placed = useRef(false)
  useLayoutEffect(() => {
    const segment = track.current?.querySelectorAll<HTMLElement>("[role='radio']")[index]
    const mark = thumb.current
    if (!mark) return
    if (!segment) {
      mark.style.opacity = "0"
      return
    }
    // The first placement is where it is; every later one slides there.
    mark.style.transitionDuration = placed.current ? "" : "0ms"
    mark.style.opacity = "1"
    mark.style.width = `${segment.offsetWidth}px`
    mark.style.transform = `translate3d(${segment.offsetLeft}px, 0, 0)`
    placed.current = true
  }, [index, choices])
  return (
    <div ref={track} role="radiogroup" aria-label={label} className="web-segmented">
      <span ref={thumb} aria-hidden className="web-segmented-thumb" />
      {choices.map((choice) => (
        <button
          key={String(choice.value)}
          type="button"
          role="radio"
          aria-checked={choice.value === current}
          data-value={String(choice.value)}
          className="web-segment"
          onClick={() => {
            if (choice.value !== current) onChoose(choice.value)
          }}
        >
          {choice.label}
        </button>
      ))}
    </div>
  )
}

/** Changes the running Session's access on its owner now; a refusal says why where it was asked. */
async function switchAccess(conversation: string, mode: LiveSessionMode): Promise<void> {
  const change = await switchLiveMode(conversation, mode.id)
  if (change.kind === "refused") refused(modeLabel(mode), change.reason)
}

/**
 * The Session's access as one row saying what it allows; tapped, the other levels open under it, each with its own
 * sentence, and under them what new sessions of this harness start in, on every device.
 */
function AccessRow({ open, onToggle, onChosen, conversation, harness, modes, current, switching, sheetOpen }: { open: boolean; onToggle: () => void; onChosen: () => void; conversation: string; harness: string; modes: readonly LiveSessionMode[]; current: string | undefined; switching: boolean; sheetOpen: boolean }) {
  const shown = modes.find((mode) => mode.id === current)
  const others = orderedModes(modes).filter((mode) => mode.id !== current)
  const summary = shown ? modeSummary(shown) : "This session hasn't said."
  const said = (
    <>
      <AccessMark mode={shown} switching={switching} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium">{shown ? modeLabel(shown) : "Access"}</span>
        {summary ? <span className="line-clamp-2 text-label text-faint">{summary}</span> : null}
      </span>
    </>
  )
  // A harness with one level has nothing to open: the row only says it.
  if (!others.length)
    return (
      <section className="web-settings-access" aria-label="Access">
        <div data-access-row className="web-choice web-settings-access-row">
          {said}
        </div>
      </section>
    )
  return (
    <section className="web-settings-access" aria-label="Access" data-open={open || undefined}>
      <button type="button" aria-expanded={open} data-access-row className="web-choice web-settings-access-row" onClick={onToggle}>
        {said}
        <ChevronDownIcon aria-hidden className="web-settings-access-chevron size-4 shrink-0 text-faint" />
      </button>
      <div className="web-settings-access-more" inert={!open}>
        <div className="min-h-0 overflow-hidden">
          {others.map((mode) => (
            <button
              key={mode.id}
              type="button"
              data-access-mode={mode.id}
              className="web-choice web-settings-access-row"
              onClick={() => {
                onChosen()
                void switchAccess(conversation, mode)
              }}
            >
              <AccessMark mode={mode} switching={false} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{modeLabel(mode)}</span>
                {modeSummary(mode) ? <span className="line-clamp-2 text-label text-faint">{modeSummary(mode)}</span> : null}
              </span>
            </button>
          ))}
          <NewSessions harness={harness} modes={modes} thread={shown} asked={sheetOpen && open} />
        </div>
      </div>
    </section>
  )
}

function AccessMark({ mode, switching }: { mode: LiveSessionMode | undefined; switching: boolean }) {
  if (switching) return <Spinner aria-hidden className="size-[18px] shrink-0" />
  return riskyMode(mode) ? <ShieldAlertIcon aria-hidden className="size-[18px] shrink-0 text-caution" /> : <ShieldIcon aria-hidden className="size-[18px] shrink-0 text-muted-foreground" />
}

/** What every new session of this harness starts in, as the account keeps it, and making this Session's that. */
function NewSessions({ harness, modes, thread, asked }: { harness: string; modes: readonly LiveSessionMode[]; thread: LiveSessionMode | undefined; asked: boolean }) {
  const client = useWebClient()
  const name = webHarnessLabel(harness)
  const [choices, setChoices] = useState<AccessChoices | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!asked) return
    let alive = true
    readAccessChoices(client.gateway).then(
      (found) => alive && setChoices(found ?? {}),
      () => alive && setChoices({})
    )
    return () => {
      alive = false
    }
  }, [asked, client])
  const forNew = choices ? accessInEffect(harness, choices, { modes }) : undefined
  return (
    <div className="web-access-new" data-access-new>
      <p className="min-w-0 flex-1 text-label text-muted-foreground">
        New {name} sessions, on every device: <span className="text-foreground">{forNew ? forNew.label : "…"}</span>
      </p>
      {thread && thread.access !== "plan" && forNew && forNew.mode !== thread.id ? (
        <button
          type="button"
          disabled={saving}
          className="web-quiet-button h-9 shrink-0 px-3 text-label font-medium"
          onClick={async () => {
            setSaving(true)
            setFailure(undefined)
            try {
              setChoices(await chooseAccess(client.gateway, harness, thread))
            } catch (error) {
              setFailure(`Not changed: ${errorMessage({ error })}`)
            } finally {
              setSaving(false)
            }
          }}
        >
          {saving ? "Saving…" : `Use ${modeLabel(thread)}`}
        </button>
      ) : null}
      {failure ? <p role="alert" className="basis-full text-label text-negative">{failure}</p> : null}
    </div>
  )
}
