import type { ProposedPlan } from "@mako/sessions/content"
import type { TranscriptEvent } from "@mako/sessions/events"
import type { ToolIdentity } from "@mako/sessions/tool-identity"
import type { MediaCandidate } from "@mako/sessions/turn-media"
import type { ChildTranscript } from "@mako/sessions/children"
import type { ReplyPhase } from "@mako/sessions/entries"
import type {
  AttachmentContent,
  Entry,
  RecordRef,
  ToolDetail,
} from "@mako/sessions"

/**
 * Cross-harness threads, straight from @mako/sessions: every coding-agent
 * session on the machine, whichever app wrote it, in one shape.
 */
import type { MessageAnchor } from "./message-anchor.js"
import type { ExecutionContext } from "./execution-context.js"

export type {
  Entry,
  Harness,
  Thread,
  ThreadOrigin,
  ThreadPage,
  ThreadRef,
  TurnUsage,
} from "@mako/sessions"

/** How referenced conversations cross the host boundary. */
export interface ThreadContextOptions {
  /**
   * Bring the session's child agents too, each as a context of its own linked
   * to the session and the call that started it (`ThreadChildContext`).
   */
  children?: boolean
}

/**
 * One child agent of a referenced session: its link (the session, the tool
 * call that started it, its own native id) and how much of it this Mac
 * holds, with its transcript prepared the way the session's is. A missing
 * child carries no context, so it reads as unavailable, never as empty.
 */
export interface ThreadChildContext {
  child: ChildTranscript
  context?: ThreadFileContext
}

/** A conversation written down as a transcript file (`buildTranscript` in `@mako/sessions`). */
export interface ThreadFileContext {
  kind: "file"
  /** The transcript.md, with its payload files beside it. */
  file: string
  /** What the turn that hands it over says beside the person's request (`transcriptNote`): where it is and how to read it. */
  note: string
  title?: string
  harness: string
  /** How many turns it carries. */
  turns: number
  /** The sha256 its folder is named by. */
  digest: string
  /** What the history itself is missing; the transcript leaves nothing out. */
  losses: string[]
  /** With `children`: the session's child agents, in the order they started. */
  children?: ThreadChildContext[]
}

/** One headless run of a thread's own CLI, keyed by the thread's path. */
export interface ThreadRunState {
  path: string
  harness: string
  status: "running" | "done" | "failed" | "stopped"
  error?: string
  /** Public facts for this headless launch; absent in older events. */
  executionContext?: ExecutionContext
  /** Settings asked for that the harness's command line can't carry, so this reply runs without them ("effort"). */
  dropped?: string[]
}

export type ThinkingLevel =
  "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"

export const THINKING_LEVELS: ThinkingLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]

export type ChatRole = "user" | "assistant" | "tool" | "system"

export type Block =
  | ProposedPlan
  /** `phase`: what the harness says the reply is (`ReplyPhase`), where it says. */
  | { type: "text"; text: string; phase?: ReplyPhase }
  | { type: "thinking"; thinking: string }
  | {
      type: "toolCall"
      id?: string
      name?: string
      /** ACP's kind for the call (`edit`, `execute`), when the harness speaks ACP. */
      kind?: string
      /** What the call is, resolved where the harness is known; `pairTools` resolves it otherwise. */
      tool?: ToolIdentity
      arguments?: unknown
      /** When the host first saw the call, on its clock: a live call's, so calls that ran at once can be told apart from calls in turn. */
      at?: number
    }
  | {
      type: "toolResult"
      id?: string
      name?: string
      text: string
      isError?: boolean
      isCanceled?: boolean
      /** The turn ended while the call ran, so it never returned; `text` says how. Not the call's failure. */
      isCutOff?: boolean
      /** How its command exited, as its harness reported beside the answer (the call's command effect). */
      exitCode?: number
      /** The folder its command ran in, as its harness reported beside the answer (the call's command effect). */
      cwd?: string
      streaming?: boolean
      /** When the host first saw the call finished, on the same clock as its call's `at`. */
      endedAt?: number
      attachments?: AttachmentContent[]
      details?: ToolDetail[]
      /** The media the call produced or showed (`callMedia`); the exchange's shelf merges them. */
      media?: MediaCandidate[]
      /**
       * Set when `text` is only the head of the output: the full length and
       * which saved entry holds the rest (`threadEntry`).
       */
      rest?: ToolContentRest
    }
  | AttachmentContent

