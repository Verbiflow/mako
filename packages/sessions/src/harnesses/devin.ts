import { z } from "zod"
import type { SessionUpdate } from "@agentclientprotocol/sdk"
import type { AcpDecoderHooks } from "../acp-decoder.js"
import type { AcpToolReading } from "../acp-tool-details.js"
import { DevinPlanUpdates } from "../providers/devin-plans.js"
import { exclusiveTokens, inclusiveTokens, tokenCount, type HarnessTokens } from "./tokens.js"
import { defineVocabulary, type NativeTool } from "./vocabulary.js"
import { cutOffTurn, DIRECT_MESSAGES, RETRY_MARKERS, SETUP_NOTICES } from "../stream-merge.js"

const SETTINGS_ONLY = "3000.10.23 doesn't define it for the capture's account, whose settings are empty, in any mode; sessions on a real account record it."

/** Names are `_meta["cognition.ai/inferenceToolName"]` live and in the IDE journal, and the chat tool name in the CLI store. */
export const DEVIN_VOCABULARY = defineVocabulary({
  harness: "devin",
  readers: ["providers/devin-local", "providers/devin-cli"],
  checked: {
    version: "3000.18.13",
    on: "2026-12-25",
    against: "Devin's CLI store and IDE journal through audit:tools as of 2026-10-08, and 31 fresh 3000.18.13 CLI and journal pairs and its tool definitions in all five modes through harness:native-tools (no tool removed since 3000.10.23; grep reworded in 3000.12.17, read's image_size added in 3000.12.28, none changed in 3000.12.43 or 3000.12.57, read_page_content added in 3000.13.4, none changed in 3000.14.30821, add_workspace_directory added in 3000.16.11 to Accept edits, Smart and Bypass, none changed in 3000.16.16, exec's description reworded in 3000.17.16 with its parameters unchanged, and 3000.18.13 on macOS adds computer to Accept edits, Smart and Bypass, the others as on 3000.17.20 and on Linux none changed; Ask mode offers the MCP tools; Smart mode, recorded since 3000.12.17, offers Bypass's)",
  },
  mcp: ["s.t"],
  tools: {
    exec: { kind: "shell", effects: { cwd: "workdir" } },
    get_output: { kind: "shell-output" },
    write_to_process: { kind: "shell-input" },
    kill_shell: { kind: "shell-stop" },
    read: { kind: "read" },
    notebook_read: { kind: "read" },
    // Its `diff` content holds the whole file before and after, and a replay keeps no `old_string`.
    edit: { kind: "edit", effects: { edits: { old: "old_string", new: "new_string", all: "replace_all" }, wholeDiffs: true } },
    notebook_edit: { kind: "edit" },
    write: { kind: "write", effects: { content: "content", wholeDiffs: true } },
    grep: { kind: "search" },
    code_search: {
      kind: "search", label: "Code search", aliases: ["find_code_context"],
      keys: { query: ["search_term", "query"], path: ["search_folder_absolute_uri", "path"] },
      unlisted: SETTINGS_ONLY,
    },
    find_file_by_name: { kind: "find" },
    web_search: { kind: "web-search", unlisted: SETTINGS_ONLY },
    webfetch: { kind: "web-fetch" },
    // 3000.13.4: a web page the person attached to their message, read by the id of its `<page_content_ref>` tag.
    read_page_content: { kind: "web-fetch", label: "Page content" },
    run_subagent: { kind: "agent" },
    subagent: { kind: "agent-wait", label: "Agent status", unlisted: SETTINGS_ONLY },
    read_subagent: { kind: "agent-wait" },
    todo_write: { kind: "todo" },
    write_plan: { kind: "plan" },
    exit_plan_mode: { kind: "plan-exit" },
    ask_user_question: { kind: "question" },
    skill: { kind: "skill" },
    mcp_list_tools: { kind: "tool-search" },
    mcp_list_servers: { kind: "tool-search", label: "MCP servers" },
    mcp_call_tool: { kind: "mcp" },
    mcp_read_resource: { kind: "read", label: "MCP resource", keys: { path: ["resource_uri"] } },
    request_scope: { kind: "other", label: "Request access" },
    // 3000.16.11: adds a folder outside the project to the session's workspace (`path`), offered wherever edits are.
    add_workspace_directory: { kind: "other", label: "Add workspace folder" },
    // 3000.18.13, on macOS only: drives the Mac's apps (clicks, typing, reading an app's interface), offered wherever edits are.
    computer: { kind: "computer", label: "Computer use" },
  },
  concepts: {
    checked: {
      version: "3000.18.13",
      on: "2026-12-25",
      against: "the 3000.18.13 binary through harness:self-report (every declared name, and every skill and MCP place listed), and the docs devin 3000.10.23 ships (extensibility, subagents, permissions, mcp) and devin skills paths as read on 2026-10-06",
    },
    instructions: {
      files: ["AGENTS.md", "agents.md", "AGENTS.local.md", "AGENT.md", ".windsurfrules", "CLAUDE.md"],
      rules: [".devin/rules", ".windsurf/rules", ".cursor/rules"],
      user: ["~/.config/devin/AGENTS.md", "~/.devin/rules", "~/.devin/global_rules.md", "~/.claude/CLAUDE.md"],
      order: "The workspace root down to the working directory, a subdirectory's files when the agent touches it; .devin/global_rules.md over .windsurf's; each always-on rule capped at 32 KiB. read_config_from turns off each other tool's files. Not CLAUDE.local.md, .claude/rules, ~/.claude/rules or @path imports (3000.16.11).",
      walk: "repository", below: "lazy", imports: "none", limit: { bytes: 32 * 1024, of: "each" },
    },
    hooks: {
      config: [".devin/hooks.v1.json", ".devin/config.json", ".devin/config.local.json", ".claude/settings.json", ".claude/settings.local.json", "~/.config/devin/config.json", "~/.claude.json", "~/.claude/settings.json", "~/.claude/settings.local.json"],
      events: ["PreToolUse", "PostToolUse", "PermissionRequest", "UserPromptSubmit", "Stop", "PostCompaction", "SessionStart", "SessionEnd"],
      control: "Exit 2 blocks; stdout decision approve|block, hookSpecificOutput additionalContext and updatedInput; a blocking Stop makes the agent continue. Handlers: command, prompt.",
    },
    skills: [".agents/skills", ".devin/skills", ".cognition/skills", ".windsurf/skills", ".claude/skills", "~/.agents/skills", "~/.config/devin/skills", "~/.config/cognition/skills"],
    commands: { absent: "Skills are its slash commands. 3000.10.23 imported no .claude/commands file, though its docs say it does, and reads no .devin/commands." },
    agents: [".devin/agents", ".agents/agents", "~/.config/devin/agents"],
    mcpConfig: ["~/.config/devin/mcp_config.json", ".devin/mcp_config.json", ".devin/mcp_config.local.json"],
    output: {
      live: "ACP over stdio, with cognition.ai extensions",
      headless: ["print (plain text)", "export (ATIF)"],
    },
    models: "devin models list --format json",
  },
  storage: {
    checked: {
      version: "3000.10.23",
      on: "2026-10-13",
      against: "the sessions.db Devin 3000.10.23 wrote: message_nodes per session, main_chain_id, and summary rows after compaction",
    },
    where: "~/.local/share/devin/cli/sessions.db (SQLite: sessions, messages, message_nodes, tool_call_state)",
    encodings: ["plain"],
    history: {
      branches: "sessions.main_chain_id: the node the conversation ends at, by parent_node_id; a node past it is a call cut off before its result, which Devin resumes without",
      continues: "a compaction's summary row's summarized_from: the node the earlier chain ends at",
    },
    stream: [
      SETUP_NOTICES,
      RETRY_MARKERS,
      DIRECT_MESSAGES,
      ...cutOffTurn(["tool", "text", "thinking"], "Devin resumes without a call cut off before its result (history.branches), and sessions.db keeps none of the node it began: the flows of 2026-10-16 stream a killed turn's call and the words before it (bead-night) that the record lacks."),
      {
        holds: "stream",
        entry: { type: "user", cutOff: true },
        why: "From 3000.12.17 (3000.12.28 and 3000.12.43 too), Devin keeps nothing of a turn that failed before its model answered, its prompt included: neither sessions.db nor Devin.app's acp-messages holds it, and its revert lists no step for it (the server-error and rewound-past-marker decode pairs, 2026-11-07). Earlier builds kept the prompt.",
      },
      {
        holds: "order",
        entry: { type: "tool" },
        why: "Calls the model asked for together: Devin sends the one it started first first live, and keeps them in the order the model wrote them, as the plan-mode decode pair recorded on Devin's own model (3000.11.205, 2026-10-25) showed; the sealed pairs' model makes one call a step.",
      },
    ],
  },
})

