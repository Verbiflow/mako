import { cn } from "@/lib/utils"
import type { Mend } from "@/lib/mend"
import { settingAnchor } from "@/lib/setting-anchor"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useState, type ComponentProps, type ReactNode } from "react"
import { CheckIcon } from "lucide-react"

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

const base =
  "pressable no-drag inline-flex shrink-0 select-none items-center justify-center gap-1.5 " +
  "text-ui font-medium whitespace-nowrap " +
  "[transition:transform_var(--duration-press)_var(--ease-out),background-color_120ms_ease,color_120ms_ease,opacity_120ms_ease] " +
  "disabled:pointer-events-none disabled:opacity-40 " +
  "[&_svg]:pointer-events-none [&_svg]:shrink-0"

const tones = {
  ghost:
    "text-muted-foreground hover:not-disabled:bg-fill-hover hover:not-disabled:text-foreground data-[on=true]:bg-fill-selected data-[on=true]:text-foreground",
  quiet: "text-foreground/80 hover:not-disabled:bg-fill-hover hover:not-disabled:text-foreground",
  solid: "bg-primary text-primary-foreground hover:not-disabled:opacity-90",
  tonal: "bg-fill-hover text-foreground hover:not-disabled:bg-fill-selected",
  /** The old name of `tonal`, still used by `settings/devices.tsx` while other work is in it; move it, then delete this. */
  outline: "bg-fill-hover text-foreground hover:not-disabled:bg-fill-selected",
  danger: "text-negative hover:not-disabled:bg-negative/12",
} as const

const sizes = {
  xs: "h-6 px-1.5 [&_svg]:size-3.5",
  sm: "h-7 px-2 [&_svg]:size-3.5",
  md: "h-8 px-2.5 [&_svg]:size-4",
} as const

export function Action({
  className,
  tone = "ghost",
  size = "sm",
  ...props
}: ComponentProps<"button"> & { tone?: keyof typeof tones; size?: keyof typeof sizes }) {
  return <button type="button" className={cn(base, tones[tone], sizes[size], className)} {...props} />
}

/** A state dot in an icon button's corner: what the icon stands for is on, or wants a look. */
const DOTS = {
  positive: "bg-positive",
  caution: "bg-caution",
  attention: "bg-attention",
  neutral: "bg-muted-foreground",
} as const

export function IconAction({
  className,
  tone = "ghost",
  size = "sm",
  label,
  keys,
  side = "bottom",
  dot,
  tip,
  children,
  ...props
}: ComponentProps<"button"> & {
  tone?: keyof typeof tones
  size?: keyof typeof sizes
  label: string
  keys?: string[]
  side?: "top" | "bottom" | "left" | "right"
  /** A state dot in the corner, in the hue of what it says. */
  dot?: keyof typeof DOTS
  /** The tooltip's words where they say more than the name (`label` stays the button's name). */
  tip?: ReactNode
}) {
  const square = size === "xs" ? "size-6" : size === "sm" ? "size-7" : "size-8"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(base, tones[tone], sizes[size], "relative px-0", square, className)}
          {...props}
        >
          {children}
          {dot ? <span aria-hidden data-dot={dot} className={cn("pointer-events-none absolute top-1 right-1 size-1.5 rounded-full", DOTS[dot])} /> : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side={side} className="max-w-72 gap-2">
        {tip ?? label}
        {keys?.length ? <Keys keys={keys} inverted /> : null}
      </TooltipContent>
    </Tooltip>
  )
}

/* ------------------------------------------------------------------ */
/* Text bits                                                           */
/* ------------------------------------------------------------------ */

export function Keys({ keys, inverted }: { keys: string[]; inverted?: boolean }) {
  if (!keys.length) return null
  return (
    <span className="inline-flex items-center gap-0.5">
      {keys.map((key, index) => (
        <kbd
          key={`${key}-${index}`}
          data-slot="kbd"
          className={cn(
            "inline-flex h-[18px] min-w-[18px] items-center justify-center px-1 font-sans text-label leading-none",
            inverted
              ? "bg-background/15 text-background"
              : "bg-raised text-faint ring-1 ring-hairline ring-inset"
          )}
        >
          {key}
        </kbd>
      ))}
    </span>
  )
}

