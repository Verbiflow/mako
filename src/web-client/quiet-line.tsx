import { MoonIcon } from "lucide-react"
import type { QuietLine } from "@/lib/quiet-device"

/**
 * In the composer's field, over the words, while a Thread's device is quiet: what it is ("Studio is asleep") and since
 * when, and the one thing that brings it back, done on that device (`quietLine`, the words the desk's notice and its
 * off panel say). Nothing on this phone can wake a device, open Mako there or sign it in, so the fix is what to do
 * there. It goes by itself, with the bar's moon, once the account hears the device again.
 */
export function QuietDeviceLine({ line }: { line: QuietLine }) {
  return (
    <div className="web-quiet-line" data-quiet-device>
      <MoonIcon aria-hidden className="mt-[3px] size-3.5 shrink-0" />
      <p className="min-w-0 flex-1 text-pretty">
        <span data-quiet-title className="font-medium text-foreground">
          {line.title}
        </span>
        {line.description ? <span> · {line.description}</span> : null}
        <span data-quiet-fix className="block text-muted-foreground">
          {line.fix}
        </span>
      </p>
    </div>
  )
}
