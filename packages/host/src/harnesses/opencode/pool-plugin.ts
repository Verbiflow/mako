import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse, type ParseError } from "jsonc-parser"
import { z } from "zod"
import { PROVIDER_MARK } from "../../base/host-environment.js"
import { publishFile } from "../../base/published-files.js"
import { BUILD_HOOK_SECONDS } from "../../contracts/build-gate.js"
import { OPENCODE_CALL_PLUGIN_ID, OPENCODE_REQUEST_RECORDER, OPENCODE_SHELL_TOOLS } from "./call-plugin.js"

/** How long the plugin waits for the relay: over the relay's own wait for a conversation's gate. */
const RELAY_MS = 12_000
/** How long it waits for a shell's call, which the gate may hold while a build waits for room (`BuildLane`). */
const SHELL_MS = (BUILD_HOOK_SECONDS + 4) * 1000

/**
 * Mako's plugin in a shared OpenCode server (`OpenCodePool`). OpenCode loads it once in each folder the server runs,
 * and each folder runs one conversation, so everything per conversation is the folder's, which the plugin asks Mako's
 * relay for (`relay.ts`) with the folder it loaded in:
 * - a shell's environment, which replaces what the shell inherits from the server, keeping what OpenCode set for it and
 *   the server's mark with the conversation's part of it (`PROVIDER_MARK`), so what the shell leaves running can be ended;
 * - Mako's primer and the project's instruction files, added to each request the folder's sessions send their model;
 * - the gate for each tool call, as the call plugin posts it (`call-plugin.ts`), to the folder's own conversation; a
 *   shell's call waits as long as the gate may hold it for a build.
 * Subagents run in their parent's folder (OpenCode ignores a child's location), so they get the same.
 *
 * It fails closed: a shell the relay gives no environment isn't started, a request it gives no primer isn't sent, and a
 * call it doesn't answer is denied. So a session whose conversation left the folder can do nothing more.
 *
 * The relay's token is never in the server's environment or arguments, which any process of the same user can read
 * (`ps eww`): the plugin reads it from a private file the first time it loads and deletes the file. OpenCode evaluates
 * the module again for each folder; the token is kept on `globalThis`, which those evaluations share.
 *
 * Once its hooks are in place it says which it could install (`/hello`). The pool runs a conversation in a folder only
 * after that, with all three; otherwise the conversation gets a server of its own.
 */
const POOL_PLUGIN_SOURCE = `import { appendFile, mkdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

${OPENCODE_REQUEST_RECORDER}
const REFUSED = "Mako's relay refused this; the conversation may have closed."
const SHELLS = ${JSON.stringify(OPENCODE_SHELL_TOOLS)}
const ask = async (relay, token, path, body, ms = ${RELAY_MS}) => {
  const response = await fetch(relay + path, { method: "POST", headers: { authorization: \`Bearer \${token}\`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) })
  if (!response.ok) throw new Error(REFUSED)
  return await response.json()
}
const tokens = (globalThis.__makoOpenCodePool ??= new Map())
const tokenOf = (file) => {
  if (!tokens.has(file)) tokens.set(file, readFile(file, "utf8").then((text) => text.trim(), () => "").finally(() => rm(file, { force: true }).catch(() => {})))
  return tokens.get(file)
}
const SERVER = { ...process.env }
const block = (system, text) => system.length && typeof system[0] === "string" ? text : { type: "text", text }

export default {
  id: "${OPENCODE_CALL_PLUGIN_ID}",
  async setup(context) {
    const { relay, tokenFile, requests } = context.options
    const folder = context.location && context.location.directory
    const token = await tokenOf(tokenFile)
    const hooks = {
      shell: Boolean(context.shell && typeof context.shell.hook === "function"),
      context: Boolean(context.session && typeof context.session.hook === "function"),
      tool: Boolean(context.tool && typeof context.tool.hook === "function"),
    }
    if (!folder || !token) return
    if (hooks.context) {
      await context.session.hook("context", async (request) => {
        const answer = await ask(relay, token, "/context", { folder, session: String(request.sessionID ?? "") })
        if (answer.text && Array.isArray(request.system) && !request.system.some((given) => (typeof given === "string" ? given : given && given.text) === answer.text)) request.system.push(block(request.system, answer.text))
        try {
          if (requests) record(requests, "context", request)
        } catch {}
      })
      if (requests) await context.session.hook("compaction", (request) => {
        try {
          record(requests, "compaction", request)
        } catch {}
      })
    }
    if (hooks.shell) {
      await context.shell.hook("create.before", async (shell) => {
        const answer = await ask(relay, token, "/env", { folder })
        if (!answer.env || typeof answer.env !== "object") throw new Error(REFUSED)
        const env = shell.env ?? {}
        const own = Object.fromEntries(Object.entries(env).filter(([key, value]) => SERVER[key] !== value))
        for (const key of Object.keys(env)) delete env[key]
        Object.assign(env, answer.env, own)
        if (SERVER.${PROVIDER_MARK}) env.${PROVIDER_MARK} = [SERVER.${PROVIDER_MARK}, answer.env.${PROVIDER_MARK}].filter(Boolean).join(".")
        shell.env = env
      })
    }
    if (hooks.tool) {
      await context.tool.hook("execute.before", async (call) => {
        const answer = await ask(relay, token, "/pre", { folder, session: call.sessionID, tool_name: call.tool, tool_input: call.input }, SHELLS.includes(call.tool) ? ${SHELL_MS} : ${RELAY_MS})
        const output = answer && answer.hookSpecificOutput
        if (output && output.permissionDecision === "deny" && output.permissionDecisionReason) throw new Error(output.permissionDecisionReason)
      })
      await context.tool.hook("execute.after", async (call) => {
        if (call.status !== "completed") return
        const answer = await ask(relay, token, "/post", { folder, session: call.sessionID, tool_name: call.tool, tool_input: call.input }).catch(() => ({}))
        const note = answer && answer.hookSpecificOutput && answer.hookSpecificOutput.additionalContext
        if (!note) return
        const result = call.result ?? {}
        const content = typeof result.content === "string" ? \`\${result.content}\\n\\n\${note}\`
          : Array.isArray(result.content) ? [...result.content, { type: "text", text: note }]
          : note
        call.result = { ...result, content }
      })
    }
    await ask(relay, token, "/hello", { folder, hooks }).catch(() => {})
  },
}
`

/** The pool plugin's folder, the same for every server of this build: OpenCode loads a folder holding `server.js`. */
export async function openCodePoolPluginFolder(): Promise<string> {
  const folder = join(tmpdir(), `mako-opencode-pool-${createHash("sha256").update(POOL_PLUGIN_SOURCE).digest("hex").slice(0, 16)}`)
  await publishFile(join(folder, "server.js"), POOL_PLUGIN_SOURCE, { mode: 0o600, dirMode: 0o700 })
  return folder
}

const Config = z.lazy(() => z.looseObject({ plugins: z.array(z.json()).optional() }))

/** Names the pool plugin in a shared server's inline config, after the person's own, with where it finds the relay. */
export function configureOpenCodePoolPlugin(env: NodeJS.ProcessEnv, folder: string, options: { relay: string; tokenFile: string; requests?: string }): void {
  const errors: ParseError[] = []
  const config = Config.parse(parse(env.OPENCODE_CONFIG_CONTENT || "{}", errors, { allowTrailingComma: true }))
  if (errors.length) throw new Error("OpenCode inline configuration contains invalid JSON.")
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...config, plugins: [...config.plugins ?? [], { package: folder, options }] })
}