const devinToolsOf = (kind: NativeTool["kind"]): ReadonlySet<string> => new Set(Object.entries(DEVIN_VOCABULARY.tools)
  .flatMap(([name, tool]: [string, NativeTool]) => (tool.kind === kind ? [name, ...tool.aliases ?? []] : [])))

/** The names of the tool that starts or resumes a subagent; its `rawInput.resume` names the child it resumes. */
export const DEVIN_AGENT_STARTS = devinToolsOf("agent")

/** The names of the tool that asks the person questions, whose `_meta` carries them and the answers. */
export const DEVIN_QUESTION_TOOLS = devinToolsOf("question")

/**
 * A live `usage_update._meta` (3000.10.23): one call's
 * `cognition.ai/inputTokens`, which includes the input either cache
 * supplied, `outputTokens` and, once the cache is warm, `cachedReadTokens`
 * and `cachedWriteTokens`. A main-agent call is reported twice, the second
 * time with `cognition.ai/subagent_context.parentAgentId` set to `root`; a
 * subagent's call comes once, naming its parent there. A turn ends with one
 * more reading that restates its last call beside the turn's totals
 * (`cognition.ai/responseDimensions`).
 *
 * The root's repeat also carries what the session has been billed so far
 * (3000.16.11, the billed-turns decode pair): `totalCreditCost`, the credits
 * Windsurf's server commits with each reply (`committed_credit_cost`) summed
 * over the session in hundredths of a credit (150 is the 1.50 credits
 * Devin's `/session-stats` shows), and `totalAcuCost`, in ACUs. The total
 * outlives the process: a session Devin loads again restates it, and Devin
 * keeps it in `sessions.metadata.total_credit_cost`. A seat billed by quota
 * is billed neither: every session on the recorded accounts, on Devin's own
 * models and others alike, reports 0 of both, and the quota it drew shows only
 * in the account's daily and weekly quota.
 */