/** A status pill: fill and text only, never an outline. */
export function Chip({
  className,
  tone = "neutral",
  children,
  ...props
}: ComponentProps<"span"> & { tone?: "neutral" | "positive" | "negative" | "caution" | "attention" }) {
  const palette = {
    neutral: "bg-raised text-muted-foreground",
    positive: "bg-positive/12 text-positive",
    negative: "bg-negative/12 text-negative",
    caution: "bg-caution/12 text-caution",
    attention: "bg-attention/12 text-attention",
  }[tone]
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center gap-1 px-1.5 text-label font-medium",
        palette,
        className
      )}
      {...props}
    >
      {children}
    </span>
  )
}

export type ConnectionState = "connected" | "connecting" | "offline"

const CONNECTION_TONES = { connected: "positive", connecting: "neutral", offline: "caution" } as const

/**
 * A connection's state, worn with its mark (`.link-bead`). The bead settles in
 * only when the state changes under you, never when the chip first shows.
 */
export function ConnectionChip({
  state,
  className,
  children,
  ...props
}: ComponentProps<"span"> & { state: ConnectionState }) {
  const [first] = useState(state)
  return (
    <Chip tone={CONNECTION_TONES[state]} className={cn("gap-1.5", className)} {...props}>
      <span aria-hidden className="link-bead" data-state={state} data-changed={state !== first || undefined} />
      {children}
    </Chip>
  )
}

/**
 * A section label. Sentence case and unremarkable on purpose — uppercase
 * micro-labels with letterspacing are the single most recognisable tell of a
 * generated interface, and they cost legibility at this size for nothing.
 */
export function Eyebrow({ className, ...props }: ComponentProps<"div">) {
  return (
    <div className={cn("px-1 text-label font-medium text-faint", className)} {...props} />
  )
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

export function Toggle({
  label,
  on,
  onChange,
  disabled,
}: {
  label: string
  on: boolean
  onChange: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={on}
      disabled={disabled}
      onClick={onChange}
      className={cn(
        "pressable relative flex h-4 w-7 shrink-0 items-center rounded-full p-[2px]",
        "[transition:background-color_150ms_ease]",
        "disabled:pointer-events-none disabled:opacity-40",
        // Under a finger the same switch a size up, its touch reaching 44 px past its edges.
        "pointer-coarse:h-6 pointer-coarse:w-10 pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:content-['']",
        on ? "bg-foreground/80" : "bg-foreground/15"
      )}
    >
      <span
        className={cn(
          "block size-3 rounded-full bg-background pointer-coarse:size-5",
          "[transition:transform_180ms_var(--ease-out)]",
          on ? "translate-x-3 pointer-coarse:translate-x-4" : "translate-x-0"
        )}
      />
    </button>
  )
}

/** A field's look: the raised plane, no outline until the keyboard is on it (`docs/design.md`). */
export const FIELD = "h-8 min-w-0 bg-raised px-2.5 text-ui text-foreground placeholder:text-faint focus:outline-none focus-visible:ring-1 focus-visible:ring-border disabled:opacity-60"

/** A line of text to type: Settings', a sheet's, a dialog's. */
export function Field({ className, ...props }: ComponentProps<"input">) {
  return <input {...props} className={cn(FIELD, className)} />
}

/** One of a few named choices, as the platform's own menu: the same plane as a field. */
export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select {...props} className={cn(FIELD, "pr-7", className)} />
}

/**
 * One choice of several that can all be on (a model kept, a place chosen): a square of the text colour with a check
 * when on, the raised plane when off. A single setting that's on or off is a `Toggle`.
 */