export type BlockType = Block["type"]

export type ToolContentRest =
  | { length: number; entry: string }
  | { length: number; live: { token: string; at: import("./live-history.js").LiveHistoryAddress } }

export interface ChatMessage {
  /** Stable identity of a host-owned prompt, including optimistic presentation. */
  requestId?: string
  /** Additional user instruction belonging to an existing exchange. */
  steeringFor?: string
  id: string
  role: ChatRole
  blocks: Block[]
  timestamp?: number
  model?: string
  provider?: string
  error?: string
  /** A supplied failure verdict, never inferred from this message's prose by the renderer. */
  failure?: import("./provider-failure.js").ProviderFailureKind
  toolName?: string
  toolCallId?: string
  isError?: boolean
  /** Set only on the in-flight assistant message. */
  streaming?: boolean
  /** Where this message lives in a provider's store; what a fork or rewind names. */
  anchor?: MessageAnchor
  /** A system message that opens a turn the provider started itself; its text is the provider's cause. */
  opensTurn?: boolean
  /** A system message drawn as a transcript marker; its text is `eventText(note)`. */
  note?: TranscriptEvent
  /** The entries this message drew, in order, and the session whose records they name: what "Show original" opens. */
  origin?: MessageOrigin
}

export interface MessageOrigin {
  /** The session whose records the entries name; absent for a live conversation's own blocks, which name only stream frames. */
  path?: string
  entries: OriginEntry[]
}

/**
 * One entry behind a message: what it is, the record it names (none for an
 * entry an earlier build kept), and the stream frames Mako recorded it
 * from. An entry of a live conversation has its address there, by which
 * its host reads both from the view the window holds now.
 */
export interface OriginEntry {
  /** Absent only for a live block the harness gave no id. */
  id?: string
  type: Entry["type"]
  /** A call's name, an unread record's kind. */
  label?: string
  record?: RecordRef
  stream?: RecordRef
  at?: import("./live-history.js").LiveHistoryAddress
}

/**
 * One session entry, flat.
 *
 * Deliberately not nested. The engine stores a session as a parent-linked chain, so a
 * nested shape is exactly as deep as the session is long — 334 levels for 345
 * entries — and Electron's contextBridge refuses to clone anything past 1000.
 * A flat list with `parentId` carries the same information with no ceiling and
 * a smaller payload, and the renderer indexes it once.
 */
export interface TreeNode {
  id: string
  parentId: string | null
  type: string
  label?: string
  timestamp?: string
  preview: string
  role?: ChatRole
  /** True when this node sits on the path from a root to the live leaf. */
  onPath?: boolean
  childIds: string[]
}

export interface SessionSummary {
  path: string
  id: string
  cwd: string
  name?: string
  created: string
  modified: string
  messageCount: number
  firstMessage: string
}

export interface ModelCost {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface ModelInfo {
  provider: string
  id: string
  name: string
  reasoning: boolean
  /** Levels this exact model actually supports, in ascending order. */
  thinkingLevels: ThinkingLevel[]
  contextWindow: number
  maxTokens: number
  input: ("text" | "image")[]
  cost: ModelCost
}

export interface ContextUsage {
  tokens: number | null
  contextWindow: number
  percent: number | null
}

export interface TokenStats {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
}

/** Everything cheap enough to re-send on any state change. */
export interface SessionMeta {
  sessionId: string
  sessionFile?: string
  sessionName?: string
  cwd: string
  leafId: string | null
  model?: ModelInfo
  thinkingLevel: ThinkingLevel
  /** Levels the *current* model supports. Always includes "off". */
  thinkingLevels: ThinkingLevel[]
  isStreaming: boolean
  isIdle: boolean
  isCompacting: boolean
  isRetrying: boolean
  isBashRunning: boolean
  autoCompaction: boolean
  queued: { steering: string[]; followUp: string[] }
  cost: number
  tokens: TokenStats
  context?: ContextUsage
  messageCount: number
}

/** Full snapshot — sent on boot and whenever the branch/session is replaced. */
export interface SessionState {
  meta: SessionMeta
  messages: ChatMessage[]
  tree: TreeNode[]
}
