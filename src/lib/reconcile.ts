import type { Block, ChatMessage, MessageOrigin, OriginEntry } from "@/lib/types"

/**
 * Keep message identity stable across host re-serializations.
 *
 * The host rebuilds the whole message array whenever a turn ends or a tool
 * returns, so every object arrives new. `Turn` is memoized on identity, which
 * means without this step a single tool result re-renders — and re-parses the
 * markdown of — every turn in the session.
 *
 * Reconciling by content lets the unchanged tail of a long conversation keep
 * its previous objects and skip rendering entirely. The comparison is
 * deliberately structural rather than a general deep equality or hash. Text
 * is compared directly so in-place provider rewrites cannot preserve stale
 * output merely because the replacement has the same length.
 *
 * What a block carries from its entry (a call's arguments, a result's
 * attachments and details, where a message's entries are recorded) is the same
 * object while the entry is: only an entry read again, a new object saying
 * perhaps the same, is serialized to compare. Projected whole, a long
 * conversation once serialized every call's arguments twice over.
 *
 * A message that changed keeps the blocks that didn't, so a reply that gained
 * a paragraph hands back the same calls above it. Both reuses ask the same
 * comparisons, one for every field a message and each kind of block has
 * (`comparing`): a field added to one fails to compile until it says
 * how it's compared, so neither can keep a message whose new field changed.
 */
export function reconcileMessages(
  previous: ChatMessage[],
  next: ChatMessage[]
): ChatMessage[] {
  if (previous.length === 0) return next

  const byId = new Map(previous.map((message) => [message.id, message]))
  let reused = 0
  const out = next.map((message) => {
    const old = byId.get(message.id)
    if (old && sameMessage(old, message)) {
      reused += 1
      return old
    }
    return old ? keepingBlocks(old, message) : message
  })

  // Nothing was reusable (a compaction, a branch switch): take the new array
  // wholesale rather than handing back a copy with identical contents.
  if (
    out.length === previous.length &&
    out.every((message, index) => message === previous[index])
  )
    return previous
  return reused === 0 ? next : out
}

/** `next` with each block `old` held at the same place saying the same, as `old`'s. */
function keepingBlocks(old: ChatMessage, next: ChatMessage): ChatMessage {
  let kept = 0
  const blocks = next.blocks.map((block, index) => {
    const held = old.blocks[index]
    if (!held || held === block || !sameBlock(held, block)) return block
    kept += 1
    return held
  })
  return kept ? { ...next, blocks } : next
}

/** Whether two values say the same in one of their fields, read by its name. */
type SameIn<Value> = (a: Value, b: Value) => boolean

/** One comparison for each field of `Value`, optional ones included. */
type Comparisons<Value> = { [Key in keyof Required<Value>]-?: SameIn<Value> }

/**
 * The comparison its fields' comparisons make, asked in the order they're given, made once. Each reads its own field by
 * name, so it is as quick as the comparison written out: reconciling runs on every update, and a field read by a key
 * held in a variable cost a projection half as much again. A field is compared by its value: a drawing gives an entry
 * the same fields each time, and `sameExact` tells a key set to nothing from one left out in what a field holds.
 */
function comparing<Value>(comparisons: Comparisons<Value>): SameIn<Value> {
  const compares = Object.values<SameIn<Value>>(comparisons)
  return (a, b) => {
    for (let index = 0; index < compares.length; index++) if (!compares[index]!(a, b)) return false
    return true
  }
}

/**
 * The same plain value both ways a projection is compared, `isDeepStrictEqual` and its JSON: the same object, or the
 * same own keys in the same order each saying the same, and otherwise `Object.is`, so `0` and `-0` differ. What a block
 * carries from its entry is the same object while the entry is, so only an entry read again is walked. Its JSON would
 * have read a key set to nothing as one left out, and `-0` as `0`, and kept the old value where a fresh projection has
 * the new one.
 */
export function sameExact<Value>(a: Value, b: Value): boolean {
  if (Object.is(a, b)) return true
  if (a == null || b == null || Object(a) !== a || Object(b) !== b || Array.isArray(a) !== Array.isArray(b)) return false
  const left = Object.keys(a)
  const right = Object.keys(b)
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index++) {
    const key = left[index]!
    // SAFETY: `key` is one of `a`'s own keys, and the same key at the same place is one of `b`'s.
    if (key !== right[index] || !sameExact(a[key as keyof Value], b[key as keyof Value])) return false
  }
  return true
}

const sameOriginEntry = comparing<OriginEntry>({
  id: (a, b) => a.id === b.id,
  type: (a, b) => a.type === b.type,
  label: (a, b) => a.label === b.label,
  record: (a, b) => sameExact(a.record, b.record),
  stream: (a, b) => sameExact(a.stream, b.stream),
  at: (a, b) => sameExact(a.at, b.at),
})

