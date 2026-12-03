import { agyExecutable } from "./executable.js"
import { agyArtifact, ANTIGRAVITY_ACP_HOOKS, inclusiveTokens } from "@mako/sessions/harnesses"
import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { AGY_STEP, agyApiError, agyDataDirectory, agyExecutorFailure, agyStepError } from "@mako/sessions"
import { AntigravityAgents } from "./agents.js"
import { antigravityBackground } from "./background.js"
import { antigravityResume } from "./resume.js"
import { AgyLiveFiles } from "./live-files.js"
import { NO_NATIVE_PROMPT_IDENTITY } from "../../contracts/native-prompt-identity.js"
import type { ProviderAcpSource } from "../acp-source.js"
import { ACP_FILE_LINKS, acpInlineImages } from "../acp-prompt.js"

/** What picks Antigravity's account and its store: decided with the launch, never by a Thread's Setup values. */
export const AGY_ACCOUNT_VARIABLES = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_GENAI_USE_VERTEXAI", "GEMINI_HOME", "MAKO_AGY_DATA_DIRECTORY"] as const

export function agyArgs(env?: NodeJS.ProcessEnv): string[] {
  return ["acp", "--process-per-session", ...(env?.GEMINI_API_KEY ? ["--app-data-dir", agyDataDirectory(env)] : [])]
}
const promptReply = z.object({ usage: z.object({
  inputTokens: z.number().nonnegative(), outputTokens: z.number().nonnegative(),
  cachedReadTokens: z.number().nullish(), cachedWriteTokens: z.number().nullish(), thoughtTokens: z.number().nullish(),
}) })
const planArtifact = z.object({
  Path: z.string().regex(/(?:^|[\\/])implementation_plan\.md$/i),
  Content: z.string().min(1),
  ArtifactMetadata: z.object({ UserFacing: z.literal(true), RequestFeedback: z.literal(true) }),
})
/** An `initialize` whose agent takes an append to its system prompt. */
const SystemPromptOffer = z.looseObject({ _meta: z.looseObject({ antigravity: z.looseObject({ systemPrompt: z.looseObject({ append: z.literal(true) }) }) }) })
const terminalStep = z.object({ idx: z.number(), step_type: z.number() })
const stepPayload = z.object({ step_payload: z.instanceof(Uint8Array).nullable() })
function lastStep(path?: string) {
  if (!path) return undefined
  try {
    const { database } = openReadOnly(path, { timeout: 150 })
    try {
      const last = terminalStep.safeParse(database.prepare("SELECT idx, step_type FROM steps ORDER BY idx DESC LIMIT 1").get()).data
      if (last?.step_type !== AGY_STEP.errorMessage) return last && { ...last, payload: null }
      // What the error says, where the store keeps it; without it the error still fails the turn.
      let payload: Uint8Array | null = null
      try { payload = stepPayload.safeParse(database.prepare("SELECT step_payload FROM steps WHERE idx = ?").get(last.idx)).data?.step_payload ?? null } catch { payload = null }
      return { ...last, payload }
    } finally { database.close() }
  } catch { return undefined }
}
/** The failure an error step names, worded as the turn's failure is classified: `429 RESOURCE_EXHAUSTED: You exceeded your current quota.` */
function stepFailure(payload: Uint8Array | null): string {
  const text = agyStepError(payload)?.replace(/^(?:agent executor error:\s*)?(?:generating and executing:\s*)?/, "")
  const api = text ? agyApiError(text) : undefined
  return api ? `${api.code} ${api.status}: ${api.message}` : text?.split("\n")[0] || "Antigravity reported an executor error. See its message in the conversation."
}

