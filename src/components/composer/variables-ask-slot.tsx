import type { ComponentProps } from "react"
import type { VariablesAsk } from "@/components/composer/variables-ask"
import { variablesAskCode } from "@/desk/pieces"

/** `VariablesAsk` where the first paint never draws it (over the composer): its code read the first time an agent asks. */
export function VariablesAskSlot(props: ComponentProps<typeof VariablesAsk>) {
  const code = variablesAskCode.use()
  if (!code) {
    void variablesAskCode.read().catch(() => undefined)
    return <div aria-busy className="h-16" />
  }
  return <code.VariablesAsk {...props} />
}
