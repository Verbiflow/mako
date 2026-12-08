import type { ANTIGRAVITY_VOCABULARY } from "./antigravity.js"
import type { CLAUDE_VOCABULARY } from "./claude.js"
import type { CODEX_VOCABULARY } from "./codex.js"
import type { CURSOR_VOCABULARY } from "./cursor.js"
import type { DEVIN_VOCABULARY } from "./devin.js"
import type { GROK_VOCABULARY } from "./grok.js"
import type { OPENCODE_VOCABULARY } from "./opencode.js"
import type { BackgroundRole } from "./vocabulary.js"

/** One harness's roles, by the native name its vocabulary declares the tool under. */
type Roles<Vocabulary extends { tools: object }> = { readonly [Tool in keyof Vocabulary["tools"]]?: BackgroundRole }

/** How Grok names a task it left running to the model: `<task-id>01a2…</task-id>`. */
const GROK_TASK = /<task-id>([^<\s]+)<\/task-id>/

/**
 * What each harness's background tools do beyond what their kind says (`BackgroundRole`), as each build was run
 * against the scripted model on 2026-12-03 (`npm run prove:background-rows-live`, the fixtures of
 * `test:background-rows`). A tool its harness declares and this leaves out reads by its kind alone.
 */
export const BACKGROUND_ROLES = {
  claude: {
    // A command it backgrounds, asked to or past its timeout, answers with the task id TaskOutput and TaskStop name.
    Bash: { handle: { result: /(?:background with ID|moved to the background \(ID): ([\w-]+)/ } },
    TaskOutput: { on: "either" },
    TaskStop: { on: "either" },
    // An agent it runs in the background answers with the id TaskOutput, TaskStop and SendMessage name.
    Agent: { handle: { result: /agentId: ([\w-]+)/ } },
  } satisfies Roles<typeof CLAUDE_VOCABULARY>,
  codex: {
    // One still running when it yields answers its session (`Process running with session ID 58620`, or
    // `"session_id":58620` inside a code cell), which write_stdin names. Live, the app-server keeps it one item that
    // streams to its end, its polls drawing nothing.
    exec_command: { handle: { result: /(?:session ID |"session_id":\s*)(\d+)/ } },
    // With nothing to write it only reads what the command printed since.
    write_stdin: { input: "chars" },
    interrupt_agent: { acts: "stop", on: "agent" },
    close_agent: { acts: "stop", on: "agent" },
  } satisfies Roles<typeof CODEX_VOCABULARY>,
  grok: {
    // One left running answers the model `<task-id>…</task-id>`, which its store keeps; ACP streams the output instead.
    run_terminal_command: { handle: { result: GROK_TASK } },
    monitor: { handle: { result: GROK_TASK } },
    get_command_or_subagent_output: { on: "either" },
    kill_command_or_subagent: { on: "either" },
    spawn_subagent: { handle: { result: /subagent_id: (\S+)/ } },
  } satisfies Roles<typeof GROK_VOCABULARY>,
  opencode: {
    // One it backgrounds, asked to or past its timeout, answers "Command moved to the background (shell ID: sh_…)", the roster's id for it.
    shell: { handle: { result: /\(shell ID: ([\w-]+)\)/ } },
  } satisfies Roles<typeof OPENCODE_VOCABULARY>,
  devin: {
    // The model names the shell a command runs in; get_output, write_to_process and kill_shell name it again.
    exec: { handle: { args: "shell_id" } },
  } satisfies Roles<typeof DEVIN_VOCABULARY>,
  antigravity: {
    // One still running after `WaitMsBeforeAsync` goes on as a background task; the model reads "Tool is running as a
    // background task with task id: <session>/task-2", which a saved conversation keeps and ACP never says.
    run_command: { handle: { result: /background task with task id: (\S+)/ } },
    // A kill of a task that had finished fails "cannot kill task "<session>/task-11104": task is not running (status:
    // DONE)" (1.5.25, 2026-12-08): the model sent it as the task ended.
    manage_task: { handle: { args: "TaskId" }, input: "Input", by: { key: "Action", values: { list: "list", status: "read", send_input: "input", kill: "stop" } }, over: /task is not running \(status: DONE\)/ },
  } satisfies Roles<typeof ANTIGRAVITY_VOCABULARY>,
  // Its SDK's shell can't leave a command running; AwaitShell, in older stores, reads one by a number no call names.
  cursor: {} satisfies Roles<typeof CURSOR_VOCABULARY>,
} as const

/** Each harness's roles by tool, looked up by name. */
const ROLES: ReadonlyMap<string, ReadonlyMap<string, BackgroundRole>> = new Map(
  Object.entries(BACKGROUND_ROLES).map(([harness, roles]) => [harness, new Map(Object.entries<BackgroundRole>(roles))]),
)

/** A harness's declared role for one native tool, by its name. */
export function backgroundRole(harness: string | undefined, name: string): BackgroundRole | undefined {
  return harness === undefined ? undefined : ROLES.get(harness)?.get(name)
}
