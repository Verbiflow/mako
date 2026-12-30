import { homedir } from "node:os"
import { join } from "node:path"
import { agyExecutable } from "./executable.js"
import { claimAgyRunDirectory } from "./run-directory.js"
import { agyArtifact, ANTIGRAVITY_ACP_HOOKS, ANTIGRAVITY_VOCABULARY, inclusiveTokens } from "@mako/sessions/harnesses"
import { z } from "zod"
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk"
import { agyDataDirectory, agyExecutorFailure } from "@mako/sessions"
import { agyChildUpdate, AntigravityAgents } from "./agents.js"
import { antigravityBackground } from "./background.js"
import { antigravityCompaction } from "./compaction.js"
import { antigravityOwnTurns } from "./own-turns.js"
import { antigravityResume } from "./resume.js"
import { AgyLiveFiles } from "./live-files.js"
import { agyAgentGone, agySignInUnchecked, agyTurnWatch } from "./turn-watch.js"
import { agyOnAgentPlatform } from "./account-kinds.js"
import { agyHoldsWrites, prepareAgyHooks, routeAgyCalls } from "./hooks.js"
import { AGY_SPAWNS } from "./routing.js"
import { MAKO_THREAD_SERVER } from "../../contracts/mcp-reach.js"
import { NO_NATIVE_PROMPT_IDENTITY } from "../../contracts/native-prompt-identity.js"
import type { ProviderAcpSource } from "../acp-source.js"
import { ACP_FILE_LINKS, acpInlineImages } from "../acp-prompt.js"

/** What picks Antigravity's account and its store: decided with the launch, never by a Thread's Setup values. */
const AGY_ACCOUNT_VARIABLES = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_GENAI_USE_VERTEXAI", "GEMINI_HOME", "MAKO_AGY_DATA_DIRECTORY", "MAKO_AGY_RUN_DIRECTORY", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] as const

/** How Mako's hooks for agy were proven (`agyHooks`). */
const AGY_HOOKS_VERIFIED = { version: "1.5.22", how: "`npm run harness:layer -- antigravity` on 1.5.22 and 1.5.15, 2026-12-02: a routed shell call was refused with Mako's words, its routing note reached the next request, a writing call waited for the turn's checkpoint and ran once it let go, and a Fin's turn with no report was sent back once; its hook events probed in a scratch home; on Windows, the Host on Windows job, 2026-12-03: Mako's batch file run by `cmd /c` as agy runs it, and Mako's pinned agy 1.5.22 for Windows refusing a routed shell call with Mako's words against a scripted Gemini endpoint (`scripts/prove-antigravity-hooks-live.ts`)" }

/**
 * The app data dir is always named, so which store a launch reads never rests on a build's own default: agy 1.5.19 and
 * later keep a Google sign-in's conversations in `antigravity-cli` without it, where Mako read `antigravity-acp`, so a
 * Google sign-in's conversation wasn't found to reopen. It's the account's folder (`agyDataDirectory`), or the folder
 * beside it a launch runs in while another agy runs there (`claimAgyRunDirectory`).
 *
 * No `--process-per-session`: Mako already runs one `agy acp` per conversation, and the flag made agy start an `acp
 * --worker` for each session beside it, two per conversation. Without it agy runs the session in its own process: 8
 * conversations against the scripted model on agy 1.5.32 (2026-12-20) held 880 MB at rest instead of 2,350 MB, in 8
 * processes instead of 24, and took a third of the CPU to open (`scripts/bench-harness-sessions.ts antigravity 8`;
 * `docs/providers.md`, "Processes a conversation runs").
 */
