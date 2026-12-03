import { useId, useState } from "react"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { limitTime } from "@/lib/account-health"
import { localInputValue, useWaitAt } from "@/state/wait-at"
import { cn } from "@/lib/utils"

/** A time still to come. */
function ahead(at: number, now = Date.now()): boolean {
  return at > now
}

const answer = "pressable inline-flex h-7 min-w-18 items-center justify-center px-3 text-ui font-medium transition-colors duration-100 focus-visible:outline focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-45"

/**
 * The dialog behind "Wait ▾ › At a time…": one field for the day and time the held message goes, never before the
 * limit's reset. Mounted once, beside the confirm dialog.
 */
export function WaitAtHost() {
  const live = useWaitAt((state) => state.request)
  // Answering clears the request at once; the closing dialog keeps showing what was asked.
  const [shown, setShown] = useState(live)
  const [value, setValue] = useState("")
  if (live && live !== shown) {
    setShown(live)
    setValue(localInputValue(live.initial))
  }
  const request = live ?? shown
  const bodyId = useId()
  const at = value ? new Date(value).getTime() : Number.NaN
  const early = request?.earliest !== undefined && at < request.earliest
  const valid = Number.isFinite(at) && ahead(at) && !early
  const go = () => { if (valid) live?.answer(at) }
  return (
    <Dialog open={Boolean(live)} onOpenChange={(open) => { if (!open) live?.answer(null) }}>
      <DialogContent className="w-[calc(100vw-32px)] max-w-dialog overflow-hidden" aria-describedby={bodyId} data-wait-at="" data-corners="square">
        <form className="contents" onSubmit={(event) => { event.preventDefault(); go() }}>
          <div className="px-5 pt-4.5">
            <DialogTitle className="text-title leading-6">Send it at a time you choose</DialogTitle>
            <p id={bodyId} className="mt-0.5 text-ui leading-relaxed text-muted-foreground">
              {request?.title}. Your message waits until then{request?.earliest !== undefined ? `, never before ${limitTime(request.earliest)}` : ""}.
            </p>
            <input
              type="datetime-local"
              aria-label="Send at"
              value={value}
              min={request?.earliest !== undefined ? localInputValue(request.earliest) : undefined}
              onChange={(event) => setValue(event.target.value)}
              className="mt-3 h-8 w-full bg-shell/55 px-2.5 text-ui tabular text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            {early ? <p className="mt-1.5 text-label text-caution">That's before the limit resets.</p> : null}
          </div>
          <div className="mt-2 flex justify-end gap-2 px-5 py-3">
            <button type="button" onClick={() => live?.answer(null)} className={cn(answer, "bg-fill-hover text-foreground/85 hover:bg-fill-selected hover:text-foreground")}>Cancel</button>
            <button type="submit" disabled={!valid} data-wait-at-go="" className={cn(answer, "bg-primary text-primary-foreground hover:opacity-90")}>Wait until then</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
