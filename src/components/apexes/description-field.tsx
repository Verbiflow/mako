import { useRef, type KeyboardEvent, type Ref } from "react"
import { APEX_LINE_CHARS, APEX_MORE_CHARS } from "@mako/host/contracts/apexes"
import { cn } from "@/lib/utils"

/** What the field teaches with: who it is and what it owns, then what it covers and what it doesn't. */
const DESCRIPTION_PLACEHOLDER = "The iOS and Android apps: features, TestFlight builds and crash fixes.\nCovers: apps/mobile, the release lanes, App Store review.\nNot: the API (Backend), web (Web), design tokens (ask Design)."

/** A counter stays quiet until this many characters are left in a part. */
const QUIET_UNTIL = 40

/** A description's two parts as typed: its first line, and what's below it. */
function parts(value: string): { line: string; more: string } {
  const at = value.indexOf("\n")
  return at === -1 ? { line: value, more: "" } : { line: value.slice(0, at), more: value.slice(at + 1) }
}

/**
 * The count of the part nearest its room, once it's within `QUIET_UNTIL` of it: the line's while it's the one being
 * typed, else the rest's. Nothing while both have room.
 */
export function DescriptionCount({ value }: { value: string }) {
  const { line, more } = parts(value)
  const [used, max, part] = more ? [more.trim().length, APEX_MORE_CHARS, "more"] : [line.trim().length, APEX_LINE_CHARS, "line"]
  const lineOver = line.trim().length > APEX_LINE_CHARS
  if (lineOver) return <span data-description-count="line" className="tabular text-label text-caution">First line {line.trim().length}/{APEX_LINE_CHARS}</span>
  if (max - used > QUIET_UNTIL) return null
  return <span data-description-count={part} className={cn("tabular text-label", used > max ? "text-caution" : "text-faint")}>{used}/{max}</span>
}

const BOX = "min-w-0 px-2.5 py-2 text-ui leading-snug whitespace-pre-wrap break-words"

/**
 * "What it handles", as one field: its first line reads as the title (rows show it), the lines below it quieter.
 * A textarea over a mirror of its own words, which draws the two parts in their colours and gives the field its
 * height, `rows` lines at least and eight at most; past that it scrolls, the mirror with it.
 */
export function DescriptionField({
  value,
  onChange,
  onBlur,
  onKeyDown,
  placeholder = DESCRIPTION_PLACEHOLDER,
  label = "What it handles",
  textareaRef,
  className,
  rows = 3,
}: {
  value: string
  onChange: (value: string) => void
  onBlur?: () => void
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  placeholder?: string
  label?: string
  textareaRef?: Ref<HTMLTextAreaElement>
  className?: string
  /** The fewest lines it shows; its words give it more, up to eight. */
  rows?: number
}) {
  const mirror = useRef<HTMLDivElement>(null)
  const { line, more } = parts(value)
  return (
    <div data-description-field className={cn("relative grid bg-raised", className)}>
      <div ref={mirror} aria-hidden className={cn(BOX, "pointer-events-none col-start-1 row-start-1 max-h-[11.5rem] overflow-hidden text-muted-foreground")}>
        <span className="text-foreground">{line}</span>
        {value.includes("\n") ? `\n${more}` : null}
        {/* A last empty line still takes its height, as the textarea's does. */}
        {"​"}
      </div>
      <textarea
        ref={textareaRef}
        aria-label={label}
        data-apex-field="description"
        rows={rows}
        value={value}
        placeholder={placeholder}
        spellCheck
        onChange={(event) => onChange(event.target.value)}
        onScroll={(event) => {
          if (mirror.current) mirror.current.scrollTop = event.currentTarget.scrollTop
        }}
        {...(onBlur && { onBlur })}
        {...(onKeyDown && { onKeyDown })}
        className={cn(BOX, "col-start-1 row-start-1 max-h-[11.5rem] resize-none overflow-y-auto bg-transparent text-transparent caret-foreground selection:bg-fill-selected selection:text-foreground placeholder:text-faint focus:outline-none focus-visible:ring-1 focus-visible:ring-border")}
      />
    </div>
  )
}