export function agyArgs(env: NodeJS.ProcessEnv = {}, directory = agyDataDirectory(env)): string[] {
  return ["acp", "--app-data-dir", directory]
}
/**
 * agy on Agent Platform (Application Default Credentials) stops reaching its model 60 minutes into a process: from then
 * every prompt keeps only the person's message and ends `end_turn` in about 100 ms, its log saying "Failed to get OAuth
 * token: failed to compute token: Post \"https://oauth2.googleapis.com/token\": context canceled" (t3code #48319, 10 of 10
 * processes on agy 1.5.22; google-antigravity/antigravity-cli#1722). It's the process's age, not the token's: in a
 * scratch home on agy 1.5.24 (2026-12-05) a service account key's and an `authorized_user`'s 45-second tokens were each
 * fetched again as they expired. So a process at rest is let go from 45 minutes, as t3code's is, and a turn still
 * running at 55 is carried on in a new one.
 */
const AGENT_PLATFORM_LIFETIME = { renewAfterMs: 45 * 60_000, cutAfterMs: 55 * 60_000,
  reason: "Antigravity's Agent Platform sign-in stops working an hour into its process, so Mako carried the turn on in a new one" }
const NamedTool = z.lazy(() => z.object({ name: z.string() }))
const OWN_TOOL = `mcp_${MAKO_THREAD_SERVER}_`

/**
 * The `mako` tool a call names: agy writes a handed server's tool `mcp_<server>_<tool>`, so a server handed beside it
 * whose name starts `mako_` could write the same name, and then it's nobody's for sure. A server in the person's own
 * `mcp_config.json` is reached through `call_mcp_tool`, never by such a name.
 */
export function agyOwnTool(call: RequestPermissionRequest["toolCall"], servers: readonly string[]): string | undefined {
  const name = NamedTool.safeParse(call).data?.name
  if (!name?.startsWith(OWN_TOOL) || !servers.includes(MAKO_THREAD_SERVER)) return undefined
  if (servers.some((server) => server.startsWith(`${MAKO_THREAD_SERVER}_`) && name.startsWith(`mcp_${server}_`))) return undefined
  return name.slice(OWN_TOOL.length)
}
const promptReply = z.lazy(() => z.object({ usage: z.object({
  inputTokens: z.number().nonnegative(), outputTokens: z.number().nonnegative(),
  cachedReadTokens: z.number().nullish(), cachedWriteTokens: z.number().nullish(), thoughtTokens: z.number().nullish(),
}) }))
const planArtifact = z.lazy(() => z.object({
  Path: z.string().regex(/(?:^|[\\/])implementation_plan\.md$/i),
  Content: z.string().min(1),
  ArtifactMetadata: z.object({ UserFacing: z.literal(true), RequestFeedback: z.literal(true) }),
}))
/** An `initialize` whose agent takes an append to its system prompt. */
const SystemPromptOffer = z.lazy(() => z.looseObject({ _meta: z.looseObject({ antigravity: z.looseObject({ systemPrompt: z.looseObject({ append: z.literal(true) }) }) }) }))

