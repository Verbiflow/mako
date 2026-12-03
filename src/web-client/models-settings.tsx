import { useEffect, useMemo, useState } from "react"
import { ArrowDownIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, PlusIcon, XIcon } from "lucide-react"
import type { HarnessProfile } from "@mako/host/contracts/providers-acp"
import { harnessOrder } from "@mako/host/contracts/harness-defaults"
import { runOutOf, type FinChoicesReading, type RunOut } from "@mako/host/contracts/fin-tuning"
import { modelOrder, movedEntry, sameEntry, savedModelOrder, withPin, type ModelEntry } from "@mako/host/contracts/model-order"
import { modelByIdentity, type SettingsPreference } from "@mako/sessions/settings"
import { RUN_OUT_OPTIONS, RUN_OUT_TITLE, runOutWords } from "@/lib/run-out-words"
import { cn } from "@/lib/utils"
import { useAccountList } from "./account-list"
import { useWebPreferences, type WebPreferences } from "./account-preferences"
import { useWebClient } from "./client"
import { WebHarnessIcon } from "./harness-icon"
import { WEB_HARNESSES, webHarnessLabel } from "./labels"
import { places, startable, type Place } from "./places"
import { Group } from "./settings-rows"
import { Sheet, SheetScroll } from "./sheet"
import { macCall } from "./start"
import type { MacCall } from "./fins"

type Mac = Extract<Place, { kind: "mac" }>
type Defaults = Record<string, SettingsPreference>

/**
 * Settings › Models on the phone and the web: Your models (`contracts/model-order.ts`), the list the desk's Settings ›
 * Models shows, read from the account and changed there, with when a model runs out under it. A Mac that's on says
 * which harnesses are signed in and what each offers; with none on, the list is the account's as it stands.
 */
export function ModelsSettings() {
  const client = useWebClient()
  const list = useAccountList((state) => state)
  const mac = places(list, false).find((place): place is Mac => place.kind === "mac" && startable(place))
  const deviceId = mac?.deviceId
  const call = useMemo(
    () => (deviceId ? <Result,>(channel: string, args: readonly unknown[]) => macCall<Result>(client.gateway, client.deviceId, deviceId, channel, args) : undefined),
    [client, deviceId]
  )
  return <ModelsGroup {...(call && { call })} preferences={client.preferences} />
}

/**
 * Your models from the account, each change written there; a Mac that's on (`call`) says which harnesses are signed
 * in, what each offers and, until the account holds one, when a model runs out.
 */
