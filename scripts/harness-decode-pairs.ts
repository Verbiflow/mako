import { withoutAccounts } from "./lib/account-variables.mjs"
import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { existsSync } from "node:fs"
import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, extname, join, relative, resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { query, type Query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { AcpCompaction, compactionOutcome, STORE_COMPACTED } from "@mako/host/harnesses/acp-compaction"
import { acpPromptBlocks, stagedReadOption } from "@mako/host/harnesses/acp-prompt"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { claudeInputContent } from "@mako/host/harnesses/claude/input"
import { codexInput } from "@mako/host/harnesses/codex/input"
import { acpSessionNotificationSchema } from "@mako/host/harnesses/acp-stream"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import type { LiveActionResult } from "@mako/host/contracts/live-actions"
import { resolveExecutable } from "@mako/host/base/executable"
import { ProviderLaunchTrace } from "@mako/host/harnesses/provider-launch"
import { claudeAcknowledged, claudeTurnGoesOn } from "@mako/host/harnesses/claude/sdk-message-kinds"
import { claudeSdkOptions } from "@mako/host/harnesses/claude/sdk-options"
import { ClaudeTranscript } from "@mako/host/harnesses/claude/sdk-transcript"
import { ClaudeRequests, ClaudeTranscriptTail, openedTurnLines, takenIn, TASK_PROMPT_WAIT_MS, type TranscriptNotification } from "@mako/host/harnesses/claude/transcript-tail"
import { parseClaudeTaskNotification } from "@mako/sessions/harnesses"
import { resolveCodexExecutable } from "@mako/host/harnesses/codex/executable"
import { codexReadsBefore, CodexRolloutTail } from "@mako/host/harnesses/codex/rollout-tail"
import { CODEX_CLIENT_CAPABILITIES, codexCollaborationMode, codexInteractiveConfig } from "@mako/host/harnesses/codex/settings"
import { OPENCODE_DEFAULT_MODE, openCodeAgentForMode, openCodeLaunchAccess } from "@mako/host/harnesses/opencode/access"
import { resolveOpenCodeInstallation } from "@mako/host/harnesses/opencode/installation"
import { SHUTDOWN_GRACE_MS } from "@mako/host/harnesses/live-driver"
import { OpenCodeMessageIds, openCodePrompt } from "@mako/host/harnesses/opencode/live-driver"
import { cursorSdkSelection, cursorSdkStateRoot, cursorSdkStorePath, normalizeCursorSdkModels, OPENCODE_PLAN_AGENT } from "@mako/sessions"
import { makoUserRoot } from "@mako/sessions/mako-root"
import { build } from "esbuild"
import { readCursorCliApiKey } from "@mako/host/harnesses/cursor/sdk/cli-keychain"
import { CursorSdkClient } from "@mako/host/harnesses/cursor/sdk/client"
import type { SdkEvent, SdkImage } from "@mako/host/harnesses/cursor/sdk/wire"
import { startOpenCodeApi } from "@mako/host/harnesses/opencode/native-api"
import { awaitOpenCodePlugins } from "@mako/host/harnesses/opencode/catalog"
import { openCodeNotice, openCodePluginsActivated } from "@mako/host/harnesses/opencode/decoder"
import { UNNAMED_TURN } from "@mako/sessions/provider-turn"
import { OpenCodeServers } from "@mako/host/harnesses/opencode/servers"
import { configureOpenCodeAttachments, configureOpenCodePermissions } from "@mako/host/harnesses/opencode/permissions"
import { createDevinAcpSource } from "@mako/host/harnesses/devin/acp"
import { createGrokAcpSource } from "@mako/host/harnesses/grok/acp"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { AGY_KEY_DATA } from "@mako/sessions"
import { acpClientCapabilities, midTurnMarker, TURN_CONTENT, type AcpAgentObserver, type AcpProviderTurnObserver, type ProviderAcpSource } from "@mako/host/harnesses/acp-source"
import type { NativeAgentObservation } from "@mako/host/contracts/native-agents"
import { describeLeaks, literally, machineIdentity, pathReplacements, rewriteDatabase, scrubJsonLines, scrubTree, treeLeaks, type Replacement, type Substitution } from "./fixture-privacy.ts"
import { DEVIN_APP_USER, differences, liveDrawing, PairSchema, PAIRS_FOLDER, replayDrawings, storeDrawing, storeReader, drawing, type Difference, type Known, type Pair } from "./decode-compare.ts"
import { RpcMessage, rpcPeer, sandboxed, stop, strayStores, type Sandbox } from "./harness-sandbox.ts"
import { PairCoverage } from "./pair-coverage.ts"
import { FIXTURE_ROOT, readRecording, type Frame, type Opening, type Prompt, type PromptFile, type Recording } from "./native-decoding.ts"
import { scriptedModel, type ScriptedRequest } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { planFile, SCENARIOS, script, stagedFolder, STOP_AFTER_MS, type Call, type Control, type Need, type Scenario, type Script, type Step, type ToolVocabulary, type Turn } from "./decode-scenarios.ts"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { shellApiKey } from "./lib/real-models.mjs"
import { openCodeStandIn } from "./scripted-harness-env.ts"

const nativeStores = new NativeStores(false)
const devinAcpSource = createDevinAcpSource(nativeStores)

const grokAcpSource = createGrokAcpSource()
const messageIds = new OpenCodeMessageIds()

const servers = new OpenCodeServers()

/**
 * Records a live capture and the store the same session wrote, from a real
 * harness CLI running scripted turns in a sealed sandbox, and compares what
 * each draws.
 *
 *   npm run harness:decode-pairs                      every harness, every scenario
 *   npm run harness:decode-pairs -- grok shell-and-edit
 *   npm run harness:decode-pairs -- grok --write      keep what was recorded
 *   npm run harness:decode-pairs -- codex --native <binary> --write
 *                                                     another build of one harness, kept as <scenario>@<version>
 *   npm run harness:decode-pairs -- cursor --sealed   only harnesses the scripted model drives; one
 *                                                     whose pairs run on its own model is skipped
 *
 * The harness launches as Mako launches it; its model is `scripted-model.ts`
 * (Devin's, behind a stand-in for Windsurf's API server: `scripted-windsurf.ts`),
 * so no account is used and nothing is sent anywhere. `--write` keeps each
 * pair under `fixtures/native-decoding/<harness>/pairs/<scenario>/` with the
 * sandbox's paths replaced by `PAIR_ROOT` and the recording machine's identity
 * by stand-ins (`fixture-privacy.ts`), for `test:decoders` to compare on every
 * run; a pair that still identifies someone isn't kept. A rewritten pair
 * keeps the reasons its known differences had. The run fails only on a
 * difference the kept pair gives no reason for, so a bump's flows say what
 * changed, not what always differs. A harness whose recorder needs a program
 * this machine lacks (Devin's, Devin.app) is skipped whole, saying why.
 * A bump supplies `--expect-version` and requires fresh recordings for all
 * current pairs, even on a runner that only verifies them.
 */

const SANDBOX = "mako-decode-pairs"
/** Where a kept pair says the sandbox was. */
const PAIR_ROOT = "/tmp/mako-pair"
const TURN_MS = 120_000
/** Two of an agent observer's reads while a child works or has just spent (`AntigravityAgents`, 1.5 s apart), and some. */
const AGENTS_QUIET_MS = 4_000
/** How long a recording waits for an observer to see its children stop, once the agent's own work is done. */
const AGENTS_WORKING_MS = 30_000
const run = promisify(execFile)

/* -------------------------------------------------------------- recorders */

interface RecordedPair {
  version: string
  recording: Recording
  /** The session's store file, under the sandbox's home. */
  store: string
  /** Other clients' records of the same session, each with its `storeReader`. */
  others?: { reader: string; path: string }[]
  /** What the harness asked the person to allow, where its wire keeps no record of it (Claude's `canUseTool`). */
  asked?: string[]
}

type Model =
  | { kind: "scripted"; tools: ToolVocabulary }
  /**
   * The harness's own model, for a harness whose model protocol the scripted
   * model doesn't speak; only the prompts steer it. `lacks` says why a
   * scenario's need has no tool.
   */
  | { kind: "own"; why: string; lacks: Partial<Record<Need, string>> }

interface Recorder {
  model: Model
  /** Each control a scenario can need: driven, or absent with why. */
  controls: Record<Control, "driven" | { absent: string }>
  /** The store files kept beside a pair: the session's own, not the harness's indexes or prompts. */
  keeps: (file: string) => boolean
  /**
   * Drops what a kept store database holds that no reader reads and that is most of its size (agy's whole request
   * for every model call), before it is scrubbed.
   */
  trims?: (database: DatabaseSync) => void
  /** The folder `keeps` looks through, when the session needs more than its store's own folder. */
  storeFolder?: (store: string) => string
  /** Why this machine can't record any of the harness's pairs (a program it needs isn't installed), or undefined when it can. */
  unavailable?: () => string | undefined
  /** `build` is another build of the harness to run than the installed one (`--native`), for a recorder that takes one. */
  record: (sandbox: Sandbox, scenario: Scenario, build?: string) => Promise<RecordedPair>
  takesBuild?: true
  /** Credential values the run had, which nothing recorded may contain. Read here, never printed or kept. */
  secrets?: () => Promise<string[]>
  /** Scenarios the build Mako tests can't play out, each with why: what the harness no longer does. */
  cannot?: Readonly<Record<string, string>>
  /** Its stand-in bills a reply as the harness's server does (`Scenario.bill`). */
  bills?: true
}

/** Why `recorder` can't record `scenario`, or undefined when it can. */
function unrecordable(recorder: Recorder, scenario: Scenario): string | undefined {
  if (scenario.captured) return scenario.captured
  if (scenario.bill && !recorder.bills) return "its model's server reports no bill Mako's scripted stand-in can set"
  const cannot = recorder.cannot?.[scenario.name]
  if (cannot) return cannot
  for (const control of scenario.controls ?? []) {
    const driven = recorder.controls[control]
    if (driven !== "driven") return driven.absent
  }
  if (recorder.model.kind === "own") {
    const { lacks, why } = recorder.model
    return scenario.scripted ? `${scenario.scripted}, and ${why}` : scenario.needs?.map((need) => lacks[need]).find(Boolean)
  }
  for (const need of scenario.needs ?? []) {
    const tool = recorder.model.tools[need]
    if ("absent" in tool) return tool.absent
  }
  return undefined
}

const GROK_DASHBOARD_ASK = `"role":"user","content":"<system-reminder>Write an ultra-short dashboard line`

const GROK_TOOLS: ToolVocabulary = {
  // Grok 1.0.70 starts a subagent in the background unless told not to.
  subagent: { start: ({ description, prompt, background }) => ({ name: "spawn_subagent", arguments: { description, prompt, background: background ?? false } }) },
  monitor: (command, description) => ({ name: "monitor", arguments: { command, description } }),
  read: (path, lines) => ({ name: "read_file", arguments: { target_file: path, ...lines } }),
  shell: (command, description) => ({ name: "run_terminal_command", arguments: { command, description } }),
  edit: (path, from, to) => ({ name: "search_replace", arguments: { file_path: path, old_string: from, new_string: to } }),
  viewImage: (path) => ({ name: "read_file", arguments: { target_file: path } }),
  todos: (items) => ({ name: "todo_write", arguments: { merge: false, todos: items } }),
  search: (pattern) => ({ name: "grep", arguments: { pattern } }),
  codeMode: { absent: "Grok 1.0.70 defines no tool that runs code calling its other tools (native-tools/grok-1.0.70.json)" },
  ask: (question) => ({ name: "ask_user_question", arguments: { questions: [{ question: question.question, options: question.options }] } }),
  plan: (plan) => [
    { call: (_tools, _project, heard) => ({ name: "write", arguments: { file_path: planFile("Grok", heard), content: plan } }) },
    { call: () => ({ name: "exit_plan_mode", arguments: {} }) },
    { text: "The plan is approved." },
  ],
}

const GrokRewound = z.object({ success: z.literal(true) }).loose()
/** The reply that opened an ACP session, as `acpSession` records it. */
const AcpSessionOpened = z.object({ response: z.string(), result: z.object({ sessionId: z.string() }).loose() })

/**
 * As Grok 1.0.46's pager rewinds (`rewind_execute_params`): forced past an
 * in-flight prompt, conversation only. Grok appends a `rewind_marker` to
 * `updates.jsonl` and sends the client nothing.
 */
async function grokRewind(call: AcpCall, sessionId: string, target: number): Promise<void> {
  const reply = await call("_x.ai/rewind/execute", { sessionId, targetPromptIndex: target, force: true, mode: "conversation_only" })
  if (!GrokRewound.safeParse(reply).success) throw new Error(`Grok did not rewind to turn ${target}: ${JSON.stringify(reply)?.slice(0, 300)}`)
}

/** Why a recorder other than Devin's drives no `still-running`. */
const NO_OTHER_CLIENT = "Mako reads no other client's record of this harness's sessions; Devin.app's journal is the only one"

/** What xAI charges for one scripted reply, in its ticks (10^10 to the dollar). */
const GROK_REPLY_TICKS = 40_000_000
/** The model Grok opens a session on without a catalog, listed with a window. */
const GROK_PAIR_MODEL = "grok-4.6"
const GROK_PAIR_WINDOW = 256_000

/** Grok over ACP, as Mako's ACP source launches it. */
const grok: Recorder = {
  model: { kind: "scripted", tools: GROK_TOOLS },
  controls: { steer: "driven", rewind: "driven", compact: "driven", resume: "driven", "still-running": { absent: NO_OTHER_CLIENT } },
  // A session's `subagents/` records name its children, whose sessions sit beside it.
  keeps: (file) => /\/sessions\/[^/]+\/[^/]+\/(updates\.jsonl|summary\.json|subagents\/[^/]+(\/meta)?\.json)$/.test(file),
  takesBuild: true,
  async record(sandbox, scenario, build) {
    const version = await versionOf(build ?? "grok")
    const steps = script(scenario, GROK_TOOLS, sandbox.project)
    const model = await scriptedModel({
      answers: new Map([
        ["/v1/api-key", JSON.stringify({ redacted_api_key: "xai-...pair", user_id: "pair", name: "pair", acls: ["api-key:model:*", "api-key:endpoint:*"], api_key_blocked: false, api_key_disabled: false, team_blocked: false })],
        // One model with its window, as xAI's catalog lists it; Grok names the window in the reply that opens each session.
        ["/v1/models", JSON.stringify({ object: "list", data: [{ id: GROK_PAIR_MODEL, object: "model", name: "Grok", context_window: GROK_PAIR_WINDOW }] })],
      ]),
      reply: steps.reply,
      // Grok 1.0.44 asks for its dashboard line after each turn on the conversation's own request, tools and all.
      side: (heard) => heard.lastIndexOf(GROK_DASHBOARD_ASK) > heard.lastIndexOf(`"role":"assistant"`),
      usage: { cost_in_usd_ticks: GROK_REPLY_TICKS },
    })
    const env: NodeJS.ProcessEnv = {
      ...sandbox.env, ...scenario.env, GROK_HOME: join(sandbox.home, ".grok"), XAI_API_KEY: "mako-decode-pair",
      GROK_XAI_API_BASE_URL: `${model.url}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${model.url}/v1`, GROK_MODELS_BASE_URL: `${model.url}/v1`,
    }
    if (build) {
      // Mako's ACP source runs the first `grok` on PATH.
      const bin = join(sandbox.home, ".mako-build")
      await mkdir(bin, { recursive: true })
      await symlink(build, join(bin, "grok"))
      env.PATH = [bin, env.PATH].filter(Boolean).join(":")
    }
    try {
      const launch = await grokAcpSource.launch({ appPath: process.cwd(), execPath: process.execPath, cwd: sandbox.project, env, access: grokAcpSource.access?.default, attachments: stagedFolder(sandbox.project) })
      if (!launch) throw new Error("Grok's ACP source declined to launch")
      launch.configureEnvironment?.(env)
      const { messages, prompts, openings, drawn } = await acpSession({ command: launch.command, args: launch.args, env, cwd: sandbox.project, source: grokAcpSource, rewind: grokRewind, scriptDone: steps.done }, scenario.turns)
      scripted("Grok", scenario, model.requests, steps)
      // The session Mako opened, not a subagent's beside it: discovery lists both, in no order (#2102 kept a child).
      const opened = messages.flatMap((message) => AcpSessionOpened.safeParse(message).data?.result.sessionId ?? [])[0]
      if (!opened) throw new Error("Grok's wire names no session it opened")
      const file = (await storeReader("grok", sandbox.home).discover()).find((candidate) => basename(dirname(candidate.path)) === opened)
      if (!file) throw new Error(`Grok wrote no session ${opened} to its store`)
      return {
        version,
        recording: { harness: "grok", session: { settings: { model: null } }, native: { version, origin: "captured" }, messages, prompts, openings, ...drawn && { drawn } },
        store: file.path,
      }
    } finally {
      await model.close()
    }
  },
}

const CLAUDE_TOOLS: ToolVocabulary = {
  // Claude Code 2.1.310 starts a subagent in the background unless told not to.
  subagent: { start: ({ description, prompt, background }) => ({ name: "Agent", arguments: { description, prompt, subagent_type: "general-purpose", run_in_background: background ?? false } }) },
  monitor: (command, description) => ({ name: "Monitor", arguments: { command, description, timeout_ms: 60_000 } }),
  read: (path, lines) => ({ name: "Read", arguments: { file_path: path, ...lines } }),
  shell: (command, description) => ({ name: "Bash", arguments: { command, description } }),
  edit: (path, from, to) => ({ name: "Edit", arguments: { file_path: path, old_string: from, new_string: to } }),
  viewImage: (path) => ({ name: "Read", arguments: { file_path: path } }),
  todos: { absent: "Claude Code defines its todo tools only with CLAUDE_CODE_ENABLE_TODO_TOOLS set, which Mako doesn't set (CLAUDE_VOCABULARY)" },
  search: { absent: "Claude Code 2.1.310 defines no file search tool as Mako launches it; its model searches through Bash (native-tools/claude-2.1.310.json)" },
  codeMode: { absent: "Claude Code 2.1.310 defines no tool that runs code calling its other tools (native-tools/claude-2.1.310.json)" },
  ask: (question) => ({ name: "AskUserQuestion", arguments: { questions: [{ ...question, multiSelect: false }] } }),
  plan: (plan) => [
    { call: (_tools, _project, heard) => ({ name: "Write", arguments: { file_path: planFile("Claude Code", heard), content: plan } }) },
    { call: () => ({ name: "ExitPlanMode", arguments: {} }) },
    { text: "The plan is approved." },
  ],
}

/** Claude Code through the Agent SDK, launched by Mako's option builder; each prompt waits on the turn before it. */
const claude: Recorder = {
  model: { kind: "scripted", tools: CLAUDE_TOOLS },
  controls: {
    steer: "driven",
    rewind: { absent: "Claude Code 2.1.310's SDK rewinds files only (`rewindFiles`); its conversation rewind is the TUI's /rewind" },
    compact: "driven",
    resume: "driven",
    "still-running": { absent: NO_OTHER_CLIENT },
  },
  keeps: (file) => /\/projects\/[^/]+\/.+\.jsonl$/.test(file),
  takesBuild: true,
  async record(sandbox, scenario, build) {
    const steps = script(scenario, CLAUDE_TOOLS, sandbox.project)
    const model = await scriptedModel({ reply: steps.reply })
    const env = {
      ...sandbox.env, ...scenario.env, CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"),
      ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "mako-decode-pair",
      // Claude Code 2.1.283 turns Monitor on through its feature flags, which it fetches only with nonessential
      // traffic on (anonymously: no account is used); with it off, Monitor is "disabled for this session".
      ...!scenario.needs?.includes("monitor") && { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    }
    const conversationId = randomUUID()
    const messages: JsonValue[] = []
    const prompts: Prompt[] = []
    const openings: Opening[] = []
    const asked: string[] = []
    let version: string | undefined
    let settled = () => {}
    /** The last turn ended and none was sent since: an `init` now opens a turn Claude started itself, as the driver tells them apart. */
    let settledTurn = false
    /** A steer joined the running turn: a result its landing aborted doesn't end the turn (`claudeTurnGoesOn`). */
    let steeredTurn = false
    let stopping: Turn | undefined
    let steering: { text: string; uuid: ReturnType<typeof randomUUID>; due: () => void } | undefined
    let conversation: Query | undefined
    async function* input(turns: readonly Turn[]): AsyncGenerator<SDKUserMessage> {
      let mode = claudeMode(turns[0])
      for (const turn of turns) {
        stopping = turn.stop && turn
        const done = new Promise<void>((resolve) => { settled = resolve })
        // The first turn's mode is the launch's; the query exists for the ones after.
        if (claudeMode(turn) !== mode) await conversation?.setPermissionMode((mode = claudeMode(turn)))
        const attachments = await staged(sandbox.project, turn)
        prompts.push(turn.compact ? { at: messages.length } : prompted(messages.length, turn.prompt, attachments))
        // As Mako sends each: a compaction as the bare command, a prompt as content blocks.
        const content = turn.compact ? turn.prompt : await claudeInputContent(turn.prompt, attachments)
        // As Mako marks its own turn running before sending it.
        settledTurn = false
        yield { type: "user", message: { role: "user", content }, parent_tool_use_id: null }
        if (turn.steer) {
          const text = turn.steer
          const due = await Promise.race([new Promise<boolean>((resolve) => { steering = { text, uuid: randomUUID(), due: () => resolve(true) } }), done.then(() => false)])
          if (!due || !steering) throw new Error(`Claude Code ran no tool to steer ${JSON.stringify(text)} into`)
          // As Mako steers Claude: a message joining the running query, read at its next step.
          steeredTurn = true
          yield { type: "user", uuid: steering.uuid, priority: "now", message: { role: "user", content: text }, parent_tool_use_id: null }
        }
        await done
      }
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), TURN_MS * scenario.turns.length)
    /**
     * One launch's turns in one query, launched as Mako launches Claude: a
     * resume is a new query with `resume`, and Claude Code replays nothing.
     */
    const launch = async (turns: readonly Turn[], resume: boolean) => {
      const { options } = await claudeSdkOptions(sandbox.project, {
        conversationId, resume: resume ? conversationId : undefined, modeId: claudeMode(turns[0]),
        mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
        accountLaunch: { env, account: { name: "default" }, selection: { kind: "unavailable" } },
      }, new ProviderLaunchTrace({ provider: "claude", conversation: "decode-pairs" }), stagedFolder(sandbox.project))
      let results = 0
      // As the driver reads the session's transcript for the notifications the SDK leaves out (`ClaudeTranscriptTail`).
      const transcript = new ClaudeTranscript(join(sandbox.home, ".claude"))
      let tail: ClaudeTranscriptTail | undefined
      const requests = new ClaudeRequests()
      let background = 0
      const told = new Set<string>()
      const foreground = new Set<string>()
      const waited = { queued: 0 }
      /** Prompt lines read at a turn's end, for the turn Claude opens on them (`openProviderTurn` in the driver). */
      const held: TranscriptNotification[] = []
      let drawnPrompt: string | undefined
      settledTurn = false
      const armed = () => background > 0 || told.size > 0 || (tail?.waiting() ?? 0) > 0
      const drawn = (found: TranscriptNotification[]) => {
        for (const item of found) told.delete(parseClaudeTaskNotification(item.text)?.taskId ?? "")
        if (found.length) messages.push(z.json().parse(JSON.parse(JSON.stringify({ transcript: found }))))
      }
      try {
        conversation = query({
          prompt: input(turns),
          options: {
            ...options, abortController: abort,
            // A build Mako runs as the person's configured Claude Code.
            ...build && { pathToClaudeCodeExecutable: build },
            // A question is answered with each one's first option, keyed by its text as Mako answers it.
            canUseTool: async (name, toolInput) => {
              const questions = name === "AskUserQuestion" ? ClaudeQuestions.safeParse(toolInput).data : undefined
              if (!questions) {
                asked.push(`${name} ${JSON.stringify(toolInput)}`)
                return { behavior: "allow", updatedInput: toolInput }
              }
              return { behavior: "allow", updatedInput: { ...toolInput, answers: Object.fromEntries(questions.questions.map((question) => [question.question, question.options[0]?.label ?? ""])) } }
            },
          },
        })
        for await (const message of conversation) {
          const path = tail ? undefined : await transcript.locate(conversationId)
          if (path) tail = new ClaudeTranscriptTail(path, conversationId)
          if (requests.starts(message) && tail && armed()) drawn(await takenIn(tail, waited, () => false))
          messages.push(z.json().parse(JSON.parse(JSON.stringify(message))))
          if (message.type === "system" && message.subtype === "background_tasks_changed") background = message.tasks.filter((task) => !task.ambient).length
          if (message.type === "system" && message.subtype === "task_started" && message.is_backgrounded === false) foreground.add(message.task_id)
          if (message.type === "system" && message.subtype === "task_notification" && !message.ambient && !foreground.delete(message.task_id)) told.add(message.task_id)
          if (message.type === "system" && message.subtype === "init") version = message.claude_code_version
          // As the driver opens a turn Claude started itself after a notification: an `init` once the last turn settled, drawn from its prompt's line.
          if (message.type === "system" && message.subtype === "init" && settledTurn) {
            const fresh = (item: TranscriptNotification) => item.kind === "prompt" && item.record !== drawnPrompt
            const opened = await openedTurnLines(held, fresh, tail && (() => tail!.read()), Date.now() + TASK_PROMPT_WAIT_MS, () => false)
            if (!opened) throw new Error("Claude Code opened a turn of its own whose prompt line the transcript never showed")
            drawnPrompt = opened.at(-1)?.record
            drawn(opened)
          }
          if (message.type === "system" && message.subtype === "init") settledTurn = false
          // Claude Code runs a command it deems harmless without asking, so the stop follows the call, not the permission.
          const calling = message.type === "assistant" && message.message.content.some((block) => block.type === "tool_use")
          if (stopping && calling) {
            stopping = undefined
            const running = conversation
            setTimeout(() => void running.interrupt(), STOP_AFTER_MS)
          }
          if (steering && calling) setTimeout(steering.due, STOP_AFTER_MS)
          // Mako records a steer once Claude Code shows it took it.
          if (steering && claudeAcknowledged(message).has(steering.uuid)) {
            prompts.push({ at: messages.length, text: steering.text, steered: true })
            steering = undefined
          }
          if (message.type === "result") {
            // What the turn took in after its last request, once Claude Code's writer has flushed it.
            if (tail && armed()) {
              await delay(300)
              const found = tail.read()
              drawn(found.filter((item) => item.kind === "queued"))
              held.push(...found.filter((item) => item.kind === "prompt"))
            }
            results++
            if (!claudeTurnGoesOn(message, steeredTurn)) {
              settledTurn = true
              steeredTurn = false
            }
            settled()
          }
        }
      } catch (error) {
        // The input ends after the last result, and Claude Code exits non-zero when that turn failed.
        if (results < turns.length) throw error
      }
    }
    try {
      for (const [index, turns] of launches(scenario.turns).entries()) {
        if (index) openings.push({ at: messages.length, opened: messages.length })
        await launch(turns, index > 0)
      }
      if (abort.signal.aborted) throw new Error(`Claude Code did not finish ${scenario.name} within ${TURN_MS * scenario.turns.length / 1000}s`)
      if (!version) throw new Error("Claude Code reported no version")
      scripted("Claude Code", scenario, model.requests, steps)
      const file = (await storeReader("claude", sandbox.home).discover()).find((candidate) => candidate.path.endsWith(`${conversationId}.jsonl`))
      if (!file) throw new Error("Claude Code wrote no session to its store")
      return { version, recording: { harness: "claude", session: { settings: { model: null } }, native: { version, origin: "captured" }, messages, prompts, openings }, store: file.path, asked }
    } finally {
      clearTimeout(timer)
      await model.close()
    }
  },
}

/** A scenario's turns split at each resume: the turns each launch runs. */
function launches(turns: readonly Turn[]): Turn[][] {
  const split: Turn[][] = [[]]
  for (const turn of turns) {
    if (turn.resume) split.push([])
    else split.at(-1)!.push(turn)
  }
  return split
}

function claudeMode(turn: Turn | undefined): "plan" | "default" {
  return turn?.plan ? "plan" : "default"
}

/** The harness asked the model once per step: no fewer, as a turn it never asked for; no more, as an unscripted request. */
function scripted(harness: string, scenario: Scenario, requests: readonly ScriptedRequest[], steps: Script): void {
  let turn = 0
  const listed = () => requests.map((request) => `${request.path}${request.conversation ? ` (turn: ${steps.taken[turn++] ?? "?"})` : ""}${request.unscripted ? " (unscripted)" : ""}`).join(", ")
  const unscripted = requests.filter((request) => request.unscripted).length
  if (unscripted) throw new Error(`${harness} asked the model ${unscripted} more times than ${scenario.name} has steps: ${listed()}`)
  if (!requests.some((request) => request.conversation)) throw new Error(`${harness} never asked the scripted model for the turn: ${listed()}`)
  if (steps.unheard.length) throw new Error(`${harness} never delivered what ${scenario.name}'s steps wait on: ${steps.unheard.join("; ")}`)
  const unfinished = steps.unfinished()
  if (unfinished.length) throw new Error(`${harness} never asked for every step of ${scenario.name}'s ${unfinished.join("; ")}: ${listed()}`)
}

/** gpt-5.5 calls `exec_command` and `apply_patch` itself; the gpt-6 models reach them only from inside `exec`, Codex's code mode. */
const CODEX_MODEL = "gpt-5.5"

const CODEX_TOOLS: ToolVocabulary = {
  // Only the gpt-6 and gpt-5.6 sol and terra models have the agent tools; `fork_turns: "none"` starts the subagent on its task alone.
  // A task name takes lowercase letters, digits and underscores only.
  subagent: {
    model: "gpt-6-sol",
    start: ({ description, prompt }) => ({ name: "spawn_agent", arguments: { task_name: description.toLowerCase().replace(/[^a-z0-9]+/g, "_"), message: prompt, fork_turns: "none" } }),
    wait: { name: "wait_agent", arguments: {} },
  },
  monitor: { absent: "Codex 0.164.0 defines no tool that watches a command and reports what it prints (native-tools/codex-0.164.0.json)" },
  read: (path, lines) => ({
    name: "exec_command",
    arguments: { cmd: lines ? `sed -n '${lines.offset},${lines.offset + lines.limit - 1}p' ${path}` : `cat ${path}` },
  }),
  shell: (command) => ({ name: "exec_command", arguments: { cmd: command } }),
  viewImage: (path) => ({ name: "view_image", arguments: { path } }),
  edit: (path, from, to) => ({ name: "apply_patch", input: `*** Begin Patch\n*** Update File: ${path}\n@@\n-${patchLine(path, from)}\n+${patchLine(path, from).replace(from, to)}\n*** End Patch\n` }),
  todos: { absent: `Codex 0.164.0 defines no plan tool (update_plan) for ${CODEX_MODEL} or any listed model (native-tools/codex-0.164.0.json)` },
  search: { absent: "Codex 0.164.0 defines no file search tool; its model searches through the shell (native-tools/codex-0.164.0.json)" },
  codeMode: { model: "gpt-6-sol", cell: (source) => ({ name: "exec", input: source }) },
  ask: (question) => ({ name: "request_user_input", arguments: { questions: [{ id: "release_day", ...question }] } }),
  // Codex takes a plan-mode answer's `<proposed_plan>` block as the turn's plan; no tool proposes it.
  plan: (plan) => [{ text: `<proposed_plan>\n${plan}\n</proposed_plan>` }],
}

/** The gpt-6 models' vocabulary: Codex's tools inside an `exec` cell, the only tool such a model calls besides the agent tools. */
const CODEX_CELL_TOOLS: ToolVocabulary = {
  ...CODEX_TOOLS,
  read: (path, lines) => codexCell(CODEX_TOOLS.read(path, lines)),
  shell: (command, description) => codexCell(CODEX_TOOLS.shell(command, description)),
  edit: (path, from, to) => codexCell(CODEX_TOOLS.edit(path, from, to)),
  viewImage: (path) => codexCell(CODEX_TOOLS.viewImage(path)),
}

function codexCell(call: Call): Call {
  if ("absent" in CODEX_TOOLS.codeMode) throw new Error(CODEX_TOOLS.codeMode.absent)
  const input = "input" in call ? JSON.stringify(call.input) : JSON.stringify(call.arguments)
  return CODEX_TOOLS.codeMode.cell(`text(JSON.stringify(await tools.${call.name}(${input})))`)
}

/** The scenario's file line holding `text`, which a patch replaces whole. */
function patchLine(path: string, text: string): string {
  const scenario = SCENARIOS.find((candidate) => Object.entries(candidate.files).some(([name, body]) => path.endsWith(`/${name}`) && body.includes(text)))
  const line = scenario && Object.entries(scenario.files).find(([name]) => path.endsWith(`/${name}`))?.[1].split("\n").find((candidate) => candidate.includes(text))
  if (!line) throw new Error(`No scenario file at ${path} holds ${text}`)
  return line
}

/** The model whose turns have the tools `scenario` needs. */
function codexModel(scenario: Scenario): string {
  const { codeMode, subagent } = CODEX_TOOLS
  if (scenario.needs?.includes("codeMode") && !("absent" in codeMode)) return codeMode.model
  if (scenario.needs?.includes("subagent") && !("absent" in subagent) && subagent.model) return subagent.model
  return CODEX_MODEL
}

/** Codex's app-server with Mako's thread config, its model sealed to the scripted one; every approval is accepted once. */
const codex: Recorder = {
  model: { kind: "scripted", tools: CODEX_TOOLS },
  controls: {
    steer: "driven",
    rewind: { absent: "Codex 0.159.3's app-server has no rollback; its generated protocol names none" },
    compact: "driven",
    resume: "driven",
    "still-running": { absent: NO_OTHER_CLIENT },
  },
  keeps: (file) => /\/sessions\/\d{4}\/\d\d\/\d\d\/rollout-[^/]+\.jsonl$/.test(file),
  takesBuild: true,
  async record(sandbox, scenario, build) {
    const executable = build ?? await resolveCodexExecutable()
    if (!executable) throw new Error("Codex is not installed")
    const version = /\d+(?:\.\d+)+/.exec((await run(executable, ["--version"])).stdout)?.[0]
    if (!version) throw new Error("Codex reported no version")
    const threadModel = codexModel(scenario)
    const steps = script(scenario, threadModel === CODEX_MODEL ? CODEX_TOOLS : CODEX_CELL_TOOLS, sandbox.project)
    const model = await scriptedModel({ reply: steps.reply })
    const codexHome = join(sandbox.home, ".codex")
    await mkdir(codexHome, { recursive: true })
    // Plugins on, Codex clones github.com/openai/plugins into the home in the background, still writing after the server stops.
    await writeFile(join(codexHome, "config.toml"), `openai_base_url = "${model.url}/v1"\nchatgpt_base_url = "${model.url}/backend-api"\n\n[features]\nplugins = false\n`)
    await writeFile(join(codexHome, "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "mako-decode-pair" }))
    const spawnServer = () => spawn(executable, ["app-server"], { cwd: sandbox.project, env: { ...sandbox.env, ...scenario.env, CODEX_HOME: codexHome }, stdio: ["pipe", "pipe", "pipe"] })
    let child = spawnServer()
    const messages: JsonValue[] = []
    const prompts: Prompt[] = []
    const openings: Opening[] = []
    let turnDone = () => {}
    let agentsMoved = () => {}
    let stopTurn: (() => void) | undefined
    let rollout: CodexRolloutTail | undefined
    // As Mako's driver reads the rollout (`drawRollout` in `codex-app-protocol.ts`).
    const readRollout = () => {
      const records = rollout?.read() ?? []
      if (records.length) messages.push({ records: z.json().parse(records) })
    }
    const connect = () => rpcPeer(child, {
      jsonrpc: false,
      timeoutMs: TURN_MS,
      refusal: "Mako's decode-pairs client does not answer this",
      // As Mako's capture records them: notifications, server requests and the answers they got.
      received: (message) => {
        if (!message.method) return
        const before = message.id !== undefined || codexReadsBefore(message.method)
        if (before) readRollout()
        if (message.id !== undefined) return void messages.push({ request: message.method, id: message.id, params: z.json().parse(message.params ?? {}) })
        const params = z.record(z.string(), z.json()).parse(message.params ?? {})
        messages.push({ method: message.method, params })
        if (!before) readRollout()
        if (message.method === "turn/completed") turnDone()
        agentsMoved()
        if (message.method === "item/started" && CodexToolStarted.safeParse(message.params).success) {
          const stopping = stopTurn
          stopTurn = undefined
          if (stopping) setTimeout(stopping, STOP_AFTER_MS)
        }
      },
      answer: (message) => {
        const result = codexAnswer(message)
        if (result && message.id !== undefined) messages.push({ answered: message.id, result })
        return result
      },
    })
    let peer = connect()
    const initialize = async () => {
      await peer.call("initialize", { clientInfo: { name: "mako-decode-pairs", version: "0" }, capabilities: CODEX_CLIENT_CAPABILITIES })
      peer.notify("initialized")
    }
    try {
      await initialize()
      const thread = CodexThread.parse(await peer.call("thread/start", { cwd: sandbox.project, model: threadModel, config: codexInteractiveConfig() }))
      if (thread.thread.path) rollout = new CodexRolloutTail(thread.thread.path)
      /** As Mako resumes Codex (`openThread`, `excludeTurns`): an idle app-server ends and a new one resumes the thread, replaying no turns; Mako draws the store's. */
      const resume = async () => {
        peer.close()
        await stop(child)
        child = spawnServer()
        peer = connect()
        await initialize()
        const opening: Opening = { at: messages.length }
        openings.push(opening)
        const replay = z.json().parse(await peer.call("thread/resume", { threadId: thread.thread.id, cwd: sandbox.project, model: threadModel, config: codexInteractiveConfig(), excludeTurns: true }))
        messages.push({ replay })
        opening.opened = messages.length
        const resumed = CodexThread.parse(replay)
        if (resumed.thread.path) rollout = new CodexRolloutTail(resumed.thread.path)
      }
      /** What Codex writes after it notifies the turn's end, which the driver's watch on the rollout reads. */
      const settled = async () => {
        await delay(100)
        readRollout()
      }
      const planning = scenario.turns.some((turn) => turn.plan)
      for (const turn of scenario.turns) {
        if (turn.resume) {
          await resume()
          continue
        }
        const done = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`Codex did not finish a ${scenario.name} turn within ${TURN_MS / 1000}s`)), TURN_MS)
          turnDone = () => (clearTimeout(timer), resolve())
        })
        if (turn.compact) {
          await peer.call("thread/compact/start", { threadId: thread.thread.id })
          await done
          await settled()
          continue
        }
        // Mako sends the plan setting on every turn of a session that has one, `default` included.
        const mode = planning ? codexCollaborationMode({ model: threadModel, options: { plan: turn.plan === true } }, threadModel) : {}
        const attachments = await staged(sandbox.project, turn)
        prompts.push(prompted(messages.length, turn.prompt, attachments))
        const started = z.object({ turn: z.object({ id: z.string() }) }).parse(await peer.call("turn/start", { threadId: thread.thread.id, input: z.array(z.json()).parse(codexInput(turn.prompt, attachments)), ...mode }))
        if (turn.stop) stopTurn = () => void peer.call("turn/interrupt", { threadId: thread.thread.id, turnId: started.turn.id }).catch(() => undefined)
        const text = turn.steer
        let steered: Promise<void> | undefined
        // As Mako steers Codex (`codexAppSteer`).
        if (text) stopTurn = () => {
          steered = peer.call("turn/steer", { threadId: thread.thread.id, expectedTurnId: started.turn.id, clientUserMessageId: randomUUID(), input: [{ type: "text", text, text_elements: [] }] })
            .then(() => void prompts.push({ at: messages.length, text, steered: true }))
          steered.catch(() => undefined)
        }
        await done
        await settled()
        if (text && !steered) throw new Error(`Codex ran no tool to steer ${JSON.stringify(text)} into`)
        await steered
      }
      // Agents left running in the background go on after the last turn, until each took its steps; Codex runs no turn of its own on their reports.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Codex's agents didn't finish within ${TURN_MS / 1000}s: ${steps.unfinished().join("; ")}`)), TURN_MS)
        agentsMoved = () => {
          if (steps.unfinished().length) return
          clearTimeout(timer)
          resolve()
        }
        agentsMoved()
      })
      await settled()
      scripted("Codex", scenario, model.requests, steps)
      const file = (await storeReader("codex", sandbox.home).discover()).find((candidate) => candidate.path.includes(thread.thread.id))
      if (!file) throw new Error("Codex wrote no session to its store")
      return { version, recording: { harness: "codex", session: { threadId: thread.thread.id }, native: { version, origin: "captured" }, messages, prompts, openings }, store: file.path }
    } finally {
      peer.close()
      await stop(child)
      await model.close()
    }
  },
}

