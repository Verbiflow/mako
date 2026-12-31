import { z } from "zod"
import { randomUUID } from "node:crypto"
import { parseArgs } from "node:util"
import type { AgentCaller } from "@mako/host/contracts/agents"
import { SESSION_VARIABLE } from "@mako/host/contracts/thread-identity"
import { AUTOMATION_TOOL, HARNESS_TOOL, SETTINGS_TOOL, THREAD_ACT_TOOL, THREAD_MOVE_TOOL, type AutomationActInput, type HarnessActInput, type SettingsInput, type ThreadActInput, type ThreadsMoveInput, type ThreadToolDefinition } from "@mako/host/contracts/thread-tools"
import { ThreadMoveAnswerSchema, threadToolText } from "@mako/host/conversations/thread-move-tool"
import { localHost } from "./transport.js"
import { toldHost } from "./agents.js"
import { localWords } from "@mako/protocol/computer-words"

export const THREAD_HELP = localWords(`  mako thread move cloud|back|device <name> [--conversation <id>] [--key <k>]
                    cloud: Move to the cloud, or Continue in the cloud for another device's Thread while it's off.
                    device <name>: to another of your devices, as the account names it.
                    back: Bring it back to this Mac. From a Thread's shell (${SESSION_VARIABLE}) it moves that Thread,
                    as thread_move does; from your own shell, name the conversation, and it waits for the move's end.
  mako thread model [name] [--key <k>]
                    From this Thread's shell, list models or select one for the next message after this turn.
  mako thread rename <title> | archive | restore | file <apex> | unfile | status <backlog|in-progress|in-review|done|none> | unread [--conversation <id>] [--key <k>]
                    Rename, Archive and Restore on the Thread's menu, as the thread tool does.
                    --conversation takes a conversation's ID, or its Thread's ID or handle (mako-7f3k, or 7f3k).
  mako settings read | set <setting> <value>
                    What the settings tool reads and changes: hand-off-on-sleep, continue-after-restart, models
                    (top to bottom, comma-separated: claude for its default, claude:opus for an added model), run-out
                    (wait or ask), commit-model, keep-awake and keep-awake-lid-closed.
  mako harness read | install <harness> | update <harness>
                    Install and Update in Settings › Harnesses, as the harness tool does.
  mako automation list | get <id> | runs <id> | run_now <id> | disable <id> | enable <id> | delete <id>
                    The person's automations, as the automation tool does; run, on and off still name
                    run_now, enable and disable. From a shell outside any Thread they apply at once.`)