export function ModelsGroup({ call, preferences }: { call?: MacCall; preferences: Pick<WebPreferences, "set"> }) {
  const account = useWebPreferences((state) => state)
  const [profiles, setProfiles] = useState<Record<string, HarnessProfile>>({})
  const [reading, setReading] = useState<FinChoicesReading | undefined>(undefined)
  const [open, setOpen] = useState<ModelEntry | "add" | undefined>(undefined)

  useEffect(() => {
    if (!call) return
    let current = true
    for (const harness of WEB_HARNESSES)
      void call<HarnessProfile>("mako:harness-tuning", [harness, undefined, false]).then(
        (profile) => current && setProfiles((held) => ({ ...held, [harness]: profile })),
        () => undefined
      )
    void call<FinChoicesReading>("mako:fin-defaults", []).then((found) => current && setReading(found), () => undefined)
    return () => {
      current = false
    }
  }, [call])

  const { values, held } = account
  const yours = useMemo(() => modelOrder(values["models.order"], harnessOrder(values.harnessOrder ?? [], WEB_HARNESSES)), [values])
  const defaults: Defaults = values["models.defaults"] ?? {}
  // With a Mac on, a harness it read as not signed in waits out of sight; one it hasn't answered for yet shows.
  const shown = yours.filter((entry) => !call || !profiles[entry.harness] || profiles[entry.harness]!.available)
  const away = call ? WEB_HARNESSES.filter((harness) => profiles[harness] && !profiles[harness]!.available) : []
  const runOut: RunOut = held.has("limits.onRunOut") || held.has("fins.moveOnLimit") ? runOutOf(values["limits.onRunOut"], values["fins.moveOnLimit"]).choice : (reading?.onRunOut ?? "ask")

  const save = (next: readonly ModelEntry[]) => {
    const kept = savedModelOrder(next, WEB_HARNESSES)
    void preferences.set("harnessOrder", kept.harnessOrder)
    void preferences.set("models.order", kept.models)
  }
  const chooseDefault = (harness: string, model: string) => {
    const next = { ...defaults }
    // Mako's own recommendation is saved as none, so the harness keeps following it as newer models ship.
    if (profiles[harness]?.settings?.model === model) delete next[harness]
    else next[harness] = { source: "saved", settings: { model, options: defaults[harness]?.settings.model === model ? (defaults[harness]?.settings.options ?? {}) : {} } }
    void preferences.set("models.defaults", Object.keys(next).length ? next : null)
  }
  const setRunOut = (choice: RunOut) => {
    void preferences.set("limits.onRunOut", choice === "wait" ? "wait" : "ask")
    // Beside it, the switch builds before the choice read (`runOutOf`): off, so they hold work too.
    void preferences.set("fins.moveOnLimit", false)
  }
  const ready = shown.some((entry) => profiles[entry.harness]?.available)

  return (
    <>
      <Group
        title="Your models"
        footer={call ? footerWords(away) : "The order Mako picks them in, and what a limit offers you next. Turn on a Mac to see which are signed in."}
      >
        {shown.map((entry, at) => (
          <ModelRowButton key={`${entry.harness}:${entry.model ?? ""}`} entry={entry} place={at + 1} profile={profiles[entry.harness]} defaults={defaults} onOpen={() => setOpen(entry)} />
        ))}
        {ready ? (
          <button type="button" data-add-model onClick={() => setOpen("add")} className="web-row flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-muted-foreground">
            <PlusIcon className="size-4 shrink-0" />
            <span className="text-ui">Add a model</span>
          </button>
        ) : null}
      </Group>
      <Group title={RUN_OUT_TITLE} footer={runOutWords(runOut)}>
        <div role="radiogroup" aria-label={RUN_OUT_TITLE} data-run-out={runOut} className="flex flex-col py-1">
          {RUN_OUT_OPTIONS.map((option) => (
            <button key={option.value} type="button" role="radio" aria-checked={runOut === option.value} onClick={() => setRunOut(option.value)} className="web-choice mx-2">
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              <CheckIcon aria-hidden className={cn("size-4 shrink-0", runOut !== option.value && "invisible")} />
            </button>
          ))}
        </div>
      </Group>
      {open === "add" ? (
        <AddSheet profiles={profiles} harnesses={[...new Set(shown.map((entry) => entry.harness))]} onDismiss={() => setOpen(undefined)} onPin={(entry) => {
          // A harness's default is in the list already, as its own row.
          if (entryModel({ harness: entry.harness }, profiles[entry.harness], defaults) !== entry.model) save(withPin(yours, entry))
          setOpen(undefined)
        }} />
      ) : open ? (
        <RowSheet
          entry={open}
          profile={profiles[open.harness]}
          defaults={defaults}
          first={shown.findIndex((entry) => sameEntry(entry, open)) === 0}
          last={shown.findIndex((entry) => sameEntry(entry, open)) === shown.length - 1}
          onDismiss={() => setOpen(undefined)}
          onMove={(by) => {
            const at = shown.findIndex((entry) => sameEntry(entry, open))
            const to = shown[at + by]
            if (to) save(movedEntry(yours, yours.findIndex((entry) => sameEntry(entry, open)), yours.findIndex((entry) => sameEntry(entry, to))))
          }}
          onRemove={() => {
            save(yours.filter((entry) => !sameEntry(entry, open)))
            setOpen(undefined)
          }}
          onChoose={(model) => {
            if (open.model === undefined) chooseDefault(open.harness, model)
            else {
              const replaced = { harness: open.harness, model }
              const listed = yours.some((entry) => sameEntry(entry, replaced)) || entryModel({ harness: open.harness }, profiles[open.harness], defaults) === model
              save(listed ? yours.filter((entry) => !sameEntry(entry, open)) : yours.map((entry) => (sameEntry(entry, open) ? replaced : entry)))
              setOpen(listed ? undefined : replaced)
            }
          }}
        />
      ) : null}
    </>
  )
}

function footerWords(away: readonly string[]): string {
  const base = "The order Mako picks them in, and what a limit offers you next."
  if (!away.length) return base
  const names = away.map(webHarnessLabel)
  const listed = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  return `${base} ${listed} ${names.length === 1 ? "isn't" : "aren't"} signed in on your Mac.`
}

/** The model a row runs: its pinned one, else the person's default for its harness, else Mako's recommendation. */
function entryModel(entry: ModelEntry, profile: HarnessProfile | undefined, defaults: Defaults): string | undefined {
  return entry.model ?? defaults[entry.harness]?.settings.model ?? profile?.settings?.model
}

/** How a row reads: its model, and why it can't run, when it can't. */
interface RowWords {
  label: string
  problem?: string
}

