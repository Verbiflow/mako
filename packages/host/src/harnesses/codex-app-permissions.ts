import { randomUUID } from "node:crypto"
import type { ApprovalSubmission, NativeApprovalIdentity } from "../contracts/approval-response.js"
import type { CodexApprovalCall, CodexApprovalChoice } from "./codex/permission-observer.js"
import { booleanValue, boundedText, isString, objectValue, stringValue, type JsonRpcId } from "../base/json-values.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import type { LiveInputQuestion, LivePermissionRequest, LivePermissionResponse } from "../contracts/providers-acp.js"
import type { LiveDriverEvent } from "../contracts/live-conversations.js"
import { hostWarn } from "../base/host-log.js"
import { adapters } from "./heavy.js"

type CommandDecision =
  | "accept"
  | "acceptForSession"
  | "decline"
  | "cancel"
  | { acceptWithExecpolicyAmendment: JsonObject }
  | { applyNetworkPolicyAmendment: JsonObject }

type UserInputQuestion = {
  id: string
  header: string
  question: string
  isOther: boolean
  isSecret: boolean
  options: Array<{ label: string; description: string }> | null
}

type ServerRequestParams = {
  "item/commandExecution/requestApproval": {
    threadId: string
    turnId: string
    itemId: string
    command?: string | null
    cwd?: string | null
    reason?: string | null
    availableDecisions?: CommandDecision[] | null
  }
  "item/fileChange/requestApproval": {
    threadId: string
    turnId: string
    itemId: string
    reason?: string | null
    grantRoot?: string | null
  }
  "item/tool/requestUserInput": {
    threadId: string
    turnId: string
    itemId: string
    questions: UserInputQuestion[]
    isBlocking: boolean
  }
  "item/permissions/requestApproval": {
    threadId: string
    turnId: string
    itemId: string
    cwd: string
    reason: string | null
    permissions: JsonObject
  }
  "mcpServer/elicitation/request": {
    threadId: string
    turnId: string | null
    serverName: string
    mode: "form" | "openai/form" | "url"
    approvalConfirmation: boolean
    /** The remembered approvals Codex offers for an MCP tool call: this session, and every future call. */
    persist: ("session" | "always")[]
    message: string
    /** A form's fields, as MCP's `requestedSchema` names them. */
    requestedSchema?: JsonObject
    /** The page a `url` request asks the person to open. */
    url?: string
  }
}

type ServerRequestResults = {
  "item/commandExecution/requestApproval": { decision: CommandDecision }
  "item/fileChange/requestApproval": {
    decision: "accept" | "acceptForSession" | "decline" | "cancel"
  }
  "item/tool/requestUserInput": {
    answers: Record<string, { answers: string[] }>
  }
  "item/permissions/requestApproval": {
    permissions: JsonObject
    scope: "turn" | "session"
  }
  "mcpServer/elicitation/request": {
    action: "accept" | "decline" | "cancel"
    content: JsonObject | null
    _meta: { persist: "session" | "always" } | null
  }
}

type ServerRequestMethod = keyof ServerRequestParams
type ServerRequestResult = ServerRequestResults[ServerRequestMethod]
type PermissionChoice<R> = {
  optionId: string
  name: string
  kind?: string
  result: R
}

export type PendingServerRequest<
  M extends ServerRequestMethod = ServerRequestMethod,
> = {
  method: M
  observationId: string
  native?: NativeApprovalIdentity
  answered?: boolean
  rpcId: JsonRpcId
  turnId: string | null
  choices: Map<string, ServerRequestResults[M]>
  cancel: ServerRequestResults[M]
  /** What a form's answers send, or undefined when they don't answer it. */
  answer?: (answers: Record<string, string[]>) => ServerRequestResults[M] | undefined
}

export interface PermissionContext {
  id: string
  serverRequests: Map<string, PendingServerRequest>
}

export interface PermissionCallbacks<C extends PermissionContext> {
  identify?(context: C, call: CodexApprovalCall, choices: readonly CodexApprovalChoice[]): NativeApprovalIdentity | undefined
  submitted?(context: C, identity: NativeApprovalIdentity | undefined, response: LivePermissionResponse): void
  emit(context: C, event: LiveDriverEvent): void
  sendResult(context: C, id: JsonRpcId, result: ServerRequestResult): boolean
  sendError(context: C, id: JsonRpcId, code: number, message: string): void
}

