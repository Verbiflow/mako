import { usePreferenceScope } from "@/state/preference"
import { useEffect, useState, type DragEvent, type KeyboardEvent } from "react"
import { ChevronDownIcon, GripVerticalIcon, PlusIcon, XIcon } from "lucide-react"
import { ModelList } from "@/components/composer/agent-model-picker"
import { Action, Chip, Keys, ListCard } from "@/components/ui/kit"
import { Menu, MenuContent, MenuLabel, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@/components/ui/menu"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import type { HarnessProfile } from "@/lib/types"
import { loadHarnessOrder } from "@/state/harness-order"
import {
  changePinnedModel,
  hiddenHarnesses,
  moveModel,
  pinModel,
  rowAvailability,
  unpinModel,
  useModelOrder,
  useModelRows,
  type ModelRow,
} from "@/state/model-order"
import { useSetupAgent } from "@/state/project-setup"
import { openAccountRow } from "@/state/account-row"
import { providers, useProviders } from "@/state/providers"
import { HarnessDefaultPicker } from "./harness-default-picker"
import { RunOutRow } from "./run-out"
import { AutomaticMoves } from "./automatic-moves"
import { usePrefs } from "@/state/prefs"
import { openSettings } from "@/lib/open-settings"

const DRAG_TYPE = "application/x-mako-model"

/**
 * Settings › Models: Your models, the one list of what Mako runs in the order it picks them, with when a model runs
 * out under it. Accounts and connections are Accounts'.
 */
export function ModelsSection() {
  const scope = usePreferenceScope()
  useEffect(() => {
    void providers.loadListed()
    void loadHarnessOrder()
  }, [])
  return (
    <section aria-labelledby="your-models" className="@container flex flex-col gap-4">
      <YourModels key={scope.generation} />
      <div data-setting-row="routing" className="flex flex-col gap-4">
        <RunOutRow />
        <AutomaticMoves key={scope.generation} />
      </div>
    </section>
  )
}

function YourModels() {
  useHarnessIdentity()
  const { localScope } = usePreferenceScope()
  const rows = useModelRows()
  const list = useModelOrder()
  const profiles = useProviders((state) => state.profiles)
  const setup = useSetupAgent()?.harness
  const hidden = hiddenHarnesses(list, profiles)
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  const checking = list.some(({ harness }) => !profiles[harness])
  const scopeNote = !localScope
    ? "Checking account…"
    : localScope === "local"
      ? "Order, pins and defaults stay on this device while signed out."
      : "Order, pins and defaults follow your Mako account."

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="your-models" className="text-ui font-medium">Your models</h3>
        <AddModel profiles={profiles} harnesses={[...new Set(rows.map((row) => row.entry.harness))]} />
      </div>
      <p className="text-label leading-relaxed text-muted-foreground">
        {scopeNote} Available models depend on your sign-ins and connections on this device.
      </p>
      {rows.length ? (
        <ListCard className="px-1.5 py-1.5">
          <div role="list" aria-label="Your models">
            {rows.map((row, at) => (
              <YourModelRow
                key={`${row.entry.harness}:${row.entry.model ?? ""}`}
                row={row}
                profile={profiles[row.entry.harness]}
                setup={setup === row.entry.harness && row.entry.model === undefined}
                dragging={dragging === row.index}
                drop={over === at && dragging !== null && dragging !== row.index ? (dragging > row.index ? "above" : "below") : undefined}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = "move"
                  event.dataTransfer.setData(DRAG_TYPE, String(row.index))
                  setDragging(row.index)
                }}
                onDragEnd={() => {
                  setDragging(null)
                  setOver(null)
                }}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = "move"
                  setOver(at)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  setOver(null)
                  setDragging(null)
                  const from = Number(event.dataTransfer.getData(DRAG_TYPE))
                  if (dragging === from) moveModel(from, row.index)
                }}
                onMove={(by) => {
                  const next = rows[at + by]
                  if (next) moveModel(row.index, next.index)
                }}
              />
            ))}
          </div>
        </ListCard>
      ) : (
        <div className="bg-raised p-4 text-ui">
          {checking ? "Checking available models…" : "Sign in to an agent in Accounts to see its default model here."}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {rows.length ? <span className="mr-auto text-label text-muted-foreground">Drag to change which agent Mako tries first.</span> : null}
        <Action size="xs" onClick={() => openSettings("agents")}>Accounts</Action>
        <Action size="xs" onClick={() => openSettings("agents#connections")}>Gateways and local models</Action>
      </div>
      {hidden.length > 0 && rows.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-label text-muted-foreground">
          <span className="mr-1">Unavailable on this device</span>
          {hidden.map((harness) => (
            <Action key={harness} size="xs" onClick={() => openAccountRow(harness)}>{harnessLabel(harness)}</Action>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function YourModelRow({
  row,
  profile,
  setup,
  dragging,
  drop,
  onMove,
  ...events
}: {
  row: ModelRow
  profile: HarnessProfile | undefined
  setup: boolean
  dragging: boolean
  drop: "above" | "below" | undefined
  onMove(by: -1 | 1): void
  onDragStart(event: DragEvent): void
  onDragEnd(): void
  onDragOver(event: DragEvent): void
  onDrop(event: DragEvent): void
}) {
  const { entry, slot } = row
  const preference = usePrefs((prefs) => prefs.providerSettings[entry.harness])
  const source = entry.model !== undefined ? "Pinned" : preference ? "Your default" : "Automatic default"
  const availability = rowAvailability(entry, profile)
  const label = harnessLabel(entry.harness)
  const keys = (event: KeyboardEvent) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return
    event.preventDefault()
    onMove(event.key === "ArrowUp" ? -1 : 1)
  }
  const note = availability.kind === "loading" ? "Checking…" : availability.kind === "unavailable" ? availability.reason : undefined
  return (
    <div
      role="listitem"
      tabIndex={0}
      draggable
      data-model-row={entry.model === undefined ? entry.harness : `${entry.harness}:${entry.model}`}
      aria-label={`${label}, ${source}, ${availability.label}${slot ? `, ⌃⌘${slot}` : ""}. Option and arrow keys move it.`}
      onKeyDown={keys}
      {...events}
      className={cn(
        "group/row relative flex cursor-grab flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1.5 outline-none active:cursor-grabbing",
        "transition-[background-color,opacity] duration-150 hover:bg-fill-hover focus-visible:bg-fill-hover",
        dragging && "opacity-40"
      )}
    >
      {drop ? (
        <span
          aria-hidden
          className={cn("pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-foreground/50", drop === "above" ? "-top-px" : "-bottom-px")}
        />
      ) : null}
      <GripVerticalIcon className="size-3.5 shrink-0 text-faint opacity-60 transition-opacity duration-150 group-hover/row:opacity-100" />
      <span className="flex size-7 shrink-0 items-center justify-center bg-fill-hover">
        <HarnessIcon harness={entry.harness} className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1 @max-[32rem]:basis-1/2">
        <p className="flex items-center gap-2 text-ui font-medium">
          <button type="button" aria-label={`Manage ${label} accounts`} onClick={() => openAccountRow(entry.harness)} className="truncate hover:underline">{label}</button>
          {setup ? <Chip title="Mako sets projects up with this harness">Setup</Chip> : null}
        </p>
        <p className="text-label text-muted-foreground">{source}</p>
      </div>
      <div className="flex min-w-0 items-center gap-2 @max-[32rem]:w-full @max-[32rem]:pl-12">
        {profile?.available ? (
          entry.model === undefined ? (
            <HarnessDefaultPicker harness={entry.harness} profile={profile} />
          ) : (
            <PinnedPicker entry={{ harness: entry.harness, model: entry.model }} label={availability.label} profile={profile} />
          )
        ) : availability.kind === "unavailable" && availability.retry ? (
          <Action size="xs" onClick={() => void providers.refreshAccount(entry.harness).catch(() => {})}>
            Try again
          </Action>
        ) : (
          <span className="truncate text-ui text-muted-foreground">{availability.label}</span>
        )}
        <span className="ml-auto flex w-12 shrink-0 justify-end">{slot ? <Keys keys={["⌃", "⌘", String(slot)]} /> : null}</span>
        {entry.model !== undefined ? (
          <button
            type="button"
            aria-label={`Remove ${availability.label} from your models`}
            onClick={() => unpinModel(entry)}
            className="pressable -mr-1 p-1 text-faint hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : (
          <span aria-hidden className="-mr-1 w-[1.375rem] shrink-0" />
        )}
      </div>
      {note ? <p className={cn("w-full pl-14 text-label wrap-anywhere", availability.kind === "unavailable" ? "text-caution" : "text-faint")}>{note}</p> : null}
    </div>
  )
}

/** A pinned row's model, chosen from its harness's list; a default row's is its harness's default (`HarnessDefaultPicker`). */
function PinnedPicker({ entry, label, profile }: { entry: { harness: string; model: string }; label: string; profile: HarnessProfile }) {
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button
          type="button"
          aria-label={`${harnessLabel(entry.harness)}: ${label}`}
          className={cn(
            "pressable flex h-7 max-w-[17rem] min-w-0 items-center gap-1.5 px-2",
            "text-ui font-medium text-foreground/85",
            "[transition:transform_var(--duration-press)_var(--ease-out),background-color_120ms_ease]",
            "hover:bg-fill-hover data-[state=open]:bg-fill-selected"
          )}
        >
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-faint/70" />
        </button>
      </MenuTrigger>
      <MenuContent align="end" className="w-[21rem]">
        <ModelList harness={entry.harness} profile={profile} selected={entry.model} onChoose={(model) => changePinnedModel(entry, model)} />
      </MenuContent>
    </Menu>
  )
}

/** Pin another model: a second of the same harness, or one to keep a chord away. */
function AddModel({ profiles, harnesses }: { profiles: Record<string, HarnessProfile>; harnesses: readonly string[] }) {
  const ready = harnesses.filter((harness) => profiles[harness]?.available)
  if (!ready.length) return null
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Action size="xs" tone="tonal">
          <PlusIcon />
          Pin a model
        </Action>
      </MenuTrigger>
      <MenuContent align="end" className="w-[16rem]">
        <MenuLabel>Pin a model from</MenuLabel>
        {ready.map((harness) => (
          <MenuSub key={harness}>
            <MenuSubTrigger>
              <HarnessIcon harness={harness} className="size-3.5" />
              <span className="flex-1 truncate">{harnessLabel(harness)}</span>
            </MenuSubTrigger>
            <MenuSubContent className="w-[21rem]">
              <ModelList harness={harness} profile={profiles[harness]} named={false} selected={undefined} onChoose={(model) => pinModel(harness, model)} />
            </MenuSubContent>
          </MenuSub>
        ))}
      </MenuContent>
    </Menu>
  )
}