const OPTIONS = {
  conversation: { type: "string" },
  key: { type: "string" },
  socket: { type: "string" },
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const

function caller(): AgentCaller {
  const session = process.env[SESSION_VARIABLE]
  return session ? { kind: "agent", session } : { kind: "person" }
}

/** `mako thread move <to>`'s input, from its arguments. */
function threadMoveInput(argv: string[]): ThreadsMoveInput {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  const [, , to, ...name] = positionals
  const base = { clientKey: values.key ?? randomUUID(), ...(values.conversation && { conversation: values.conversation }) }
  // `device <name>`: another of the person's devices, its name possibly of several words.
  if (to === "device" && name.length) return { to, device: name.join(" "), ...base }
  if (to !== "cloud" && to !== "back") throw new Error("thread move needs where: cloud, back, or device <name>")
  return { to, ...base }
}

const StatusSchema = z.enum(["backlog", "in-progress", "in-review", "done", "none"], { error: "status takes backlog, in-progress, in-review, done or none" })

/** `mako thread rename|archive|restore|file|unfile`'s input, from its arguments. */
export function threadActInput(argv: string[]): ThreadActInput {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  const [, action, ...words] = positionals
  if (action === "model") {
    if (values.conversation) throw new Error("Select a model only from the active Thread.")
    return { action, clientKey: values.key ?? randomUUID(), ...(words.length && { model: words.join(" ") }) }
  }
  if (action !== "rename" && action !== "archive" && action !== "restore" && action !== "file" && action !== "unfile" && action !== "status" && action !== "unread") throw new Error("thread needs a command: move, model, rename, archive, restore, file, unfile, status or unread")
  const named = words.length ? words.join(" ") : undefined
  const status = action === "status" ? StatusSchema.parse(named) : undefined
  return { action, clientKey: values.key ?? randomUUID(), ...(status ? { status } : named && (action === "file" ? { apex: named } : { title: named })), ...(values.conversation && { conversation: values.conversation }) }
}

/** `mako settings read|set`'s input, from its arguments. */
export function settingsInput(argv: string[]): SettingsInput {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  const [, action, setting, value] = positionals
  const key = values.key ?? randomUUID()
  if (action === "read") return { action, clientKey: key }
  if (action !== "set" || !setting || value === undefined) throw new Error("settings needs read, or set <setting> <value>")
  const parsed = value === "true" ? true : value === "false" ? false : setting === "models" || setting === "harness-order" ? value.split(",") : value
  return { action, setting, value: parsed, clientKey: key }
}

/** `mako harness read|install|update`'s input, from its arguments. */
export function harnessInput(argv: string[]): HarnessActInput {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  const [, action, harness] = positionals
  if (action !== "read" && action !== "install" && action !== "update") throw new Error("harness needs read, install <harness> or update <harness>")
  return { action, clientKey: values.key ?? randomUUID(), ...(harness && { harness }) }
}

const AUTOMATION_ACTIONS = {
  list: "list", get: "get", runs: "runs", run_now: "run_now", disable: "disable", enable: "enable", delete: "delete",
  // The words before the automation tool took proposals.
  run: "run_now", on: "enable", off: "disable",
} satisfies Record<string, AutomationActInput["action"]>

/** `mako automation <action> [id]`'s input, from its arguments. */
export function automationInput(argv: string[]): AutomationActInput {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  const [, said, id] = positionals
  const action = Object.entries(AUTOMATION_ACTIONS).find(([word]) => word === said)?.[1]
  if (!action) throw new Error("automation needs list, get <id>, runs <id>, run_now <id>, disable <id>, enable <id> or delete <id>")
  return { action, clientKey: values.key ?? randomUUID(), ...(id && { id }) }
}

/** `mako settings`, `mako harness` and `mako automation`: the same host calls as the in-Thread `settings`, `harness` and `automation`. A refusal exits 1. */
export async function settingsMain(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  if (values.help) return void process.stdout.write(`${THREAD_HELP}\n`)
  const tool = positionals[0] === "harness" ? HARNESS_TOOL : positionals[0] === "automation" ? AUTOMATION_TOOL : SETTINGS_TOOL
  await toolMain(values.socket, values.json, tool, () => tool === HARNESS_TOOL ? harnessInput(argv) : tool === AUTOMATION_TOOL ? automationInput(argv) : settingsInput(argv))
}

/** `mako thread`: the same host calls as the in-Thread `thread_move` and `thread`. A refusal exits 1. */
export async function threadMain(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS })
  if (values.help) return void process.stdout.write(`${THREAD_HELP}\n`)
  const tool = positionals[1] === "move" ? THREAD_MOVE_TOOL : THREAD_ACT_TOOL
  await toolMain(values.socket, values.json, tool, () => tool === THREAD_MOVE_TOOL ? threadMoveInput(argv) : threadActInput(argv))
}

/**
 * One Thread tool's call from the command: its input from the arguments, the host's answer printed. A refusal exits
 * 1; how it went, and arguments the command can't read, are told to the host (`toldHost`).
 */
async function toolMain(socket: string | undefined, json: boolean | undefined, tool: ThreadToolDefinition, input: () => object): Promise<void> {
  const transport = localHost(socket ? { socket } : {})
  try {
    let read: object
    try {
      read = input()
    } catch (error) {
      await toldHost(transport, "cli", tool.mcp.name, "usage")
      throw error
    }
    const result = ThreadMoveAnswerSchema.parse(await transport.call(tool.channel, [caller(), read]))
    process.stdout.write(`${json ? JSON.stringify(result) : threadToolText(result)}\n`)
    if (result.refused !== undefined) process.exitCode = 1
    await toldHost(transport, "cli", tool.mcp.name, result.refused)
  } finally {
    transport.close()
  }
}