const OPENCODE_TOOLS: ToolVocabulary = {
  // 2.3.0 dropped `background`: every subagent runs apart from its turn, and a `<subagent>` message wakes the session on its report.
  subagent: { start: ({ description, prompt }) => ({ name: "subagent", arguments: { agent: "general", description, prompt } }), always: "background" },
  monitor: { absent: "OpenCode 2.1.4 defines no tool that watches a command and reports what it prints (native-tools/opencode-2.1.4.json)" },
  read: (path, lines) => ({ name: "read", arguments: { path, ...lines } }),
  shell: (command) => ({ name: "shell", arguments: { command } }),
  edit: (path, from, to) => ({ name: "edit", arguments: { path, oldString: from, newString: to } }),
  viewImage: (path) => ({ name: "read", arguments: { path } }),
  todos: { absent: "OpenCode 2.1.4 defines no todo tool for its agents (native-tools/opencode-2.1.4.json)" },
  search: (pattern) => ({ name: "grep", arguments: { pattern } }),
  codeMode: { absent: "OpenCode 2.1.4 defines no tool that runs code calling its other tools (native-tools/opencode-2.1.4.json)" },
  ask: (question) => ({ name: "question", arguments: { questions: [question] } }),
  // The plan agent's closing answer is its plan (`openCodePlan`); no tool proposes it.
  plan: (plan) => [{ text: plan }],
}

