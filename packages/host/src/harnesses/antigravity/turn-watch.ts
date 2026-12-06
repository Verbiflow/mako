import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { AGY_STEP, agyApiError, agyReplyFinished, agyRunDirectory, agyStepError } from "@mako/sessions"
import type { AcpTurnEnd, AcpTurnFacts, AcpTurnWatch, AcpTurnWatchInput } from "../acp-source.js"
import { agyLastStep, agyPromptFailure, agyStepFailure, agyStepsAfter, type AgyStoredStep } from "./store-steps.js"

/**
 * agy ends a prompt `end_turn` however its turn ended, and keeps what ended it as the turn's last step, an error
 * (17). What that step says decides what Mako does (t3code's Antigravity recovery, read against agy 1.5.22):
 * - a 404 once the model had answered, in this turn or an earlier one on the same model, is a request agy lost
 *   track of partway, not a model that isn't there: the same session carries on (`resume`), once a turn;
 * - "invalid stream chunk" is a stream cut mid-reply (a keep-alive agy couldn't parse): it carries on too;
 * - a 401 or UNAUTHENTICATED is the sign-in token going stale in the process: a new process reads it fresh
 *   (`restart`), unless the account is a Gemini API key, agy's log says Google refused the token (`agySignedOut`), or
 *   this process is that new one (`restarted`) and its first turn met it again: only signing in again fixes those, so
 *   the turn fails as a sign-out and its card offers that;
 * - anything else fails the turn with agy's words (`agyPromptFailure`: an unverified account's, with its page).
 * A prompt agy ended with only the person's message kept, nothing said and no step of its model's (an expired Google
 * sign-in in a long-running process), is a process that can't run its model: `restart`.
 */
export function agyTurnWatch({ locate, env, launchedAt, restarted }: AcpTurnWatchInput): AcpTurnWatch {
  const before = agyLastStep(locate())?.idx ?? -1
  const steps = () => agyStepsAfter(locate(), before)
  return {
    ended(facts) {
      const turn = steps()
      const last = turn.at(-1)
      if (last?.step_type === AGY_STEP.errorMessage)
        return agyTurnError(last.payload, { replied: facts.modelAnswered || turn.some((step) => step.step_type === AGY_STEP.plannerResponse), signedOut: () => Boolean(env.GEMINI_API_KEY) || restarted !== undefined || agySignedOut(env, launchedAt) })
      return modelless(turn, facts) ? { kind: "restart", error: "Antigravity ended the turn without running its model" } : undefined
    },
    stalled() {
      const last = steps().at(-1)
      if (last?.step_type === AGY_STEP.errorMessage) return { kind: "failed", ...agyPromptFailure(last.payload) }
      if (last?.step_type === AGY_STEP.plannerResponse && agyReplyFinished(last.payload)) return { kind: "replied" }
      return undefined
    },
  }
}

/** What the error step that ended a turn makes of it; `replied`: the model had answered on this turn's model already. */
export function agyTurnError(payload: Uint8Array | null, context: { replied: boolean; signedOut: () => boolean }): AcpTurnEnd {
  const error = agyStepFailure(payload)
  const text = agyStepError(payload) ?? ""
  const api = agyApiError(text)
  if (/\binvalid stream chunk\b/i.test(text)) return { kind: "resume", error }
  if ((api?.code === 404 || api?.status === "NOT_FOUND") && context.replied) return { kind: "resume", error }
  if (api?.code === 401 || api?.status === "UNAUTHENTICATED" || /\bUNAUTHENTICATED\b/.test(text))
    return context.signedOut() ? { kind: "failed", ...agyPromptFailure(payload) } : { kind: "restart", error: `Antigravity's sign-in went stale in its process (${error})` }
  return { kind: "failed", ...agyPromptFailure(payload) }
}

