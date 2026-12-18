import { NATIVE_VERIFICATION_REASONS } from "@mako/host/contracts/native-verification"
import assert from "node:assert/strict"
import {
  PROVIDER_FAILURE_KINDS,
  classifyProviderFailure,
  classifyProviderText,
  providerTextEvidence,
  classifyStartFailure,
  describeProviderFailure,
  goesOnWithHistory,
} from "@mako/host/contracts/provider-failure"
import { olderReadable, readStoredFailure, savedFailure } from "@mako/host/contracts/provider-failure-evidence"
import { heldReason } from "@mako/host/contracts/session-hold"
import { reconnectRefusal } from "@mako/host/conversations/live-transfers"

/** Real provider text seen in host logs, and the verdict each must get. */
const cases: [string, string][] = [
  [
    'Failed to run prompt: {"type":"invalid_request_error","message":"reasoning encrypted_content was not issued to this caller"}',
    "transcript-rejected",
  ],
  ["Item 'rs_0a1b' of type 'reasoning' was provided without its required following item.", "transcript-rejected"],
  ["messages.3: tool_use ids were found without tool_result blocks immediately after", "transcript-rejected"],
  ["previous_response_id not found", "transcript-rejected"],
  ["prompt is too long: 214031 tokens > 200000 maximum", "context-exhausted"],
  ["This model's maximum context length is 128000 tokens", "context-exhausted"],
  ["401 Unauthorized: invalid api key", "auth"],
  ["auth_required", "auth"],
  ["Failed to authenticate: OAuth session expired and could not be refreshed", "auth"],
  ["Not logged in. Run `cursor-agent login`.", "auth"],
  ["Your plan does not include this model", "plan"],
  ["Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.", "plan"],
  ["403 Forbidden: This model is not available on your plan", "plan"],
  ["402 Payment Required", "plan"],
  // Each harness's words for a sign-in that ended, and Mako's own launch refusals.
  ["Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.", "auth"],
  ["The selected Grok account is signed out. Sign in again in Settings → Agents.", "auth"],
  ["The selected Devin account is signed out. Sign in again in Settings → Agents.", "auth"],
  ["The selected Cursor account's login expired. Sign in again in Settings → Agents.", "auth"],
  ["OpenCode: ProviderAuthError: Unauthorized", "auth"],
  ["403 Forbidden", "auth"],
  ['API Error: 403 {"error":{"type":"permission_error"}}', "permission"],
  ["oauth_org_not_allowed", "permission"],
  ["Insufficient permissions", "permission"],
  ["Insufficient scope", "permission"],
  // A string alone cannot attest to credentials; the native boundary supplies that separate evidence.
  ["Failed to authenticate. API Error: 403 <html><title>Temporary access check</title></html>", "auth"],
  ["API Error: 403 <html><title>Temporary access check</title></html>", "auth"],
  ["Failed to authenticate. API Error: 503 Service Unavailable", "provider-unavailable"],
  ["Failed to authenticate. API Error: 502 Bad Gateway", "provider-unavailable"],
  ["Failed to authenticate. API Error: 529 Overloaded", "provider-unavailable"],
  ["Failed to authenticate. fetch failed", "network"],
  ["Failed to authenticate. API Error: 503 Service Unavailable: invalid api key", "auth"],
  ["Failed to authenticate. API Error: 403 Forbidden", "auth"],
  ["Failed to authenticate. API Error: 403 <html><title>Temporary access check</title></html>: OAuth access token has been revoked", "auth"],
  ["429 Too Many Requests", "rate-limited"],
  ["overloaded_error: Overloaded", "rate-limited"],
  ["You have hit your usage limit. Try again in 3 hours.", "rate-limited"],
  // Text-only refusals: an older Claude CLI's line, and an org's plan.
  ["5-hour limit reached · resets 3:45 PM", "rate-limited"],
  ["Weekly limit reached · resets Nov 8 at 1pm", "rate-limited"],
  // Claude Code 2.1's own wording of a refused request, its status bracketed (a real CLI against a 429, 2026-11-30).
  ["API Error: Request rejected (429) · You've hit your weekly limit · resets Dec 1 at 1pm (America/Los_Angeles)", "rate-limited"],
  ["API Error: Request rejected (429) · Too many requests", "rate-limited"],
  ["API Error: Request rejected (503) · Service unavailable", "provider-unavailable"],
  ["You've hit your org's monthly usage limit", "rate-limited"],
  ["You’ve hit your organization’s usage limit. Try again later.", "rate-limited"],
  ["Context limit reached", "context-exhausted"],
  ["502 Bad Gateway", "provider-unavailable"],
  ["API Error: 500 Internal server error", "provider-unavailable"],
  ["fetch failed", "network"],
  ["read ECONNRESET", "network"],
  ["socket hang up", "network"],
  // cursor-agent's own error text, lifted out of its transcript.
  ["RetriableError: [canceled] http/2 stream closed with error code CANCEL (0x8)", "network"],
  ["RetriableError: [deadline_exceeded] the operation timed out", "network"],
  ["RetriableError: Connection stalled", "network"],
  ["RetriableError: [unavailable] Error", "provider-unavailable"],
  ["[unauthenticated] Backend rejected authentication. Verify this is a User API Key for the same endpoint/environment", "auth"],
  ["Codex app-server sent an oversized JSON-RPC message", "transport-limit"],
  // The harness has no such session: agy 1.5.22's `session/load` of one it lost (-32002) and its prompt after
  // `session/close` (-32602), Grok's, Claude's and Codex's own words.
  ["Session not found", "session-lost"],
  ["Session not found: 3f1c9a2e-5b7d-4e0a-9c11-2d4f6a8b0e13", "session-lost"],
  ["thread not found: 019a2b3c", "session-lost"],
  // Claude's API refusing a thinking block another key or organization signed (t3code f9a3c38c50).
  ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: Invalid `signature` in `thinking` block"}}', "transcript-rejected"],
  ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.3.content.0.thinking.signature: Field required"}}', "transcript-rejected"],
  ["The saved native session cannot be resumed. The session store is missing or unreadable. No replacement session was started.", "resume-failed"],
  [heldReason("Mako (dev)"), "resume-failed"],
  ["Invalid params: Unknown model config option: effort", "rejected-input"],
  ["Prompt cannot be empty", "rejected-input"],
  ["The folder /Users/me/gone no longer exists. Open this in a folder that exists.", "missing-folder"],
  // The startup watch's words; a cause in the stderr line it appends wins.
  ["Claude exited with code 1 during SDK initialization", "launch-failed"],
  ["Claude exited with code 1 during SDK initialization: Error: Invalid MCP configuration:", "launch-failed"],
  ["Grok exited on SIGKILL before session/new", "launch-failed"],
  ["Claude Code executable not found at /opt/claude/cli.js. Is options.pathToClaudeCodeExecutable set?", "launch-failed"],
  ["spawn /usr/local/bin/devin ENOENT", "launch-failed"],
  ["Claude Code process exited with code 1: Error: Settings file is invalid", "launch-failed"],
  ["Claude exited with code 1 during SDK initialization: Invalid API key · Please run /login", "auth"],
  ["Login expired · Please run /login", "auth"],
  ["Failed to authenticate. API Error: 401 OAuth access token has been revoked.", "auth"],
  ["Claude exited with code 1 during SDK initialization: No conversation found with session ID: 1f2e", "session-lost"],
  ["Claude produced no output for 20 s during SDK initialization (process still running)", "launch-stalled"],
  ["Grok did not finish session/new within 120 s (its last stderr output was 31 s ago)", "launch-stalled"],
  ["This agent is signed in as a@example.com, not b@example.com, the account this session started with. Nothing was sent. Sign b@example.com in again in Settings › Accounts, or choose the account it is signed in as.", "wrong-account"],
  ["Something entirely new went wrong", "unknown"],
  ["", "unknown"],
]