const OPENCODE_TURN_ENDS = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])

/**
 * OpenCode's native API as Mako starts it, in Mako's default mode, on an
 * Anthropic model. Like Mako's driver it follows the event stream from
 * before the session exists and records from the session on; each
 * permission is granted once.
 */
const opencode: Recorder = {
  model: { kind: "scripted", tools: OPENCODE_TOOLS },
  controls: {
    steer: "driven",
    rewind: "driven",
    compact: "driven",
    resume: "driven",
    "still-running": { absent: NO_OTHER_CLIENT },
  },
  keeps: (file) => /\/opencode\/opencode(?:-next)?\.db$/.test(file),
  takesBuild: true,
  async record(sandbox, scenario, build) {
    const installation = await resolveOpenCodeInstallation(build ? { ...process.env, OPENCODE_BIN_PATH: build } : process.env)
    const steps = script(scenario, OPENCODE_TOOLS, sandbox.project)
    /** The root's executions whose start the stream has brought, and how many it owes before the root's work is done. */
    let rootStarts = 0
    let owedStarts = 0
    /**
     * The background reports OpenCode queued on the root, and whether a root execution has ended since one was
     * delivered. OpenCode 2.6.7's event stream can trail its model requests by a whole execution: the turn it runs on a
     * subagent's report asks for its step while the stream still shows the turn before it running, so no start is owed
     * yet. Its delivery and the end that follows close it, whether it opened a turn of its own or joined one.
     */
    const reports = new Set<string>()
    let reportDelivered = false
    let reportTurnEnded = false
    const model = await scriptedModel({
      reply: (heard) => {
        const reply = steps.reply(heard)
        // The root's own model request can reach the scripted model before its execution's start reaches the event
        // stream (a turn OpenCode starts on a subagent's report): its start and end are still to come, so the wait
        // for its own work below doesn't end on the step alone.
        if (!steps.taken.at(-1)?.startsWith("subagent") && !rootRunning) owedStarts = rootStarts + 1
        return reply
      },
    })
    const launchAccess = openCodeLaunchAccess(OPENCODE_DEFAULT_MODE)
    const env: NodeJS.ProcessEnv = {
      ...sandbox.env, ...scenario.env,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(openCodeStandIn(`${model.url}/v1`, "mako-decode-pair")),
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
    }
    configureOpenCodePermissions(env, launchAccess)
    configureOpenCodeAttachments(env, stagedFolder(sandbox.project))
    const messages: JsonValue[] = []
    const prompts: Prompt[] = []
    const openings: Opening[] = []
    let root: string | undefined
    let turnEnded = () => {}
    let reverted = () => {}
    let stopping: Turn | undefined
    let steering: (() => void) | undefined
    const location = { directory: sandbox.project }
    let pluginsActivated = () => {}
    /** The sessions OpenCode started under the root, its subagents and theirs, and whether each one's execution ended. */
    const subagents = new Map<string, boolean>()
    let ownMoved = () => {}
    /** A Mako turn is in flight; outside one, an execution of the root is a turn OpenCode started on a notice. */
    let prompting = false
    let rootRunning = false
    /** What the last notice enqueued while no turn ran says of the turn OpenCode may start on it (`observeNotice` in the driver). */
    let noticeCause: NonNullable<Prompt["turn"]> | undefined
    /** One native API, following its event stream before any session exists, as Mako's driver does. */
    const launch = async () => {
      const api = await startOpenCodeApi({ servers, command: installation.command, cwd: sandbox.project, env, conversationId: randomUUID(), trace: new ProviderLaunchTrace({ provider: "opencode", conversation: "decode-pairs" }) })
      const stream = new AbortController()
      const events = api.client.event.subscribe({ signal: stream.signal })[Symbol.asyncIterator]()
      const hello = await events.next()
      if (hello.done || hello.value.type !== "server.connected") throw new Error("OpenCode's event stream did not open")
      void (async () => {
        for (let next = await events.next(); !next.done; next = await events.next()) {
          const event = next.value
          if (openCodePluginsActivated(event, sandbox.project)) pluginsActivated()
          if (!root) continue
          messages.push(z.json().parse(JSON.parse(JSON.stringify(event))))
          if (event.type === "permission.asked" && event.data.sessionID === root)
            void api.client.permission.reply({ sessionID: root, requestID: event.data.id, decision: "once" })
          if (event.type === "form.created" && event.data.form.sessionID === root) {
            const form = OpenCodeForm.parse(event.data.form)
            void api.client.session.form.reply({ sessionID: root, formID: form.id, answer: Object.fromEntries(form.fields.map((field) => [field.key, field.options?.[0]?.value ?? ""])) })
          }
          if (event.type === "session.created" && event.data.parentID && (event.data.parentID === root || subagents.has(event.data.parentID))) subagents.set(event.data.sessionID, false)
          const ending = OPENCODE_TURN_ENDS.has(event.type) ? OpenCodeSessionEvent.safeParse(event).data?.data.sessionID : undefined
          if (ending && subagents.has(ending)) subagents.set(ending, true)
          if (event.type === "session.inbox.enqueued" && event.data.sessionID === root && openCodeNotice(event.data.item)) reports.add(event.data.inboxID)
          if (event.type === "session.inbox.delivered" && event.data.sessionID === root && reports.delete(event.data.inboxID)) [reportDelivered, reportTurnEnded] = [true, false]
          if (event.type === "session.inbox.enqueued" && event.data.sessionID === root && !prompting && !rootRunning) {
            const cause = openCodeNotice(event.data.item)?.cause
            if (cause) noticeCause = JSON.parse(JSON.stringify({ ...cause, source: { harness: "opencode", record: event.data.inboxID } }))
          }
          // As the driver opens a turn OpenCode started itself (`openProviderTurn`): drawn from the notice it started on.
          if (event.type === "session.execution.started" && event.data.sessionID === root) {
            if (!prompting && !rootRunning) prompts.push({ at: messages.length, turn: noticeCause ?? UNNAMED_TURN })
            noticeCause = undefined
            rootRunning = true
            rootStarts += 1
          }
          if (ending === root) rootRunning = false
          if (ending === root && reportDelivered) reportTurnEnded = true
          ownMoved()
          // A compaction is an execution too, and ends after `session.compaction.ended`.
          if (ending === root) turnEnded()
          if (event.type === "session.revert.committed" && event.data.sessionID === root) reverted()
          if (event.type === "session.tool.called" && stopping && event.data.sessionID === root) {
            const session = root
            stopping = undefined
            setTimeout(() => void api.client.session.interrupt({ sessionID: session }).catch(() => undefined), STOP_AFTER_MS)
          }
          if (event.type === "session.tool.called" && steering && event.data.sessionID === root) {
            setTimeout(steering, STOP_AFTER_MS)
            steering = undefined
          }
        }
      })().catch(() => undefined)
      return { api, close: async () => { stream.abort(); await api.close() } }
    }
    let launched = await launch()
    try {
      let { api } = launched
      // The model list read before the folder's plugins settle can lack the configured provider's models, as the driver's startup knows.
      await awaitOpenCodePlugins(api.client, sandbox.project, new Promise<void>((resolve) => { pluginsActivated = resolve }), api.signal)
      const models = await api.client.model.list({ location })
      const chosen = models.data.find((entry) => entry.providerID === "anthropic" && entry.enabled && entry.status !== "deprecated")
      if (!chosen) throw new Error("OpenCode offers no Anthropic model with the pair's key")
      const agent = openCodeAgentForMode(OPENCODE_DEFAULT_MODE, launchAccess)
      const session = await api.client.session.create({ location, agent, model: { id: chosen.id, providerID: "anthropic" } })
      root = session.id
      const sessionID = session.id
      let current = agent
      /** Each prompt's message id, which OpenCode's revert names. */
      const sent: string[] = []
      for (const turn of scenario.turns) {
        if (turn.resume) {
          // As Mako resumes OpenCode: the idle API closes, and a new one gets the session; OpenCode replays nothing.
          await launched.close()
          const opening: Opening = { at: messages.length }
          openings.push(opening)
          launched = await launch()
          api = launched.api
          await api.client.session.get({ sessionID })
          opening.opened = messages.length
          continue
        }
        if (turn.rewind !== undefined) {
          // As a person reverts in OpenCode: stage the revert to the turn's prompt, then commit it.
          const messageID = sent[turn.rewind]
          if (!messageID) throw new Error(`OpenCode has no turn ${turn.rewind} to revert to`)
          // The next prompt goes after the commit on the wire, as it does for a person.
          const committed = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("OpenCode did not report the committed revert")), TURN_MS)
            reverted = () => (clearTimeout(timer), resolve())
          })
          await api.client.session.revert.stage({ sessionID: root, messageID })
          await api.client.session.revert.commit({ sessionID: root })
          await committed
          sent.length = turn.rewind
          continue
        }
        stopping = turn.stop && turn
        const ended = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`OpenCode did not finish a ${scenario.name} turn within ${TURN_MS / 1000}s`)), TURN_MS)
          turnEnded = () => (clearTimeout(timer), resolve())
        })
        const wanted = turn.plan ? OPENCODE_PLAN_AGENT : agent
        if (wanted !== current) await api.client.session.switchAgent({ sessionID: root, agent: (current = wanted) })
        // A failed turn is the prompt's error; the next prompt goes on, as it does in Mako.
        const text = turn.steer
        const session = root
        let steered: Promise<void> | undefined
        // As Mako steers OpenCode: a prompt delivered as a steer, read at the running turn's next step.
        if (text) steering = () => {
          steered = api.client.session.prompt({ sessionID: session, id: messageIds.next(), text, delivery: "steer" })
            .then(() => void prompts.push({ at: messages.length, text, steered: true }))
          steered.catch(() => undefined)
        }
        // A compaction Mako asks for is its turn too, as the driver binds it.
        prompting = true
        if (turn.compact) await api.client.session.compact({ sessionID: root, id: messageIds.next() }).catch(() => undefined)
        else {
          const id = messageIds.next()
          const attachments = await staged(sandbox.project, turn)
          prompts.push({ ...prompted(messages.length, turn.prompt, attachments), run: id })
          sent.push(id)
          await api.client.session.prompt({ sessionID: root, id, ...openCodePrompt(turn.prompt, attachments) }).catch(() => undefined)
        }
        await ended
        prompting = false
        if (text && !steered) throw new Error(`OpenCode ran no tool to steer ${JSON.stringify(text)} into`)
        await steered
      }
      // Its own work goes on after the last turn: subagents left running in the background, until every step was asked for and each one's execution ended.
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`OpenCode's subagents didn't finish within ${TURN_MS / 1000}s (every step asked for: ${steps.done()}, a turn of its own running: ${rootRunning}, a report's turn ended: ${!steps.woke() || reportTurnEnded}, ended: ${[...subagents.values()].filter(Boolean).length} of ${subagents.size})`)), TURN_MS)
        ownMoved = () => {
          if (!steps.done() || rootRunning || rootStarts < owedStarts || (steps.woke() && !reportTurnEnded) || [...subagents.values()].some((ended) => !ended)) return
          clearTimeout(timer)
          resolve()
        }
        ownMoved()
      })
      scripted("OpenCode", scenario, model.requests, steps)
      const version = api.info.version
      // Closed first, so the store is whole when it is read.
      await launched.close()
      const file = (await storeReader("opencode", sandbox.home).discover()).find((candidate) => candidate.path.endsWith(encodeURIComponent(session.id)))
      if (!file) throw new Error("OpenCode wrote no session to its store")
      return { version, recording: { harness: "opencode", session: { root: session.id, cwd: sandbox.project, launchAccess, contextSize: chosen.limit.context || null }, native: { version, origin: "captured" }, messages, prompts, openings }, store: file.path }
    } finally {
      await launched.close()
      await model.close()
    }
  },
}