/** The turn kept the person's message and nothing after it, and nothing was said: agy ran no model for it. */
function modelless(turn: readonly AgyStoredStep[], facts: AcpTurnFacts): boolean {
  if (facts.output || facts.command) return false
  const asked = turn.some((step) => step.step_type === AGY_STEP.userInput)
  return asked && !turn.some((step) => step.step_type === AGY_STEP.plannerResponse || step.step_type === AGY_STEP.errorMessage)
}

/** The most of a log read for its sign-in lines: agy writes them as a process starts and as it refreshes. */
const LOG_TAIL_BYTES = 256 * 1024
const KEYRING_VERDICT = /keyringAuth: (?:timed out after|saved token invalid: )/

/**
 * What agy's logs since the launch say of its saved Google sign-in, from the last of its keyring lines (agy 1.5.24 in a
 * scratch home, 2026-12-05, a sign-in file whose refresh token Google refused, then one whose refresh never got an
 * answer):
 * - `refused`: `keyringAuth: saved token invalid: oauth2: "invalid_grant" "Bad Request"`, a refusal from Go's oauth2
 *   package, which only signing in again fixes;
 * - `unreached`: `keyringAuth: timed out after 10s, skipping keyring auth`, or `saved token invalid: Post
 *   "https://oauth2.googleapis.com/token": context canceled`, or any other failure on the way to Google (t3code #41406):
 *   the network, which a new try gets past;
 * - undefined: no keyring line, as for an account with no sign-in file ("You are not logged into Antigravity").
 * agy answers `auth_required` alike for all three, and a model request 401 for the first two.
 */
export function agyKeyringVerdict(env: NodeJS.ProcessEnv, since: number): "refused" | "unreached" | undefined {
  // The folder the launch ran in keeps its own logs (`agyRunDirectory`), beside its account's when another agy held that.
  const folder = join(env.GEMINI_HOME || join(env.HOME || homedir(), ".gemini"), agyRunDirectory(env), "log")
  let names: string[]
  try { names = readdirSync(folder).filter((name) => /^acp-.*\.log$/.test(name)) } catch { return undefined }
  const logs = names.flatMap((name) => {
    try {
      const info = statSync(join(folder, name))
      return info.mtimeMs >= since - 5_000 ? [{ path: join(folder, name), at: info.mtimeMs, size: info.size }] : []
    } catch { return [] }
  }).sort((left, right) => right.at - left.at)
  for (const log of logs) {
    const verdict = tail(log.path, log.size).split("\n").reverse().find((line) => KEYRING_VERDICT.test(line))
    if (verdict) return verdict.includes("keyringAuth: saved token invalid: oauth2:") ? "refused" : "unreached"
  }
  return undefined
}

/** Whether agy's logs since the launch say Google refused the saved sign-in (`agyKeyringVerdict`). */
export function agySignedOut(env: NodeJS.ProcessEnv, since: number): boolean {
  return agyKeyringVerdict(env, since) === "refused"
}

/**
 * agy answered `auth_required` as a session opened (`ProviderAcpSource.accountSignIn`): why, when its sign-in only
 * couldn't be checked; undefined when it's signed out.
 */
export function agySignInUnchecked(env: NodeJS.ProcessEnv, since: number): string | undefined {
  return agyKeyringVerdict(env, since) === "unreached"
    ? "Antigravity couldn't reach Google to check this account's sign-in: its refresh timed out or failed on the way."
    : undefined
}

function tail(path: string, size: number): string {
  let file: number | undefined
  try {
    file = openSync(path, "r")
    const length = Math.min(size, LOG_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    const read = readSync(file, buffer, 0, length, size - length)
    return buffer.subarray(0, read).toString("utf8")
  } catch { return "" }
  finally { if (file !== undefined) closeSync(file) }
}

/** agy's words for a process that lost the agent running its turns, after which it can't find the session. */
const AGENT_LOST = /Agent connection was lost and could not be re-established[^\n]*/

/** agy said, as its reply, that it lost what runs its turns (`ProviderAcpSource.agentGone`). */
export function agyAgentGone(text: string): string | undefined {
  return AGENT_LOST.exec(text)?.[0].trim()
}
