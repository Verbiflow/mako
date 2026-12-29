import { useEffect, useImperativeHandle, type Ref } from "react"
import { acknowledge } from "./composer-motion"
import { NotebookPenIcon } from "lucide-react"
import { toast } from "sonner"
import { Keys } from "@/components/ui/kit"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { usePlanContext } from "@/state/plan-mode"
import { flipPlan, PLAN_KEYS, planDetail } from "./plan-actions"
import type { ComposerSettingsView } from "./use-composer-settings"

/** What the composer asks of its plan control: Shift+Tab, and whether the next turn plans. */
export interface PlanHandle {
  /** Flip plan mode; false when this harness has none, so the key keeps its usual meaning. */
  toggle(): boolean
}

export function PlanToggle({
  view,
  handle,
  onPlanning,
}: {
  view: ComposerSettingsView
  handle?: Ref<PlanHandle>
  onPlanning?: (planning: boolean) => void
}) {
  const context = usePlanContext(view)
  const { control } = context
  const active = control.kind !== "none" && control.active
  useImperativeHandle(handle, () => ({
    toggle: () => {
      if (control.kind === "none") return false
      if (control.locked) toast(control.locked)
      else flipPlan(context)
      return true
    },
  }), [context, control])
  useEffect(() => onPlanning?.(active), [active, onPlanning])
  if (control.kind === "none") return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Plan mode"
          aria-pressed={active}
          aria-disabled={control.locked ? true : undefined}
          data-plan-toggle
          onClick={(event) => {
            if (control.locked) return
            flipPlan(context)
            if (!active) acknowledge(event.currentTarget.querySelector("svg"), [
              { transform: "translateY(2px) rotate(-10deg)" }, { transform: "translateY(-1px) rotate(5deg)" }, { transform: "none" },
            ], 280)
          }}
          className={cn("pressable flex h-8 shrink-0 items-center gap-1.5 px-2 text-ui hover:bg-fill-hover", active && "bg-fill-selected font-medium")}
        >
          <NotebookPenIcon className="size-3.5" />
          Plan
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-72 flex-col items-start gap-1 py-2">
        <span className="flex w-full items-center justify-between gap-3 font-medium">
          Plan mode is {active ? "on" : "off"}
          <Keys keys={PLAN_KEYS} inverted />
        </span>
        <span className="text-background/70">{planDetail(context)}</span>
      </TooltipContent>
    </Tooltip>
  )
}
