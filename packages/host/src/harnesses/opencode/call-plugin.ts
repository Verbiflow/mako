import { OPENCODE_SPAWNS } from "./routing.js"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse, type ParseError } from "jsonc-parser"
import { z } from "zod"
import { OPENCODE_VOCABULARY, type NativeTool } from "@mako/sessions/harnesses"
import { hostLog } from "../../base/host-log.js"
import { publishFile } from "../../base/published-files.js"
import { BUILD_HOOK_SECONDS, buildWaitUrl } from "../../contracts/build-gate.js"

/** How much of one session's requests the plugin records before it stops: its trace then says so. */
export const RECORD_BYTES = 8_000_000
export const OPENCODE_CALL_PLUGIN_ID = "mako-calls"
/** OpenCode's shell tool by each of its names, whose calls may wait for a build slot. */
export const OPENCODE_SHELL_TOOLS: readonly string[] = Object.entries<NativeTool>(OPENCODE_VOCABULARY.tools).flatMap(([name, tool]) => tool.kind === "shell" ? [name, ...tool.aliases ?? []] : [])
const OPENCODE_SHELLS = JSON.stringify(OPENCODE_SHELL_TOOLS)

/**
 * The plugins' recorder of what the model saw: `record(folder, kind, request)` appends one line for a request to its
 * session's file in `folder`, as `PLUGIN_SOURCE` describes. Shared with the pool's plugin (`pool-plugin.ts`).
 */
export const OPENCODE_REQUEST_RECORDER = `const RECORD_BYTES = ${RECORD_BYTES}
const CUT = /\\[[^\\]]{0,200}\\bcut\\b[^\\]]{0,200}full output (?:saved to|could not be saved)[^\\]]{0,400}\\]/g
const sessions = new Map()
const textOf = (content) => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part) => part && part.type === "text" && typeof part.text === "string" ? part.text : part && part.type === "image" ? "[image]" : "").filter(Boolean).join("\\n")
  : ""
const record = (folder, kind, request) => {
  const id = String(request.sessionID ?? "").replace(/[^A-Za-z0-9_-]/g, "_")
  if (!id) return
  const session = sessions.get(id) ?? { system: "", tools: "", bytes: 0, writing: mkdir(folder, { recursive: true, mode: 0o700 }) }
  sessions.set(id, session)
  if (session.bytes >= RECORD_BYTES) return
  const messages = Array.isArray(request.messages) ? request.messages : []
  const last = messages.findLastIndex((message) => message && message.role === "assistant")
  const after = messages.slice(last + 1)
  const system = JSON.stringify((Array.isArray(request.system) ? request.system : []).map((block) => typeof block === "string" ? block : block && typeof block.text === "string" ? block.text : ""))
  const tools = JSON.stringify(Object.entries(request.tools ?? {}).map(([name, tool]) => [name, tool && typeof tool.description === "string" ? tool.description : ""]))
  const line = {
    at: Date.now(), kind, agent: request.agent, model: request.model, maxTokens: request.options && request.options.maxTokens, messages: messages.length,
    words: after.filter((message) => message && message.role === "user").map((message) => textOf(message.content)),
    cuts: after.filter((message) => message && message.role === "tool").flatMap((message) => JSON.stringify(message.content ?? "").match(CUT) ?? []).slice(0, 8),
  }
  if (system !== session.system) line.system = JSON.parse(session.system = system)
  if (tools !== session.tools) line.tools = JSON.parse(session.tools = tools)
  let text = JSON.stringify(line) + "\\n"
  session.bytes += text.length
  if (session.bytes >= RECORD_BYTES) text += JSON.stringify({ at: Date.now(), kind: "stopped" }) + "\\n"
  session.writing = session.writing.then(() => appendFile(join(folder, id + ".jsonl"), text, { mode: 0o600 })).catch(() => {})
}
`

/** Both plugins require a valid gate answer for guarded calls. An empty object is the gate's ordinary pass. */
export const OPENCODE_GATE_CHECK = `const guarded = ${JSON.stringify([...OPENCODE_SHELL_TOOLS, ...Object.keys(OPENCODE_SPAWNS.tools)])}
const checkGate = (tool, answer) => {
  const output = answer && answer.hookSpecificOutput
  if (answer?.decision === "block" || output?.permissionDecision === "deny") {
    throw new Error(output?.permissionDecisionReason || answer.reason || "Mako refused this call.")
  }
  if (!guarded.includes(tool)) return
  if (answer && typeof answer === "object" && !Array.isArray(answer) && Object.keys(answer).length === 0) return
  throw new Error("Mako could not check this call. Report the blocked work and retry once the Thread reconnects.")
}
`

