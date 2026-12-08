import type { ReactNode } from "react"
import { CheckIcon } from "lucide-react"
import type { RunPlace } from "@mako/host/contracts/account-devices"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { PlaceMark } from "@/components/ui/place-mark"
import { cn } from "@/lib/utils"

/** One place a picker lists: its glyph and name, a line under it, and whether it can be chosen now. */
export interface PlaceRow {
  /** `here`, `cloud`, or a device's ID (`placeList`'s keys). */
  key: string
  name: string
  mark: RunPlace
  /** Its state, or what choosing it does: "Online", "Asleep since 2:14 PM", "Needs Mako's update". */
  line?: string | undefined
  /** What to do on the device where nothing here can (`placeRowFix`): "Open Mako on Studio." */
  fix?: string | undefined
  /** Listed, and not choosable now: its line says why. */
  disabled?: boolean | undefined
  /** The one action that clears what stops it, where there is one, pressed in place of the row. */
  action?: { label: string; run: () => void } | undefined
}

/** What the chip says of the place chosen: its glyph and name, and in words for a tooltip and a screen reader. */
export interface PlaceChip {
  name: string
  mark: RunPlace
  /** The chip's tooltip: where it runs, or why it can't run elsewhere. */
  title: string
  label: string
  /** The chip's own marks, which tests and the composer's fold read (`data-run-place`). */
  data?: Record<`data-${string}`, string | boolean | undefined>
  /** Drawn while what it starts is on its way, in place of the glyph. */
  busy?: ReactNode
}

const triggerClass = "pressable flex h-7 min-w-0 items-center gap-1.5 px-2 text-ui text-faint hover:bg-fill-hover hover:text-foreground aria-expanded:text-foreground"

/**
 * The composer's place: a chip naming where a Thread runs, which opens the list of places to choose from (this Mac,
 * the account's other devices, the cloud), the chosen one checked, each with its state under its name and, where
 * something stops it, the one action that clears it. The same list serves a new Thread (where it starts) and an open
 * one (where it moves); `footer` is what the form beneath needs said (a cloud start's words, a move's).
 */
export function PlacePicker({ title, chip, rows, chosen, onChoose, open, onOpenChange, footer, width = "w-80" }: {
  title: string
  chip: PlaceChip
  rows: readonly PlaceRow[]
  chosen: string | undefined
  onChoose: (key: string) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  footer?: ReactNode
  width?: string
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" {...chip.data} aria-label={chip.label} title={chip.title} className={triggerClass}>
          {chip.busy ?? <PlaceMark place={chip.mark} />}
          <span data-collapse="1" className="truncate">
            {chip.name}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" sideOffset={8} className={cn("gap-0 p-1", width)} data-place-picker>
        <p className="px-2 py-1.5 text-label text-faint">{title}</p>
        <PlaceList rows={rows} chosen={chosen} onChoose={onChoose} />
        {footer}
      </PopoverContent>
    </Popover>
  )
}

/** The places as rows, the chosen one checked: a row that can't be chosen says why on its line, and offers its action. */
/**
 * `held`: each row's words in a slot of two lines, whatever they say, so a row whose words come after it's drawn (a
 * device's check answering in a Thread's place picker) never changes its height and never moves the rows below it
 * under a pointer on its way to one of them. The words past two lines are in the row's tip.
 */
export function PlaceList({ rows, chosen, onChoose, held = false }: { rows: readonly PlaceRow[]; chosen: string | undefined; onChoose: (key: string) => void; held?: boolean }) {
  return (
    <div role="radiogroup" className="flex flex-col">
      {rows.map((row) => {
        const checked = row.key === chosen
        return (
          <div key={row.key} className="flex items-start">
            <button
              type="button"
              role="radio"
              aria-checked={checked}
              aria-disabled={row.disabled || undefined}
              data-place-option={row.key}
              data-place-mark={row.mark}
              onClick={() => {
                if (!row.disabled) onChoose(row.key)
              }}
              className={cn("pressable flex min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-left hover:bg-fill-hover", row.disabled && "cursor-default hover:bg-transparent")}
              title={held ? [row.line, row.fix].filter(Boolean).join(" ") || undefined : undefined}
            >
              <PlaceMark place={row.mark} className={cn("mt-1", row.disabled ? "text-faint" : "text-muted-foreground")} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className={cn("truncate text-ui", row.disabled ? "text-muted-foreground" : "text-foreground")}>{row.name}</span>
                {held ? (
                  <span data-place-words className="line-clamp-2 h-[2lh] text-label [overflow-wrap:anywhere]">
                    {row.line ? <span className="text-faint">{row.line}</span> : null}
                    {row.line && row.fix ? " " : null}
                    {row.fix ? <span data-place-fix={row.key} className="text-muted-foreground">{row.fix}</span> : null}
                  </span>
                ) : (
                  <>
                    {row.line ? <span className="text-label text-faint [overflow-wrap:anywhere]">{row.line}</span> : null}
                    {row.fix ? <span data-place-fix={row.key} className="text-label text-muted-foreground [overflow-wrap:anywhere]">{row.fix}</span> : null}
                  </>
                )}
              </span>
              <CheckIcon aria-hidden className={cn("mt-1 size-3.5 shrink-0 text-foreground", !checked && "invisible")} />
            </button>
            {row.action ? (
              <button type="button" data-place-action={row.key} onClick={row.action.run} className="pressable mt-1 mr-1 shrink-0 px-1.5 py-0.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground">
                {row.action.label}
              </button>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
