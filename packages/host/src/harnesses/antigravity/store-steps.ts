import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { AGY_STEP, agyApiError, agyStepError } from "@mako/sessions"
import type { AcpPromptFailure } from "../acp-source.js"

/** One step of a conversation's store, as agy numbers and types it; an error step's and a model reply's payload are read, others' aren't. */
export interface AgyStoredStep { idx: number; step_type: number; payload: Uint8Array | null }

/** The steps whose payload is read: what an error says, and whether a reply finished (`agyReplyFinished`). */
const READ_PAYLOADS = new Set<number>([AGY_STEP.errorMessage, AGY_STEP.plannerResponse])

const StepRow = z.lazy(() => z.object({ idx: z.number(), step_type: z.number() }))
const StepPayload = z.lazy(() => z.object({ step_payload: z.instanceof(Uint8Array).nullable() }))

/** The steps of the conversation at `path` after `after`, in order; none where the store can't be read yet. */
export function agyStepsAfter(path: string | undefined, after: number): AgyStoredStep[] {
  return readSteps(path, (database) => StepRow.array().catch([]).parse(database.prepare("SELECT idx, step_type FROM steps WHERE idx > ? ORDER BY idx").all(after)))
}

/** The conversation's last step, or undefined where it has none or the store can't be read yet. */
export function agyLastStep(path: string | undefined): AgyStoredStep | undefined {
  return readSteps(path, (database) => StepRow.array().catch([]).parse(database.prepare("SELECT idx, step_type FROM steps ORDER BY idx DESC LIMIT 1").all()))[0]
}

function readSteps(path: string | undefined, rows: (database: ReturnType<typeof openReadOnly>["database"]) => z.infer<typeof StepRow>[]): AgyStoredStep[] {
  if (!path) return []
  try {
    const { database } = openReadOnly(path, { timeout: 150 })
    try {
      return rows(database).map((row) => {
        if (!READ_PAYLOADS.has(row.step_type)) return { ...row, payload: null }
        return { ...row, payload: stepPayload(database, row.idx) }
      })
    } finally { database.close() }
  } catch { return [] }
}

/** A step's payload, where the store keeps it; without an error's, the error still fails what it ended. */
function stepPayload(database: ReturnType<typeof openReadOnly>["database"], idx: number): Uint8Array | null {
  try {
    return StepPayload.safeParse(database.prepare("SELECT step_payload FROM steps WHERE idx = ?").get(idx)).data?.step_payload ?? null
  } catch {
    return null
  }
}

/** The failure an error step names, worded as the turn's failure is classified: `429 RESOURCE_EXHAUSTED: You exceeded your current quota.` */
export function agyStepFailure(payload: Uint8Array | null): string {
  return agyPromptFailure(payload).error
}

/**
 * An error step as the prompt's failure: its words (`agyStepFailure`), and where Google asked the person to verify
 * their account, that it's this account's permission and the page Google named for it, as the failure's one action.
 */
export function agyPromptFailure(payload: Uint8Array | null): AcpPromptFailure {
  const text = agyStepError(payload)?.replace(/^(?:agent executor error:\s*)?(?:generating and executing:\s*)?/, "")
  const api = text ? agyApiError(text) : undefined
  const error = api ? `${api.code} ${api.status}: ${api.message}` : text?.split("\n")[0] || "Antigravity reported an executor error. See its message in the conversation."
  if (!api?.verify) return { error }
  return {
    error,
    failureEvidence: { kind: "permission", source: "native-error" },
    ...api.verify.url && { failureLink: { url: api.verify.url, label: "Verify your Google account" } },
  }
}