export function handleServerRequest<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId,
  method: string,
  params: JsonObject
): void {
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const parsed = parseCommandApproval(params)
      if (parsed) requestCommandApproval(context, callbacks, id, parsed)
      else invalidRequest(context, callbacks, id)
      return
    }
    case "item/fileChange/requestApproval": {
      const parsed = parseFileApproval(params)
      if (parsed) requestFileApproval(context, callbacks, id, parsed)
      else invalidRequest(context, callbacks, id)
      return
    }
    case "item/tool/requestUserInput": {
      const parsed = parseUserInput(params)
      if (parsed) requestUserInput(context, callbacks, id, parsed)
      else invalidRequest(context, callbacks, id)
      return
    }
    case "item/permissions/requestApproval": {
      const parsed = parsePermissions(params)
      if (parsed) requestPermissions(context, callbacks, id, parsed)
      else invalidRequest(context, callbacks, id)
      return
    }
    case "mcpServer/elicitation/request": {
      const parsed = parseMcpElicitation(params)
      if (parsed) requestMcpElicitation(context, callbacks, id, parsed)
      else invalidRequest(context, callbacks, id)
      return
    }
    default:
      callbacks.sendError(
        context,
        id,
        -32601,
        `Unsupported server request: ${method}`
      )
  }
}

export function resolvePermission<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  requestId: string,
  response: LivePermissionResponse
): ApprovalSubmission {
  const pending = context.serverRequests.get(requestId)
  if (!pending || pending.answered) return { kind: "not-submitted", pending: false, reason: "request-ended" }
  let result: ServerRequestResult | undefined
  if (response.kind === "answers") result = pending.answer?.(response.answers)
  else if (response.kind === "choice") {
    result = response.optionId === null ? pending.cancel : pending.choices.get(response.optionId)
  }
  // Validation has not written anything. Keep the native question answerable.
  if (result === undefined) return { kind: "not-submitted", pending: true, reason: "invalid-answer" }
  pending.answered = true
  callbacks.submitted?.(context, pending.native, response)
  return callbacks.sendResult(context, pending.rpcId, result)
    ? { kind: "submitted", source: "transport-write" }
    : { kind: "uncertain", reason: "The answer could not be confirmed as written to the agent connection." }
}

function validatedAnswers(
  candidate: Record<string, string[]>,
  questionIds: Set<string>
): Record<string, { answers: string[] }> | null {
  const answers: Record<string, { answers: string[] }> = {}
  for (const [id, values] of Object.entries(candidate)) {
    if (
      !questionIds.has(id) ||
      !Array.isArray(values) ||
      values.length === 0 ||
      values.some((value) => value.length > 10_000)
    )
      return null
    answers[id] = { answers: values }
  }
  return Object.keys(answers).length === questionIds.size ? answers : null
}

export function resolveServerRequest<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId
): void {
  const requestId = String(id)
  const pending = context.serverRequests.get(requestId)
  if (!pending) return
  context.serverRequests.delete(requestId)
  callbacks.emit(context, { type: "live-permission-ended", id: context.id, requestId,
    observationId: pending.observationId, source: "native-resolution" })
}

export function clearTurnServerRequests(
  context: PermissionContext,
  turnId: string
): void {
  for (const [key, request] of context.serverRequests) {
    if (request.turnId === turnId) context.serverRequests.delete(key)
  }
}

function invalidRequest<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId
): void {
  callbacks.sendError(context, id, -32602, "Invalid server request params")
}

function requestCommandApproval<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId,
  params: ServerRequestParams["item/commandExecution/requestApproval"]
): void {
  const defaultDecisions: CommandDecision[] = [
    "accept",
    "acceptForSession",
    "decline",
    "cancel",
  ]
  const decisions = params.availableDecisions?.length
    ? params.availableDecisions
    : defaultDecisions
  const choices = decisions.map(
    (decision, index): PermissionChoice<{ decision: CommandDecision }> => ({
      optionId: `decision:${index}`,
      name: decisionName(decision),
      kind: decisionKind(decision),
      result: { decision },
    })
  )
  const title =
    params.command || params.reason || "Codex wants to run a command"
  registerServerRequest(
    context,
    callbacks,
    id,
    "item/commandExecution/requestApproval",
    params.turnId,
    title,
    "execute",
    choices,
    { decision: "cancel" },
    undefined,
    () => callbacks.identify?.(context, params, choices)
  )
}

