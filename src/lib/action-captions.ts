import { z } from "zod"
import type { ToolCall } from "@/extend/slots"

/** A `say:` option written as a plain string literal in a program's source: "...", '...' or `...` with no `${}`. */
const SAID = /\bsay\s*:\s*(["'`])((?:(?!\1)[^\\\n]|\\.)+)\1/g
const JsArguments = z.object({ code: z.string() })

/**
 * The captions a settled `js` call's program gave its actions (`say`), in the order it wrote them, from the program's
 * own source, as its row says them once the live steps are gone. A caption built at run time (a template with `${}`)
 * isn't one the source says, so it's left out. Nothing for any other call.
 */
export function callCaptions(call: Pick<ToolCall, "tool" | "arguments">): string[] {
  if (call.tool.kind !== "computer" || call.tool.tool !== "js") return []
  const code = JsArguments.safeParse(call.arguments).data?.code
  if (!code) return []
  const said: string[] = []
  for (const [, quote, text] of code.slice(0, 200_000).matchAll(SAID)) {
    if (quote === "`" && text!.includes("${")) continue
    const caption = text!.replace(/\\(.)/g, "$1").trim()
    if (caption) said.push(caption)
  }
  return said
}