const DevinSteps = z.object({ steps: z.array(z.object({ stepId: z.string(), kind: z.string(), userMessageId: z.string().optional() }).loose()) }).loose()
const DevinReverted = z.object({ outcomes: z.array(z.json()) }).loose()

/**
 * As Devin.app reverts a step, which Devin 3000.10.23 serves only to a client
 * advertising `cognition.ai/revert`: the session's prompt steps, then the
 * target's. Devin rewinds the session in place and says `historyRewound`.
 */
async function devinRewind(call: AcpCall, sessionId: string, target: number): Promise<void> {
  const { steps } = DevinSteps.parse(await call("_cognition.ai/revert/listSteps", { sessionId }))
  const step = steps.filter((candidate) => candidate.kind === "prompt")[target]
  if (!step) throw new Error(`Devin lists no prompt step ${target}: ${JSON.stringify(steps).slice(0, 1_500)}`)
  const reply = DevinReverted.safeParse(await call("_cognition.ai/revert/execute", { sessionId, stepId: step.stepId }))
  if (!reply.success || reply.data.outcomes.length) throw new Error(`Devin did not revert to step ${target} cleanly: ${JSON.stringify(reply.data ?? null)?.slice(0, 300)}`)
}

/**
 * Each prompt's Devin id, which `historyRewound` names: the step that
 * `stepsUpdated` lists first after the prompt went out.
 */
function devinPromptRuns(wire: Pick<Recording, "messages" | "prompts">): void {
  const seen = new Set<string>()
  const prompts = (wire.prompts ?? []).filter((prompt) => !prompt.steered && prompt.text !== undefined)
  wire.messages.forEach((message, index) => {
    const update = z.object({ method: z.literal("_cognition.ai/revert/stepsUpdated"), params: DevinSteps }).safeParse(message)
    if (!update.success) return
    for (const { kind, userMessageId } of update.data.params.steps) {
      if (kind !== "prompt" || !userMessageId || seen.has(userMessageId)) continue
      seen.add(userMessageId)
      const prompt = prompts.find((candidate) => candidate.run === undefined && candidate.at <= index)
      if (prompt) prompt.run = userMessageId
    }
  })
}

const DEVIN_TOOLS: ToolVocabulary = {
  // A read-only subagent, as Devin's own model starts one to read files (`subagent_explore`).
  subagent: { start: ({ description, prompt, background }) => ({ name: "run_subagent", arguments: { title: description, task: prompt, profile: "subagent_explore", ...background && { is_background: true } } }) },
  monitor: { absent: "Devin 3000.11.205 defines no tool that reports what a command prints as it comes; its model reads a background shell's output only by asking (`get_output`, native-tools/devin-3000.11.205.json)" },
  read: (path, lines) => ({ name: "read", arguments: { file_path: path, ...lines } }),
  shell: (command) => ({ name: "exec", arguments: { command } }),
  edit: (path, from, to) => ({ name: "edit", arguments: { file_path: path, old_string: from, new_string: to } }),
  viewImage: (path) => ({ name: "read", arguments: { file_path: path } }),
  // Its todo items have no id.
  todos: (items) => ({ name: "todo_write", arguments: { todos: items.map(({ content, status }) => ({ content, status })) } }),
  search: (pattern) => ({ name: "grep", arguments: { pattern } }),
  codeMode: { absent: "Devin 3000.11.205 names no tool that runs code calling its other tools (native-tools/devin-3000.11.205.json); on 3000.10.23 its model ran the code-mode prompt as one chained `exec`" },
  ask: (question) => ({ name: "ask_user_question", arguments: { questions: [question] } }),
  // Its model marks a cited line up for its client to link, as Devin 3000.10.23's own model did.
  cite: (path, line) => `<ref_snippet file="${path}" lines="${line}" />`,
  // Devin renders the plan file from `write_plan`; `exit_plan_mode` asks for its approval, after which the turn goes on in Code mode.
  plan: (plan) => [
    { call: () => ({ name: "write_plan", arguments: { title: "Plan", summary: "The steps, in order.", plan } }) },
    { call: () => ({ name: "exit_plan_mode", arguments: { plan } }) },
    { text: "The plan is approved." },
  ],
}

/**
 * The turns Devin runs on its own after a scenario's last step. From 3000.18.13 a steer that comes while a command runs
 * moves the command to the background ("Command interrupted. Command running in background with ID: ...") and the
 * turn goes on; when it exits, Devin tells its model so ("Background shell ... exited with code 0. Read its output if
 * you have not yet.") in a turn of its own.
 */
const DEVIN_WAKES = new Map<string, Step>([
  ["steered-shell", { text: "The background sleep exited cleanly." }],
])

/**
 * Devin over ACP, as Mako's ACP source launches it, in Mako's default mode,
 * its model the scripted one behind a stand-in for Windsurf's API server
 * (`scripted-windsurf.ts`). Its data home holds no `credentials.toml`, so
 * it signs in with `WINDSURF_API_KEY`, to the stand-in only.
 */
const devin: Recorder = {
  model: { kind: "scripted", tools: DEVIN_TOOLS },
  bills: true,
  controls: {
    steer: "driven",
    // Mako's conversation process doesn't advertise `cognition.ai/revert` (only its fork process does, `devin/fork.ts`); the pair turns it on to read what a revert writes.
    rewind: "driven",
    compact: "driven",
    resume: "driven",
    // Driven as Devin.app drives it, its journal kept as the app leaves it with the session still open.
    "still-running": "driven",
  },
  keeps: (file) => file.endsWith("/devin/cli/sessions.db") || /\/Devin\/User\/(acp-messages\/[^/]+\.db|globalStorage\/state\.vscdb)$/.test(file),
  storeFolder: (store) => store.includes(`/${DEVIN_APP_USER}/`) ? store.slice(0, store.indexOf(`/${DEVIN_APP_USER}/`) + DEVIN_APP_USER.length + 1) : dirname(store),
  unavailable: () => existsSync(DEVIN_APP) ? undefined : `a Devin pair keeps Devin.app's journal of the session, which only Devin.app's own message store writes, and ${DEVIN_APP} isn't installed here`,
  cannot: {
    // The declared stream-only prompt (`DEVIN_VOCABULARY.storage.stream`) is what keeps such a turn in Mako's history.
    "rewound-past-marker": "From 3000.12.17, Devin keeps no turn that failed before its model answered, so its revert lists no step to go back to",
  },
  async record(sandbox, scenario) {
    const config = sandbox.env.XDG_CONFIG_HOME
    if (!config) throw new Error("The sandbox has no config home")
    const steps = script({ ...scenario, woken: scenario.woken ?? DEVIN_WAKES.get(scenario.name) }, DEVIN_TOOLS, sandbox.project)
    const model = await scriptedWindsurf({ reply: steps.reply, waits: steps.waits })
    // Devin checks its update manifest at startup unless told not to, as Mako's host image tells it.
    await mkdir(join(config, "devin"), { recursive: true })
    await writeFile(join(config, "devin", "config.json"), JSON.stringify({ auto_update: false }))
    const env: NodeJS.ProcessEnv = {
      ...sandbox.env, ...scenario.env, WINDSURF_API_KEY: "mako-decode-pair",
      WINDSURF_API_SERVER_URL: model.url, DEVIN_API_URL: model.url, WINDSURF_WEBSITE_URL: model.url, DEVIN_WEBAPP_URL: model.url,
    }
    try {
      const launch = await devinAcpSource.launch({ appPath: process.cwd(), execPath: process.execPath, cwd: sandbox.project, env, access: devinAcpSource.access?.default, attachments: stagedFolder(sandbox.project) })
      if (!launch) throw new Error("Devin's ACP source declined to launch")
      launch.configureEnvironment(env)
      const version = await versionOf(launch.command)
      const stillRunning = scenario.controls?.includes("still-running")
      const { loads, ...wire } = await acpSession({
        command: launch.command, args: launch.args, env, cwd: sandbox.project,
        mode: devinAcpSource.access?.native?.edits, source: devinAcpSource, rewind: devinRewind, scriptDone: steps.done,
        // A tool call can precede the shell process. Stop only after the command has streamed its first output.
        stopOn: (params) => DevinTerminalPreview.safeParse(params).success,
        meta: {
          ...scenario.turns.some((turn) => turn.rewind !== undefined) && { "cognition.ai/revert": true },
          // Devin.app 3.10.23 advertises it, and sends each prompt with a `clientMessageId`; Devin 3000.10.23 still sends no prompt back.
          ...stillRunning && { "cognition.ai/messageGrouping": true },
        },
        promptMeta: stillRunning ? () => ({ "cognition.ai/clientMessageId": randomUUID() }) : undefined,
      }, stillRunning ? scenario.turns : [...scenario.turns, DEVIN_APP_REOPENS])
      scripted("Devin", scenario, model.requests, steps)
      devinPromptRuns(wire)
      const [file] = await storeReader("devin", sandbox.home).discover()
      if (!file) throw new Error("Devin wrote no session to its store")
      const recording: Recording = { harness: "devin", session: { settings: { model: null } }, native: { version, origin: "captured" }, ...wire }
      return { version, recording, store: file.path, others: [{ reader: "devin-ide", path: await devinAppJournal(sandbox.home, recording, loads) }] }
    } finally {
      await model.close()
    }
  },
}

/** The folder agy keeps a Gemini API key's conversations in, under the home's `.gemini` (`agyDataDirectory`). */
const AGY_DATA = join(".gemini", AGY_KEY_DATA)

/** Steps a checklist (`update_steps`) names as agy does: `done` where the scenarios say `completed`. */
const AGY_STEP_STATUS = { pending: "pending", in_progress: "in_progress", completed: "done" } as const

const ANTIGRAVITY_TOOLS: ToolVocabulary = {
  // agy 1.5.22 runs every subagent in the background ("it sends you a message when done"); `self` is the type that
  // inherits the parent's tools and model.
  subagent: { always: "background", start: ({ description, prompt }) => ({ name: "invoke_subagent", arguments: { TypeName: "self", Role: description, Prompt: prompt } }) },
  monitor: { absent: "agy 1.5.22 defines no tool that reports a command's lines as they come; a command left in the background tells its model only when it ends or runs past `NotificationTimeoutSeconds` (native-tools/antigravity-1.5.22.json)" },
  read: (path, lines) => ({ name: "read_file", arguments: { Path: path, ...lines && { StartLine: lines.offset, EndLine: lines.offset + lines.limit - 1 } } }),
  shell: (command, description) => ({ name: "run_command", arguments: { CommandLine: command, toolSummary: description, WaitMsBeforeAsync: 5000 } }),
  edit: (path, from, to) => ({ name: "edit_file", arguments: { Path: path, Target: from, Replacement: to } }),
  viewImage: (path) => ({ name: "read_file", arguments: { Path: path } }),
  todos: (items) => ({ name: "update_steps", arguments: { steps: items.map(({ content, status }) => ({ title: content, status: AGY_STEP_STATUS[status] })) } }),
  search: { absent: "agy 1.5.22 defines no file search tool: its model searches through run_command (ANTIGRAVITY_VOCABULARY.lacks)" },
  codeMode: { absent: "agy 1.5.22's run_workflow runs a Python workflow of agents, not code calling its own tools (native-tools/antigravity-1.5.22.json)" },
  ask: (question) => ({ name: "ask_question", arguments: { questions: [{ question: question.question, options: question.options.map((option) => option.label) }] } }),
  // Plan mode proposes a plan as an artifact that asks for feedback: `implementation_plan.md` in the conversation's
  // artifact folder, which the request names (`Artifact Directory Path:`).
  plan: (plan) => [
    { call: (_tools, _project, heard) => ({ name: "write_file", arguments: { Path: join(agyArtifacts(heard), "implementation_plan.md"), Content: plan, ArtifactMetadata: { UserFacing: true, RequestFeedback: true, Summary: "The steps, in order." } } }) },
    { text: "The plan is ready for your review." },
  ],
}

/**
 * Waits, up to five seconds, for agy to list the conversation with every step it took: it writes the summary row a
 * reader opens a conversation by after the turn's last step, and a failed turn's prompt can be answered before it.
 */
async function agyWritten(home: string, sessionId: string): Promise<void> {
  const reader = storeReader("antigravity", home)
  const path = join(home, AGY_DATA, "conversations", `${sessionId}.db`)
  try {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await delay(100)) {
      const file = await reader.stat?.(path)
      if (file && await reader.peek(file)) return
    }
  } finally {
    reader.close?.()
  }
}

/** What the host drew from its observers, as a recording keeps it. */
const DrawnUpdate = z.record(z.string(), z.json())
const AcpOpened = z.object({ response: z.literal("session/new"), result: z.object({ sessionId: z.string() }).loose() })

