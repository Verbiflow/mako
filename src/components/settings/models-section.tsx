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
    <>
      <section aria-labelledby="your-models" className="flex flex-col gap-3">
        <div>
          <h3 id="your-models" className="text-ui font-medium">Your models</h3>
          <p className="mt-0.5 text-label text-muted-foreground">
            The order Mako picks them in, and what a limit offers you next. Drag to reorder. The first five
            are ⌃⌘1–5 in the composer.
          </p>
        </div>
        <YourModels key={scope.generation} />
        <RunOutRow />
        <AutomaticMoves key={`moves-${scope.generation}`} />
      </section>
    </>
  )
}

function YourModels() {
  useHarnessIdentity()
  const rows = useModelRows()
  const list = useModelOrder()
  const profiles = useProviders((state) => state.profiles)
  const setup = useSetupAgent()?.harness
  const hidden = hiddenHarnesses(list, profiles)
  const [dragging, setDragging] = useState<number | null>(null)
  const [over, setOver] = useState<number | null>(null)
  // The setup chip names the harness's own row, its first.
  const firstOf = (row: ModelRow) => list.findIndex((entry) => entry.harness === row.entry.harness) === row.index

  return (
    <div className="flex flex-col gap-2">
      <ListCard className="px-1.5 py-1.5">
        <div role="list" aria-label="Your models">
          {rows.map((row, at) => (
            <YourModelRow
              key={`${row.entry.harness}:${row.entry.model ?? ""}`}
              row={row}
              profile={profiles[row.entry.harness]}
              setup={setup === row.entry.harness && firstOf(row)}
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
          {rows.length === 0 ? <p className="px-2.5 py-3 text-label text-faint">Sign in to a harness and its default model shows here.</p> : null}
        </div>
      </ListCard>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
        <AddModel profiles={profiles} harnesses={[...new Set(rows.map((row) => row.entry.harness))]} />
        {hidden.length ? (
          <span className="flex min-w-0 items-center gap-2 text-label text-faint">
            <span className="truncate">{hiddenWords(hidden)}</span>
            <Action size="xs" onClick={() => (hidden.length === 1 ? openAccountRow(hidden[0]!) : openSettings("agents"))}>
              Sign in
            </Action>
          </span>
        ) : null}
      </div>
    </div>
  )
}

function hiddenWords(harnesses: readonly string[]): string {
  const names = harnesses.map(harnessLabel)
  const listed = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
  return `${listed} ${names.length === 1 ? "isn't" : "aren't"} signed in.`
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
      aria-label={`${label}, ${availability.label}${slot ? `, ⌃⌘${slot}` : ""}. Option and arrow keys move it.`}
      onKeyDown={keys}
      {...events}
      className={cn(
        "group/row relative flex cursor-grab items-center gap-3 max-sm:flex-wrap max-sm:gap-1.5 px-2.5 py-2 outline-none active:cursor-grabbing",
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
      <div className="min-w-0 flex-1 max-sm:basis-1/2">
        <p className="flex items-center gap-2 text-ui font-medium">
          <span className="truncate">{label}</span>
          {setup ? <Chip title="Mako sets projects up with this harness">Setup</Chip> : null}
        </p>
        {note ? <p className={cn("truncate text-label", availability.kind === "unavailable" ? "text-caution" : "text-faint")}>{note}</p> : null}
      </div>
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
      <span className="flex w-12 shrink-0 justify-end">{slot ? <Keys keys={["⌃", "⌘", String(slot)]} /> : null}</span>
      {entry.model !== undefined ? (
        <button
          type="button"
          aria-label={`Remove ${availability.label} from your models`}
          onClick={() => unpinModel(entry)}
          className="pressable -mr-1 p-1 text-faint opacity-0 transition-opacity duration-150 group-hover/row:opacity-100 hover:text-foreground focus-visible:opacity-100"
        >
          <XIcon className="size-3.5" />
        </button>
      ) : (
        <span aria-hidden className="-mr-1 w-[1.375rem] shrink-0" />
      )}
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
            "pressable flex h-7 max-w-[17rem] min-w-0 shrink-0 items-center gap-1.5 px-2",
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
        <Action size="xs" className="-ml-1.5 text-muted-foreground">
          <PlusIcon />
          Add a model
        </Action>
      </MenuTrigger>
      <MenuContent align="start" className="w-[16rem]">
        <MenuLabel>Add a model from</MenuLabel>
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
