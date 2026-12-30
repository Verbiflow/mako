import { BUILD_HOOK_SECONDS, buildWaitUrl } from "../../contracts/build-gate.js"
import { existsSync } from "node:fs"
import { readdir, readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { McpServer } from "@agentclientprotocol/sdk"
import { agyDataDirectory } from "@mako/sessions"
import { ANTIGRAVITY_VOCABULARY, type NativeTool } from "@mako/sessions/harnesses"
import type { ToolKind } from "@mako/sessions/tool-identity"
import { onWindows } from "../../base/platform.js"
import { publishFile } from "../../base/published-files.js"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import { foldersDown, gitRoot } from "../../tools/index.js"
import { AGY_SPAWNS } from "./routing.js"
import { conversationCallGate } from "../call-gate.js"

/**
 * agy's hooks, as 1.5.22 runs them (its `hooks.json` docs and changelog in the binary; proven against a scripted
 * Gemini endpoint in a scratch home, 2026-12-02): command hooks in a `hooks.json` of a customization root, which is
 * the launch's app data folder (`~/.gemini/antigravity-cli`, or the folder `--app-data-dir` names) or a workspace's
 * `.agents/`. agy has no ACP client hooks. Each hook gets the call or the turn's end as JSON on stdin and prints its
 * answer: a PreToolUse that prints nothing leaves the call to agy's own permissions, `{}` denies it (a failing or
 * timed-out command did too through 1.5.24; from 1.5.25 its call goes on, measured 2026-12-06),
 * `{"decision": "deny", "reason"}` refuses it with the reason as the call's error; PostToolUse can only replace a
 * call's whole result; PostInvocation's `injectSteps` system message is in the model's next request; a Stop answered
 * `{"decision": "continue", "reason"}` sends the agent on in the same ACP turn, the reason as a system message, at
 * most ten times a turn.
 *
 * The person's own roots are theirs, so Mako's hooks live in a folder of its own that each launch routing calls adds
 * to the session's workspaces (`--add-dir`), whose `.agents/hooks.json` agy reads beside the person's. agy keeps a
 * session's workspaces with it, so the folder is one per host, written the same every time, and the hooks read where
 * to post from the launch's environment: a launch that doesn't route calls, or the person's own agy reopening the
 * session, runs them as no-ops.
 */

/** The conversation server's hook address for this launch (`/calls/hook`) and its grant, as the agy process's environment carries them. */
export const AGY_CALLS_VARIABLE = "MAKO_ANTIGRAVITY_CALLS"
export const AGY_CALLS_AUTHORIZATION = "MAKO_ANTIGRAVITY_CALLS_AUTHORIZATION"

/**
 * The kinds of agy's tools that only read: a file read, a web search, its checklist, a question. Every other tool of
 * its vocabulary may change the workspace or start something that does, so a turn's checkpoint holds it.
 */
const AGY_READING_KINDS: ReadonlySet<ToolKind> = new Set<ToolKind>(["read", "web-search", "todo", "question"])

/**
 * agy's tools that may write, by the names its hooks see, which are its function names (1.5.22: `read_file`,
 * `write_file`, `edit_file`, `run_command`, `update_steps`, `manage_task`, `search_web`, `run_workflow` each seen as
 * itself): its shell, its file writes, its background tasks, timers, workflows and subagents.
 */
export const AGY_WRITING_TOOLS: readonly string[] = Object.entries<NativeTool>(ANTIGRAVITY_VOCABULARY.tools)
  .filter(([, tool]) => !AGY_READING_KINDS.has(tool.kind))
  .flatMap(([name, tool]) => [name, ...(tool.aliases ?? [])])

/** Whether agy's tool `name` only reads, so Mako's hook never runs for it. */
export function agyToolReads(name: string): boolean {
  return Object.entries<NativeTool>(ANTIGRAVITY_VOCABULARY.tools).some(([known, tool]) => (known === name || tool.aliases?.includes(name) === true) && AGY_READING_KINDS.has(tool.kind))
}

/**
 * Which calls Mako's PreToolUse hook runs for: agy's writing tools and every MCP tool, which its hooks name
 * `mcp_<server>_<tool>`. agy anchors the pattern. A tool a later agy adds is matched once the vocabulary names it:
 * `scripts/test-antigravity-hooks.ts` fails on a recorded tool list that has one this neither matches nor knows as
 * reading.
 */
const coordinated = new Set([...Object.keys(AGY_SPAWNS.tools), ...AGY_SPAWNS.messages?.tools ?? [], ...Object.keys(AGY_SPAWNS.schedules?.tools ?? {})])
const AGY_COORDINATION = [...coordinated].join("|")
export const AGY_WRITE_MATCHER = `${AGY_WRITING_TOOLS.filter(tool => !coordinated.has(tool)).join("|")}|mcp_.*`
/** The calls whose routing note Mako may give after they ran: its shell and MCP tools. */
const AGY_ROUTED = "run_command|mcp_.*"

/**
 * One endpoint for every event (agy names the event in what it sends, `hookEventName`): post it to Mako where the
 * launch's environment says where, and print the answer, or nothing. It always succeeds, so only what Mako prints
 * decides (agy through 1.5.24 denied a call whose PreToolUse failed, and 1.5.25 lets it go on): a Mako that can't be
 * reached, or a grant that no longer holds (`-f`), refuses only tools that can start or coordinate work. A restored
 * workspace without a launch address must still do nothing, including in a standalone agy session.
 */
const unavailable = JSON.stringify({ decision: "deny", reason: "Mako could not check this call. Report the blocked work and keep the same restrictions until the Thread reconnects." })
const hookCommand = (seconds: number, query: string, coordination = false) => `if [ -n "$${AGY_CALLS_VARIABLE}" ]; then curl -sf -m ${seconds} -X POST --data-binary @- -H "Authorization: $${AGY_CALLS_AUTHORIZATION}" "$${AGY_CALLS_VARIABLE}${query}"${coordination ? ` || echo '${unavailable}'` : ""}; else cat >/dev/null; fi; exit 0`
const HOOK_COMMAND = hookCommand(8, "")
/** What the hook before a call adds to Mako's address: it may be held that long while a build waits for room (`BuildGate`). */
const BUILD_QUERY = buildWaitUrl("")
/** The same before a call, which says how long it may be held and waits that long. */
const PRE_HOOK_COMMAND = hookCommand(BUILD_HOOK_SECONDS, BUILD_QUERY)

/**
 * On Windows agy runs a hook's command with `cmd /c`, as written (1.5.8 on), in the folder that holds its
 * `hooks.json` (its hooks docs). So the command is Mako's batch file beside it, by its relative path: no path of the
 * person's (a user folder with a space in it) is ever on the command line to be quoted. The batch does what
 * `HOOK_COMMAND` does with Windows's own curl (in `System32` since Windows 10 1803), and drains stdin with `more`
 * when the launch posts nowhere.
 */
export const AGY_WINDOWS_HOOK = "mako-hook.cmd"
const WINDOWS_HOOK_COMMAND = `.\\${AGY_WINDOWS_HOOK}`
const WINDOWS_PRE_HOOK_COMMAND = `${WINDOWS_HOOK_COMMAND} build`
export const AGY_WINDOWS_HOOK_SCRIPT = [
  "@echo off",
  "rem Mako's hook for agy, run by the hooks.json beside it. It posts the event on stdin to Mako where the launch's",
  "rem environment says, and prints Mako's answer, or nothing. It always succeeds, so only what Mako prints decides.",
  "rem Run as `build` before a call, it may be held while a build waits for room, and says how long.",
  "setlocal",
  `set "seconds=8"`,
  `set "query="`,
  `if "%~1"=="build" set "seconds=${BUILD_HOOK_SECONDS}"`,
  `if "%~1"=="build" set "query=${BUILD_QUERY}"`,
  `if not defined ${AGY_CALLS_VARIABLE} goto drain`,
  `"%SystemRoot%\\System32\\curl.exe" -sf -m %seconds% -X POST --data-binary @- -H "Authorization: %${AGY_CALLS_AUTHORIZATION}%" "%${AGY_CALLS_VARIABLE}%%query%"`,
  `if errorlevel 1 if "%~2"=="coordinate" echo ${unavailable}`,
  "exit /b 0",
  ":drain",
  "more >nul",
  "exit /b 0",
  "",
].join("\r\n")

/** Mako's `hooks.json`, named `mako` among the person's: the call bounds, the routing note after a call, and the Fin's stop ask. */
export function agyHooks(windows = onWindows()) {
  const handler = [{ type: "command", command: windows ? WINDOWS_HOOK_COMMAND : HOOK_COMMAND, timeout: 10 }]
  const pre = [{ type: "command", command: windows ? WINDOWS_PRE_HOOK_COMMAND : PRE_HOOK_COMMAND, timeout: BUILD_HOOK_SECONDS + 2 }]
  const coordinate = windows ? `${WINDOWS_PRE_HOOK_COMMAND} coordinate` : hookCommand(BUILD_HOOK_SECONDS, BUILD_QUERY, true)
  return { mako: {
    PreToolUse: [
      { matcher: AGY_WRITE_MATCHER, hooks: pre },
      { matcher: AGY_COORDINATION, hooks: [{ type: "command", command: coordinate, timeout: BUILD_HOOK_SECONDS + 2 }] },
    ],
    PostToolUse: [{ matcher: AGY_ROUTED, hooks: handler }],
    PostInvocation: handler,
    Stop: handler,
  } }
}

/** The folder of Mako's own that a launch adds as a workspace, whose `.agents/hooks.json` holds Mako's hooks. */
export function agyHooksFolder(dataRoot: string): string {
  return join(dataRoot, "antigravity-hooks")
}

/** Whether Mako's hook can run here: on Windows, only where Windows's own curl is, which the batch runs. */
export function agyHooksRun(env: NodeJS.ProcessEnv = process.env, windows = onWindows()): boolean {
  if (!windows) return true
  const system = env.SystemRoot ?? env.SYSTEMROOT ?? env.windir
  return system !== undefined && existsSync(join(system, "System32", "curl.exe"))
}

/**
 * Writes Mako's hooks where a launch reads them, when they aren't there already, and returns the folder to add; none
 * where the hook can't run (`agyHooksRun`), and then the launch's instructions carry the refused routes as rules.
 */
export async function prepareAgyHooks(dataRoot: string, windows = onWindows()): Promise<string | undefined> {
  if (!agyHooksRun(process.env, windows)) return undefined
  const folder = agyHooksFolder(dataRoot)
  const files = [{ path: join(folder, ".agents", "hooks.json"), text: JSON.stringify(agyHooks(windows), null, 2) + "\n" }]
  if (windows) files.push({ path: join(folder, ".agents", AGY_WINDOWS_HOOK), text: AGY_WINDOWS_HOOK_SCRIPT })
  for (const { path, text } of files)
    if (await readFile(path, "utf8").catch(() => undefined) !== text) await publishFile(path, text, { mode: 0o644 })
  return folder
}

/** Puts this launch's hook address and grant in the agy process's environment, from Mako's own server: none without it. */
export function routeAgyCalls(servers: readonly McpServer[], env: NodeJS.ProcessEnv): void {
  const gate = conversationCallGate(servers)
  if (!gate) {
    delete env[AGY_CALLS_VARIABLE]
    delete env[AGY_CALLS_AUTHORIZATION]
    return
  }
  env[AGY_CALLS_VARIABLE] = `${gate.url}/hook`
  env[AGY_CALLS_AUTHORIZATION] = gate.authorization
}

const HookEvents = z.lazy(() => z.record(z.string(), z.unknown()))
/** A `hooks.json`: hooks by name, each its events (an event a list), maybe `enabled: false`. */
const HooksFile = z.lazy(() => z.record(z.string(), z.object({ enabled: z.boolean().optional() }).catchall(z.unknown())))
const McpConfig = z.lazy(() => z.object({ mcpServers: z.record(z.string(), z.object({ command: z.string().optional(), disabled: z.boolean().optional() }).loose()).optional() }).loose())

/** A file read as `schema`; undefined when it isn't there. Any other failure throws. */
async function read<Read>(path: string, schema: z.ZodType<Read>): Promise<Read | undefined> {
  let text: string
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) return undefined
    throw error
  }
  return schema.parse(JSON.parse(text.replace(/^\uFEFF/, "")))
}