/** The artifact folder agy's request names for the conversation. */
function agyArtifacts(heard: string): string {
  const path = /Artifact Directory Path: (\/[^\s"\\]+)/.exec(heard)?.[1]
  if (!path) throw new Error("agy's request names no artifact folder")
  return path
}

/**
 * agy over ACP, as Mako's ACP source launches it with a Gemini API key: `agy acp --app-data-dir mako-antigravity-key`,
 * signed in with `gemini-api-key`, its model the scripted one through `GOOGLE_GEMINI_BASE_URL`,
 * its conversations in files rather than the keychain (`AGY_ACP_FORCE_FILE_STORAGE`) and its updater off.
 */
const antigravity: Recorder = {
  model: { kind: "scripted", tools: ANTIGRAVITY_TOOLS },
  controls: {
    steer: "driven",
    rewind: { absent: "agy 1.5.22's ACP server offers no rewind: its `initialize` lists resume, close, load and list only" },
    compact: "driven",
    resume: "driven",
    "still-running": { absent: NO_OTHER_CLIENT },
  },
  // The conversation's database, the summaries that list it and its subagents, and agy's record of each subagent.
  keeps: (file) => new RegExp(`/${AGY_KEY_DATA}/(conversations/[^/]+\\.db|conversation_summaries\\.db|brain/[^/]+/\\.system_generated/subagents/[^/]+\\.json)$`).test(file),
  storeFolder: (store) => dirname(dirname(store)),
  // Each model call's whole request (its system prompt, tools and context) and the executor's settings: no reader
  // reads them, and the call's usage is also on its step.
  trims: (database) => {
    for (const table of ["gen_metadata", "executor_metadata"])
      if (database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) database.exec(`DELETE FROM "${table}"`)
  },
  takesBuild: true,
  async record(sandbox, scenario, build) {
    const steps = script(scenario, ANTIGRAVITY_TOOLS, sandbox.project)
    const model = await scriptedModel({ reply: steps.reply })
    const env: NodeJS.ProcessEnv = {
      ...sandbox.env, ...scenario.env, GEMINI_API_KEY: "mako-decode-pair", GOOGLE_GEMINI_BASE_URL: model.url,
      AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    }
    if (build) {
      // Mako's ACP source runs the first `agy` on PATH.
      const bin = join(sandbox.home, ".mako-build")
      await mkdir(bin, { recursive: true })
      await symlink(build, join(bin, "agy"))
      env.PATH = [bin, env.PATH].filter(Boolean).join(":")
    }
    let launch: Awaited<ReturnType<typeof antigravityAcp.launch>> = null
    try {
      launch = await antigravityAcp.launch({ appPath: process.cwd(), execPath: process.execPath, cwd: sandbox.project, env, access: antigravityAcp.access?.default, attachments: stagedFolder(sandbox.project) })
      if (!launch) throw new Error("Antigravity's ACP source declined to launch")
      launch.configureEnvironment?.(env)
      const version = await versionOf(launch.command)
      const { loads: _, ...wire } = await acpSession({
        command: launch.command, args: launch.args, env, cwd: sandbox.project, source: antigravityAcp, scriptDone: steps.done, authenticate: launch.authenticateWith,
        written: (sessionId) => agyWritten(sandbox.home, sessionId),
      }, scenario.turns)
      scripted("agy", scenario, model.requests, steps)
      // The session Mako opened: a subagent's conversation is a database beside it.
      const opened = wire.messages.map((message) => AcpOpened.safeParse(message).data?.result.sessionId).find(Boolean)
      const store = opened && join(sandbox.home, AGY_DATA, "conversations", `${opened}.db`)
      if (!store || !existsSync(store)) throw new Error("agy wrote no conversation to its store")
      return { version, recording: { harness: "antigravity", session: { settings: { model: null } }, native: { version, origin: "captured" }, ...wire }, store }
    } finally {
      // The launch's folder stays claimed in this process until it ends (`claimAgyRunDirectory`): the claim names the
      // folder alone, so the next scenario's launch, in a home of its own, would otherwise run beside it.
      launch?.ended?.()
      await model.close()
    }
  },
}

/** Devin.app's own installation, whose message store writes a pair's journal. */
const DEVIN_APP = "/Applications/Devin.app"

/**
 * A Devin pair ends as Devin.app opening the session again: a new agent
 * loads it, and Devin.app's journal is rewritten from what Devin replays,
 * which is the only way the person's messages reach it: Devin 3000.10.23
 * sends no prompt back, even to Devin.app, which sends each with a
 * `cognition.ai/clientMessageId`, and the app's journal holds only what Devin
 * sends. A `still-running` pair keeps the journal of the session still open.
 */
const DEVIN_APP_REOPENS: Turn = { prompt: "(reopened in Devin.app)", resume: true, steps: [] }

/**
 * The journal Devin.app keeps of this session, written by its own message
 * store (`devin-app-journal.mjs`) from what the recording says Devin sent:
 * each update as the app ingests it, and each load's replay as the app
 * replaces its journal with one. Its index row is the one the app's
 * workbench writes beside it, under the id the app gives a Devin CLI session.
 */
async function devinAppJournal(home: string, recording: Recording, loads: readonly JsonObject[]): Promise<string> {
  const user = join(home, DEVIN_APP_USER)
  const uuid = randomUUID()
  const file = join(user, "acp-messages", `${uuid}.db`)
  const events: JsonObject[] = []
  let sessionId: string | undefined
  let loaded = 0
  recording.messages.forEach((message, index) => {
    for (const opening of recording.openings ?? []) {
      if (opening.at === index) events.push({ beginReplay: true })
      if (opening.opened === index) events.push({ endReplay: { meta: loads[loaded++]?._meta ?? null } })
    }
    const update = DevinAppUpdate.safeParse(message)
    if (!update.success) return
    // The session's own updates come first; a subagent's go to its own journal.
    sessionId ??= update.data.params.sessionId
    if (update.data.params.sessionId === sessionId) events.push({ ingest: update.data.params.update })
  })
  for (const opening of recording.openings ?? []) if (opening.opened === recording.messages.length) events.push({ endReplay: { meta: loads[loaded++]?._meta ?? null } })
  if (!sessionId) throw new Error("Devin sent no session update for Devin.app's journal")
  const child = spawn(join(DEVIN_APP, "Contents", "MacOS", "Devin"), [join(import.meta.dirname, "devin-app-journal.mjs")], {
    env: { ...withoutAccounts(process.env), ELECTRON_RUN_AS_NODE: "1", HOME: home }, stdio: ["pipe", "pipe", "inherit"],
  })
  let out = ""
  child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString("utf8") })
  child.stdin.end(JSON.stringify({ app: DEVIN_APP, file, events }))
  const [code] = await once(child, "exit")
  const { problems } = DevinAppJournalRun.parse(JSON.parse(out.trim().split("\n").at(-1) ?? "null"))
  if (code !== 0 || problems.length) throw new Error(`Devin.app's message store failed (exit ${code}): ${problems.join("; ")}`)
  const state = join(user, "globalStorage", "state.vscdb")
  await mkdir(dirname(state), { recursive: true })
  const database = new DatabaseSync(state)
  try {
    database.exec("CREATE TABLE IF NOT EXISTS ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)")
    database.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(`windsurf.acp.messageStore.session.acp/devin-cli/${sessionId}`, JSON.stringify({ uuid, lastUpdated: Date.now() }))
  } finally {
    database.close()
  }
  return file
}

const DevinTerminalPreview = z.object({
  update: z.object({
    sessionUpdate: z.literal("tool_call_update"),
    status: z.literal("in_progress"),
    content: z.array(z.object({ content: z.object({ text: z.string().min(1) }) })).min(1),
    _meta: z.object({ "cognition.ai/terminalPreview": z.literal(true) }),
  }),
})
const DevinAppUpdate = z.object({ method: z.literal("session/update"), params: z.object({ sessionId: z.string(), update: z.record(z.string(), z.json()) }) })
const DevinAppJournalRun = z.object({ problems: z.array(z.string()) })

/**
 * The cheapest model Cursor offers by Mako's list prices (`model-prices.ts`), which follows the scenarios' prompts:
 * 1.7.0's pairs were recorded on it, 1.6.0's on Cursor's own composer-2.5.
 */
const CURSOR_MODEL = "claude-haiku-5-5"
const CURSOR_CHILD = join(process.cwd(), "node_modules", ".tmp", "decode-pairs", "cursor-child.js")

/** The SDK child as Mako ships it, bundled privately: the app's own build belongs to whoever runs the app. */
async function cursorChild(): Promise<string> {
  await build({
    entryPoints: ["packages/host/src/harnesses/cursor/sdk/child.ts"], outfile: CURSOR_CHILD,
    bundle: true, platform: "node", format: "esm", packages: "external", target: "node22", logLevel: "warning",
  })
  return CURSOR_CHILD
}

/** The key Mako's resolver would hand a child (`CursorSdkAuth`), minus the one Mako keeps encrypted, which needs Electron. */
async function cursorKey(): Promise<string> {
  // Either is the person's own key: the shell's, or the one `cursor-agent login` keeps. Both take the opt-in.
  const key = shellApiKey("CURSOR_API_KEY", "the decode pairs' turns to Cursor's model") || await readCursorCliApiKey()
  if (!key) throw new Error("Cursor isn't signed in; set CURSOR_API_KEY or run `cursor-agent login`")
  return key
}

/** A turn's attachments as `promptImages` in the Cursor driver sends them; the scenarios attach only images. */
function cursorImages(attachments: readonly PromptAttachment[]): SdkImage[] {
  return attachments.map(({ name, data, mimeType }) => {
    if (!data || !mimeType.startsWith("image/")) throw new Error(`decode-pairs sends Cursor only images, not ${name}`)
    return { data, mimeType }
  })
}

/**
 * Cursor's SDK child as Mako's driver runs it, from a private bundle, with
 * the sandbox as its home, so the agent's `store.db` lands under the
 * sandbox's `.mako/cursor-sdk`. The child gets the person's key in its
 * environment, as Mako's children do. Its model answers for real, which
 * spends usage.
 */
const cursor: Recorder = {
  model: {
    kind: "own",
    why: "Cursor's model is behind Cursor's own service, which the scripted model can't stand in for",
    lacks: {
      codeMode: "Cursor SDK 1.2.0 reports no tool that runs code calling its other tools (native-tools/cursor-1.2.0.json)",
      ask: "Cursor offers no `askQuestion` to a local SDK run (1.0.31 not even asked for by name, and 1.0.40 and 1.2.0 list none), so Mako declares questions unavailable",
    },
  },
  controls: {
    steer: "driven",
    rewind: { absent: "Cursor SDK 1.2.0 has no rewind; Mako forks by writing the conversation into a new agent" },
    compact: { absent: "Cursor summarizes on its server when the context fills; SDK 1.2.0 can ask for one (`Agent.summarize()`), which Mako doesn't send yet" },
    resume: "driven",
    "still-running": { absent: NO_OTHER_CLIENT },
  },
  // The agent's root is named in the SDK's `index.db`, not in its own store.
  keeps: (file) => /\/\.mako\/cursor-sdk\/(index\.db|agents\/agent-[0-9a-f]+\/store\.db)$/.test(file),
  storeFolder: (store) => dirname(dirname(dirname(store))),
  secrets: async () => [await cursorKey()],
  async record(sandbox, scenario) {
    const entry = await cursorChild()
    const messages: JsonValue[] = []
    const prompts: Prompt[] = []
    let turnDone = (_turn: string) => {}
    let toolStarted: (() => void) | undefined
    const openings: Opening[] = []
    const env = { ...sandbox.env, ...scenario.env, CURSOR_API_KEY: await cursorKey() }
    const connect = () => new CursorSdkClient({
      owner: "mako-decode-pairs", cwd: sandbox.project, entry, execPath: process.execPath, env,
      onEvent: (event: SdkEvent) => {
        if (event.event === "log" || event.event === "login-url") return
        messages.push(z.json().parse(event))
        if (event.event === "result") turnDone(event.turn)
        if (event.event === "message" && event.message.type === "tool_call" && event.message.status === "running" && toolStarted) {
          const started = toolStarted
          toolStarted = undefined
          setTimeout(started, STOP_AFTER_MS)
        }
      },
    })
    let client = connect()
    try {
      const { sdkVersion } = await client.hello()
      const catalog = normalizeCursorSdkModels((await client.request("models", undefined)).models)
      const model = cursorSdkSelection({ model: CURSOR_MODEL }, catalog.models)?.selection
      if (!model) throw new Error(`Cursor doesn't offer ${CURSOR_MODEL} to this account`)
      const stateRoot = cursorSdkStateRoot(makoUserRoot(sandbox.home))
      const opened = await client.request("open", { strictStores: false, cwd: sandbox.project, stateRoot, agentId: randomUUID(), create: true, model })
      for (const turn of scenario.turns) {
        if (turn.resume) {
          // As Mako resumes Cursor: the idle child closes, and a new one opens the agent from its store; the SDK replays nothing.
          await client.close().catch(() => client.kill())
          const opening: Opening = { at: messages.length }
          openings.push(opening)
          client = connect()
          await client.hello()
          await client.request("open", { strictStores: false, cwd: sandbox.project, stateRoot, agentId: opened.agentId, create: false, model })
          opening.opened = messages.length
          continue
        }
        const id = randomUUID()
        const done = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`Cursor did not finish a ${scenario.name} turn within ${TURN_MS / 1000}s`)), TURN_MS)
          turnDone = (ended) => {
            if (ended !== id) return
            clearTimeout(timer)
            resolve()
          }
        })
        const attachments = await staged(sandbox.project, turn)
        prompts.push(prompted(messages.length, turn.prompt, attachments))
        const images = cursorImages(attachments)
        if (turn.stop) toolStarted = () => void client.request("cancel", undefined).catch(() => undefined)
        const text = turn.steer
        let steered: Promise<void> | undefined
        // As Mako steers Cursor (the driver's `steering.steer`).
        if (text) toolStarted = () => {
          steered = client.request("steer", { text }).then(({ outcome }) => {
            if (outcome !== "complete_delivered") throw new Error(`Cursor didn't take the steer: ${outcome}`)
            prompts.push({ at: messages.length, text, steered: true })
          })
          steered.catch(() => undefined)
        }
        await client.request("send", { turn: id, text: turn.prompt, images: images.length ? images : undefined, model, plan: turn.plan })
        await done
        if (text && !steered) throw new Error(`Cursor ran no tool to steer ${JSON.stringify(text)} into`)
        await steered
      }
      const store = cursorSdkStorePath(stateRoot, opened.agentId)
      if (!existsSync(store)) throw new Error("Cursor wrote no session to its store")
      return { version: sdkVersion, recording: { harness: "cursor", session: { settings: { model: model.id } }, native: { version: sdkVersion, origin: "captured" }, messages, prompts, openings }, store }
    } finally {
      await client.close().catch(() => client.kill())
    }
  },
}