export const antigravityAcp: ProviderAcpSource = {
  provider: "antigravity",
  ...ANTIGRAVITY_ACP_HOOKS,
  promptUsage(response) {
    const counts = promptReply.safeParse(response).data?.usage
    return counts ? [{ kind: "spent", tokens: inclusiveTokens({ input: counts.inputTokens, output: counts.outputTokens,
      cacheRead: counts.cachedReadTokens, cacheWrite: counts.cachedWriteTokens, reasoning: counts.thoughtTokens }) }] : []
  },
  watchPromptFailure(locate) {
    const before = lastStep(locate())?.idx ?? -1
    return () => {
      const after = lastStep(locate())
      return after && after.idx > before && after.step_type === 17 ? stepFailure(after.payload) : undefined
    }
  },
  // agy words the failure that ended its turn as an agent message; its store keeps it as the turn's error step.
  agentMessage: agyExecutorFailure,
  nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
  resume: antigravityResume,
  fork: { kind: "transcript", via: "Mako starts a fresh Antigravity session with the retained turns." },
  questions: { kind: "request", via: "`ask_question` asks through ACP `elicitation/create`, a form with each question's options (agy 1.5.22, the question pair)." },
  attachments: { images: acpInlineImages("agy 1.5.22 takes the block and keeps its own copy of the image with the conversation (the `image-prompt` pair)."), files: ACP_FILE_LINKS },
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
  nativeRouting: { kind: "words", reason: "Mako's instructions direct delegation to its Fins." },
  systemPrompt: {
    via: "`_meta.antigravity.systemPrompt.append` on `session/new` and `session/load`, where `initialize` offers it (`agentCapabilities._meta.antigravity.systemPrompt.append`, Antigravity 1.5.16); else Mako's note.",
    offered: (capabilities) => SystemPromptOffer.safeParse(capabilities).success,
    meta: (text) => ({ antigravity: { systemPrompt: { append: text } } }),
  },
  layer: {
    instructions: { kind: "native", via: "system-append", how: "`_meta.antigravity.systemPrompt.append` on each session request, where the agent's `initialize` offers it; Mako's note otherwise", inUse: true, verified: { version: "1.5.16", how: "its `initialize` advertised `systemPrompt.append`, in a scratch home" } },
    toolServing: { kind: "native", via: "http-mcp", how: "HTTP MCP servers on each ACP session request, the grant as a bearer header; agy names a server's tools `mcp_<server>_<tool>`", inUse: true, verified: { version: "1.5.22", how: "`npm run harness:layer`, 2026-12-02: its model was offered both servers' tools and its call reached Mako's server" } },
    environment: { kind: "native", via: "process-env", how: "the `agy acp` process's environment, which its per-session workers and their commands inherit", inUse: true },
    removal: { kind: "fallback", via: "words", loses: "Native tools stay available." },
    interception: { kind: "fallback", via: "words", loses: "The agent decides which tool to call." },
    subagents: { kind: "fallback", via: "words", loses: "Native subagents choose whether to follow the delegation instructions." },
    hooks: { kind: "absent", reason: "Mako installs no Antigravity hooks." },
    personSetup: "kept",
    serverInstructions: { kind: "unread", reason: "agy lists each MCP server's tools in its system prompt and writes the server's instructions to `<appDataDir>/mcp/<server>/instructions.md`, which its model reads only if it chooses: none of them were in the model's request on 1.5.19 and 1.5.22 (`npm run harness:layer -- antigravity`, 2026-12-02)" },
  },
  modelRoutes: { kind: "absent", reason: "The agent lists the models for its Google sign-in or Gemini API key." },
  accountContinuation: { kind: "new-session", reason: "Changing credentials starts a session under the new account." },
  // ACP shows only the call that starts a subagent; agy keeps its record, standing and steps beside the conversation.
  agents: { kind: "observed", via: "`invoke_subagent` calls, the subagent records agy keeps beside the conversation, their summaries and transcripts.",
    observe: (input) => new AntigravityAgents(input) },
  // Checked 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a scratch home (`antigravityBackground`).
  backgroundStop: { kind: "ends-on-stop", how: "Stop sends `session/cancel`, with or without a running turn, and agy ends every command it left running with it: one started with `IsDaemon`, the only kind that outlives its turn, ended at once with no turn running and its call reported failed; one in the background without it holds its turn open until it ends, so cancelling the turn ends it. Closing sends `session/close`, which ends them too; agy's exit alone leaves a daemon running." },
  observeBackground: antigravityBackground,
  // agy 1.5.22 answers `/compact` `end_turn` and sends nothing else over ACP: its only record is the checkpoint step its
  // store writes (the compaction and resumed pairs).
  compaction: { kind: "unavailable", reason: "Antigravity sends nothing over ACP for its /compact command, only the reply that ends it, so Mako has no completion receipt." },
  goals: { kind: "mako", reason: "Mako drives the goal between turns." },
  review: { kind: "mako", reason: "Mako sends the review prompt." },
  sideQuestions: { kind: "not-built", reason: "Mako has no separate Antigravity side session." },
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
  // So Full access runs in Accept edits and Mako answers every tool's request itself.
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
  async launch({ env }) {
    const command = agyExecutable(env)
    return command ? { command, args: agyArgs(env), configureEnvironment() {}, accountVariables: AGY_ACCOUNT_VARIABLES,
      ...env?.GEMINI_API_KEY && { authenticateWith: "gemini-api-key" } } : null
  },
}
