import { useEffect, useState } from "react"
import type { RunOut } from "@mako/host/contracts/fin-tuning"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Action } from "@/components/ui/kit"
import { harnessLabel } from "@/lib/harness-label"
import { notSaved } from "@/lib/quiet-retry"
import { cn } from "@/lib/utils"
import { chooseRunOut, loadFinDefaults, useFinDefaults } from "@/state/fin-defaults"
import { useHarnessOrder } from "@/state/harness-order"
import { providers, useProviders } from "@/state/providers"

/**
 * The one onboarding question Mako asks: what happens when a harness's plan runs out in the middle of work. Asked once
 * the person is signed in to two harnesses or more (with one there's nothing to continue on), and never again once
 * they choose, here or in Settings › Models. Skipping chooses Continue, which comes back at the reset, so it's undone by
 * itself.
 */
export function RunOutQuestion() {
  const reading = useFinDefaults((state) => state.reading)
  const order = useHarnessOrder()
  const signedIn = useProviders((state) => order.filter((harness) => {
    const profile = state.profiles[harness]
    return profile?.available && !profile.signInRequired && !profile.pending
  }).join(","))
  const [picked, setPicked] = useState<RunOut>("continue")
  const [gone, setGone] = useState(false)
  useEffect(() => {
    void loadFinDefaults()
    void providers.loadAll()
  }, [])
  const harnesses = signedIn ? signedIn.split(",") : []
  const open = !gone && reading !== undefined && !reading.onRunOutChosen && harnesses.length >= 2
  const answer = (choice: RunOut) => {
    setGone(true)
    const save = () => chooseRunOut(choice)
    void save().catch((error: Error) => notSaved("That choice wasn't saved", { error }, { retry: save }))
  }
  const [first, next] = harnesses.map(harnessLabel)
  const options: Array<{ value: RunOut; label: string; detail: string }> = [
    { value: "continue", label: "Continue on your next tool", detail: `${next ?? "Your next tool"} picks up where ${first ?? "the first"} stopped, and hands back at the reset` },
    { value: "wait", label: "Wait for the reset", detail: "Work pauses until the plan resets" },
    { value: "ask", label: "Ask me each time", detail: "Once per limit, however much it holds" },
  ]
  return (
    <Dialog open={open} onOpenChange={(still) => { if (!still) answer("continue") }}>
      <DialogContent data-run-out-question className="flex max-w-[26rem] flex-col gap-0 p-0" onKeyDown={(event) => {
        if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) answer(picked)
      }}>
        <div className="px-5 pt-5 pb-4">
          <DialogTitle>When a plan runs out in the middle of work</DialogTitle>
          <p className="mt-1 text-label text-faint">For every Thread, Apex and Fin. You can change it in Settings › Models.</p>
          <div role="radiogroup" aria-label="When a plan runs out" className="mt-4 flex flex-col gap-px">
            {options.map((option) => {
              const on = picked === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  data-run-out-option={option.value}
                  onClick={() => setPicked(option.value)}
                  onDoubleClick={() => answer(option.value)}
                  className={cn(
                    "flex items-start gap-3 px-3 py-2.5 text-left [transition:background-color_120ms_ease]",
                    on ? "bg-raised" : "hover:bg-raised/50"
                  )}
                >
                  <span aria-hidden className={cn("mt-[5px] size-2 shrink-0 rounded-full [transition:background-color_120ms_ease,box-shadow_120ms_ease]",
                    on ? "bg-foreground" : "shadow-[inset_0_0_0_1px_var(--faint)]")} />
                  <span className="min-w-0">
                    <span className="block text-ui text-foreground">{option.label}</span>
                    <span className="mt-0.5 block text-label text-muted-foreground">{option.detail}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
        <div className="flex items-center gap-2 bg-shell/55 px-5 py-3">
          <Action className="ml-auto" data-run-out-skip onClick={() => answer("continue")}>Skip</Action>
          <Action tone="solid" data-run-out-done onClick={() => answer(picked)}>Done</Action>
        </div>
      </DialogContent>
    </Dialog>
  )
}
