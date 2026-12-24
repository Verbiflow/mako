import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { DatabaseSync } from "node:sqlite"
import { ClaudeApprovalObserver, claudeApprovalAnswerDigest, readClaudeApprovalDecisions } from "@mako/host/harnesses/claude/approval-observer"
import { DevinApprovalObserver, readDevinApprovalDecisions } from "@mako/host/harnesses/devin/approval-observer"
import { createDevinAcpSource } from "@mako/host/harnesses/devin/acp"
import { approvalAnswerDigest } from "@mako/host/harnesses/approval-evidence"
import { describeApprovalResponse, type NativeApprovalDecision } from "@mako/host/contracts/approval-response"
import type { LivePermissionRequest } from "@mako/host/contracts/providers-acp"
import type { SessionNotification, CreateElicitationRequest } from "@agentclientprotocol/sdk"
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { claudeCommandLifecycle } from "@mako/host/harnesses/claude/sdk-message-kinds"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)
const devinAcpSource = createDevinAcpSource(nativeStores)

const root = await mkdtemp(join(tmpdir(), "mako-question-evidence-"))
try {
  const decisions: NativeApprovalDecision[] = []
  const claude = new ClaudeApprovalObserver("session", [], d => decisions.push(d))
  const identity = claude.identify("tool-1")!
  const request: LivePermissionRequest = { id: "host", sessionId: "host", title: "Question", native: identity, options: [], questions: [{ id: "0", header: "Choice", question: "Which?", required: true, isSecret: false, allowOther: true, valueType: "string-array", options: [] }] }
  const answer = { kind: "answers" as const, answers: { "0": ["alpha, beta", "gamma"] } }
  const digest = claudeApprovalAnswerDigest(request, answer)!
  const message: SDKUserMessage = { type: "user", session_id: "session", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1" }] }, tool_use_result: { questions: [{ question: "Which?" }], answers: { "Which?": "alpha, beta, gamma" } } }
  const bad: SDKUserMessage[] = [ { ...message, session_id: "other" }, { ...message, parent_tool_use_id: "child" }, { ...message, tool_use_result: undefined }, { ...message, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "newer" }] } } ]
  for (const each of bad) claude.observe(each)
  assert.equal(decisions.length, 0)
  claude.observe(message)
  assert.equal(decisions[0].answerDigest, digest)
  assert.notEqual(digest, approvalAnswerDigest(answer), "compare provider encoding without guessing comma boundaries")
  // Two schemas that can only match one `type` meet every message Claude Code sends. A failed parse builds its whole
  // error first, 300 MB of peak footprint at 8 sessions, so a message of another kind is turned away on its `type`.
  const reading = (text: string) => {
    const read = new Set<string>()
    const message: SDKMessage = JSON.parse(text)
    for (const [key, value] of Object.entries(message)) Object.defineProperty(message, key, { enumerable: true, get: () => (read.add(key), value) })
    return { read, message }
  }
  const assistant = JSON.stringify({ type: "assistant", session_id: "session", parent_tool_use_id: null, command_uuid: "c", state: "queued", message: { role: "assistant", content: [{ type: "text", text: "x".repeat(4_096) }] } })
  const lifecycle = reading(assistant)
  assert.equal(claudeCommandLifecycle(lifecycle.message), undefined)
  assert.deepEqual([...lifecycle.read], ["type"], "another kind of message is turned away on its type, unread")
  const observed = reading(assistant)
  claude.observe(observed.message)
  assert.deepEqual([...observed.read], ["type"], "by the approval observer too")
  const queued = { type: "command_lifecycle", command_uuid: "c", state: "queued" }
  assert.deepEqual(claudeCommandLifecycle(reading(JSON.stringify(queued)).message), queued, "and the kind it's for still reads")
  const receipt = { id: randomUUID(), origin: { native: identity, nativeRequestId: "callback", bindingId: "binding", epoch: "epoch", generation: 1, connectionGeneration: 1 }, digest: approvalAnswerDigest(answer), nativeAnswerDigest: digest, createdAt: 1, state: { kind: "uncertain" as const, reason: "lost" }, nativeDecision: decisions[0] }
  assert.equal(describeApprovalResponse(receipt).title, "Agent recorded your answer")
  assert.equal(describeApprovalResponse({ ...receipt, nativeAnswerDigest: "0".repeat(64) }).title, "Agent recorded a different decision")
  const ambiguous = new ClaudeApprovalObserver("session", [identity, { ...identity, scope: randomUUID() }], d => decisions.push(d))
  assert.equal(ambiguous.identify("tool-1"), undefined)
  ambiguous.observe(message)
  assert.equal(decisions.length, 1)

  const path = join(root, "claude.jsonl")
  const call = { type: "assistant", sessionId: "session", uuid: "call", parentUuid: null, message: { content: [{ type: "tool_use", id: "tool-1", name: "AskUserQuestion" }] } }
  const result = { type: "user", sessionId: "session", uuid: "result", parentUuid: "call", message: message.message, toolUseResult: message.tool_use_result }
  const head = { type: "last-prompt", sessionId: "session", leafUuid: "result" }
  const write = (entries: unknown[], suffix = "") => writeFile(path, entries.map(e => JSON.stringify(e)).join("\n") + "\n" + suffix)
  await write([call, result, head])
  assert.equal((await readClaudeApprovalDecisions(path, "session", [identity]))[0].answerDigest, digest)
  assert.deepEqual(await readClaudeApprovalDecisions(path, "other", [identity]), [])
  await write([call, result, { ...head, leafUuid: "call" }])
  assert.deepEqual(await readClaudeApprovalDecisions(path, "session", [identity]), [], "discard results outside selected branch")
  await write([call, { ...result, isSidechain: true }, head])
  assert.deepEqual(await readClaudeApprovalDecisions(path, "session", [identity]), [])
  await write([call, result, head], '{"type":')
  assert.deepEqual(await readClaudeApprovalDecisions(path, "session", [identity]), [], "torn history is not complete evidence")
  await write([call, result, result, head])
  await assert.rejects(readClaudeApprovalDecisions(path, "session", [identity]), /repeats/)

  decisions.length = 0
  const devin = new DevinApprovalObserver(d => decisions.push(d), [])
  const question = { question: "Pick", header: "Choice", options: ["Alpha", "Beta"] }
  const questionCall = (toolCallId: string): SessionNotification => ({ sessionId: "session", update: { sessionUpdate: "tool_call", toolCallId, title: "Question", _meta: { "cognition.ai/inferenceToolName": "ask_user_question", "cognition.ai/questions": [question] } } })
  const notification = questionCall("call-1")
  const elicitation: CreateElicitationRequest = { mode: "form", sessionId: "session", message: "Pick", requestedSchema: { type: "object", properties: { q0: { type: "string", title: "Choice", description: "Pick", enum: ["Alpha", "Beta"] } }, required: ["q0"] } }
  devin.observe(notification)
  assert.equal(devin.identifyElicitation({ ...elicitation, sessionId: "other" }), undefined)
  const native = devin.identifyElicitation(elicitation)!
  assert.ok(native)
  assert.equal(devin.identifyElicitation(elicitation), undefined, "one occurrence cannot bind two forms")
  const update: SessionNotification = { sessionId: "session", update: { sessionUpdate: "tool_call_update", toolCallId: "call-1", _meta: { "cognition.ai/inferenceToolName": "ask_user_question", "cognition.ai/answers": [{ question_index: 0, selected_options: ["Beta"] }] } } }
  devin.observe({ ...update, sessionId: "other" })
  assert.equal(decisions.length, 0)
  devin.observe(update)
  assert.equal(decisions[0].identity, native)
  assert.equal(decisions[0].answerDigest, approvalAnswerDigest({ kind: "answers", answers: { q0: ["Beta"] } }))
  devin.observe(update)
  assert.equal(decisions.length, 1)
  const reconnected = new DevinApprovalObserver(d => decisions.push(d), [native])
  reconnected.observe(notification)
  assert.deepEqual(reconnected.identifyElicitation(elicitation), native, "reconnect must preserve an answered or uncertain native occurrence, not mint a fresh scope")
  reconnected.observe(update)
  assert.deepEqual(decisions.at(-1)?.identity, native, "recovered evidence addresses the original receipt")
  const reused = new DevinApprovalObserver(d => decisions.push(d), [native, { ...native, scope: randomUUID() }])
  reused.observe(notification)
  assert.equal(reused.identifyElicitation(elicitation), undefined, "ambiguous saved occurrences cannot be renamed as a fresh question")
  const beforeAmbiguousResult = decisions.length
  reused.observe(update)
  assert.equal(decisions.length, beforeAmbiguousResult, "ambiguous saved occurrences cannot confirm either receipt")
  const fresh = new DevinApprovalObserver(d => decisions.push(d), [native])
  fresh.observe(questionCall("newer-call"))
  const freshIdentity = fresh.identifyElicitation(elicitation)
  assert.ok(freshIdentity)
  assert.notEqual(freshIdentity.scope, native.scope, "same question text with a new native tool ID is a new question")
  const otherSession = new DevinApprovalObserver(d => decisions.push(d), [native])
  otherSession.observe(notification)
  otherSession.observe({ ...notification, sessionId: "other" })
  assert.deepEqual(otherSession.identifyElicitation(elicitation), native, "another session's identical tool ID cannot displace the saved question")
  const otherIdentity = otherSession.identifyElicitation({ ...elicitation, sessionId: "other" })
  assert.ok(otherIdentity)
  assert.notEqual(otherIdentity.scope, native.scope, "native tool IDs are session scoped")
  const launch = await devinAcpSource.launch({ appPath: root, execPath: process.execPath, cwd: root, resume: "session" })
  const prepared = await launch!.prepareApprovals!({ root, env: {}, previous: [native], publish: d => decisions.push(d) })
  prepared.observe!(notification)
  assert.deepEqual(prepared.identifyElicitation!(elicitation), native, "production ACP preparation forwards saved identities to its live observer")
  await prepared.dispose()
  devin.observe(questionCall("call-2"))
  devin.observe(questionCall("call-3"))
  assert.equal(devin.identifyElicitation(elicitation), undefined, "parallel identical forms cannot be guessed")

  const databasePath = join(root, "sessions.db"), db = new DatabaseSync(databasePath)
  db.exec("CREATE TABLE sessions(id TEXT, main_chain_id INTEGER, hidden INTEGER); CREATE TABLE message_nodes(session_id TEXT,node_id INTEGER,parent_node_id INTEGER,chat_message TEXT); INSERT INTO sessions VALUES('session',2,0)")
  const insert = db.prepare("INSERT INTO message_nodes VALUES('session',?,?,?)")
  insert.run(1, null, JSON.stringify({ role: "assistant", tool_calls: [{ id: "call-1", name: "ask_user_question" }] }))
  insert.run(2, 1, JSON.stringify({ role: "tool", tool_call_id: "call-1", metadata: { extensions: { "chisel/user_question_answers": { answers: [{ question_index: 0, selected: ["Beta"] }] } } } }))
  assert.equal(readDevinApprovalDecisions(nativeStores, databasePath + "#session", [native])[0].answerDigest, decisions[0].answerDigest)
  assert.deepEqual(readDevinApprovalDecisions(nativeStores, databasePath + "#other", [native]), [])
  assert.deepEqual(readDevinApprovalDecisions(nativeStores, databasePath + "#session", [native, { ...native, scope: randomUUID() }]), [])
  db.exec("UPDATE sessions SET main_chain_id=1")
  assert.deepEqual(readDevinApprovalDecisions(nativeStores, databasePath + "#session", [native]), [])
  db.exec("UPDATE sessions SET main_chain_id=2; UPDATE message_nodes SET parent_node_id=2 WHERE node_id=1")
  assert.throws(() => readDevinApprovalDecisions(nativeStores, databasePath + "#session", [native]), /cycle/)
  db.close()
  console.log("Provider question evidence: encoded answers, exact session/tool identity, ambiguous forms, selected branches, partial history and cycles passed")
} finally { await rm(root, { recursive: true, force: true }) }