/** Fails, without saying what matched, when a recording or the store it names holds one of `secrets`. */
async function credentialFree(pair: RecordedPair, secrets: readonly string[]): Promise<void> {
  if (!secrets.length) return
  const stores = [pair.store, ...(pair.others ?? []).map((other) => other.path)].map((store) => store.replace(/#.*$/, ""))
  const files = stores.flatMap((store) => [store, `${store}-wal`])
  const texts = [JSON.stringify(pair.recording.messages), ...await Promise.all(files.map((file) => readFile(file, "latin1").catch(() => "")))]
  if (texts.some((text) => secrets.some((secret) => text.includes(secret))))
    throw new Error(`The ${pair.recording.harness} recording or its store holds a credential the run had; nothing was printed or kept`)
}

/** What a person does with each Codex request: accepts the approval, picks each question's first option. */
function codexAnswer({ method, params }: RpcMessage): JsonObject | undefined {
  if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") return { decision: "accept" }
  if (method !== "item/tool/requestUserInput") return undefined
  const { questions } = CodexUserInput.parse(params)
  return { answers: Object.fromEntries(questions.map((question) => [question.id, { answers: question.options?.slice(0, 1).map((option) => option.label) ?? [] }])) }
}

const OpenCodeSessionEvent = z.object({ data: z.object({ sessionID: z.string() }).loose() }).loose()

/** A Codex item that is a tool at work, not the conversation's words. */
const CodexToolStarted = z.object({ item: z.object({ type: z.enum(["commandExecution", "fileChange", "mcpToolCall", "dynamicToolCall"]) }).loose() }).loose()

/** An ACP update that starts a tool. */
const AcpToolStarted = z.object({ update: z.object({ sessionUpdate: z.literal("tool_call") }).loose() }).loose()
const AcpNotified = z.object({ sessionId: z.string() }).loose()
const AcpUpdateKind = z.object({ update: z.object({ sessionUpdate: z.string() }).loose() }).loose()

const RECORDERS = new Map<string, Recorder>([["antigravity", antigravity], ["claude", claude], ["codex", codex], ["cursor", cursor], ["devin", devin], ["grok", grok], ["opencode", opencode]])

async function versionOf(command: string): Promise<string> {
  const executable = resolveExecutable(command, process.env)
  if (!executable) throw new Error(`${command} is not installed`)
  const version = /\d+(?:\.\d+)+/.exec((await run(executable, ["--version"])).stdout)?.[0]
  if (!version) throw new Error(`${command} reported no version`)
  return version
}

const Permission = z.object({ options: z.array(z.object({ optionId: z.string(), kind: z.string().optional() }).loose()) }).loose()
/** A prompt's reply as Mako's client records it. */
const PromptResult = z.record(z.string(), z.json())
/** What an agent observer read of a child's spend, as Mako's ACP client records it (`AcpObservedRecord`). */
const ObservedSpend = z.object({ observed: z.literal("spent"), tokens: z.record(z.string(), z.number()) })
const PromptReply = z.object({ stopReason: z.enum(["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]) })
const AcpInitialized = z.object({
  agentCapabilities: z.object({
    promptCapabilities: z.object({ image: z.boolean().optional() }).loose().nullish(),
    sessionCapabilities: z.object({ close: z.json().optional() }).loose().nullish(),
  }).loose().nullish(),
}).loose()
const CodexThread = z.object({ thread: z.object({ id: z.string(), path: z.string().nullish() }).loose() }).loose()
const AcpNewSession = z.object({ sessionId: z.string(), modes: z.object({ currentModeId: z.string() }).loose().nullish() }).loose()
const AcpLoadedSession = z.object({ modes: z.object({ currentModeId: z.string() }).loose().nullish() }).catchall(z.json())
const GrokQuestions = z.object({ questions: z.array(z.object({ question: z.string(), options: z.array(z.object({ label: z.string() }).loose()) }).loose()) }).loose()
const ClaudeQuestions = z.object({ questions: z.array(z.object({ question: z.string(), options: z.array(z.object({ label: z.string() }).loose()) }).loose()) }).loose()
const CodexUserInput = z.object({ questions: z.array(z.object({ id: z.string(), options: z.array(z.object({ label: z.string() }).loose()).nullish() }).loose()) }).loose()
const OpenCodeForm = z.object({ id: z.string(), fields: z.array(z.object({ key: z.string(), options: z.array(z.object({ value: z.string() }).loose()).optional() }).loose()) }).loose()

/** An ACP form's fields each given its first choice: an enum's first value, a titled option's, a multi-select's first, `true`. */
const ElicitationProperty = z.object({
  type: z.string().optional(),
  enum: z.array(z.string()).nullish(),
  oneOf: z.array(z.object({ const: z.string() }).loose()).nullish(),
  items: z.object({ enum: z.array(z.string()).nullish(), anyOf: z.array(z.object({ const: z.string() }).loose()).nullish() }).loose().nullish(),
}).loose()
const ElicitationForm = z.object({ requestedSchema: z.object({ properties: z.record(z.string(), ElicitationProperty) }).loose() }).loose()

function elicitationAnswer(params: RpcMessage["params"]): JsonObject {
  const { properties } = ElicitationForm.parse(params).requestedSchema
  return Object.fromEntries(Object.entries(properties).map(([key, property]): [string, JsonValue] => {
    if (property.type === "boolean") return [key, true]
    if (property.type === "array") return [key, [property.items?.enum?.[0] ?? property.items?.anyOf?.[0]?.const ?? ""]]
    return [key, property.enum?.[0] ?? property.oneOf?.[0]?.const ?? ""]
  }))
}

type AcpCall = (method: string, params: JsonObject) => Promise<RpcMessage["result"]>

/** Each attachment's type as the window names it: Electron gives a `.ts` file no type, and Mako's own table text/plain. */
const ATTACHMENT_TYPES = new Map([[".png", "image/png"], [".txt", "text/plain"], [".csv", "text/csv"], [".pdf", "application/pdf"], [".ts", "text/plain"]])

/**
 * A turn's attachments as Mako stages one: an image's bytes beside its path, any other file by its path alone (as the
 * window sends a staged file). A file the scenario attaches is staged outside the project (`stagedFolder`).
 */
async function staged(project: string, turn: Turn): Promise<PromptAttachment[]> {
  return Promise.all((turn.attachments ?? []).map(async (file) => {
    const mimeType = ATTACHMENT_TYPES.get(extname(file))
    if (!mimeType) throw new Error(`decode-pairs has no type for the attachment ${file}`)
    const outside = join(stagedFolder(project), file)
    const path = existsSync(outside) ? outside : join(project, file)
    const bytes = await readFile(path)
    return { name: basename(file), mimeType, size: bytes.length, ...mimeType.startsWith("image/") && { data: bytes.toString("base64") }, path }
  }))
}

/** A prompt as Mako drew it: its text, and each attachment's name and type. */
function prompted(at: number, text: string, attachments: readonly PromptAttachment[]): Prompt {
  if (!attachments.length) return { at, text }
  return { at, text, attachments: attachments.map(({ name, mimeType }): PromptFile => ({ name, mimeType })) }
}

/** An ACP session as recorded, and the reply to each `session/load` a resume sent, in order. */
type AcpWire = Pick<Recording, "messages" | "prompts" | "openings" | "drawn"> & { loads: JsonObject[] }

/**
 * Prompts over ACP in one session, every message the agent sends recorded as
 * Mako's ACP client records it: `{ method, params }`, `{ request, params }`
 * for one it waits on, or `{ response, result }` for the reply that opened the session. Permission is granted once, as a person allowing the
 * call would. A steer goes as the source declares Mako steers; a rewind, which
 * Mako doesn't drive, as `rewind` does it. A resume stops the agent and loads
 * the session in a new one, as Mako does after an idle process closed.
 */
/** The agent's own work after the prompts, as an ACP recording follows it (`acpSession`). */
interface AgentWork {
  /** Background work the source reports running. */
  background: number
  /** The agent announced a turn of its own that hasn't ended. */
  announced: boolean
  /** A turn the agent started on its own runs: the client opened it, and the agent hasn't ended it. */
  running: boolean
  observer?: AcpProviderTurnObserver
  /** What the turn it opens next is drawn with, as the client opens it. */
  opening?: NonNullable<Prompt["turn"]>
}

async function acpSession(
  input: {
    command: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string; mode?: string; source: ProviderAcpSource
    stopOn?: (params: JsonObject) => boolean
    rewind?: (call: AcpCall, sessionId: string, target: number) => Promise<void>
    /** Client capabilities beyond Mako's, which a scenario needs and Mako doesn't advertise. */
    meta?: JsonObject
    /** Each prompt's `_meta`, for a scenario sending prompts as another client does; Mako sends none. */
    promptMeta?: () => JsonObject
    /** The scripted model has answered every step, the agent's own turn's included: its own work after the prompts is over once that turn ends. */
    scriptDone?: () => boolean
    /** The sign-in method the source names for the launch (`authenticateWith`), sent after each `initialize` as Mako sends it. */
    authenticate?: string
    /** Resolves once the agent has written what its last turn did, before it is stopped: one that writes its store as it goes may not have yet. */
    written?: (sessionId: string) => Promise<void>
  },
  turns: readonly Turn[],
): Promise<AcpWire> {
  const executable = resolveExecutable(input.command, input.env)
  if (!executable) throw new Error(`${input.command} is not installed`)
  const messages: JsonValue[] = []
  const sent: Prompt[] = []
  const openings: Opening[] = []
  const loads: JsonObject[] = []
  const params = (message: RpcMessage): JsonObject => z.record(z.string(), z.json()).parse(message.params ?? {})
  const updates = await acpSessionNotificationSchema()
  let stopTurn: (() => void) | undefined
  let stopOn: typeof input.stopOn
  let steered: Promise<void> | undefined
  let compaction: AcpCompaction | undefined
  /** The session Mako opened: another's updates, a subagent's own, Mako's client drops unrecorded (`sessionUpdate` in `acp.ts`). */
  let opened: string | undefined
  /**
   * The agent's own work after the prompts, which Mako's client follows
   * (`acp.ts`): background work the source reports running, and a turn the
   * agent announced it starts on its own until the agent ends it.
   */
  const agentWork: AgentWork = { background: 0, announced: false, running: false, observer: input.source.providerTurns?.() }
  const drawn: NonNullable<Recording["drawn"]> = []
  const background = input.source.observeBackground?.()
  let ownMoved = () => {}
  /** A resume's `session/load` replays history, whose causes and ends the client reads as no session's yet (`acp.ts` sets its id once the load returns). */
  let loading = false
  const observeOwn = (method: string, values: JsonObject, waitingOn: boolean) => {
    if (loading) return
    let report = method === "session/update" ? undefined : background?.extension?.(method, values)
    let cause = method === "session/update" ? undefined : agentWork.observer?.cause?.(method, values)
    if (method === "session/update") {
      const parsed = updates?.safeParse(values)
      // SAFETY: the SDK's own `session/update` schema accepted it.
      const notification = parsed?.success ? parsed.data as SessionNotification : undefined
      report = notification && background?.sessionUpdate?.(notification)
      cause = notification && agentWork.observer?.updateCause?.(notification)
    }
    if (report && report.sessionId === opened) agentWork.background = report.running
    if (cause && cause.sessionId === opened) {
      // As the client takes it (`announceProviderTurn` in `acp.ts`): a turn the agent opens now, or one it opens once the running turn ends
      // (`wakes`); otherwise, for an agent that takes it into the running turn, a marker drawn there.
      if (!(waitingOn || agentWork.running) || cause.wakes) {
        agentWork.announced = true
        agentWork.opening = { reason: cause.reason, ...cause.cause && { cause: cause.cause }, ...cause.body && { body: cause.body } }
      } else if (agentWork.observer?.midTurn === "marker") drawn.push({ at: messages.length, update: DrawnUpdate.parse(JSON.parse(JSON.stringify({ kind: "event", ...midTurnMarker(cause) }))) })
    }
    const ended = agentWork.observer?.ended(method, values)
    if (ended && ended.sessionId === opened && !waitingOn) {
      agentWork.announced = false
      agentWork.running = false
    }
    ownMoved()
  }
  /**
   * As Mako's client takes output while no turn runs and none was announced, from an agent whose store says which run
   * it came from (`awaitsStoredCause` in `acp.ts`): a run the agent started itself opens a turn before that output, which
   * ends, with what it spent recorded, when the store says it did.
   */
  const ownFromStore = () => {
    const stored = agentWork.observer?.stored
    if (!stored || !opened || loading || agentWork.announced || agentWork.running) return
    agentWork.announced = true
    const at = messages.length
    void stored.unannounced().then((cause) => {
      if (!cause) {
        agentWork.announced = false
        ownMoved()
        return
      }
      const before = sent.findIndex((prompt) => prompt.at > at)
      sent.splice(before < 0 ? sent.length : before, 0, { at, turn: { reason: cause.reason, ...cause.cause && { cause: cause.cause }, ...cause.body && { body: cause.body } } })
      agentWork.running = true
      stored.watch((end) => {
        for (const tokens of end.spent) messages.push(ObservedSpend.parse({ observed: "spent", tokens }))
        agentWork.running = false
        agentWork.announced = false
        ownMoved()
      })
    })
  }
  /** The store a source that reads its own turns from it reads, as Mako's client finds it (`locateNativePath` in `acp.ts`). */
  const storeOf = (sessionId: string) => () => input.source.resume.kind === "native" ? input.source.resume.locate({ nativeId: sessionId, cwd: input.cwd, env: input.env }) : undefined
  /**
   * The source's agent observer, as Mako's client runs one for each launch once its session is open (`acp.ts`): it
   * hears each of the session's updates, and what it reads of a child's spend is recorded where it read it, as the
   * client records it (`AcpObservedRecord`).
   */
  let agents: AcpAgentObserver | undefined
  const agentsSeen = new Map<string, NativeAgentObservation>()
  let spentAt = 0
  const observeAgents = async (nativeId: string) => {
    const spec = input.source.agents
    if (spec.kind !== "observed") return
    agents = await spec.observe({
      nativeId, cwd: input.cwd, env: input.env, observedAgents: [...agentsSeen.values()],
      publish: (agent) => agentsSeen.set(agent.nativeId, agent),
      spent: (tokens) => {
        spentAt = Date.now()
        messages.push(ObservedSpend.parse({ observed: "spent", tokens }))
      },
    })
  }
  /**
   * Until no child works, or the observer has said so long enough, and it has read nothing new for a while: its last
   * reads of what each child spent are in. `test-harness-usage.ts` holds what it recorded to the stores.
   */
  const agentsSettled = async () => {
    if (!agents) return
    for (const started = Date.now(); ; await delay(250)) {
      const working = [...agentsSeen.values()].some((agent) => agent.state.kind === "working")
      if ((!working || Date.now() - started > AGENTS_WORKING_MS) && Date.now() - spentAt > AGENTS_QUIET_MS) return
    }
  }
  let child = spawn(executable, input.args, { cwd: input.cwd, env: input.env, stdio: ["pipe", "pipe", "pipe"] })
  const connect = () => rpcPeer(child, {
    jsonrpc: true,
    timeoutMs: TURN_MS,
    refusal: "Mako's decode-pairs client does not answer this",
    received: (message) => {
      if (!message.method) return
      if (message.method === "session/update" && opened && AcpNotified.safeParse(message.params).data?.sessionId !== opened) return
      // Recorded after what the client drew for it (a turn it opens, a marker), as `acp.ts` records it.
      const payload = params(message)
      // Check on this line. A later prompt reply in the same read must not turn earlier output into a new turn.
      const waitingOn = peer.pending("session/prompt")
      if (message.id === undefined) observeOwn(message.method, payload, waitingOn)
      if (message.method === "session/update" && agents && !loading) {
        const parsed = updates?.safeParse(message.params)
        if (parsed?.success) {
          // SAFETY: the SDK's own `session/update` schema accepted it.
          agents.observe(parsed.data as SessionNotification)
        }
      }
      // As the client opens a turn the agent announced: at its first content while no turn runs, the cause drawn before it.
      const kind = message.method === "session/update" ? AcpUpdateKind.safeParse(message.params).data?.update.sessionUpdate : undefined
      if (!waitingOn && kind && TURN_CONTENT.has(kind)) {
        ownFromStore()
        if (agentWork.opening && !agentWork.running) {
          sent.push({ at: messages.length, turn: agentWork.opening })
          agentWork.opening = undefined
          agentWork.running = true
        }
      }
      messages.push(message.id === undefined ? { method: message.method, params: payload } : { request: message.method, params: payload })
      if (stopTurn && message.method === "session/update" && (stopOn ? stopOn(payload) : AcpToolStarted.safeParse(payload).success)) {
        const stopping = stopTurn
        stopTurn = undefined
        if (stopOn) stopping()
        else setTimeout(stopping, STOP_AFTER_MS)
      }
      if (!compaction || message.id !== undefined) return
      // Settled as Mako's host settles it: by the source's own observer, or by the harness's decoded notice.
      if (message.method === "session/update") {
        const parsed = updates?.safeParse(message.params)
        if (!parsed?.success) return
        // SAFETY: the SDK's own `session/update` schema accepted it.
        const notification = parsed.data as SessionNotification
        compaction.observe(notification.update)
        return
      }
      const decoded = input.source.decodeNotification?.(message.method, params(message))
      const outcome = decoded?.notices && compactionOutcome(decoded.notices, decoded.usage)
      if (outcome) compaction.confirm(outcome)
    },
    answer: (message): JsonObject | undefined => {
      switch (message.method) {
        case "session/request_permission": {
          const { options } = Permission.parse(message.params)
          const option = options.find((candidate) => candidate.kind === "allow_once") ?? options[0]
          return option ? { outcome: { outcome: "selected", optionId: option.optionId } } : undefined
        }
        // Grok's question, plan and trust requests, answered as Mako answers them: each question's first option, keyed by its text; the plan approved; the throwaway project trusted.
        case "_x.ai/ask_user_question": {
          const { questions } = GrokQuestions.parse(message.params)
          return { outcome: "accepted", answers: Object.fromEntries(questions.map((question) => [question.question, question.options[0]?.label ?? ""])), annotations: {} }
        }
        case "_x.ai/exit_plan_mode":
          return { outcome: "approved" }
        case "_x.ai/folder_trust/request":
          return { outcome: "trust" }
        case "elicitation/create":
          return { action: "accept", content: elicitationAnswer(message.params) }
        default:
          return undefined
      }
    },
  })
  let peer = connect()
  const call: AcpCall = (method, params) => peer.call(method, params)
  try {
    const capabilities = z.record(z.string(), z.json()).parse(acpClientCapabilities(input.source))
    if (input.meta) capabilities._meta = { ...z.record(z.string(), z.json()).parse(capabilities._meta ?? {}), ...input.meta }
    let closes = false
    const initialize = async () => {
      const initialized = AcpInitialized.parse(await peer.call("initialize", { protocolVersion: 1, clientCapabilities: capabilities }))
      closes = Boolean(initialized.agentCapabilities?.sessionCapabilities?.close)
      if (input.authenticate) await peer.call("authenticate", { methodId: input.authenticate })
      // As Mako's ACP client reads them (`acp.ts`), with what a source declares its agent reads unadvertised.
      const advertised = initialized.agentCapabilities?.promptCapabilities ?? {}
      return input.source.readsUnadvertised?.image ? { ...advertised, image: true } : advertised
    }
    let reads = await initialize()
    const created = await peer.call("session/new", { cwd: input.cwd, mcpServers: [] })
    messages.push({ response: "session/new", result: z.record(z.string(), z.json()).parse(created) })
    const session = AcpNewSession.parse(created)
    opened = session.sessionId
    agentWork.observer?.stored?.opened(storeOf(session.sessionId))
    await observeAgents(session.sessionId)
    if (input.mode) await peer.call("session/set_mode", { sessionId: session.sessionId, modeId: input.mode })
    const own = input.mode ?? session.modes?.currentModeId
    let mode = own
    const inFlight = new Set<Promise<unknown>>()
    /**
     * As Mako resumes: an idle agent, no prompt in flight, ends as Mako ends
     * it (`endAgent`: `session/close` where the agent offers it, then its
     * stdin closed); a new one loads the session, then gets back the mode it
     * had, which Mako sets again when the load restored another.
     */
    const resume = async () => {
      await Promise.allSettled(inFlight)
      agents?.dispose()
      agents = undefined
      const exited = new Promise((resolve) => child.once("exit", resolve))
      if (closes) await peer.call("session/close", { sessionId: session.sessionId }).catch(() => undefined)
      child.stdin.end()
      const ended = await Promise.race([exited.then(() => true), delay(SHUTDOWN_GRACE_MS).then(() => false)])
      peer.close()
      if (!ended) throw new Error(`${input.command} did not exit within ${SHUTDOWN_GRACE_MS / 1000}s of its stdin closing`)
      child = spawn(executable, input.args, { cwd: input.cwd, env: input.env, stdio: ["pipe", "pipe", "pipe"] })
      peer = connect()
      reads = await initialize()
      const opening: Opening = { at: messages.length }
      openings.push(opening)
      loading = true
      const reply = await peer.call("session/load", { sessionId: session.sessionId, cwd: input.cwd, mcpServers: [] }).finally(() => { loading = false })
      messages.push({ response: "session/load", result: z.record(z.string(), z.json()).parse(reply) })
      const loaded = AcpLoadedSession.parse(reply)
      opening.opened = messages.length
      loads.push(loaded)
      // A new launch's observer, as Mako's client opens one for each.
      agentWork.observer = input.source.providerTurns?.()
      agentWork.observer?.stored?.opened(storeOf(session.sessionId))
      await observeAgents(session.sessionId)
      if (mode && loaded.modes?.currentModeId && loaded.modes.currentModeId !== mode)
        await peer.call("session/set_mode", { sessionId: session.sessionId, modeId: mode })
    }
    const prompt = (text: string, attachments: readonly PromptAttachment[] = []) => {
      const meta = input.promptMeta?.()
      const reply = peer.call("session/prompt", { sessionId: session.sessionId, prompt: z.array(z.json()).parse(acpPromptBlocks(text, attachments, reads, input.source.linksRead?.reads)), ...meta && { _meta: meta } })
      // As Mako's client records the reply where the source reads usage from it (`promptUsage`).
      if (input.source.promptUsage) void reply.then((result) => { messages.push({ response: "session/prompt", result: PromptResult.parse(result ?? {}) }) }, () => undefined)
      inFlight.add(reply)
      void reply.finally(() => inFlight.delete(reply)).catch(() => undefined)
      return reply
    }
    const steer = async (text: string) => {
      const steering = input.source.steering
      if (steering.kind !== "supported") throw new Error(`${input.command} can't be steered: ${steering.reason}`)
      const { wire } = steering
      if (wire === "concurrent-prompt" || wire === "interrupting-prompt") void prompt(text).catch(() => undefined)
      else {
        const reply = await peer.call(wire.extension, { sessionId: session.sessionId, text })
        if (!wire.taken.safeParse(reply).success) throw new Error(`${input.command} did not take the steered message: ${JSON.stringify(reply)?.slice(0, 300)}`)
      }
      sent.push({ at: messages.length, text, steered: true })
    }
    // The agent's own work goes on after the last prompt: its background work, and the turn it runs on what that reports.
    // Followed on the scripted model, which says when every step was asked for; a recording on the harness's own model ends with its last prompt.
    let settling: Promise<void> | undefined
    const ownWork = () => settling ??= !input.scriptDone ? Promise.resolve() : new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${input.command}'s own work after the last prompt didn't settle within ${TURN_MS / 1000}s (running ${agentWork.background}, a turn announced: ${agentWork.announced}, every step asked for: ${input.scriptDone?.() ?? "unscripted"})`)), TURN_MS)
      ownMoved = () => {
        if (agentWork.background > 0 || agentWork.announced || input.scriptDone?.() === false) return
        clearTimeout(timer)
        resolve()
      }
      ownMoved()
    })
    const lastPrompted = turns.findLastIndex((turn) => !turn.resume && turn.rewind === undefined)
    for (const [index, turn] of turns.entries()) {
      // A resume after the last prompt (Devin.app opening the session again) waits for that work, as an idle agent ends only once it's done.
      if (index > lastPrompted) await ownWork()
      if (turn.rewind !== undefined) {
        if (!input.rewind) throw new Error(`decode-pairs doesn't rewind ${input.command}`)
        await input.rewind(call, session.sessionId, turn.rewind)
        continue
      }
      if (turn.resume) {
        await resume()
        continue
      }
      const wanted = turn.plan ? "plan" : own
      if (wanted && wanted !== mode) await peer.call("session/set_mode", { sessionId: session.sessionId, modeId: (mode = wanted) })
      const attachments = await staged(input.cwd, turn)
      const spec = input.source.compaction
      // Mako asks for a compaction only where the source can confirm one; elsewhere the person's `/compact` is a prompt like any other.
      sent.push(turn.compact && spec.kind === "supported" ? { at: messages.length } : prompted(messages.length, turn.prompt, attachments))
      stopOn = turn.stop && input.stopOn
      if (turn.stop) stopTurn = () => peer.notify("session/cancel", { sessionId: session.sessionId })
      const text = turn.steer
      if (text) stopTurn = () => {
        steered = steer(text)
        steered.catch(() => undefined)
      }
      if (turn.compact && spec.kind === "supported") {
        // Devin 3000.10.23 answers /compact before compacting, agy 1.5.22 before its store says how it went; a prompt sent
        // before it settles cancels it.
        const settled = await new Promise<LiveActionResult>((resolve) => {
          // A source that confirms it from its store finds the store as Mako's client does (`locateNativePath` in `acp.ts`).
          const locate = () => input.source.resume.kind === "native" ? input.source.resume.locate({ nativeId: session.sessionId, cwd: input.cwd, env: input.env }) : undefined
          const operation = new AcpCompaction(spec, (result) => { if (result.kind !== "uncertain") resolve(result) }, locate)
          compaction = operation
          operation.start(async () => PromptReply.parse(await prompt(spec.command)))
        })
        compaction?.dispose()
        compaction = undefined
        if (settled.kind !== "completed") throw new Error(`${input.command}'s compaction ended ${settled.kind}: ${"reason" in settled ? settled.reason : ""}`)
        // A compaction its store confirmed, recorded where it completed as Mako's client records it (`liveCompact` in `acp.ts`).
        if (spec.completion.kind === "store") messages.push(JSON.parse(JSON.stringify(STORE_COMPACTED)))
        continue
      }
      // A failed turn is the prompt's error; the next prompt goes on, as it does in Mako.
      await prompt(turn.prompt, attachments).catch(() => undefined)
      if (turn.stop && stopTurn) throw new Error(`${input.command} never reached the point where the command could be stopped`)
      if (text && !steered) throw new Error(`${input.command} ran no tool to steer ${JSON.stringify(text)} into`)
      await steered
      steered = undefined
    }
    // A steer sent as a prompt of its own carries the turn on: the turn ends when that prompt is answered.
    await Promise.allSettled(inFlight)
    await ownWork()
    await input.written?.(session.sessionId)
    await agentsSettled()
    return { messages, prompts: sent, openings, loads, ...drawn.length && { drawn } }
  } finally {
    agents?.dispose()
    peer.close()
    await stop(child)
  }
}

/* ------------------------------------------------------------------ kept */

function rootedAt(replacements: readonly Replacement[]): (text: string) => string {
  return (text) => replacements.reduce((scrubbed, [from, to]) => scrubbed.replaceAll(from, to), text)
}

/** `rootedAt` for JSON Lines, also across the fragments a harness streamed a path in (`scrubJsonLines`). */
function linesRootedAt(replacements: readonly Replacement[]): (text: string) => string {
  const substitutions = rootSubstitutions(replacements)
  const scrub = rootedAt(replacements)
  return (text) => scrubJsonLines(scrub(text), substitutions)
}

function rootSubstitutions(replacements: readonly Replacement[]): Substitution[] {
  return replacements.map(([from, to]) => literally(from, to))
}

/** What a run found: each store's differences from the wire, by reader, and the replay's from the live turns before it. */
interface Found {
  stores: { reader: string; path: string; differences: Difference[] }[]
  replay?: Difference[]
}

/** Where `scenario`'s pair is kept: `<scenario>@<version>` for another build than the installed one. */
function pairFolder(harness: string, scenario: Scenario, build?: string): string {
  return join(FIXTURE_ROOT, harness, PAIRS_FOLDER, build ? `${scenario.name}@${build}` : scenario.name)
}

/** The pair kept for `scenario`; another build's starts from the installed build's, and the reasons it gives. */
async function keptPair(harness: string, scenario: Scenario, build?: string): Promise<Pair | undefined> {
  const at = (folder: string) => readFile(join(folder, "pair.json"), "utf8").then((text) => PairSchema.parse(JSON.parse(text)), () => undefined)
  return await at(pairFolder(harness, scenario, build)) ?? (build ? await at(pairFolder(harness, scenario)) : undefined)
}

/** Each known difference's reason, by its side and line. */
function reasons(known: Known | undefined): Map<string, string> {
  return new Map(known?.map((difference) => [`${difference.side}${difference.line}`, difference.reason]))
}

/**
 * The differences the kept pair doesn't explain: each the pair lists with no
 * reason or doesn't list at all. A known one (a store that keeps no retry note,
 * say) is the harness as it is, not news, so only these fail the run.
 */
function unexplainedIn(found: Found, before: Pair | undefined, scrub: (line: string) => string): Difference[] {
  const unexplained = (differences: readonly Difference[], known: Known | undefined) => {
    const kept = reasons(known)
    return differences.filter((difference) => !kept.get(`${difference.side}${scrub(difference.line)}`))
  }
  return [
    ...found.stores.flatMap(({ reader, differences }) => unexplained(differences, before?.stores.find((store) => store.reader === reader)?.known)),
    ...unexplained(found.replay ?? [], before?.replay?.known),
  ]
}

async function keep(harness: string, recorder: Recorder, scenario: Scenario, sandbox: Sandbox, pair: RecordedPair, found: Found, build?: string, outside: readonly Replacement[] = []): Promise<string> {
  const folder = pairFolder(harness, scenario, build ? pair.version : undefined)
  const before = await keptPair(harness, scenario, build ? pair.version : undefined)
  await rm(folder, { recursive: true, force: true })
  await mkdir(join(folder, "home"), { recursive: true })
  const replacements = [...outside, ...pathReplacements(sandbox.root, PAIR_ROOT)]
  const scrub = rootedAt(replacements)
  const header = { capture: 1, harness, session: pair.recording.session, native: pair.recording.native }
  const prompts = pair.recording.prompts ?? []
  const promptLine = ({ text, run, attachments, steered, turn }: Prompt): JsonObject => {
    if (steered) return { steered: true, text: text ?? "" }
    const line: JsonObject = { prompted: true }
    if (text !== undefined) line.text = text
    if (run !== undefined) line.run = run
    if (attachments?.length) line.attachments = attachments.map(({ name, mimeType }) => ({ name, mimeType }))
    if (turn) line.turn = z.json().parse(JSON.parse(JSON.stringify(turn)))
    return line
  }
  const drawn = pair.recording.drawn ?? []
  const openings = pair.recording.openings ?? []
  const empty = (opening: Opening): boolean => opening.at === opening.opened
  const at = (index: number): JsonObject[] => [
    ...openings.filter((opening) => opening.opened === index && !empty(opening)).map((): JsonObject => ({ opened: true })),
    ...openings.filter((opening) => opening.at === index && empty(opening)).flatMap((): JsonObject[] => [{ opening: true }, { opened: true }]),
    ...prompts.filter((prompt) => prompt.at === index).map(promptLine),
    ...openings.filter((opening) => opening.at === index && !empty(opening)).map((): JsonObject => ({ opening: true })),
    ...drawn.filter((entry) => entry.at === index).map((entry): JsonObject => ({ drawn: entry.update })),
  ]
  const body = pair.recording.messages.flatMap((message, index) => [...at(index), { message }])
  body.push(...at(pair.recording.messages.length), ...prompts.filter((prompt) => prompt.at > pair.recording.messages.length).map(promptLine))
  const lines = [header, ...body].map((line) => JSON.stringify(line))
  await writeFile(join(folder, "capture.jsonl"), linesRootedAt(replacements)(`${lines.join("\n")}\n`))
  const stores = [{ reader: harness, path: pair.store }, ...pair.others ?? []]
  for (const store of stores) {
    const own = recorder.storeFolder?.(store.path) ?? dirname(store.path)
    for (const kept of [own, ...await childFolders(store.reader, sandbox.home, store.path, own)])
      await copyScrubbed(kept, join(folder, "home"), sandbox.home, replacements, recorder)
  }
  const explained = (differences: readonly Difference[], known: Known | undefined): Known => {
    const kept = reasons(known)
    return differences.map((difference) => ({ ...difference, line: scrub(difference.line), reason: kept.get(`${difference.side}${scrub(difference.line)}`) ?? "" }))
  }
  const kept: Pair = {
    harness,
    native: { version: pair.version },
    about: `${scenario.turns.map((turn) => turn.prompt).join(" / ")} ${scenario.about}`,
    stores: await Promise.all(found.stores.map(async ({ reader, path, differences }) => {
      const previous = before?.stores.find((store) => store.reader === reader)
      const children = await carriedChildren(reader, sandbox.home, path, previous?.children)
      return {
        reader,
        path: scrub(relative(sandbox.home, path)),
        known: explained(differences, previous?.known),
        ...previous?.uncited && { uncited: previous.uncited },
        ...children && { children },
      }
    })),
  }
  if (found.replay) kept.replay = { known: explained(found.replay, before?.replay?.known) }
  await writeFile(join(folder, "pair.json"), `${JSON.stringify(kept, null, 2)}\n`)
  const identity = machineIdentity()
  await scrubTree(folder, identity)
  const leaks = await treeLeaks(folder, identity)
  if (leaks.length) {
    await rm(folder, { recursive: true, force: true })
    throw new Error(`The ${harness} ${scenario.name} pair still identified someone after scrubbing, so it wasn't kept (values not printed):\n${describeLeaks(leaks)}`)
  }
  // A path the scrub missed, inside a binary value it couldn't read, names this machine's temporary folder.
  const unscrubbed = await filesHolding(folder, replacements.map(([from]) => from).filter((from) => from.startsWith("/")))
  if (unscrubbed.length) {
    await rm(folder, { recursive: true, force: true })
    throw new Error(`The ${harness} ${scenario.name} pair still named the sandbox after scrubbing, so it wasn't kept: ${unscrubbed.map((file) => relative(folder, file)).join(", ")}`)
  }
  return folder
}

/** The files under `folder` whose bytes hold any of `texts`. */
async function filesHolding(folder: string, texts: readonly string[]): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    const bytes = await readFile(path)
    if (texts.some((text) => bytes.includes(text))) found.push(path)
  }
  return found
}

/**
 * The children a pair declares, carried to this recording's ids. A child's id is its session's, so every recording
 * has new ones: each declaration goes to the child at its place in the store's own listing, as it was recorded
 * before. When the listing has another number of children the declarations stay as they were, for
 * `test:decoders` to name what differs.
 */
export async function carriedChildren<Child extends { nativeId: string }>(reader: string, home: string, store: string, previous: readonly Child[] | undefined): Promise<Child[] | undefined> {
  if (!previous?.length) return previous && [...previous]
  const read = storeReader(reader, home)
  try {
    const now = (await read.children?.(store).catch(() => null)) ?? []
    return now.length === previous.length ? previous.map((child, at) => ({ ...child, nativeId: now[at]!.nativeId })) : [...previous]
  } finally {
    read.close?.()
  }
}

/**
 * The folders of a session's child agents that its store keeps apart from the
 * session's own `folder`, each named for its child (a Grok subagent's session
 * beside its parent's), so a pair reads its children as the store does. A
 * child kept inside the session's folder comes with it.
 */
async function childFolders(reader: string, home: string, store: string, folder: string): Promise<string[]> {
  const read = storeReader(reader, home)
  try {
    const children = (await read.children?.(store).catch(() => null)) ?? []
    return children.flatMap((child) => {
      const own = child.path ? dirname(child.path.replace(/#.*$/, "")) : undefined
      return own && basename(own) === child.nativeId && relative(folder, own).startsWith("..") ? [own] : []
    })
  } finally {
    read.close?.()
  }
}

async function copyScrubbed(from: string, into: string, home: string, replacements: readonly Replacement[], recorder: Pick<Recorder, "keeps" | "trims">): Promise<void> {
  const info = await stat(from).catch(() => null)
  if (!info) return
  if (info.isDirectory()) {
    for (const entry of await readdir(from)) await copyScrubbed(join(from, entry), into, home, replacements, recorder)
    return
  }
  if (!recorder.keeps(from)) return
  const scrub = rootedAt(replacements)
  const target = join(into, scrub(relative(home, from)))
  await mkdir(dirname(target), { recursive: true })
  if (from.endsWith(".jsonl")) await writeFile(target, linesRootedAt(replacements)(await readFile(from, "utf8")))
  else if (/\.(json|md|txt)$/.test(from)) await writeFile(target, scrub(await readFile(from, "utf8")))
  else if (from.endsWith(".db")) await copyDatabase(from, target, replacements, recorder.trims)
  else await cp(from, target)
}

/**
 * A SQLite store with its write-ahead log folded in and the sandbox's paths
 * replaced in every text value and inside every binary one (`rewriteBlob`),
 * kept in rollback-journal mode: a reader opening
 * a WAL database grows `-wal` and `-shm` files beside it, inside the fixtures.
 */
async function copyDatabase(from: string, target: string, replacements: readonly Replacement[], trims?: (database: DatabaseSync) => void): Promise<void> {
  await cp(from, target)
  await cp(`${from}-wal`, `${target}-wal`).catch(() => undefined)
  const database = new DatabaseSync(target)
  try {
    trims?.(database)
    rewriteDatabase(database, rootedAt(replacements), rootSubstitutions(replacements))
    database.exec("PRAGMA journal_mode = DELETE")
    // A harness's own page size (agy's 64 KiB) would keep each table a page of mostly nothing.
    database.exec("PRAGMA page_size = 4096")
    database.exec("VACUUM")
  } finally {
    database.close()
  }
  await rm(`${target}-wal`, { force: true })
  await rm(`${target}-shm`, { force: true })
}

/* --------------------------------------------------------------- captured */

/**
 * A pair from a real session Mako ran, for what the scripted model can't
 * drive (a harness's own turn after its background work settles):
 *
 *   PATH=<grok build>:$PATH node scripts/probe-provider-turn.mjs grok --scratch <dir>
 *   npm run harness:decode-pairs -- grok subagent-wake --capture <capture.jsonl> --store <store file> --project <the folder it ran in> --home <dir>/home --version <cli version> --write
 *
 * `--home` is the home the session ran in (the probe's `--scratch` folder's
 * `home`), the person's own when left out. A scenario the scripted model
 * can't drive that leaves no work behind runs with the probe's `--prompt`,
 * `--files` and `--foreground`: `subagent` with its prompt and its files.
 *
 * The capture is the stream Mako's live driver kept (`native-stream.ts`),
 * host-drawn openers and markers included. Only the session's own store is
 * kept: a harness that keeps every session in one database (Devin's
 * `sessions.db`) has this session's rows copied into a new one. The folder
 * the session ran in and the home are written as `PAIR_ROOT`'s, and the pair
 * is held to the same privacy check as a recorded one.
 */
async function keepCapture(path: string): Promise<void> {
  const [harness, name] = named
  const recorder = harness ? RECORDERS.get(harness) : undefined
  const scenario = SCENARIOS.find((candidate) => candidate.name === name)
  const store = values.store
  const project = values.project
  if (!harness || !recorder || !scenario || !store || !project) throw new Error("--capture needs a harness, a scenario, --store and --project")
  const recording = trimmed(await readRecording(path))
  // Mako's own capture names no version; the probe prints the CLI's.
  const version = values.version ?? recording.native?.version
  if (!version) throw new Error(`${path} names no ${harness} version; pass --version`)
  recording.native = { ...recording.native, version, origin: "captured" }
  await sandboxed(SANDBOX, harness, async (sandbox) => {
    // The session's store, staged under the sandbox's home where the home it ran in kept it.
    const home = values.home ?? homedir()
    const file = store.replace(/#.*$/, "")
    const staged = join(sandbox.home, relative(home, file))
    await mkdir(dirname(staged), { recursive: true })
    if (file.endsWith(".db")) sessionRows(file, staged, store.slice(file.length + 1))
    else {
      const own = recorder.storeFolder?.(file) ?? dirname(file)
      for (const folder of [own, ...await childFolders(harness, home, file, own)]) {
        const into = join(sandbox.home, relative(home, folder))
        await cp(folder, into, { recursive: true })
        for (const kept of await readdir(into))
          if (kept.endsWith(".jsonl")) {
            const text = await readFile(join(into, kept), "utf8")
            await writeFile(join(into, kept), text.split("\n").filter((line) => !SETUP_RECORD.test(line)).join("\n"))
          }
      }
    }
    const stagedStore = staged + store.slice(file.length)
    const outside: Replacement[] = [...pathReplacements(project, join(PAIR_ROOT, "project")), ...pathReplacements(home, join(PAIR_ROOT, "home"))]
    const pair: RecordedPair = { version, recording, store: stagedStore }
    await credentialFree(pair, await recorder.secrets?.() ?? [])
    const live = liveDrawing(harness, recording)
    const differs = differences(live, await storeDrawing(harness, harness, sandbox.home, stagedStore))
    console.log(`${harness} ${version} ${scenario.name} (captured): live draws ${live.length} lines`)
    for (const line of live) console.log(`  live   ${line.slice(0, 180)}`)
    if (differs.length) for (const difference of differs) console.log(`    ${difference.side} ${difference.line}`)
    else console.log(`  the ${harness} store draws the same`)
    if (write) console.log(`  kept ${relative(process.cwd(), await keep(harness, recorder, scenario, sandbox, pair, { stores: [{ reader: harness, path: stagedStore, differences: differs }] }, undefined, outside))}`)
  })
}

/**
 * Records about the person's own setup, which a captured pair leaves out:
 * the MCP servers, hooks, settings, commands and announcements they have
 * installed name what they use, and draw nothing a turn shows.
 */
const SETUP_RECORD = /"(?:method|sessionUpdate)":\s*"(?:_x\.ai\/mcp\/[a-z_]+|_x\.ai\/mcp_initialized|_x\.ai\/session\/setup|_x\.ai\/settings\/update|_x\.ai\/announcements\/update|_x\.ai\/models\/update|hook_execution|hook_run_started|available_commands_update)"/

/** `recording` without its setup records (`SETUP_RECORD`), each mark moved to where its message now stands. */
function trimmed(recording: Recording): Recording {
  const kept: JsonValue[] = []
  const frames: Frame[] = []
  const moved: number[] = []
  recording.messages.forEach((message, index) => {
    moved.push(kept.length)
    if (SETUP_RECORD.test(JSON.stringify(message))) return
    kept.push(message)
    const frame = recording.frames?.[index]
    if (frame) frames.push(frame)
  })
  const at = (index: number) => moved[index] ?? kept.length
  return {
    ...recording,
    messages: kept,
    ...recording.frames && { frames },
    prompts: recording.prompts?.map((prompt) => ({ ...prompt, at: at(prompt.at) })),
    ...recording.openings && { openings: recording.openings.map((opening) => ({ at: at(opening.at), ...opening.opened !== undefined && { opened: at(opening.opened) } })) },
    ...recording.drawn && { drawn: recording.drawn.map((entry) => ({ ...entry, at: at(entry.at) })) },
  }
}

/** One session's rows of a database every session shares (Devin's `sessions.db`), copied into a new database at `to`. */
function sessionRows(from: string, to: string, session: string): void {
  if (!session) throw new Error(`${from} holds every session; name this one as ${from}#<id>`)
  const source = new NativeStores(true).open(from, { timeout: 5000 })
  const target = new DatabaseSync(to)
  try {
    const schema = z.array(z.object({ name: z.string(), sql: z.string() })).parse(source.prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'index'").all())
    for (const { sql } of schema) target.exec(sql)
    for (const { name } of schema) {
      const columns = z.array(z.object({ name: z.string() })).parse(source.prepare("SELECT name FROM pragma_table_info(?)").all(name)).map((column) => column.name)
      // Only the session's own rows, and the migrations table every reader checks.
      const where = name === "sessions" ? "id = ?" : columns.includes("session_id") ? "session_id = ?" : name === "refinery_schema_history" ? "1" : undefined
      if (!where || !columns.length) continue
      const insert = target.prepare(`INSERT INTO "${name}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
      const rows = source.prepare(`SELECT ${columns.map((column) => `"${column}"`).join(", ")} FROM "${name}" WHERE ${where}`).all(...where === "1" ? [] : [session])
      for (const row of rows) insert.run(...columns.map((column) => z.union([z.string(), z.number(), z.bigint(), z.instanceof(Uint8Array), z.null()]).parse(row[column])))
    }
  } finally {
    source.close()
    target.close()
  }
}

/* ------------------------------------------------------------------- run */

const { values: { write, sealed, ...values }, positionals: named } = parseArgs({
  allowPositionals: true,
  options: {
    write: { type: "boolean" }, sealed: { type: "boolean" }, native: { type: "string" }, "expect-version": { type: "string" },
    capture: { type: "string" }, store: { type: "string" }, project: { type: "string" }, home: { type: "string" }, version: { type: "string" },
  },
})
const { capture, "expect-version": expected } = values
for (const [option, value] of Object.entries(values))
  if (!value.trim()) throw new Error(`--${option} needs a value`)
if (capture) {
  if (expected) throw new Error("A saved capture cannot verify fresh session flows")
  await keepCapture(capture)
  process.exit(process.exitCode ?? 0)
}
// An incomplete import must never fall through and start a fresh session.
for (const option of ["store", "project", "home", "version"] as const)
  if (values[option]) throw new Error(`--${option} requires --capture`)
// Each harness runs from its sandbox's project, where a relative path names nothing.
const native = values.native && resolve(values.native)
const harnesses = named.filter((arg) => RECORDERS.has(arg))
const scenarios = named.filter((arg) => !RECORDERS.has(arg))
if (expected && (!sealed || harnesses.length !== 1 || scenarios.length || native))
  throw new Error("--expect-version needs one harness and --sealed, with no scenario or --native override")
if (native && harnesses.length !== 1) throw new Error("--native runs one harness's build; name that harness")
for (const name of scenarios)
  if (!SCENARIOS.some((scenario) => scenario.name === name))
    throw new Error(`${name} is neither a harness (${[...RECORDERS.keys()].join(", ")}) nor a scenario (${SCENARIOS.map((scenario) => scenario.name).join(", ")})`)

const StagedReadAsk = z.object({ params: z.object({ toolCall: z.object({ kind: z.string().nullish(), locations: z.array(z.object({ path: z.string() })).nullish() }).loose(), options: z.array(z.object({ optionId: z.string(), kind: z.string() }).loose()) }).loose() }).loose()
/** The ACP sources whose reads of a staged file Mako answers itself (`stagedReads`), so the person never sees them. */
const STAGED_READS = new Set([grokAcpSource, devinAcpSource, antigravityAcp].filter((source) => source.stagedReads).map((source) => source.provider))

/**
 * The permission requests a recording's wire carries that reach the person: ACP's, Codex's approvals and OpenCode's,
 * less a read of a staged file Mako's driver answers itself (`stagedReadOption`).
 */
function permissionRequests(harness: string, messages: readonly JsonValue[], staged: string): string[] {
  return messages.flatMap((message) => {
    const record = z.looseObject({ request: z.string().optional(), method: z.string().optional(), type: z.string().optional() }).safeParse(message).data
    const asking = record && (record.request === "session/request_permission" || (record.method ?? "").endsWith("requestApproval") || record.type === "permission.asked")
    if (!asking) return []
    const ask = record.request === "session/request_permission" && STAGED_READS.has(harness) ? StagedReadAsk.safeParse(message).data : undefined
    return ask && stagedReadOption(staged, ask.params.toolCall, ask.params.options) !== undefined ? [] : [JSON.stringify(message)]
  })
}

let unexplained = 0
for (const harness of harnesses.length ? harnesses : [...RECORDERS.keys()]) {
  const recorder = RECORDERS.get(harness)!
  const unavailable = sealed && recorder.model.kind !== "scripted"
    ? `its pairs run on its own model, which spends usage (${recorder.model.why})`
    : recorder.unavailable?.()
  const coverage = expected ? new PairCoverage(harness, expected, await readdir(join(FIXTURE_ROOT, harness, PAIRS_FOLDER)), unavailable) : undefined
  if (unavailable) {
    console.error(`${harness}: skipped; ${unavailable}`)
    continue
  }
  for (const scenario of SCENARIOS.filter((candidate) => !scenarios.length || scenarios.includes(candidate.name))) {
    const skipped = unrecordable(recorder, scenario)
    if (skipped) {
      console.log(`${harness} ${scenario.name}: skipped; ${skipped}`)
      continue
    }
    await sandboxed(SANDBOX, harness, async (sandbox) => {
      for (const [file, text] of Object.entries(scenario.files)) {
        await mkdir(dirname(join(sandbox.project, file)), { recursive: true })
        await writeFile(join(sandbox.project, file), text)
      }
      for (const [file, bytes] of Object.entries(scenario.images ?? {})) await writeFile(join(sandbox.project, file), bytes)
      if (scenario.attached) await mkdir(stagedFolder(sandbox.project), { recursive: true })
      for (const [file, body] of Object.entries(scenario.attached ?? {})) await writeFile(join(stagedFolder(sandbox.project), file), body)
      if (native && !recorder.takesBuild) throw new Error(`${harness} records only with its installed build`)
      const pair = await recorder.record(sandbox, scenario, native)
      coverage?.record(scenario.name, pair.version)
      await credentialFree(pair, await recorder.secrets?.() ?? [])
      const asks = [...pair.asked ?? [], ...permissionRequests(harness, pair.recording.messages, stagedFolder(sandbox.project))]
      if (scenario.unasked && asks.length) {
        unexplained += asks.length
        for (const ask of asks) console.log(`  asked the person (${scenario.unasked}): ${ask.slice(0, 240)}`)
      }
      const live = liveDrawing(harness, pair.recording)
      console.log(`${harness} ${pair.version} ${scenario.name}: ${pair.recording.messages.length} wire messages; live draws ${live.length} lines`)
      for (const line of live) console.log(`  live   ${line.slice(0, 180)}`)
      const report = (what: string, found: Difference[]) => {
        if (!found.length) return console.log(`  ${what} draws the same`)
        console.log(`  ${what}: ${found.length} differences (- live only, + ${what} only):`)
        for (const difference of found) console.log(`    ${difference.side} ${difference.line}`)
      }
      const found: Found = { stores: [] }
      for (const { reader, path } of [{ reader: harness, path: pair.store }, ...pair.others ?? []]) {
        const differs = differences(live, await storeDrawing(reader, harness, sandbox.home, path))
        report(`the ${reader} store`, differs)
        found.stores.push({ reader, path, differences: differs })
      }
      const replayed = replayDrawings(harness, pair.recording)
      if (replayed) {
        found.replay = differences(drawing(replayed.live), drawing(replayed.replay))
        report("the replay", found.replay)
      }
      const news = unexplainedIn(found, await keptPair(harness, scenario, native ? pair.version : undefined), rootedAt(pathReplacements(sandbox.root, PAIR_ROOT)))
      unexplained += news.length
      for (const difference of news) console.log(`  not explained by the kept pair: ${difference.side} ${difference.line}`)
      if (write) console.log(`  kept ${relative(process.cwd(), await keep(harness, recorder, scenario, sandbox, pair, found, native))}`)
    })
  }
  coverage?.check()
}
const stray = await strayStores(SANDBOX)
if (stray.length) throw new Error(`A harness wrote outside its sandbox: ${stray.join(", ")}`)
process.exitCode = unexplained ? 1 : 0