/**
 * Mako's OpenCode plugin. For native calls, each tool call is posted to the
 * conversation server's gate (`/calls/pre`, `/calls/post`) in Claude Code's
 * hook shape. A deny is thrown, which the model reads as the call's error
 * result, and the call never runs, before OpenCode asks anyone; a note is
 * appended to the result. Proven on 2.2.3 and 2.1.4 against a scripted
 * model (2026-11-03). A missing answer blocks shells and delegation.
 * The shell's call may be held while a build waits for its slot (`BuildGate`),
 * which OpenCode awaits without a timeout of its own: the plugin's is the bound.
 *
 * For what the model saw, it records each request OpenCode prepares for its model: the `context` session hook a turn's
 * request passes through, and `compaction`'s (2.4.4 on). One line per request, in a private folder on this computer
 * (`requests`): the system blocks and tool list when they change, the model and agent, its token limit, how many
 * messages it carried, the words after the last answer, and the cuts OpenCode marked in a tool's output since. A
 * session's file stops at RECORD_BYTES. A build without session hooks records nothing, and its calls are gated as before.
 */
const PLUGIN_SOURCE = `import { appendFile, mkdir } from "node:fs/promises"
import { join } from "node:path"

const post = async (url, token, body, seconds = 8) => {
  try {
    const response = await fetch(url, { method: "POST", headers: { authorization: \`Bearer \${token}\`, "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(seconds * 1000) })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

${OPENCODE_REQUEST_RECORDER}
${OPENCODE_GATE_CHECK}
export default {
  id: "${OPENCODE_CALL_PLUGIN_ID}",
  async setup(context) {
    const { url, token, requests } = context.options
    if (requests && context.session && typeof context.session.hook === "function") {
      for (const kind of ["context", "compaction"]) {
        await context.session.hook(kind, (request) => {
          try {
            record(requests, kind, request)
          } catch {}
        })
      }
    }
    if (process.env.MAKO_OPENCODE_ZEN === "1" && context.shell && typeof context.shell.hook === "function") {
      await context.shell.hook("create.before", async (shell) => {
        if (shell.env) delete shell.env.OPENCODE_API_KEY
      })
    }
    if (!url) return
    await context.tool.hook("execute.before", async (call) => {
      // The shell's call may be held while a build waits for room on the machine: it says how long, and waits that long.
      const shell = ${OPENCODE_SHELLS}.includes(call.tool)
      const answer = await post(shell ? \`\${url}/pre${buildWaitUrl("")}\` : \`\${url}/pre\`, token, { tool_name: call.tool, tool_input: call.input }, shell ? ${BUILD_HOOK_SECONDS} : 8)
      checkGate(call.tool, answer)
    })
    await context.tool.hook("execute.after", async (call) => {
      if (call.status !== "completed") return
      const answer = await post(\`\${url}/post\`, token, { tool_name: call.tool, tool_input: call.input })
      const note = answer && answer.hookSpecificOutput && answer.hookSpecificOutput.additionalContext
      if (!note) return
      const result = call.result ?? {}
      const content = typeof result.content === "string" ? \`\${result.content}\\n\\n\${note}\`
        : Array.isArray(result.content) ? [...result.content, { type: "text", text: note }]
        : note
      call.result = { ...result, content }
    })
  },
}
`

/** Where Mako's plugin records the requests of this computer's OpenCode sessions, one file a session, for their traces. */
export function openCodeRequestsFolder(): string {
  return join(tmpdir(), "mako-opencode-requests")
}

/** A session's file in that folder, named as the plugin names it. */
export function openCodeRequestsFile(sessionId: string): string {
  return join(openCodeRequestsFolder(), `${sessionId.replace(/[^A-Za-z0-9_-]/g, "_")}.jsonl`)
}

/** How Mako's plugin folder's name begins. */
const MAKO_OPENCODE_PLUGIN = "mako-opencode-calls-"

/** The plugin's folder, the same for every launch of this build: OpenCode loads a folder holding `server.js`, never a bare file. */
async function pluginFolder(): Promise<string> {
  const folder = join(tmpdir(), `${MAKO_OPENCODE_PLUGIN}${createHash("sha256").update(PLUGIN_SOURCE).digest("hex").slice(0, 16)}`)
  await publishFile(join(folder, "server.js"), PLUGIN_SOURCE, { mode: 0o600, dirMode: 0o700 })
  return folder
}

const Config = z.lazy(() => z.looseObject({ plugins: z.array(z.json()).optional() }))

/**
 * Names Mako's plugin in the launch's inline config, after the person's own
 * (`plugins`, v2's key; their `plugin/` folders load as before): to gate calls
 * where the launch routes them and has Mako's server to post to, and to record
 * each request in `requests` for what the model saw.
 */
export async function configureOpenCodeCalls(env: NodeJS.ProcessEnv, conversation: string, gate: { url: string; token: string } | undefined, requests?: string): Promise<string | undefined> {
  if (!gate && !requests) return undefined
  const errors: ParseError[] = []
  const config = Config.parse(parse(env.OPENCODE_CONFIG_CONTENT || "{}", errors, { allowTrailingComma: true }))
  if (errors.length) throw new Error("OpenCode inline configuration contains invalid JSON.")
  const folder = await pluginFolder()
  const plugin = { package: folder, options: { ...gate, ...requests && { requests } } }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config, plugins: [...config.plugins ?? [], plugin] })
  if (gate) hostLog("routing", "native calls gated", { harness: "opencode", via: "plugin execute.before", conversation })
  return folder
}
