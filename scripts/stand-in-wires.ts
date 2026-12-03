import { createServer } from "node:http"
import { scriptedModel } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { SCRIPTED_GETS } from "./scripted-harness-env.ts"

/**
 * Every wire Mako's pinned harnesses speak, as one stand-in for their models, for a proof that runs them where this
 * computer can't reach (a cloud machine): Anthropic Messages (Claude Code, OpenCode's Anthropic provider), OpenAI
 * Responses (Codex), Chat Completions and xAI's key and model reads (Grok), Gemini (Antigravity) on `PORT`, and
 * Windsurf's (Devin) on `WINDSURF_PORT`. Each conversation gets one answer, "Done.". What each request carried of the
 * proof's marks (`MARKS`, a regular expression, `MAKO-PROOF-…` unless given) is kept with its wire and time, and
 * `GET /log` on `LOG_PORT` reads them: so a proof says which marks reached which harness's model, never the request.
 * Bundled to one file with no dependencies (`esbuild --bundle --platform=node`), it runs anywhere Node does.
 *
 *   PORT=8080 WINDSURF_PORT=8081 LOG_PORT=8082 node stand-in-wires.mjs
 */
const host = process.env.HOST ?? "0.0.0.0"
const marks = new RegExp(process.env.MARKS ?? "MAKO-PROOF-[A-Za-z0-9-]+", "g")
const lines: Array<{ at: string; wire: string; marks: string[]; agent?: string }> = []
const note = (wire: string, text: string) => {
  lines.push({ at: new Date().toISOString(), wire, marks: [...new Set(text.match(marks) ?? [])].sort() })
  if (lines.length > 2_000) lines.shift()
}
const reply = () => ({ text: "Done." })
const model = await scriptedModel({ host, port: Number(process.env.PORT ?? 8080), answers: SCRIPTED_GETS, reply, received: (text) => note("model", text) })
const windsurf = await scriptedWindsurf({ host, port: Number(process.env.WINDSURF_PORT ?? 8081), reply, allowsMcp: true, seen: (message) => note("windsurf", message.toString("latin1")) })
const log = createServer((request, response) => {
  if (request.method !== "GET" || request.url !== "/log") {
    response.statusCode = 404
    return void response.end("{}")
  }
  response.setHeader("content-type", "application/json")
  response.end(JSON.stringify({ lines }))
})
await new Promise<void>((resolve) => log.listen(Number(process.env.LOG_PORT ?? 8082), host, resolve))
console.log(JSON.stringify({ model: model.url, windsurf: windsurf.url, log: `http://${host}:${process.env.LOG_PORT ?? 8082}` }))