/** A billed amount; one Mako can't read counts as none. */
const billedAmount = z.number().nonnegative().finite().nullish().catch(undefined)

export const DevinUsageMeta = z.lazy(() => z.object({
  "cognition.ai/inputTokens": tokenCount,
  "cognition.ai/outputTokens": tokenCount,
  "cognition.ai/cachedReadTokens": tokenCount,
  "cognition.ai/cachedWriteTokens": tokenCount,
  "cognition.ai/totalCreditCost": billedAmount,
  "cognition.ai/totalAcuCost": billedAmount,
  "cognition.ai/subagent_context": z.object({ parentAgentId: z.string().min(1) }).nullish().catch(undefined),
}))

/** What the session has been billed so far, in credits and ACUs; a unit it isn't billed in is 0. */
export interface DevinBilled {
  credits: number
  acus: number
}

/**
 * What one live usage reading counts: a repeat counts no tokens; a call
 * without both counts has no tokens. `billed` is the session's running bill,
 * on any reading that carries one.
 */
export type DevinUsageReading = ({ of: "repeat" } | { of: "agent" | "subagent"; tokens?: HarnessTokens }) & { billed?: DevinBilled }

const ROOT_AGENT = "root"
/** Present only on the reading that ends a turn, which restates the turn's last call. */
const TURN_TOTALS = "cognition.ai/responseDimensions"
/** Devin counts credits in hundredths. */
const CREDIT_HUNDREDTHS = 100