function entryWords(entry: ModelEntry, profile: HarnessProfile | undefined, defaults: Defaults): RowWords {
  const id = entryModel(entry, profile, defaults)
  if (!profile) return { label: id ?? "Its default" }
  const model = modelByIdentity(profile.models, id)
  const label = model?.label ?? id ?? "Its own default"
  if (entry.model !== undefined && !model) return { label, problem: "No longer offered" }
  return model?.unavailable ? { label, problem: model.unavailable } : { label }
}

function ModelRowButton({ entry, place, profile, defaults, onOpen }: { entry: ModelEntry; place: number; profile: HarnessProfile | undefined; defaults: Defaults; onOpen: () => void }) {
  const words = entryWords(entry, profile, defaults)
  return (
    <button type="button" data-model-row={entry.model === undefined ? entry.harness : `${entry.harness}:${entry.model}`} onClick={onOpen} className="web-row flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left">
      <span className="tabular w-3 shrink-0 text-right text-label text-faint">{place}</span>
      <WebHarnessIcon harness={entry.harness} className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui">{webHarnessLabel(entry.harness)}</span>
        <span className={cn("block truncate text-label", words.problem ? "text-caution" : "text-faint")}>{words.problem ? `${words.label} · ${words.problem}` : words.label}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-faint" />
    </button>
  )
}

function RowSheet({ entry, profile, defaults, first, last, onDismiss, onMove, onRemove, onChoose }: {
  entry: ModelEntry
  profile: HarnessProfile | undefined
  defaults: Defaults
  first: boolean
  last: boolean
  onDismiss: () => void
  onMove: (by: -1 | 1) => void
  onRemove: () => void
  onChoose: (model: string) => void
}) {
  const label = webHarnessLabel(entry.harness)
  const selected = modelByIdentity(profile?.models ?? [], entryModel(entry, profile, defaults))?.id
  const models = (profile?.models ?? []).filter((model) => !model.unavailable)
  return (
    <Sheet open onDismiss={onDismiss} label={label} tall>
      <h3 className="web-sheet-title">{label}</h3>
      <SheetScroll className="flex flex-col gap-3 px-2 pb-[calc(env(safe-area-inset-bottom)+12px)]">
        <div className="flex flex-col">
          <button type="button" disabled={first} onClick={() => onMove(-1)} className="web-choice disabled:opacity-40">
            <ArrowUpIcon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Move up</span>
          </button>
          <button type="button" disabled={last} onClick={() => onMove(1)} className="web-choice disabled:opacity-40">
            <ArrowDownIcon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Move down</span>
          </button>
          {entry.model !== undefined ? (
            <button type="button" onClick={onRemove} className="web-choice">
              <XIcon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">Remove from your models</span>
            </button>
          ) : null}
        </div>
        {models.length ? (
          <div className="flex flex-col">
            <p className="px-2 pb-1 text-label font-medium text-faint">{entry.model === undefined ? `What ${label} starts on` : "Model"}</p>
            {models.map((model) => (
              <button key={model.id} type="button" aria-pressed={selected === model.id} onClick={() => onChoose(model.id)} className="web-choice">
                <span className="min-w-0 flex-1 truncate">{model.label}</span>
                <CheckIcon aria-hidden className={cn("size-4 shrink-0", selected !== model.id && "invisible")} />
              </button>
            ))}
          </div>
        ) : (
          <p className="px-2 text-label text-faint">Turn on a Mac to choose from what it can run.</p>
        )}
      </SheetScroll>
    </Sheet>
  )
}

function AddSheet({ profiles, harnesses, onDismiss, onPin }: { profiles: Record<string, HarnessProfile>; harnesses: readonly string[]; onDismiss: () => void; onPin: (entry: { harness: string; model: string }) => void }) {
  const ready = harnesses.filter((harness) => profiles[harness]?.available)
  return (
    <Sheet open onDismiss={onDismiss} label="Add a model" tall>
      <h3 className="web-sheet-title">Add a model</h3>
      <SheetScroll className="flex flex-col gap-3 px-2 pb-[calc(env(safe-area-inset-bottom)+12px)]">
        {ready.map((harness) => (
          <div key={harness} className="flex flex-col">
            <p className="flex items-center gap-2 px-2 pb-1 text-label font-medium text-faint">
              <WebHarnessIcon harness={harness} className="size-3.5" />
              {webHarnessLabel(harness)}
            </p>
            {profiles[harness]!.models.filter((model) => !model.unavailable).map((model) => (
              <button key={model.id} type="button" onClick={() => onPin({ harness, model: model.id })} className="web-choice">
                <span className="min-w-0 flex-1 truncate">{model.label}</span>
              </button>
            ))}
          </div>
        ))}
      </SheetScroll>
    </Sheet>
  )
}
