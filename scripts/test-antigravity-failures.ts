// How Antigravity's failures read: the error that ends its turn, live (an agent message) and saved (its last error
// step), as a failed turn or as the usage limit Gemini named, and the step agy keeps for each failed attempt of a
// request it tries again, folded into one retries marker. Wordings are agy 1.5.22's, captured in a scratch home
// against a scripted Gemini endpoint (2026-12-02), but the Google sign-in's, written from agy's reported wording.
import assert from "node:assert/strict"
import type { SessionNotification } from "@agentclientprotocol/sdk"
import { agyApiError, agyFailureEvent, agyRetrySteps } from "@mako/sessions"
import type { Entry } from "@mako/sessions"
import { AcpDecoder } from "@mako/host/harnesses/acp-decoder"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"

const quota = "Error 429, Message: You exceeded your current quota., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:37s]]"
const stamped = "Error 429, Message: Quota exhausted for this model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:2026-12-02T11:05:00Z] reason:QUOTA_EXHAUSTED]]"
const perMinute = "Error 429, Message: You exceeded your current quota, please check your plan and billing details., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.QuotaFailure violations:[map[quotaDimensions:map[location:global model:gemini-3.1-pro] quotaId:GenerateContentPaidTierInputTokensPerModelPerMinute quotaMetric:generativelanguage.googleapis.com/generate_content_paid_tier_input_token_count quotaValue:2000000]]] map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:37s]]"
const overloaded = "Error 503, Message: The model is overloaded. Please try again later., Status: UNAVAILABLE, Details: []"
const signedIn = "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4m42s."

assert.deepEqual(agyApiError(quota), { code: 429, status: "RESOURCE_EXHAUSTED", message: "You exceeded your current quota.", limit: true })
assert.deepEqual(agyApiError(stamped), { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exhausted for this model.", limit: true, resetsAt: Date.parse("2026-12-02T11:05:00Z") })
assert.deepEqual(agyApiError(overloaded), { code: 503, status: "UNAVAILABLE", message: "The model is overloaded. Please try again later.", limit: false })
assert.equal(agyApiError(signedIn)?.limit, true)
assert.equal(agyApiError(perMinute)?.window, "Per-minute limit", "a Gemini API key's quota names its length")
assert.equal(agyApiError("Agent execution terminated due to error."), undefined)
console.log("PASS: Gemini's error reads as its code, status and words, and as a limit when its status or reason says so")

const decoder = new AcpDecoder(antigravityAcp, () => undefined)
const chunk = (text: string): SessionNotification => ({ sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } })
const live = (text: string) => decoder.update(chunk(text)).flatMap((item) => item.kind === "update" ? [item.update] : [])
assert.deepEqual(live(`\n⚠ agent executor error: generating and executing: ${quota}\n`), [{ kind: "event", label: "Turn failed", detail: "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)", tone: "error", limit: {} }])
assert.deepEqual(live(`\n⚠ agent executor error: generating and executing: ${stamped}\n`)[0], { kind: "event", label: "Turn failed", detail: "Quota exhausted for this model. (429 RESOURCE_EXHAUSTED)", tone: "error", limit: { resetsAt: Date.parse("2026-12-02T11:05:00Z") } })
assert.deepEqual(live(`\n⚠ agent executor error: generating and executing: ${overloaded}\n`), [{ kind: "event", label: "Turn failed", detail: "The model is overloaded. Please try again later. (503 UNAVAILABLE)", tone: "error" }])
assert.deepEqual(live("The quota error you mentioned is in `agent executor error:` handling."), [{ kind: "text", text: "The quota error you mentioned is in `agent executor error:` handling." }], "the model's own words stay words")
console.log("PASS: the failure agy sends as an agent message draws as the turn failing, a usage limit when Gemini said so")

// Saved: a step for each failed attempt, then the failure agy gave up on, or the reply once one went through.
const attempt = (n: number, error: string): Entry => ({ type: "event", id: `agy-step-${n}`, label: "", retries: { count: n, outcome: "recovered" }, detail: error })
const failed: Entry = { type: "event", id: "agy-step-9", ...agyFailureEvent(`agent executor error: generating and executing: ${overloaded}`) }
const gaveUp = agyRetrySteps([1, 2, 3].map((n) => attempt(n, "The model is overloaded. (503 UNAVAILABLE)")).concat(failed))
assert.deepEqual(gaveUp.map((entry) => entry.type === "event" ? [entry.label, entry.detail] : entry.type), [["Retried 3 times", "The model is overloaded. (503 UNAVAILABLE)"], ["Turn failed", "The model is overloaded. Please try again later. (503 UNAVAILABLE)"]])
const recovered = agyRetrySteps([attempt(1, "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)"), attempt(2, "You exceeded your current quota. (429 RESOURCE_EXHAUSTED)"), { type: "text", id: "agy-step-3", text: "Done." }])
assert.deepEqual(recovered.map((entry) => entry.type === "event" ? entry.label : entry.type), ["Recovered after 2 retries", "text"])
console.log("PASS: a saved turn's failed attempts read as one retries marker, before the failure or the reply that ended them")
