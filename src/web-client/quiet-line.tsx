import { MoonIcon } from "lucide-react"
import type { QuietLine } from "@/lib/quiet-device"
import { useWake, type WakeTarget } from "@/lib/wake-state"
import { WakeAction } from "@/components/ui/wake-action"

/**
 * In the composer's field, over the words, while a Thread's device is quiet: what it is ("Studio is asleep") and since
 * when, and the one thing that brings it back. Where another of the account's devices is awake on its network, that's
 * Wake (`useWake`): pressed, it says "Waking Studio…" until the device answers, and why it probably didn't if it
 * doesn't; otherwise the fix is what to do on the device itself (`quietLine`, the words the desk's notice and its off
 * panel say). It goes by itself, with the bar's moon, once the account hears the device again.
 */
export function QuietDeviceLine({ line, device }: { line: QuietLine; device?: WakeTarget | undefined }) {
  const wake = useWake(device)
  const shown = wake.kind === "ready" || wake.kind === "waking" || wake.kind === "failed"
  return (
    <div className="web-quiet-line" data-quiet-device>
      <MoonIcon aria-hidden className="mt-[3px] size-3.5 shrink-0" />
      <div className="min-w-0 flex-1 text-pretty">
        <p>
          <span data-quiet-title className="font-medium text-foreground">
            {line.title}
          </span>
          {line.description ? <span> · {line.description}</span> : null}
        </p>
        {shown ? (
          <div className="mt-1" data-quiet-fix>
            <WakeAction state={wake} />
          </div>
        ) : (
          <p data-quiet-fix className="text-muted-foreground">
            {line.fix}
          </p>
        )}
      </div>
    </div>
  )
}
