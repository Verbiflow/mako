import { createHash } from "node:crypto"
import type { LivePermissionResponse } from "../contracts/providers-acp.js"

/** The host and native adapters compare decisions without retaining answer text. */
export function approvalAnswerDigest(response: LivePermissionResponse): string {
  const canonical = response.kind === "choice" ? { kind: response.kind, optionId: response.optionId } : {
    kind: response.kind,
    answers: Object.fromEntries(Object.entries(response.answers).sort(([a], [b]) => a.localeCompare(b))),
  }
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex")
}

/**
 * What a receipt compares a second answer against: the decision (`approvalAnswerDigest`, which a harness's own record
 * of it can match) and, hashed in with it, the words a refusal carries, so "Keep planning" with other words from a
 * second window reads as a different answer rather than as this one with its words dropped. Holds no answer text.
 */
export function approvalIntentDigest(response: LivePermissionResponse): string {
  const decision = approvalAnswerDigest(response)
  if (response.kind !== "choice" || response.feedback === undefined) return decision
  return createHash("sha256").update(JSON.stringify({ decision, feedback: response.feedback })).digest("hex")
}
