import { z } from "zod"
import type { PlanEntry, SessionUpdate } from "@agentclientprotocol/sdk"
import type { AcpDecoderHooks } from "../acp-decoder.js"
import type { AcpContentValue, AcpToolReading, AcpToolUpdate } from "../acp-tool-details.js"
import type { LiveUpdate } from "../live-content.js"
import { exclusiveTokens, type HarnessTokens } from "./tokens.js"
import { defineVocabulary } from "./vocabulary.js"
import { DIRECT_MESSAGES, SETUP_NOTICES } from "../stream-merge.js"

const checked = { version: "1.5.30", on: "2026-12-12", against: "The official agy ACP worker's Gemini request (native-tools/antigravity-1.5.30.json: 1.5.22 adds update_steps and run_command's NotificationTimeoutSeconds, lets edit_file take several Edits, and makes the actions of manage_task, manage_subagents and swarm, and invoke_subagent's Model, enums; no version since, through 1.5.30, changes a tool. run_command's description names the machine agy runs on (`Operating System: mac. Shell: zsh.`), so a recording made on Linux reads 502 characters to a Mac's 499: 1.5.24's, recorded on Linux, is the one that does), session/new response and saved conversations (its 27 decode pairs, recorded on 1.5.30, whose steps and usage read as 1.5.22's), first read on 1.5.15." }
export const ANTIGRAVITY_VOCABULARY = defineVocabulary({
  harness: "antigravity", checked, mcp: [],
  unknownByName: "agy's arguments are its own (`DurationSeconds`, `TaskId`, `Action`), so the first of them says nothing of a tool Mako doesn't know.",
  // agy names its arguments in its own case (`Path`, `CommandLine`); a call's line reads them through `keys`.
  tools: {
    read_file: { kind: "read", keys: { path: ["Path"] } },
    run_command: { kind: "shell", keys: { command: ["CommandLine"], description: ["toolSummary"] } },
    // The conversation's background tasks (commands that outlived their wait, workflows): `list` them, or the one `TaskId`
    // names (`<session>/task-2`) its `status` and log so far, `send_input` to it or `kill` it (1.5.22's enum). A read
    // or a stop of a command, folded into that command's row (`harnesses/background.ts`), never named by the task id.
    manage_task: { kind: "shell-output", label: "Background tasks" },
    send_message: { kind: "agent-message", keys: { prompt: ["Message"] } },
    // A one-shot timer (`DurationSeconds`, fired early by `TimerCondition`, a background task ending) or a recurring one
    // (`CronExpression`) that wakes the agent with `Prompt`: its row says how long it waits, for what, then the prompt.
    schedule: { kind: "wait", label: "Timer", keys: { description: ["Prompt"] } },
    invoke_subagent: { kind: "agent", keys: { description: ["Role"], prompt: ["Prompt"] } },
    define_subagent: { kind: "agents", label: "Define agent", keys: { description: ["Name"] } },
    manage_subagents: { kind: "agents", keys: { description: ["Action"] } },
    write_file: { kind: "write", keys: { path: ["Path"] } },
    edit_file: { kind: "edit", keys: { path: ["Path"] } },
    search_web: { kind: "web-search" },
    run_workflow: { kind: "code", label: "Workflow", keys: { description: ["Description"], code: ["Script"], path: ["ScriptPath"] } },
    swarm: { kind: "agents", label: "Swarm", keys: { description: ["name", "title", "action"] } },
    ask_question: { kind: "question" },
    // The live checklist, drawn as the plan it is (`ANTIGRAVITY_ACP_HOOKS.restated`, `agyStepEntries`); agy 1.5.19 added it.
    update_steps: { kind: "todo" },
  },
  lacks: { search: "It defines no search tool: the agent searches files with grep or rg through run_command." },
  concepts: {
    checked, instructions: {
      files: ["GEMINI.md", "AGENTS.md"], rules: [".agents/rules"], user: ["~/.gemini/GEMINI.md"],
      order: "The global file, then GEMINI.md and AGENTS.md in every directory from the working directory up to the repository's root, deduplicated; never a folder below it. Each file is cut at 24,000 bytes, and rules past a 20,000-token budget become paths. Its includes are `@[label](path)`, so a CLAUDE.md's @path imports aren't (1.5.22).",
      walk: "repository", below: "never", imports: "none", limit: { bytes: 24_000, of: "each" },
    },
    // Command hooks in a customization root's `hooks.json`, each a named group of events (1.5.22's docs and a scratch-home
    // probe): the launch's app data folder, and `.agents/` (or `.agent`, `_agents`, `_agent`) of each workspace, which
    // agy walks up to the repository's root for; a plugin's own. No ACP client hooks. Mako's are a workspace of its own.
    // Each hook gets hookEventName, conversationId and toolCall on stdin, and runs as a command (sh -c; cmd /c on Windows).
    // PreToolUse may also overwrite the call's arguments; Pre/PostInvocation may set terminationBehavior. Kept out of
    // `control`, which the desk's start set carries.
    hooks: {
      config: ["~/.gemini/antigravity-cli/hooks.json", ".agents/hooks.json", ".agent/hooks.json", "_agents/hooks.json", "_agent/hooks.json"],
      events: ["SessionStart", "PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "Stop"],
      control: "JSON in and out. PreToolUse decision allow|deny|ask|force_ask with overwrite; no output leaves the call to its permissions, `{}` denies, a failure or timeout lets it go (1.5.25; denied before). PostToolUse overwriteResult; Pre/PostInvocation injectSteps; Stop decision continue, ten times a turn at most.",
    },
    // In the order the CLI reads them, the first skill of a name winning; it never reads `~/.agents/skills`.
    skills: ["~/.gemini/config/skills", ".gemini/skills", "~/.gemini/antigravity-cli/skills", ".agents/skills", ".agent/skills"],
    commands: { folders: [".agents/workflows"] }, agents: [], mcpConfig: ["~/.gemini/config/mcp_config.json"],
    output: { live: "ACP over stdio", headless: ["text", "json", "stream-json"] },
    models: "The model and thinking-level config options in ACP session/new.",
  },
  storage: { checked, where: "A SQLite file per conversation under the agent's data directory, and one row in conversation_summaries.db.",
    encodings: ["plain"], history: {}, stream: [SETUP_NOTICES, DIRECT_MESSAGES] },
})

/** A protobuf message the CLI stores, by field number: its varints, and its length-delimited values. */
export interface ProtoFields {
  varints: ReadonlyMap<number, number>
  bytes: ReadonlyMap<number, readonly Uint8Array[]>
}

/**
 * A call's counts in the CLI's store, by field number: input the cache didn't
 * supply (2), read from the cache (5), written to it (4), and output (3), or
 * its reasoning (9) and its reply (10) where those are all it gives.
 */
export function agyStoredTokens(usage: ProtoFields): HarnessTokens {
  const count = (field: number) => usage.varints.get(field) ?? 0
  const output = Math.max(count(3), count(9) + count(10))
  return exclusiveTokens({ input: count(2), cacheRead: count(5), cacheWrite: count(4), output, reasoning: Math.min(output, count(9)) })
}

/** The tool a call ran: agy names it on every update of the call (1.5.19), beside ACP's kind and its own title. */
const NamedCall = z.lazy(() => z.object({ name: z.string().min(1).max(200) }))
/** `update_steps`'s whole list: each call replaces the one before. */
export const AgySteps = z.lazy(() => z.object({ steps: z.array(z.object({ title: z.string(), status: z.string() })).max(64) }))

/** agy's checklist in ACP's plan words; a step it skipped or that failed is settled, and says which. */
export function agyPlanEntries(steps: z.infer<typeof AgySteps>["steps"]): PlanEntry[] {
  return steps.map(({ title, status }): PlanEntry => {
    if (status === "in_progress" || status === "pending") return { content: title, status, priority: "medium" }
    if (status === "done") return { content: title, status: "completed", priority: "medium" }
    return { content: `${title} (${status})`, status: "completed", priority: "medium" }
  })
}

/** The update of a call, as ACP's decoder and its tool reading each hand one over. */
type AgyCall = SessionUpdate | AcpToolUpdate

function agyToolName(update: AgyCall): string | undefined {
  return NamedCall.safeParse(update).data?.name
}

/**
 * What agy's updates mean beyond ACP's own fields, live and from a saved stream alike. Its tool updates carry the
 * tool's own `name`, which ACP has no field for, so a call reads as its tool (`ANTIGRAVITY_VOCABULARY`) and not as
 * "Run invoke_subagent". `update_steps` is the agent's live checklist: its call draws as the plan it sends, each call
 * replacing the last, as a `plan` update would, and its result (an empty acknowledgement) draws nothing.
 */
/** Mako's own servers, longest first, as agy writes them into a tool's name: the one a server's name can't be split from. */
const MAKO_SERVERS = ["mako-local-control", "mako-browser-use", "mako-computer", "mako_computer", "mako-control", "mako_control", "mako"]

/**
 * An MCP tool's name as Mako names one (`mcp__<server>__<tool>`): agy joins them with single underscores
 * (`mcp_mako_worktree_status`, 1.5.19), so Mako's own servers are matched whole and any other ends at its first one.
 */
export function agyMcpName(name: string): string {
  if (!name.startsWith("mcp_") || name.startsWith("mcp__")) return name
  const rest = name.slice("mcp_".length)
  const server = MAKO_SERVERS.find((each) => rest.startsWith(each + "_")) ?? rest.slice(0, Math.max(0, rest.indexOf("_")))
  return server && rest.length > server.length + 1 ? `mcp__${server}__${rest.slice(server.length + 1)}` : name
}

/**
 * `call_mcp_tool`'s call (agy 1.5.22's `callMcpToolArgs`: `ServerName`, `ToolName`, `Arguments`, the arguments as raw
 * JSON): how its model reaches a server it lists by name only, one in the person's own `mcp_config.json`. It's that
 * server's tool, so its row is the tool's and its input the arguments, as a call agy listed in full would be.
 */
// The model may send its arguments as JSON text rather than an object; drawn either way, as the object it meant.
const Json = z.json()
const ArgumentsText = z.string().transform((text) => {
  try {
    return Json.safeParse(JSON.parse(text)).data ?? text
  } catch {
    return text
  }
})
const ProxiedCall = z.lazy(() => z.object({ rawInput: z.object({ ServerName: z.string().trim().min(1), ToolName: z.string().trim().min(1), Arguments: z.union([ArgumentsText, z.json()]).optional() }) }))

/** The tool and input of a call: the MCP tool a `call_mcp_tool` reached, or `undefined` for any other. */
export function agyProxiedCall(update: AgyCall): { name: string; input?: AcpContentValue } | undefined {
  if (agyToolName(update) !== "call_mcp_tool") return undefined
  const call = ProxiedCall.safeParse(update).data?.rawInput
  if (!call) return undefined
  return { name: `mcp__${call.ServerName}__${call.ToolName}`, ...call.Arguments !== undefined && { input: call.Arguments } }
}

/** What `run_command` reports: the text the model reads (its times, its exit, then the output) and the exit apart. */
const CommandResult = z.lazy(() => z.object({ output: z.string(), exit_code: z.number().int().optional() }))
const COMMAND_HEAD = /^(?:(?:Created|Completed) At: [^\n]*\n)*(?:Command exited with code -?\d+\.\n\n)?(?:Command output:\n)?/

/**
 * A command's output as the person reads it: agy hands the model when it ran and how it exited before what it
 * printed ("Created At: …\nCompleted At: …\nCommand exited with code 0.\n\nCommand output:\n"), which the row says
 * itself, and prints through a terminal, each line ending CRLF.
 */
export function agyCommandOutput(text: string): string {
  return text.replace(COMMAND_HEAD, "").replace(/\r\n/g, "\n")
}

export const ANTIGRAVITY_TOOL_READING: AcpToolReading = {
  input: (update) => agyProxiedCall(update)?.input,
  output: (update) => {
    const result = CommandResult.safeParse(update.rawOutput).data
    return result && agyToolName(update) === "run_command" ? agyCommandOutput(result.output) : undefined
  },
  exitCode: (update) => agyToolName(update) === "run_command" ? CommandResult.safeParse(update.rawOutput).data?.exit_code : undefined,
}

export const ANTIGRAVITY_ACP_HOOKS = {
  toolReading: ANTIGRAVITY_TOOL_READING,
  toolName: (tool) => {
    const name = agyToolName(tool)
    return name && (agyProxiedCall(tool)?.name ?? agyMcpName(name))
  },
  // agy replays its `/compact` as the command, whether it compacted or failed; Mako draws the compaction where it completed.
  replayedUser: (update) => update.content.type === "text" && update.content.text.trim() === "/compact" ? null : undefined,
  // agy checks a checklist when it runs the call, after its `tool_call` shows it, and refuses one it can't take (an empty
  // list: "steps must not be empty"), so a call draws its plan once it completed, from the input every update repeats
  // (1.5.22 and 1.5.24, pair `todos-refused`), and a refused one leaves the plan before it. Until then, and after, the call draws nothing of its own.
  restated: (update) => {
    if (agyToolName(update) !== "update_steps" || (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")) return undefined
    const steps = update.status === "completed" ? AgySteps.safeParse(update.rawInput).data?.steps : undefined
    return steps ? { sessionUpdate: "plan", entries: agyPlanEntries(steps) } : null
  },
} satisfies AcpDecoderHooks

/**
 * A document agy made for the person (an "artifact": a walkthrough, a task list, a plan it doesn't ask to build), as
 * its write says: `ArtifactMetadata.UserFacing`, the file's whole text in the call's diff. A plan that asks to be built
 * (`RequestFeedback`) is the proposed plan instead.
 */
const Artifact = z.lazy(() => z.object({
  Path: z.string().min(1),
  ArtifactMetadata: z.object({ UserFacing: z.literal(true), RequestFeedback: z.boolean().optional() }),
}))
const WholeText = z.lazy(() => z.array(z.object({ type: z.literal("diff"), path: z.string(), newText: z.string() }).loose()))
const ARTIFACT_BYTES = 512 * 1024

/** The document a finished write of an artifact made, drawn where it was made, as a file the turn made is. */
export function agyArtifact(update: SessionUpdate): LiveUpdate | undefined {
  if ((update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") || update.status !== "completed") return undefined
  const artifact = Artifact.safeParse(update.rawInput).data
  if (!artifact || (artifact.ArtifactMetadata.RequestFeedback && /(?:^|[\\/])implementation_plan\.md$/i.test(artifact.Path))) return undefined
  const text = WholeText.safeParse(update.content).data?.find((part) => part.path === artifact.Path)?.newText
  if (text === undefined || Buffer.byteLength(text) > ARTIFACT_BYTES) return undefined
  const name = artifact.Path.split(/[\\/]/).at(-1) ?? artifact.Path
  return { kind: "attachment", attachment: { type: "attachment", name, mimeType: /\.md$/i.test(name) ? "text/markdown" : "text/plain", source: { kind: "inline", data: Buffer.from(text).toString("base64") } } }
}
