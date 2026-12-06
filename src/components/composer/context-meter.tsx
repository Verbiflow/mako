import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CodePiece } from "@/components/ui/code-piece"
import { usageDetailsCode } from "@/desk/pieces"
import type { LiveSessionUsage } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useAcp } from "@/state/acp"
import { scopedLiveAcp, useConversationScope } from "@/state/conversation-scope"
import { compactedFrom, fractionOf, reports, toneOf, useDeclaredUsage, type Tone } from "./usage-readings"

const STROKE = {
  neutral: "stroke-foreground/55",
  caution: "stroke-caution",
  negative: "stroke-negative",
} satisfies Record<Tone, string>

const NO_USAGE: LiveSessionUsage = {}

/**
 * How full the running session's context is, beside the send button, as the
 * harness declares it reports usage: a ring for one that reports the fill
 * (its track alone until the first reading), a dashed ring for one that
 * reports only what it spent (Cursor), nothing for one that reports neither.
 * The popover itemizes what the harness itemizes and says why anything it
 * doesn't report is missing.
 */
export function ContextMeter() {
  const scope = useConversationScope()
  const usage = useAcp((state) => scopedLiveAcp(state, scope)?.session.usage) ?? NO_USAGE
  const harness = useAcp((state) => scopedLiveAcp(state, scope)?.harness)
  const conversationId = useAcp((state) => scopedLiveAcp(state, scope)?.session.id)
  const declared = useDeclaredUsage(harness)
  const [open, setOpen] = useState(false)
  if (!harness || !conversationId || !declared) return null
  const measures = reports(declared.context)
  if (!measures && !reports(declared.tokens) && !reports(declared.cost)) return null
  const fraction = measures ? fractionOf(usage) : undefined
  const compacted = measures && compactedFrom(usage) !== undefined
  const summary = !measures
    ? "Context fill not reported"
    : compacted
      ? "Context compacted, measured after the next reply"
      : fraction === undefined
        ? "Context measured after the first reply"
        : `Context ${Math.round(fraction * 100)}% full`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={summary}
              data-context-meter
              className="pressable flex size-8 shrink-0 items-center justify-center rounded-none text-faint hover:bg-fill-hover hover:text-foreground focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-ring data-[state=open]:bg-fill-hover data-[state=open]:text-foreground"
            >
              {measures ? <Ring fraction={fraction} compacted={compacted} /> : <UnmeasuredRing />}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{summary}</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="max-h-[min(40rem,var(--radix-popover-content-available-height))] w-80 overflow-hidden p-0"
      >
        <CodePiece code={usageDetailsCode} what="Usage">
          {({ ConversationUsageDetails }) => <ConversationUsageDetails usage={usage} harness={harness} conversationId={conversationId} onCompact={() => setOpen(false)} />}
        </CodePiece>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The fill against its track; the track alone before the first reading, and
 * after a compaction the harness didn't measure, when a dot marks that the
 * context did change.
 */
function Ring({ fraction, compacted }: { fraction: number | undefined; compacted: boolean }) {
  const radius = 6
  const circumference = 2 * Math.PI * radius
  const shown = fraction === undefined ? 0 : Math.min(1, Math.max(0.03, fraction))
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden data-context-ring data-context-compacted={compacted || undefined}>
      {compacted ? <circle cx="8" cy="8" r="1.5" className="fill-foreground/55" /> : null}
      <circle cx="8" cy="8" r={radius} fill="none" strokeWidth="2" className="stroke-foreground/12" />
      {fraction === undefined ? null : <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeLinecap="butt"
        strokeDasharray={`${shown * circumference} ${circumference}`}
        className={cn("transition-[stroke-dasharray] duration-500 ease-out", STROKE[toneOf(fraction)])}
      />}
    </svg>
  )
}

/** The ring's place for a harness that declares no fill: dashed, so it cannot read as an empty context. */
function UnmeasuredRing() {
  const radius = 6
  const dash = (2 * Math.PI * radius) / 12
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden data-unmeasured-ring>
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeDasharray={`${dash * 0.55} ${dash * 0.45}`}
        className="stroke-foreground/30"
      />
    </svg>
  )
}