export const antigravityAcp: ProviderAcpSource = {
  provider: "antigravity",
  ...ANTIGRAVITY_ACP_HOOKS,
  promptUsage(response) {
    const counts = promptReply.safeParse(response).data?.usage
    return counts ? [{ kind: "spent", tokens: inclusiveTokens({ input: counts.inputTokens, output: counts.outputTokens,
      cacheRead: counts.cachedReadTokens, cacheWrite: counts.cachedWriteTokens, reasoning: counts.thoughtTokens }) }] : []
  },
  watchTurn: agyTurnWatch,
  agentGone: agyAgentGone,
  // agy 1.5.24 in a scratch home, 2026-12-05: a Google sign-in Mako keeps with no sign-in file, one whose refresh token
  // Google refused, and one whose refresh never got an answer each opened no session ("Authentication required"); its
  // log tells the last apart (`agySignInUnchecked`).
  accountSignIn: { unchecked: agySignInUnchecked },
  commandsAnywhere: { verified: "agy 1.5.22 against a scripted Gemini endpoint in a scratch home, 2026-12-05: \"Reply with exactly: Goals /goal …\" ran `/goal` (its instructions in the request, 11 model requests on a stop hook) and a quoted `/compact` was appended to the prompt; with a word joiner after each slash the model read the words plainly, in one request" },
  // agy words the failure that ended its turn as an agent message; its store keeps it as the turn's error step.
  agentMessage: agyExecutorFailure,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  resume: antigravityResume,
  fork: { kind: "transcript", via: "Mako starts a fresh Antigravity session with the retained turns." },
  hookWrites: {
    via: "The PreToolUse command hook of Mako's `hooks.json` for every tool of agy's that may write (its shell, file writes, background tasks, timers, workflows, subagents) and every MCP tool, posting to the conversation server, which answers once the turn's checkpoint holds the workspace; agy runs no tool before its hooks exit; on Windows a batch file beside it that agy's `cmd /c` runs, with Windows's own curl. Only on a launch that routes calls, and where no hook, plugin or process MCP server of the person's runs beside it.",
    // A slash command runs agy's own code as it's submitted (a workflow, `/compact`), which no hook shows: it waits for the checkpoint.
    submitRuns: (text) => /^\s*\//.test(text),
  },
  questions: { kind: "request", via: "`ask_question` asks through ACP `elicitation/create`, a form with each question's options (agy 1.5.22, the question pair)." },
  attachments: { images: acpInlineImages("agy 1.5.22 takes the block and keeps its own copy of the image with the conversation (the `image-prompt` pair)."), files: ACP_FILE_LINKS },
  // Its permission grants (`read_file(<folder>)`) live only in its own settings files, which are the person's; `agy acp`
  // takes no `--settings`, and an added workspace would let it write there too.
  stagedReads: { verified: "agy 1.5.22 against the scripted model, 2026-12-02 (`attached-read`): its model's `read_file` of a staged file asked allow or deny at Ask" },
  asksReadOnlyTools: { tool: agyOwnTool, verified: "agy 1.5.32, 2026-12-17: an automation's run in Accept edits asked allow or deny for `mcp_mako_worktree_status`, which the `mako` server lists with `readOnlyHint: true`, and waited there" },
  approvalEvidence: { kind: "submission-only", reason: "The ACP client submits the selected option." },
  plans: () => ({
    update(update, sessionId) {
      if ((update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") || update.status !== "completed") return []
      const artifact = planArtifact.safeParse(update.rawInput).data
      if (artifact) return [{ kind: "proposed-plan", id: sessionId + "/implementation_plan.md", text: artifact.Content, status: "proposed", replace: true }]
      const document = agyArtifact(update)
      return document ? [document] : []
    },
  }),
  planning: { via: "mode", mode: "plan", proposal: "A completed implementation_plan.md artifact that requests feedback.",
    feedback: { kind: "next-message", reason: "An ACP permission answer carries the selected option." } },
  nativeRouting: { kind: "per-call", via: "The PreToolUse command hook of Mako's `hooks.json` refuses `invoke_subagent`, `swarm` `add` and `run_workflow` (its subagents', workers' and workflow agents' too) with words naming `agents_start` and the same work as its calls, `send_message` with words naming `agents_send` and `schedule` with words naming `wait` and `automation`, read by the model as the call's error. On a launch with Mako's hooks (one routing calls).", verified: { version: "1.5.19", how: "test:native-routing-live (2026-12-03), against the scripted model in a scratch home and a scripted Gemini endpoint: on an ordinary Thread and an Apex each of `invoke_subagent`, a `swarm` `add` of two and a `run_workflow` of two agents was refused by the hook and the model read the agents_start message next, no child agent asked the model or was observed; with no Mako tools each ran and its children were observed" }, spawns: AGY_SPAWNS },
  // agy 1.5.26 offers the tools of servers a client hands it over ACP only by name, reached through `call_mcp_tool`, unless
  // the session names them eager: Mako's tools then reached its model without a description, and a tool Mako's
  // `call_tool` reached sent its answer nowhere (`npx tsx scripts/probe-mako-tools-seen.ts antigravity`, 2026-12-08).
  // Every server Mako hands it is named, so it offers them in full as 1.5.25 did, within the budget Mako fits them to
  // (`layer.toolBudget`). Builds before 1.5.26 offered them so already and read no such field.
  mcpServersMeta: (names) => ({ antigravity: { eagerMcpServers: [...names] } }),
  systemPrompt: {
    via: "`_meta.antigravity.systemPrompt.append` on `session/new` and `session/load`, where `initialize` offers it (`agentCapabilities._meta.antigravity.systemPrompt.append`, Antigravity 1.5.16); else Mako's note.",
    offered: (capabilities) => SystemPromptOffer.safeParse(capabilities).success,
    meta: (text) => ({ antigravity: { systemPrompt: { append: text } } }),
  },
  layer: {
    instructions: { kind: "native", via: "system-append", how: "`_meta.antigravity.systemPrompt.append` on each session request, where the agent's `initialize` offers it; Mako's note otherwise", inUse: true, verified: { version: "1.5.16", how: "its `initialize` advertised `systemPrompt.append`, in a scratch home" } },
    instructionsStay: { version: "1.5.32", how: "`npx tsx scripts/prove-instructions-stay.ts`, 2026-12-21: after a compaction its next request held every line of the running launch's append. The one before a resume stays beside it" },
    toolServing: { kind: "native", via: "http-mcp", how: "HTTP MCP servers on each ACP session request, the grant as a bearer header, each named in `_meta.antigravity.eagerMcpServers` so agy 1.5.26 and later offer their tools in full; agy names a server's tools `mcp_<server>_<tool>`", inUse: true, verified: { version: "1.5.30", how: "`npm run harness:layer` and `npx tsx scripts/probe-mako-tools-seen.ts antigravity`, 2026-12-12: its model was offered all 56 of Mako's tools with their descriptions and its call reached Mako's server; on 1.5.28, 2026-12-10, all 55; on 1.5.26, 2026-12-08, all 53; on 1.5.22, 2026-12-02, both servers' tools" } },
    environment: { kind: "native", via: "process-env", how: "the `agy acp` process's environment, which its sessions' commands inherit", inUse: true },
    removal: { kind: "fallback", via: "words", loses: "Native tools stay available." },
    interception: { kind: "native", via: "pre-tool-hook", how: "the PreToolUse command hook of Mako's `hooks.json`, posting each shell, MCP and other writing call to Mako: a refusal is the call's error; a note goes to the model's next request through PostInvocation", inUse: true, verified: AGY_HOOKS_VERIFIED },
    subagents: { kind: "fallback", via: "words", loses: "Mako declares no agy subagent of its own: its Fins are named in its instructions, and its `invoke_subagent`, `swarm` `add` and `run_workflow` are refused by Mako's hook pointing at them (`nativeRouting`)." },
    hooks: { kind: "native", via: "config-hooks", how: "`.agents/hooks.json` in a folder of Mako's that each launch routing calls adds as a workspace (`--add-dir`), beside the person's own hooks, posting to Mako where the launch's environment says: calls before and after they run, each model request, and the end of the agent's loop (a Fin's ask to report)", inUse: true, verified: AGY_HOOKS_VERIFIED },
    projectInstructions: { reads: ANTIGRAVITY_VOCABULARY.concepts.instructions, via: "block" },
    personSetup: "kept",
    serverInstructions: { kind: "unread", reason: "agy lists each MCP server's tools in its system prompt and writes the server's instructions to `<appDataDir>/mcp/<server>/instructions.md`, which its model reads only if it chooses: none of them were in the model's request on 1.5.19 and 1.5.22 (`npm run harness:layer -- antigravity`, 2026-12-02)" },
    ownAgents: { start: Object.keys(AGY_SPAWNS.tools), message: AGY_SPAWNS.messages?.tools ?? [], reason: "agy's prompt teaches invoke_subagent and send_message by name in a section of its own, and its Gemini model took them for a subagent the person asked for and for a message to a Fin, over Mako's agents_start and agents_send (`eval:orch-tools:live` on 1.5.22, 2026-12-04)" },
    toolBudget: { bytes: 56_000, reason: "agy 1.5.22 offers its model its MCP servers' tools smallest first, up to about 56 KB of name, description and schema across every server, and drops the rest of a server it was handed over ACP without naming them: agents_start, agents_send, apex, pull_request_open and pull_request_status never reached its model (`npx tsx scripts/probe-mako-tools-seen.ts antigravity`, 2026-12-04)" },
  },
  modelRoutes: { kind: "absent", reason: "The agent lists the models for its Google sign-in or Gemini API key." },
  accountContinuation: { kind: "resumes",
    via: "Every account Mako keeps runs in an app data dir of its own whose conversations link the one store (`ensureAgyAccountDirectory`), or in a folder beside it linked to it while another agy runs there (`claimAgyRunDirectory`), so `session/load` under another account (a saved key, a Google sign-in, the default) opens the same conversation, and its next request sends it with that account's credentials.",
    verified: "agy 1.5.22 against a scripted Gemini endpoint, `scripts/prove-antigravity-account-switch.ts`, 2026-12-03: a conversation started on saved key A went on under saved key B and under the default account's key, each model request carrying A's turn and only its own key; with each key its own store, as before, `session/load` under B said \"Session not found\"" },
  // ACP shows only the call that starts a subagent; agy keeps its record, standing and steps beside the conversation.
  agents: { kind: "observed", via: "`invoke_subagent`, `swarm` and `run_workflow` calls, the subagent and workflow agent records agy keeps beside the conversation, their summaries and transcripts.",
    spend: "Each subagent's and workflow agent's model calls, from the steps of its own conversation in agy's store: agy's prompt reply counts the parent's only.",
    child: agyChildUpdate, observe: (input) => new AntigravityAgents(input) },
  // Checked 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a scratch home (`antigravityBackground`).
  backgroundStop: { kind: "ends-on-stop", how: "Stop sends `session/cancel`, with or without a running turn, and agy ends what it left running: an `IsDaemon` command (its call fails) and a standing `schedule` (a cron with `IsDaemon`, which completes). A background command without `IsDaemon`, a timer and a `run_workflow` hold their turn, so the cancel ends them; Mako then ends what a cancelled workflow's script left in agy's group. `session/close` ends them too, and Mako ends the commands of an agy that dies without it (`commandGroups`), the next host those of one that outlived its host or died with it. Each firing of a standing schedule, and the run agy starts on its own as a conversation opens after it died, is a turn of agy's own, read from its store (`antigravityOwnTurns`)." },
  observeBackground: antigravityBackground,
  // agy announces none of the turns it starts itself and says nothing of their end over ACP: its store does both.
  providerTurns: () => antigravityOwnTurns(),
  commandGroups: { via: "agy 1.5.22 against a scripted Gemini endpoint in a scratch home, 2026-12-02: each `run_command` leads a process group of its own under the session's worker, and a SIGKILL of `agy acp` ended the worker and left an `IsDaemon` command running under init; a cancelled `run_workflow` ended its script and left the `sleep` it ran under init in agy's own group; a command runs on a terminal of its own, so one that ignores SIGHUP outlives agy; a host SIGKILLed alone (agy exits on its stdin's end) or with its agy left such an `IsDaemon` command under init, which the next host on that data root ended (`scripts/prove-command-groups-host-kill.ts`)" },
  compaction: antigravityCompaction,
  goals: { kind: "mako", reason: "Mako drives the goal between turns." },
  review: { kind: "mako", reason: "Mako sends the review prompt." },
  sideQuestions: { kind: "not-built", reason: "Mako has no separate Antigravity side session." },
  promptSuggestions: { kind: "unavailable", reason: "Its ACP (agy 1.5.22) sends no next prompt. The suggested prompts its build holds are a plugin's starters and a field of its service's reply that it doesn't pass on." },
  // Measured 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a scratch home: a prompt sent while the model
  // streamed its thinking was in the very next model request, 2 s later; one sent 2 s into a command reached the model
  // 1.6 s later, as the command went to the background at its `WaitMsBeforeAsync` (3 s), and the command ran on to its
  // end. `session/cancel` (a Stop, and what a restart sends first) killed that command: agy cancels with
  // `kill_background_tasks=true`. So the person's steer goes into the turn too, never by stopping it: on 2026-12-02 a
  // restart for the person's message killed two 15-minute commands the agent had left running in the background.
  steering: { kind: "supported", hears: "at its next step: once its model's reply ends, or once the command it's running returns or goes on in the background (it waits up to 10 s), which keeps running",
    via: "A prompt sent while a turn runs ends the running prompt and carries the turn on, read at its next step.", wire: "concurrent-prompt" },
  // agy 1.5.16 lists Default, Accept edits and Plan; it has no session mode that asks nothing (`yolo`, `bypass` are
  // unknown, `auto` needs a sandbox not rolled out), and `--dangerously-skip-permissions` holds for the whole process.
  // So Full access runs in Accept edits and Mako answers every tool's request itself. Still so on 1.5.22 on macOS
  // (2026-12-05): every session the person's Google sign-in opened listed those three, and in a scratch home on a Gemini
  // key `session/set_mode` `auto` answered "Auto mode is not available: it needs the OS terminal sandbox and may not be
  // rolled out to you yet". agy offers Auto per account where it's rolled out; a session that lists it isn't mapped yet.
  access: { default: "ask", native: { ask: "default", edits: "accept-edits", plan: "plan" }, answered: { full: "accept-edits" } },
  liveFiles: (input) => new AgyLiveFiles(input),
  // agy waits on a model stream that stopped with no limit and logs nothing: 11 minutes of silence on the person's Mac.
  // It keeps up to 2.5 minutes of silence while it works, a model writing a large file before its call shows, so 4
  // minutes is a stall. Measured 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a scratch home:
  // `session/cancel` during a hung stream closes the request and answers the prompt `cancelled` within 25 ms, and a
  // prompt after it runs in the same session with every step before it; a message sent into the turn during the stall
  // was in that next request, as agy put it in the session when it arrived.
  stallRecovery: { via: "`session/cancel`, then a prompt into the same session", afterMs: 4 * 60_000, retries: 2, steers: "kept" },
  // agy repeats each call's `rawInput` as `args`, which the SDK drops.
  mirroredUpdateFields: ["args"],
  nativeModes: [{ id: "default", name: "Default" }, { id: "accept-edits", name: "Accept edits" }, { id: "plan", name: "Plan" }],
  available: () => Boolean(agyExecutable()),
  async launch({ env = {}, routesCalls, dataRoot, resume, warmup }) {
    const command = agyExecutable(env)
    if (!command) return null
    // Mako's hooks, on a launch that routes calls (`agyHooks`; on Windows a batch file that agy's `cmd /c` runs). Without
    // them nothing answers its calls as they're made, so its instructions carry the refused routes as rules.
    const hooks = routesCalls && dataRoot ? await prepareAgyHooks(dataRoot) : undefined
    // A folder no other agy runs in: agy resumes as it starts whatever its folder's summaries say was running.
    const gemini = env.GEMINI_HOME || join(env.HOME || homedir(), ".gemini")
    const run = await claimAgyRunDirectory({ gemini, account: agyDataDirectory(env), resume, runsNoTurn: warmup })
    return { command, args: [...agyArgs(env, run.directory), ...hooks ? ["--add-dir", hooks] : []], accountVariables: AGY_ACCOUNT_VARIABLES,
      configureEnvironment(launchEnv) {
        // A restored workspace can still contain the hook folder. Only this launch may grant it a destination.
        routeAgyCalls([], launchEnv)
        launchEnv.MAKO_AGY_RUN_DIRECTORY = run.directory
      }, ended: run.release,
      ...!env.GEMINI_API_KEY && await agyOnAgentPlatform(join(gemini, agyDataDirectory(env))) && { lifetime: AGENT_PLATFORM_LIFETIME },
      ...!hooks && { callsUnchecked: true },
      ...env?.GEMINI_API_KEY && { authenticateWith: "gemini-api-key" },
      ...hooks && { holdsWrites: agyHoldsWrites, async prepareMcp(servers, launchEnv) { routeAgyCalls(servers, launchEnv); return async () => {} } } }
  },
}