const anyHook = (file: z.infer<typeof HooksFile> | undefined) => Object.values(file ?? {}).some((hook) =>
  hook.enabled !== false && Object.entries(HookEvents.parse(hook)).some(([event, handlers]) => event !== "enabled" && Array.isArray(handlers) && handlers.length > 0))

/** Whether a folder holds anything: an installed plugin brings its own hooks and MCP servers. */
const anyEntry = (path: string) => readdir(path).then((entries) => entries.some((entry) => !entry.startsWith(".")), () => false)

/**
 * Whether the person's own code may run in an agy session beside Mako's hook, so a write could go before a turn's
 * checkpoint holds the workspace. agy says nothing of what it loads, so this reads what Mako knows it reads:
 *
 * - a hook in the launch's own root (`hooks.json` in its app data folder) or in `.agents/`, `.agent/`, `_agents/` or
 *   `_agent/` of any folder from the repository's root down to `cwd`;
 * - an installed plugin, in its root's or the shared config's `plugins/`, which may bring hooks and MCP servers;
 * - an MCP server run as a process: one Mako passes the launch that isn't its own (`servers`), or one in the person's
 *   `~/.gemini/config/mcp_config.json`.
 *
 * A file that can't be read or isn't what it should be counts too.
 */
export async function agyPersonCodeRuns(launch: { env: NodeJS.ProcessEnv; cwd: string; servers: readonly { name: string; process: boolean }[] }): Promise<boolean> {
  if (launch.servers.some((server) => server.process)) return true
  const gemini = launch.env.GEMINI_HOME || join(launch.env.HOME || homedir(), ".gemini")
  // A launch with no `--app-data-dir` (a Google sign-in) keeps its root where the terminal CLI does (1.5.22).
  const root = join(gemini, launch.env.GEMINI_API_KEY ? agyDataDirectory(launch.env) : "antigravity-cli")
  try {
    const hooks = [join(root, "hooks.json")]
    const top = await gitRoot(launch.cwd) ?? launch.cwd
    for (const folder of foldersDown(top, launch.cwd))
      for (const dot of [".agents", ".agent", "_agents", "_agent"]) hooks.push(join(folder, dot, "hooks.json"))
    for (const path of hooks) if (anyHook(await read(path, HooksFile))) return true
    for (const plugins of [join(root, "plugins"), join(gemini, "config", "plugins")]) if (await anyEntry(plugins)) return true
    const mcp = await read(join(gemini, "config", "mcp_config.json"), McpConfig)
    return Object.values(mcp?.mcpServers ?? {}).some((server) => server.command !== undefined && server.disabled !== true)
  } catch {
    return true
  }
}

/** Whether an agy launch holds its agent's writes: Mako's conversation server is among its servers, and nothing of the person's runs beside the hook. */
export async function agyHoldsWrites(launch: { env: NodeJS.ProcessEnv; cwd: string; servers: readonly { name: string; process: boolean }[] }): Promise<boolean> {
  return launch.servers.some((server) => server.name === MAKO_THREAD_SERVER && !server.process) && !await agyPersonCodeRuns(launch)
}
