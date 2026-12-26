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
 * (`sameMessageFields`, `sameBlock`), so neither can keep a message whose
 * field changed.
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

/*
 * One comparison per type, each field read by name in turn, cheapest first. Written out, each is a function V8 inlines
 * where it's called: as tables of closures called in a loop, every field cost a call it couldn't inline, and the
 * projection of a recorded stream half as much again as main's. That each compares every field its type has is held by
 * test-incremental-projection's tables of edits, typed by these types: a field added fails to compile there until it
 * has an edit, and the edit fails there until the field is compared here.
 */
function sameOriginEntry(a: OriginEntry, b: OriginEntry): boolean {
  return a.id === b.id && a.type === b.type && a.label === b.label &&
    sameExact(a.record, b.record) && sameExact(a.stream, b.stream) && sameExact(a.at, b.at)
}

/** What "Show original" reads: a merge that adds an entry's stream frames changes it. */
function sameOrigin(a: MessageOrigin, b: MessageOrigin): boolean {
  return a.path === b.path && a.entries.length === b.entries.length &&
    a.entries.every((entry, index) => entry === b.entries[index] || sameOriginEntry(entry, b.entries[index]!))
}

/** A message's fields, the ones read at once before what has to be walked. */
function sameMessageFields(a: ChatMessage, b: ChatMessage): boolean {
  return a.id === b.id && a.role === b.role && a.requestId === b.requestId && a.steeringFor === b.steeringFor &&
    Object.is(a.timestamp, b.timestamp) && a.model === b.model && a.provider === b.provider && a.error === b.error &&
    a.failure === b.failure && a.toolName === b.toolName && a.toolCallId === b.toolCallId && a.isError === b.isError &&
    a.streaming === b.streaming && a.opensTurn === b.opensTurn && sameExact(a.anchor, b.anchor) && sameExact(a.note, b.note) &&
    (a.origin === b.origin || (a.origin !== undefined && b.origin !== undefined && sameOrigin(a.origin, b.origin))) &&
    a.blocks.length === b.blocks.length && a.blocks.every((block, index) => sameBlock(block, b.blocks[index]!))
}

type BlockOf<Type extends Block["type"]> = Extract<Block, { type: Type }>

/* One per kind of block. Each kind's type is the same on both sides once `sameBlock` has matched them. */
function sameProposedPlan(a: BlockOf<"proposed-plan">, b: BlockOf<"proposed-plan">): boolean {
  return a.id === b.id && a.status === b.status && a.truncated === b.truncated && a.text === b.text
}
function sameText(a: BlockOf<"text">, b: BlockOf<"text">): boolean {
  return a.phase === b.phase && a.text === b.text
}
function sameThinking(a: BlockOf<"thinking">, b: BlockOf<"thinking">): boolean {
  return a.thinking === b.thinking
}
function sameAttachment(a: BlockOf<"attachment">, b: BlockOf<"attachment">): boolean {
  return a.id === b.id && a.name === b.name && a.mimeType === b.mimeType && sameExact(a.source, b.source)
}
function sameToolCall(a: BlockOf<"toolCall">, b: BlockOf<"toolCall">): boolean {
  return a.id === b.id && a.name === b.name && a.kind === b.kind && Object.is(a.at, b.at) &&
    sameExact(a.tool, b.tool) && sameExact(a.arguments, b.arguments)
}
function sameToolResult(a: BlockOf<"toolResult">, b: BlockOf<"toolResult">): boolean {
  return a.id === b.id && a.name === b.name && a.isError === b.isError && a.isCanceled === b.isCanceled &&
    a.isCutOff === b.isCutOff && Object.is(a.exitCode, b.exitCode) && a.cwd === b.cwd && a.streaming === b.streaming &&
    Object.is(a.endedAt, b.endedAt) && a.text === b.text && sameExact(a.attachments, b.attachments) &&
    sameExact(a.details, b.details) && sameExact(a.media, b.media) && sameExact(a.rest, b.rest)
}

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
