import type { ComponentProps } from "react"
import type { VariablesAsk } from "@/components/composer/variables-ask"
import { inboxCode } from "@/desk/pieces"

/**
 * `VariablesAsk` over the composer, which the first paint never draws: it comes with the Inbox's code (`inboxCode`,
 * which draws the same fields), read the first time an agent asks for values if the window hasn't read it yet.
 */
export function VariablesAskSlot(props: ComponentProps<typeof VariablesAsk>) {
  const code = inboxCode.use()
  if (!code) {
    void inboxCode.read().catch(() => undefined)
    return <div aria-busy className="h-16" />
  }
  return <code.VariablesAsk {...props} />
}