function requestFileApproval<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId,
  params: ServerRequestParams["item/fileChange/requestApproval"]
): void {
  const choices: Array<
    PermissionChoice<ServerRequestResults["item/fileChange/requestApproval"]>
  > = [
    {
      optionId: "accept",
      name: "Allow once",
      kind: "allow_once",
      result: { decision: "accept" },
    },
    {
      optionId: "acceptForSession",
      name: "Allow for session",
      kind: "allow_always",
      result: { decision: "acceptForSession" },
    },
    {
      optionId: "decline",
      name: "Deny",
      kind: "reject_once",
      result: { decision: "decline" },
    },
    {
      optionId: "cancel",
      name: "Deny and stop",
      kind: "reject_always",
      result: { decision: "cancel" },
    },
  ]
  const title =
    params.reason ||
    (params.grantRoot
      ? `Allow changes under ${params.grantRoot}`
      : "Codex wants to change files")
  registerServerRequest(
    context,
    callbacks,
    id,
    "item/fileChange/requestApproval",
    params.turnId,
    title,
    "edit",
    choices,
    { decision: "cancel" },
    undefined,
    () => callbacks.identify?.(context, params, choices)
  )
}

function requestUserInput<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId,
  params: ServerRequestParams["item/tool/requestUserInput"]
): void {
  const choices: Array<
    PermissionChoice<ServerRequestResults["item/tool/requestUserInput"]>
  > = []
  const title =
    params.questions.map((question) => question.question).join(" / ") ||
    "Codex needs input"
  const questionIds = new Set(params.questions.map((question) => question.id))
  registerServerRequest(
    context,
    callbacks,
    id,
    "item/tool/requestUserInput",
    params.turnId,
    title,
    "other",
    choices,
    { answers: {} },
    {
      questions: params.questions.map((question) => ({
        id: question.id,
        header: question.header,
        question: question.question,
        isSecret: question.isSecret,
        allowOther: question.isOther,
        options: question.options ?? [],
      })),
      answer: (candidate) => {
        const answers = validatedAnswers(candidate, questionIds)
        return answers ? { answers } : undefined
      },
    }
  )
}

function requestPermissions<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId,
  params: ServerRequestParams["item/permissions/requestApproval"]
): void {
  const choices: Array<
    PermissionChoice<ServerRequestResults["item/permissions/requestApproval"]>
  > = [
    {
      optionId: "turn",
      name: "Allow once",
      kind: "allow_once",
      result: { permissions: params.permissions, scope: "turn" },
    },
    {
      optionId: "session",
      name: "Allow for session",
      kind: "allow_always",
      result: { permissions: params.permissions, scope: "session" },
    },
    {
      optionId: "deny",
      name: "Deny",
      kind: "reject_once",
      result: { permissions: {}, scope: "turn" },
    },
  ]
  registerServerRequest(
    context,
    callbacks,
    id,
    "item/permissions/requestApproval",
    params.turnId,
    params.reason || "Codex requests additional permissions",
    "execute",
    choices,
    { permissions: {}, scope: "turn" }
  )
}