export function Check({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      className={cn(
        "pressable flex size-3.5 shrink-0 items-center justify-center",
        "[transition:background-color_120ms_ease] disabled:pointer-events-none disabled:opacity-40",
        checked ? "bg-foreground text-background" : "bg-foreground/15"
      )}
    >
      {checked ? <CheckIcon aria-hidden className="size-2.5" strokeWidth={3} /> : null}
    </button>
  )
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  disabled = false,
  size = "sm",
}: {
  /** Undefined while it isn't known: neither shows chosen. */
  value: T | undefined
  options: Array<{ value: T; label: string }>
  onChange: (next: T) => void
  label?: string
  disabled?: boolean
  /** A finger's height on a phone. */
  size?: "sm" | "touch"
}) {
  return (
    <div role="group" aria-label={label} className={cn("flex shrink-0 items-stretch bg-raised p-[2px]", size === "touch" ? "h-9" : "h-6")}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            "text-label font-medium disabled:pointer-events-none disabled:opacity-40",
            size === "touch" ? "px-3" : "px-2",
            "[transition:background-color_120ms_ease,color_120ms_ease]",
            value === option.value
              ? "bg-surface text-foreground"
              : "text-faint hover:text-muted-foreground"
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

/**
 * One setting: a name and an explanation on the left, its control on the right. Its anchor (`data-setting-row`, its
 * name's `settingAnchor` unless given) is where a search or a deep link to it lands (`revealSetting`).
 */
export function SettingRow({
  title,
  anchor,
  warning,
  description,
  htmlFor,
  children,
}: {
  title: string
  /** Where links land, for a row whose name changes with what it shows. */
  anchor?: string
  /** What's wrong now, when the control alone would read as all's well. */
  warning?: string
  description?: string
  htmlFor?: string
  children?: ReactNode
}) {
  return (
    <div data-setting-row={anchor ?? settingAnchor(title)} className="flex min-h-14 items-center justify-between gap-10 py-3">
      <div className="min-w-0">
        {htmlFor ? (
          <label htmlFor={htmlFor} data-setting-title className="block text-ui font-medium">
            {title}
          </label>
        ) : (
          <div data-setting-title className="text-ui font-medium">{title}</div>
        )}
        {warning ? <p className="mt-0.5 max-w-[34rem] text-label leading-relaxed text-caution">{warning}</p> : null}
        {description ? (
          <p className="mt-0.5 max-w-[34rem] text-label leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </div>
  )
}

/** A quietly recessed container that groups rows into one card. */
export function ListCard({ className, children }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "bg-shell/55 px-4",
        className
      )}
    >
      {children}
    </div>
  )
}

export function ListCardRow({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div data-list-card-row className={cn("py-3 first:pt-3.5 last:pb-3.5", className)} {...props}>
      {children}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Structure                                                           */
/* ------------------------------------------------------------------ */

export interface BlankHint {
  label: string
  keys?: string[]
  onSelect: () => void
}

/**
 * An empty state that launches instead of shrugging. The hints are ghost
 * action rows — the next thing worth doing, with its chord — because a
 * blank pane that only describes its own emptiness is a dead end.
 */
export function Blank({
  icon,
  title,
  body,
  action,
  hints,
}: {
  icon?: ReactNode
  title: string
  body?: string
  action?: ReactNode
  hints?: BlankHint[]
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-8 py-12 text-center">
      {icon ? (
        <div className="mb-1 flex items-center justify-center text-faint [&_svg]:size-4">
          {icon}
        </div>
      ) : null}
      <p className="text-ui text-muted-foreground">{title}</p>
      {body ? <p className="max-w-[34ch] text-label leading-relaxed text-faint">{body}</p> : null}
      {action}
      {hints?.length ? (
        <div className="mt-3 flex w-full max-w-[19rem] flex-col gap-0.5">
          {hints.map((hint) => (
            <button
              key={hint.label}
              type="button"
              onClick={hint.onSelect}
              className="pressable flex h-9 items-center justify-between px-2.5 text-ui text-muted-foreground transition-colors duration-100 hover:bg-fill-hover hover:text-foreground"
            >
              {hint.label}
              {hint.keys ? <Keys keys={hint.keys} /> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * What went wrong here, said once in quiet words beside the one action that mends it (`lib/mend.ts`). Never the diff's
 * removed hue and never a raw error: a failure with nothing to do about it stays in the log.
 */
export function MendLine({ mend, className }: { mend: Mend; className?: string }) {
  return (
    <div role="status" data-mend className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-muted-foreground", className)}>
      <span className="min-w-0">{mend.line}</span>
      <Action size="xs" className="-my-0.5 text-foreground" onClick={mend.run}>
        {mend.label}
      </Action>
    </div>
  )
}

/**
 * Horizontal usage bar — context window, diff ratio, anything 0..1. `children` draw over it, unclipped. A plan window's
 * meter is its own (`UsageMeter`).
 */
export function Meter({
  value,
  tone = "neutral",
  className,
  children,
}: {
  value: number
  tone?: "neutral" | "caution" | "negative" | "positive"
  className?: string
  children?: ReactNode
}) {
  const color = {
    neutral: "bg-foreground/45",
    caution: "bg-caution",
    negative: "bg-negative",
    positive: "bg-positive",
  }[tone]
  return (
    <span className={cn("relative block h-[3px] w-full rounded-full bg-raised", !children && "overflow-hidden", className)}>
      <span
        className={cn("block h-full rounded-full transition-[width] duration-500", color)}
        style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }}
      />
      {children}
    </span>
  )
}