for (const [text, kind] of cases)
  assert.equal(classifyProviderText(text).kind, kind, `"${text.slice(0, 60)}" → ${kind}`)

assert.equal(classifyProviderFailure('API Error: 401 {"error":{"type":"some_new_error"}}', "Claude", { kind: "unknown", source: "provider-error" }).kind, "auth", "unlisted provider JSON must retain the ordinary 401 sign-in verdict")
assert.equal(classifyStartFailure('API Error: 401 {"error":{"type":"some_new_error"}}', true, { kind: "unknown", source: "provider-error" }), "auth", "startup uses the same fallback")
assert.equal(classifyProviderFailure("unrecognised failure", "Claude", { kind: "unknown", source: "provider-error" }).kind, "unknown", "fallback does not invent a cause when the text has none")

for (const text of Object.values(NATIVE_VERIFICATION_REASONS)) {
  assert.equal(classifyProviderFailure(text, undefined, { kind: "unknown", source: "provider-error" }).kind, "launch-stalled", "only legacy stored prose uses the exact host refusal matcher")
  assert.notEqual(providerTextEvidence(text).kind, "rate-limited")
}

// A specific fault wins over the broad HTTP family it could also trip: a
// rejected transcript arrives as a 400 invalid_request_error.
assert.equal(
  classifyProviderText("400 invalid_request_error: reasoning encrypted_content was not issued to this caller").kind,
  "transcript-rejected"
)
// A context overflow that mentions "request too large" is still context, not capacity.
assert.equal(classifyProviderText("413 request too large: too many tokens").kind, "context-exhausted")