export function devinUsageReading(meta: z.input<typeof DevinUsageMeta> | undefined): DevinUsageReading {
  const read = DevinUsageMeta.safeParse(meta ?? {}).data
  if (!read) return { of: "agent" }
  const credits = read["cognition.ai/totalCreditCost"]
  const acus = read["cognition.ai/totalAcuCost"]
  const bill: DevinBilled | undefined = credits == null && acus == null ? undefined : { credits: (credits ?? 0) / CREDIT_HUNDREDTHS, acus: acus ?? 0 }
  const billed = bill && { billed: bill }
  // A tag Mako can't read is taken for the root's repeat, which counts nothing, rather than counted twice.
  const tagged = meta !== undefined && Object.hasOwn(meta, "cognition.ai/subagent_context")
  const parent = read["cognition.ai/subagent_context"]?.parentAgentId
  if (tagged && (parent === undefined || parent === ROOT_AGENT)) return { of: "repeat", ...billed }
  if (meta !== undefined && Object.hasOwn(meta, TURN_TOTALS)) return { of: "repeat", ...billed }
  const of = parent === undefined ? "agent" : "subagent"
  const input = read["cognition.ai/inputTokens"]
  const output = read["cognition.ai/outputTokens"]
  if (input == null || output == null) return { of, ...billed }
  return {
    of,
    tokens: inclusiveTokens({
      input,
      output,
      cacheRead: read["cognition.ai/cachedReadTokens"],
      cacheWrite: read["cognition.ai/cachedWriteTokens"],
    }),
    ...billed,
  }
}

/**
 * A call's `metadata.metrics` in Devin's CLI store (3000.10.23). Unlike the
 * live reading, `input_tokens` leaves out what the cache supplied: a call
 * reported live as 11,496 input with 327 read from cache is stored as 11,169
 * and 327. The store keeps one call in several rows (two sibling rows, and
 * a copy in each chain plan mode rebuilds), all with the call's
 * `metadata.request_id`.
 */
export const DevinCallMetrics = z.lazy(() => z.object({
  input_tokens: tokenCount,
  output_tokens: tokenCount,
  cache_read_tokens: tokenCount,
  cache_creation_tokens: tokenCount,
}))
export type DevinCallMetrics = z.infer<typeof DevinCallMetrics>

/**
 * What a stored call's `metadata` says about its spend: the call, when it was
 * written, the model that answered (`compactor` for a compaction), its
 * metrics, and what the server billed it: `committed_credit_cost` in
 * hundredths of a credit and `committed_acu_cost` in ACUs, each left out when
 * the call wasn't billed in it.
 */
export const DevinStoredCall = z.lazy(() => z.object({
  request_id: z.string().min(1).nullish().catch(undefined),
  created_at: z.string().nullish().catch(undefined),
  generation_model: z.string().min(1).nullish().catch(undefined),
  metrics: DevinCallMetrics,
  committed_credit_cost: billedAmount,
  committed_acu_cost: billedAmount,
}))
export type DevinStoredCall = z.infer<typeof DevinStoredCall>

/** What a stored call was billed, in credits and ACUs; undefined when it was billed in neither. */
export function devinStoredBill(call: Pick<DevinStoredCall, "committed_credit_cost" | "committed_acu_cost">): DevinBilled | undefined {
  const credits = (call.committed_credit_cost ?? 0) / CREDIT_HUNDREDTHS
  const acus = call.committed_acu_cost ?? 0
  return credits > 0 || acus > 0 ? { credits, acus } : undefined
}

export function devinStoredTokens(metrics: DevinCallMetrics): HarnessTokens {
  return exclusiveTokens({
    input: metrics.input_tokens,
    output: metrics.output_tokens,
    cacheRead: metrics.cache_read_tokens,
    cacheWrite: metrics.cache_creation_tokens,
  })
}

/**
 * Devin's tool updates (3000.10.23): a command's call carries the command
 * again as an embedded `tool://preview` resource, for Devin's own client to
 * draw; the call's input already holds it. A call the person stopped ends
 * `failed` with `_meta["cognition.ai/canceled"]`. A `write_plan` call
 * (`cognition.ai/isPlanFileEdit`) sends the plan as `rawInput.content` beside
 * a diff of the whole file; its saved `tool_call_state` keeps only the path.
 * A stopped call's end says only "Canceled due to user interrupt", which the
 * row's canceled status already says: from 3000.12.43 a stopped command
 * streams its output first, which `tool_call_state` doesn't keep, so the notice
 * is no output of the call's, and the stream's output stands.
 */
