import { openReadOnly } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { AGY_STEP, agyApiError, agyStepError } from "@mako/sessions"

/** One step of a conversation's store, as agy numbers and types it; an error step's payload is read, others' aren't. */
export interface AgyStoredStep { idx: number; step_type: number; payload: Uint8Array | null }

const StepRow = z.object({ idx: z.number(), step_type: z.number() })
const StepPayload = z.object({ step_payload: z.instanceof(Uint8Array).nullable() })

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
        if (row.step_type !== AGY_STEP.errorMessage) return { ...row, payload: null }
        return { ...row, payload: errorPayload(database, row.idx) }
      })
    } finally { database.close() }
  } catch { return [] }
}

/** What an error step says, where the store keeps it; without it the error still fails what it ended. */
function errorPayload(database: ReturnType<typeof openReadOnly>["database"], idx: number): Uint8Array | null {
  try {
    return StepPayload.safeParse(database.prepare("SELECT step_payload FROM steps WHERE idx = ?").get(idx)).data?.step_payload ?? null
  } catch {
    return null
  }
}

/** The failure an error step names, worded as the turn's failure is classified: `429 RESOURCE_EXHAUSTED: You exceeded your current quota.` */
export function agyStepFailure(payload: Uint8Array | null): string {
  const text = agyStepError(payload)?.replace(/^(?:agent executor error:\s*)?(?:generating and executing:\s*)?/, "")
  const api = text ? agyApiError(text) : undefined
  return api ? `${api.code} ${api.status}: ${api.message}` : text?.split("\n")[0] || "Antigravity reported an executor error. See its message in the conversation."
}