function requestMcpElicitation<C extends PermissionContext>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  id: JsonRpcId,
  params: ServerRequestParams["mcpServer/elicitation/request"]
): void {
  type Result = ServerRequestResults["mcpServer/elicitation/request"]
  const decline: PermissionChoice<Result> = { optionId: "decline", name: "Decline", kind: "reject_once", result: { action: "decline", content: null, _meta: null } }
  const cancel: PermissionChoice<Result> = { optionId: "cancel", name: "Cancel", kind: "reject_always", result: { action: "cancel", content: null, _meta: null } }
  const title = `${params.serverName}: ${params.message}`
  const register = (choices: PermissionChoice<Result>[], extra?: RequestExtra<Result>) =>
    registerServerRequest(context, callbacks, id, "mcpServer/elicitation/request", params.turnId, title, "fetch", choices, cancel.result, extra)
  if (params.approvalConfirmation) {
    // Codex keeps a remembered answer itself, from `_meta.persist`: in memory
    // for the session, or as the tool's `approval_mode = "approve"` in the
    // config that declares its server. Only the ones it offered are offered.
    const remembered: PermissionChoice<Result>[] = [
      { optionId: "accept", name: "Allow once", kind: "allow_once", result: { action: "accept", content: {}, _meta: null } },
    ]
    if (params.persist.includes("session"))
      remembered.push({ optionId: "acceptForSession", name: "Allow for this session", kind: "allow_always", result: { action: "accept", content: {}, _meta: { persist: "session" } } })
    if (params.persist.includes("always"))
      remembered.push({ optionId: "acceptAlways", name: "Always allow this tool", kind: "allow_always", result: { action: "accept", content: {}, _meta: { persist: "always" } } })
    register([...remembered, decline, cancel])
    return
  }
  // A page to open (a sign-in, a payment): accepting is the person's consent to open it, which the card does as they choose.
  if (params.mode === "url" && params.url) {
    register([{ optionId: "open", name: "Open link", kind: "allow_once", result: { action: "accept", content: null, _meta: null } }, decline, cancel], { link: { url: params.url, opens: "open" } })
    return
  }
  const properties = objectValue(params.requestedSchema?.properties)
  if (!properties || !Object.keys(properties).length) {
    register([decline, cancel])
    return
  }
  // Fields to fill: asked as questions, as Claude's and ACP's forms are; one Mako can't ask leaves Decline and Cancel.
  const required = new Set(Array.isArray(params.requestedSchema?.required) ? params.requestedSchema.required.filter(isString) : [])
  void adapters.acpElicitation.load("Codex elicitation").then(({ elicitationContent, elicitationForm }) => {
    // SAFETY: MCP's `requestedSchema` properties; `elicitationForm` asks only the shapes it recognizes and refuses the rest.
    const form = elicitationForm(properties as Parameters<typeof elicitationForm>[0], required)
    if (!form) return register([decline, cancel])
    register([], {
      questions: form.questions,
      answer: (answers) => {
        const content = elicitationContent(form.questions, answers, form.others)
        return content ? { action: "accept", content, _meta: null } : undefined
      },
      dismissed: decline.result,
    })
  }, (error: Error) => {
    hostWarn("codex", "an MCP form couldn't be read; it can only be declined", { error: error.message })
    register([decline, cancel])
  })
}

/** What a request asks beyond its choices: a form's questions and what their answers send, or a page to open. */
interface RequestExtra<R> {
  questions?: LiveInputQuestion[]
  answer?: (answers: Record<string, string[]>) => R | undefined
  /** What a dismissed form sends, where that isn't the request's cancel. */
  dismissed?: R
  link?: NonNullable<LivePermissionRequest["link"]>
}

function registerServerRequest<
  C extends PermissionContext,
  M extends ServerRequestMethod,
>(
  context: C,
  callbacks: PermissionCallbacks<C>,
  rpcId: JsonRpcId,
  method: M,
  turnId: string | null,
  title: string,
  kind: string,
  choices: Array<PermissionChoice<ServerRequestResults[M]>>,
  cancel: ServerRequestResults[M],
  extra: RequestExtra<ServerRequestResults[M]> = {},
  identify?: () => NativeApprovalIdentity | undefined
): void {
  const requestId = String(rpcId)
  if (context.serverRequests.has(requestId)) {
    callbacks.sendError(context, rpcId, -32600, "Duplicate server request id")
    return
  }
  const pending: PendingServerRequest<M> = {
    method,
    observationId: randomUUID(),
    native: identify?.(),
    rpcId,
    turnId,
    choices: new Map(choices.map((choice) => [choice.optionId, choice.result])),
    cancel: extra.dismissed ?? cancel,
    ...extra.answer && { answer: extra.answer },
  }
  context.serverRequests.set(requestId, pending)
  const request: LivePermissionRequest = {
    id: requestId,
    observationId: pending.observationId,
    native: pending.native,
    sessionId: context.id,
    title: boundedText(title, 1000),
    kind,
    options: choices.map(({ optionId, name, kind: optionKind }) => ({
      optionId,
      name,
      kind: optionKind,
    })),
    ...extra.questions && { questions: extra.questions },
    ...extra.link && { link: extra.link },
  }
  callbacks.emit(context, { type: "live-permission", request })
}