export const DEVIN_TOOL_READING: AcpToolReading = {
  input: (update) => update._meta?.["cognition.ai/isPlanFileEdit"] === true ? PlanFileInputSchema.safeParse(update.rawInput).data : undefined,
  omits: (part) => devinPreview(part),
  status: (update) => update._meta?.["cognition.ai/canceled"] === true ? "canceled" : undefined,
}

const PlanFileInputSchema = z.lazy(() => z.object({ file_path: z.string() }))

/** Devin's words for a call the person stopped, on its end (`cognition.ai/canceled`). */
const DEVIN_CANCELED = "Canceled due to user interrupt"

function devinPreview(part: { type: string; content?: { type: string; resource?: { uri?: string }; text?: string } }): boolean {
  if (part.type !== "content") return false
  return (part.content?.type === "resource" && part.content.resource?.uri === "tool://preview") ||
    (part.content?.type === "text" && part.content.text === DEVIN_CANCELED)
}

/*
 * The `_meta` reads below run on every update, most of which carry none of
 * them; each reads as `undefined` there rather than failing a `safeParse`,
 * which builds an `Error` each time.
 */
const InferenceMeta = z.lazy(() => z.object({ "cognition.ai/inferenceToolName": z.string().trim().min(1).max(512) }).optional().catch(undefined))
/** An MCP call (3000.10.23): `mcp_call_tool`, its tool named `mcp__<server>__<tool>`, its `rawInput` the tool's own arguments. */
const McpCallMeta = z.lazy(() => z.object({
  "cognition.ai/inferenceToolName": z.literal("mcp_call_tool"),
  "cognition.ai/toolName": z.string().regex(/^mcp__.+?__.+$/),
}).optional().catch(undefined))

/**
 * Devin's `todo_write` input. Live, 3000.10.23 sends the list as a `plan`
 * update and no call; its CLI store keeps the call, and `session/load` (so
 * the IDE journal too) replays the call and no plan.
 */
export const DevinTodoWrite = z.lazy(() => z.looseObject({
  todos: z.array(z.looseObject({ content: z.string(), status: z.enum(["pending", "in_progress", "completed"]) })),
}))

/**
 * A question's picks as Devin's client shows them for the call's result
 * (3000.10.23): "Friday" for one question, and `<header>: <picks>` on a line
 * for each of several.
 */
export function devinAnswersShown(answers: readonly { index: number; picks: readonly string[] }[], headers: readonly (string | null | undefined)[]): string {
  return answers.map(({ index, picks }) => {
    const header = answers.length > 1 ? headers[index] : undefined
    return header ? `${header}: ${picks.join(", ")}` : picks.join(", ")
  }).join("\n")
}

/** A command that printed nothing, as Devin's client shows its result (3000.10.23). */
export function devinQuietExitShown(code: number): string {
  return `Exited with code ${code}`
}

type DevinToolUpdate = Extract<SessionUpdate, { sessionUpdate: "tool_call" | "tool_call_update" }>

const TerminalExitMeta = z.lazy(() => z.object({ terminal_exit: z.object({ exit_code: z.number().int() }).loose() }))
const ClientMessageMeta = z.lazy(() => z.object({ "cognition.ai/clientMessageId": z.string().min(1) }).optional().catch(undefined))

/**
 * What a question's last update carries beside its result, live and
 * replayed. The replay sends no result, so the answers are the result.
 */
const DevinAnsweredMeta = z.lazy(() => z.object({
  "cognition.ai/answers": z.array(z.object({ question_index: z.number().int().nonnegative(), selected_options: z.array(z.string()) })),
  "cognition.ai/originalQuestions": z.array(z.object({ header: z.string().nullish() }).loose()),
}))

function devinTodoPlan(update: DevinToolUpdate): SessionUpdate | null | undefined {
  if (update.sessionUpdate === "tool_call_update") return null
  const todos = DevinTodoWrite.safeParse(update.rawInput).data?.todos
  // ACP requires a priority, which Mako doesn't draw; Devin sends every entry `medium` live.
  return todos && { sessionUpdate: "plan", entries: todos.map(({ content, status }) => ({ content, status, priority: "medium" })) }
}