/** What "Show original" reads: a merge that adds an entry's stream frames changes it. */
const sameOrigin = comparing<MessageOrigin>({
  path: (a, b) => a.path === b.path,
  entries: (a, b) =>
    a.entries.length === b.entries.length && a.entries.every((entry, index) => entry === b.entries[index] || sameOriginEntry(entry, b.entries[index]!)),
})

/** A message's fields, the ones read at once before what has to be walked. */
const sameMessageFields = comparing<ChatMessage>({
  id: (a, b) => a.id === b.id,
  role: (a, b) => a.role === b.role,
  requestId: (a, b) => a.requestId === b.requestId,
  steeringFor: (a, b) => a.steeringFor === b.steeringFor,
  timestamp: (a, b) => Object.is(a.timestamp, b.timestamp),
  model: (a, b) => a.model === b.model,
  provider: (a, b) => a.provider === b.provider,
  error: (a, b) => a.error === b.error,
  failure: (a, b) => a.failure === b.failure,
  toolName: (a, b) => a.toolName === b.toolName,
  toolCallId: (a, b) => a.toolCallId === b.toolCallId,
  isError: (a, b) => a.isError === b.isError,
  streaming: (a, b) => a.streaming === b.streaming,
  opensTurn: (a, b) => a.opensTurn === b.opensTurn,
  anchor: (a, b) => sameExact(a.anchor, b.anchor),
  note: (a, b) => sameExact(a.note, b.note),
  origin: (a, b) => a.origin === b.origin || (a.origin !== undefined && b.origin !== undefined && sameOrigin(a.origin, b.origin)),
  blocks: (a, b) => a.blocks.length === b.blocks.length && a.blocks.every((block, index) => sameBlock(block, b.blocks[index]!)),
})

type BlockOf<Type extends Block["type"]> = Extract<Block, { type: Type }>

/*
 * One table per kind of block: a single one over the union would see only the fields every kind has. Each kind's type
 * is the same on both sides once `sameBlock` has matched them.
 */
const sameProposedPlan = comparing<BlockOf<"proposed-plan">>({
  type: () => true,
  id: (a, b) => a.id === b.id,
  status: (a, b) => a.status === b.status,
  truncated: (a, b) => a.truncated === b.truncated,
  text: (a, b) => a.text === b.text,
})
const sameText = comparing<BlockOf<"text">>({
  type: () => true,
  phase: (a, b) => a.phase === b.phase,
  text: (a, b) => a.text === b.text,
})
const sameThinking = comparing<BlockOf<"thinking">>({
  type: () => true,
  thinking: (a, b) => a.thinking === b.thinking,
})
const sameAttachment = comparing<BlockOf<"attachment">>({
  type: () => true,
  id: (a, b) => a.id === b.id,
  name: (a, b) => a.name === b.name,
  mimeType: (a, b) => a.mimeType === b.mimeType,
  source: (a, b) => sameExact(a.source, b.source),
})
const sameToolCall = comparing<BlockOf<"toolCall">>({
  type: () => true,
  id: (a, b) => a.id === b.id,
  name: (a, b) => a.name === b.name,
  kind: (a, b) => a.kind === b.kind,
  at: (a, b) => Object.is(a.at, b.at),
  tool: (a, b) => sameExact(a.tool, b.tool),
  arguments: (a, b) => sameExact(a.arguments, b.arguments),
})
const sameToolResult = comparing<BlockOf<"toolResult">>({
  type: () => true,
  id: (a, b) => a.id === b.id,
  name: (a, b) => a.name === b.name,
  isError: (a, b) => a.isError === b.isError,
  isCanceled: (a, b) => a.isCanceled === b.isCanceled,
  isCutOff: (a, b) => a.isCutOff === b.isCutOff,
  exitCode: (a, b) => Object.is(a.exitCode, b.exitCode),
  cwd: (a, b) => a.cwd === b.cwd,
  streaming: (a, b) => a.streaming === b.streaming,
  endedAt: (a, b) => Object.is(a.endedAt, b.endedAt),
  text: (a, b) => a.text === b.text,
  attachments: (a, b) => sameExact(a.attachments, b.attachments),
  details: (a, b) => sameExact(a.details, b.details),
  media: (a, b) => sameExact(a.media, b.media),
  rest: (a, b) => sameExact(a.rest, b.rest),
})

function sameMessage(a: ChatMessage, b: ChatMessage): boolean {
  if (a.id !== b.id) return false
  return a === b || sameMessageFields(a, b)
}

function sameBlock(a: Block, b: Block): boolean {
  if (a === b) return true
  switch (a.type) {
    case "proposed-plan":
      return b.type === a.type && sameProposedPlan(a, b)
    case "text":
      return b.type === a.type && sameText(a, b)
    case "thinking":
      return b.type === a.type && sameThinking(a, b)
    case "attachment":
      return b.type === a.type && sameAttachment(a, b)
    case "toolCall":
      return b.type === a.type && sameToolCall(a, b)
    case "toolResult":
      return b.type === a.type && sameToolResult(a, b)
    default:
      return a satisfies never
  }
}
