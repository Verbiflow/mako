import { z } from "zod"
import type { ToolArguments } from "@mako/sessions/tool-identity"
import type { ToolCall } from "@/extend/slots"

/** A call's arguments: the object the harness sent, or its JSON. */
const Arguments = z.record(z.string(), z.json())
const ArgumentsText = z.string().transform((text, context) => {
  try {
    return JSON.parse(text)
  } catch {
    context.addIssue({ code: "custom", message: "not JSON" })
    return z.NEVER
  }
}).pipe(Arguments)
const CallArguments = z.union([Arguments, ArgumentsText])
export const Sent = z.string().trim().min(1)
/** What a write sent, whitespace and control characters kept: a lone ^C is something. */
export const Written = z.string().min(1)

export function argumentsOf(call: ToolCall): ToolArguments | undefined {
  return CallArguments.safeParse(call.arguments).data
}