/** A finished call replayed without the result it showed live, with the result its `_meta` still implies. */
function devinShownResult(update: DevinToolUpdate, tool: string): SessionUpdate | undefined {
  if (update.status !== "completed" || update.content?.some((part) => !devinPreview(part))) return undefined
  const text = tool === "ask_user_question" ? devinAnswers(update._meta) : tool === "exec" ? devinQuietExit(update._meta) : undefined
  return text === undefined ? undefined : { ...update, content: [{ type: "content", content: { type: "text", text } }] }
}

function devinAnswers(meta: DevinToolUpdate["_meta"]): string | undefined {
  const answered = DevinAnsweredMeta.safeParse(meta).data
  if (!answered) return undefined
  const answers = answered["cognition.ai/answers"].map((answer) => ({ index: answer.question_index, picks: answer.selected_options }))
  return devinAnswersShown(answers, answered["cognition.ai/originalQuestions"].map((question) => question.header))
}

function devinQuietExit(meta: DevinToolUpdate["_meta"]): string | undefined {
  const code = TerminalExitMeta.safeParse(meta).data?.terminal_exit.exit_code
  return code === undefined ? undefined : devinQuietExitShown(code)
}

const CwdMeta = z.lazy(() => z.object({ "cognition.ai/cwd": z.string() }).optional().catch(undefined))

/** What Devin's updates mean beyond ACP's own fields, read the same live and from its stores. */
export const DEVIN_ACP_HOOKS = {
  /**
   * ACP's kind describes the action; `_meta["cognition.ai/inferenceToolName"]`
   * names Devin's tool, and an MCP call is named `server.tool`.
   */
  toolName: (tool) => {
    const mcp = McpCallMeta.parse(tool._meta)?.["cognition.ai/toolName"]
    if (mcp) return mcp.replace(/^mcp__(.+?)__/, "$1.")
    return InferenceMeta.parse(tool._meta)?.["cognition.ai/inferenceToolName"]
  },
  toolReading: DEVIN_TOOL_READING,
  /** A command's folder, which Devin names in an update's `_meta` live and in its replay. */
  effects: { harness: "devin", cwd: (update) => CwdMeta.parse(update._meta)?.["cognition.ai/cwd"] },
  /**
   * Devin's status line for its own client, `_meta["cognition.ai/displayMessage"]`:
   * 3000.10.23 reports /compact's result this way ("Context compacted") beside
   * `_cognition.ai/compaction`, and keeps it out of its store. The live
   * compaction spec still reads it.
   */
  transient: (notification) => notification.update.sessionUpdate === "agent_message_chunk" && notification.update._meta?.["cognition.ai/displayMessage"] === true,
  plans: () => new DevinPlanUpdates(),
  /**
   * `session/load` replays a `todo_write` call where it sent the list live as
   * a plan, and a finished call without the result it showed live: a
   * question's picks, a quiet command's exit. Devin.app's journal keeps that
   * replay, each call folded into one record. It replays a prompt's text and
   * each image as chunks that name their message in `_meta`, not `messageId`.
   */
  restated: (update, calls) => {
    if (update.sessionUpdate === "user_message_chunk") {
      const message = ClientMessageMeta.parse(update._meta)?.["cognition.ai/clientMessageId"]
      return message && !update.messageId ? { ...update, messageId: message } : undefined
    }
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return undefined
    const tool = InferenceMeta.parse(update._meta)?.["cognition.ai/inferenceToolName"]
    if (tool === "todo_write") return devinTodoPlan(update)
    // Live, a stopped command's late exit follows the cancellation it already showed.
    return tool && !calls.hasAnswered(update.toolCallId) ? devinShownResult(update, tool) : undefined
  },
} satisfies AcpDecoderHooks<DevinPlanUpdates>

/**
 * The file Devin saves a compaction's full history to, which its summary
 * names live and saved alike: the compaction's identity, since Devin gives
 * the notification none.
 */
export function devinCompactionRecord(summary: string): string | undefined {
  return /\/summaries\/(history_[0-9a-f]+)\.md\b/.exec(summary)?.[1]
}