function decisionName(decision: CommandDecision): string {
  if (decision === "accept") return "Allow once"
  if (decision === "acceptForSession") return "Allow for session"
  if (decision === "decline") return "Deny"
  if (decision === "cancel") return "Deny and stop"
  if ("acceptWithExecpolicyAmendment" in decision)
    return "Allow matching commands"
  return "Apply network rule"
}

function decisionKind(decision: CommandDecision): string {
  if (decision === "accept") return "allow_once"
  if (decision === "decline") return "reject_once"
  if (decision === "cancel") return "reject_always"
  return "allow_always"
}

function parseCommandApproval(
  params: JsonObject
): ServerRequestParams["item/commandExecution/requestApproval"] | null {
  const base = parseItemRequest(params)
  if (!base) return null
  const command = optionalNullableString(params.command)
  const cwd = optionalNullableString(params.cwd)
  const reason = optionalNullableString(params.reason)
  const availableDecisions = optionalNullableArray(
    params.availableDecisions,
    parseCommandDecision
  )
  if (
    !command.valid ||
    !cwd.valid ||
    !reason.valid ||
    !availableDecisions.valid
  )
    return null
  const result: ServerRequestParams["item/commandExecution/requestApproval"] =
    base
  if (command.value !== undefined) result.command = command.value
  if (cwd.value !== undefined) result.cwd = cwd.value
  if (reason.value !== undefined) result.reason = reason.value
  if (availableDecisions.value !== undefined)
    result.availableDecisions = availableDecisions.value
  return result
}

function parseFileApproval(
  params: JsonObject
): ServerRequestParams["item/fileChange/requestApproval"] | null {
  const base = parseItemRequest(params)
  const reason = optionalNullableString(params.reason)
  const grantRoot = optionalNullableString(params.grantRoot)
  if (!base || !reason.valid || !grantRoot.valid) return null
  const result: ServerRequestParams["item/fileChange/requestApproval"] = base
  if (reason.value !== undefined) result.reason = reason.value
  if (grantRoot.value !== undefined) result.grantRoot = grantRoot.value
  return result
}

function parseUserInput(
  params: JsonObject
): ServerRequestParams["item/tool/requestUserInput"] | null {
  const base = parseItemRequest(params)
  const questions = parseArray(params.questions, parseQuestion)
  const isBlocking = booleanValue(params.isBlocking)
  return base && questions && isBlocking !== undefined
    ? { ...base, questions, isBlocking }
    : null
}

function parsePermissions(
  params: JsonObject
): ServerRequestParams["item/permissions/requestApproval"] | null {
  const base = parseItemRequest(params)
  const cwd = stringValue(params.cwd)
  const reason = nullableString(params.reason)
  const permissions = objectValue(params.permissions)
  return base && cwd !== undefined && reason.valid && permissions
    ? { ...base, cwd, reason: reason.value, permissions }
    : null
}