// Only the transient kinds offer Send again, and a keychain's: sent again, macOS asks again.
const retriable = new Set(PROVIDER_FAILURE_KINDS.filter((kind) => describeProviderFailure(kind).retriable))
assert.deepEqual([...retriable].sort(), ["keychain-denied", "keychain-locked", "launch-stalled", "network", "out-of-memory", "provider-unavailable", "rate-limited", "unknown"])
for (const kind of PROVIDER_FAILURE_KINDS) {
  const described = describeProviderFailure(kind, "OpenCode")
  assert.equal(described.kind, kind)
  assert.ok(described.title.length > 0 && described.guidance.length > 0, kind)
  assert.ok(!/The provider/.test(described.title), `${kind} names the provider it was given`)
}
assert.match(describeProviderFailure("transcript-rejected", "OpenCode").guidance, /Continue with history goes on in a new OpenCode session handed this whole conversation/)

// A start that failed for no classifiable reason while reopening is Mako's
// failure to resume; a recognisable cause keeps its own kind either way.
assert.equal(classifyStartFailure("weird driver text", true), "resume-failed")
assert.equal(classifyStartFailure("weird driver text", false), "unknown")
assert.equal(classifyStartFailure("401 Unauthorized", true, providerTextEvidence("401 Unauthorized")), "auth")
assert.equal(classifyStartFailure(reconnectRefusal({ kind: "held", by: "Mako (dev)" }), true), "resume-failed")
assert.equal(classifyStartFailure(reconnectRefusal(undefined), true), "resume-failed")

// A session its harness lost goes on with the conversation; Mako's own refusals to reopen stay `resume-failed`.
assert.equal(classifyStartFailure("Session not found: 3f1c", true, providerTextEvidence("Session not found: 3f1c")), "session-lost")
assert.match(describeProviderFailure("session-lost", "Antigravity").guidance, /Antigravity can't find it\. Continue with history goes on in a new Antigravity session/)
assert.equal(goesOnWithHistory("session-lost"), true)
assert.equal(goesOnWithHistory("transcript-rejected"), true)
assert.equal(goesOnWithHistory("resume-failed"), false, "a session Mako refused to reopen (held, live elsewhere) isn't lost")
// Older builds don't know `session-lost`: a journal and a gateway keep it as `resume-failed`, the exact kind beside it.
assert.deepEqual(savedFailure("session-lost"), { failure: "resume-failed", exactFailure: "session-lost" })
assert.deepEqual(readStoredFailure({ failure: "resume-failed", exactFailure: "session-lost" }), { failure: "session-lost" })
const sent = JSON.parse(olderReadable(JSON.stringify({ requests: [{ id: "r1", failure: "session-lost", failureEvidence: providerTextEvidence("Session not found") }] })))
assert.deepEqual(sent.requests[0], { id: "r1", failure: "resume-failed", exactFailure: "session-lost", failureEvidence: { kind: "unknown", source: "provider-error", exact: { kind: "session-lost", source: "provider-text" } } })

console.log(`Provider failure classification: ${cases.length} texts, priority, retriability and start failures passed`)

assert.equal(classifyStartFailure("Codex app-server sent an oversized JSON-RPC message", true, providerTextEvidence("Codex app-server sent an oversized JSON-RPC message")), "transport-limit")
assert.doesNotMatch(describeProviderFailure("resume-failed").guidance, /process.*open/)