function parseMcpElicitation(
  params: JsonObject
): ServerRequestParams["mcpServer/elicitation/request"] | null {
  const threadId = stringValue(params.threadId)
  const turnId = nullableString(params.turnId)
  const serverName = stringValue(params.serverName)
  const message = stringValue(params.message)
  const mode = stringValue(params.mode)
  if (
    threadId === undefined ||
    !turnId.valid ||
    serverName === undefined ||
    message === undefined ||
    (mode !== "form" && mode !== "openai/form" && mode !== "url")
  )
    return null
  const schema = objectValue(params.requestedSchema)
  const properties = objectValue(schema?.properties)
  const meta = objectValue(params._meta) ?? objectValue(params.meta)
  const approvalConfirmation =
    mode === "form" &&
    meta?.codex_approval_kind === "mcp_tool_call" &&
    schema?.type === "object" &&
    Object.keys(schema).every((key) =>
      [
        "type",
        "properties",
        "required",
        "title",
        "description",
        "$schema",
        "additionalProperties",
      ].includes(key)
    ) &&
    properties !== undefined &&
    properties !== null &&
    Object.keys(properties).length === 0 &&
    (schema.required === undefined ||
      (Array.isArray(schema.required) && schema.required.length === 0))
  const offered = Array.isArray(meta?.persist) ? meta.persist : [meta?.persist]
  const persist = approvalConfirmation
    ? (["session", "always"] as const).filter((scope) => offered.includes(scope))
    : []
  const url = mode === "url" ? stringValue(params.url) : undefined
  if (mode === "url" && (!url || !/^https?:\/\//i.test(url))) return null
  return {
    threadId,
    turnId: turnId.value,
    serverName,
    mode,
    message,
    approvalConfirmation,
    persist,
    ...schema && { requestedSchema: schema },
    ...url && { url },
  }
}

function parseItemRequest(
  params: JsonObject
): { threadId: string; turnId: string; itemId: string } | null {
  const threadId = stringValue(params.threadId)
  const turnId = stringValue(params.turnId)
  const itemId = stringValue(params.itemId)
  return threadId !== undefined && turnId !== undefined && itemId !== undefined
    ? { threadId, turnId, itemId }
    : null
}

function parseCommandDecision(value: JsonValue): CommandDecision | null {
  const scalar = stringValue(value)
  if (
    scalar === "accept" ||
    scalar === "acceptForSession" ||
    scalar === "decline" ||
    scalar === "cancel"
  )
    return scalar
  const root = objectValue(value)
  if (!root) return null
  const execpolicy = objectValue(root.acceptWithExecpolicyAmendment)
  if (execpolicy) return { acceptWithExecpolicyAmendment: execpolicy }
  const network = objectValue(root.applyNetworkPolicyAmendment)
  return network ? { applyNetworkPolicyAmendment: network } : null
}

function parseQuestion(value: JsonValue): UserInputQuestion | null {
  const root = objectValue(value)
  const id = stringValue(root?.id)
  const header = stringValue(root?.header)
  const question = stringValue(root?.question)
  const isOther = booleanValue(root?.isOther)
  const isSecret = booleanValue(root?.isSecret)
  const options = nullableArray(root?.options, parseQuestionOption)
  return root &&
    id !== undefined &&
    header !== undefined &&
    question !== undefined &&
    isOther !== undefined &&
    isSecret !== undefined &&
    options.valid
    ? { id, header, question, isOther, isSecret, options: options.value }
    : null
}

function parseQuestionOption(
  value: JsonValue
): { label: string; description: string } | null {
  const root = objectValue(value)
  const label = stringValue(root?.label)
  const description = stringValue(root?.description)
  return root && label !== undefined && description !== undefined
    ? { label, description }
    : null
}

type Parsed<T> = { valid: true; value: T } | { valid: false }

function parseArray<T>(
  value: JsonValue | undefined,
  parse: (entry: JsonValue) => T | null
): T[] | null {
  if (!Array.isArray(value)) return null
  const result: T[] = []
  for (const entry of value) {
    const parsed = parse(entry)
    if (parsed === null) return null
    result.push(parsed)
  }
  return result
}

function optionalNullableArray<T>(
  value: JsonValue | undefined,
  parse: (entry: JsonValue) => T | null
): Parsed<T[] | null | undefined> {
  if (value === undefined || value === null) return { valid: true, value }
  const parsed = parseArray(value, parse)
  return parsed ? { valid: true, value: parsed } : { valid: false }
}

function nullableArray<T>(
  value: JsonValue | undefined,
  parse: (entry: JsonValue) => T | null
): Parsed<T[] | null> {
  if (value === null) return { valid: true, value: null }
  const parsed = parseArray(value, parse)
  return parsed ? { valid: true, value: parsed } : { valid: false }
}

function optionalNullableString(
  value: JsonValue | undefined
): Parsed<string | null | undefined> {
  if (value === undefined || value === null) return { valid: true, value }
  const parsed = stringValue(value)
  return parsed === undefined
    ? { valid: false }
    : { valid: true, value: parsed }
}

function nullableString(value: JsonValue | undefined): Parsed<string | null> {
  if (value === null) return { valid: true, value: null }
  const parsed = stringValue(value)
  return parsed === undefined
    ? { valid: false }
    : { valid: true, value: parsed }
}
