/**
 * Why a provider that isn't hibernated stays up, for the diagnostics readout: the first reason found, in the order
 * the host checks them (`LiveHibernation.holdOf`).
 *
 * An active one's work: `turn` (a turn runs), `background-tasks` (the provider's own count), `native-agents` (its
 * subagents or tasks), `goal`, `queued` (a message waits or is being delivered), `changing` (opening, a transfer).
 *
 * A protected one's hold, which keeps it out of the warm limit and its idle window: `no-record` (no turn wrote a
 * record to resume from yet), `not-resumable` (its harness doesn't resume, or it has no connection), `changing` (a
 * start, wake, close, checkpoint, rewind, mode or account change, sign-in or arrival), `continuing` (an automatic
 * continue or goal), `waiting-on-person` (a permission, ask or question open), `approval-answer` (an answer on its way
 * to the harness), `action` (a pending action), `queued`, `watcher` (a watcher it armed, Claude's Monitor),
 * `composing` (the person is writing to it), `fins-at-work` (its Fins work, wait or ask), `watched` (a window shows it,
 * focused), `watched-elsewhere` (another device or reader follows it), `workspace-busy` (a move or checkout refresh), `owner-check`, `storage-fault`,
 * `cannot-resume` (the session ledger can't take it back), `host-stopping`.
 *
 * A warm one: `idle`, until its idle window ends (`hibernatesAt`) or the warm limit lets it go.
 */
export type ProviderHold =
  | "turn" | "background-tasks" | "native-agents" | "goal" | "queued" | "changing"
  | "no-record" | "not-resumable" | "continuing" | "waiting-on-person" | "approval-answer" | "action" | "watcher"
  | "composing" | "fins-at-work" | "watched" | "watched-elsewhere" | "workspace-busy" | "owner-check" | "storage-fault" | "cannot-resume"
  | "host-stopping"
  | "idle"

export interface ProviderResidencyEntry {
  conversationId: string
  provider: string
  title: string
  state:
    | "active"
    | "warm"
    | "protected"
    | "hibernated"
    | "disconnected"
  /** Why it stays up; absent once hibernated or disconnected. */
  hold?: ProviderHold
  /** Since when it has rested without a turn (`Resident.idleSince`), while it does. */
  idleSince?: number
  /** A warm one's end of its idle window, when its timer is set. */
  hibernatesAt?: number
  /**
   * What the session runs besides a turn, for the diagnostics readout:
   * the provider's own count, and each active roster entry with the native
   * messages it was read from. Absent when nothing runs.
   */
  work?: {
    /** The provider's level count (`backgroundTasks`). */
    level: number
    entries: {
      nativeId: string
      work: string
      title: string
      state: string
      ambient: boolean
      source?: string
      startedAt?: number
    }[]
  }
}

export interface ProviderResidencySnapshot {
  entries: ProviderResidencyEntry[]
  active: number
  warm: number
  protected: number
  hibernated: number
  disconnected: number
  warmLimit: number
  idleMs: number
  /** Harnesses here whose providers rest warm for a window of their own (`ProviderLiveDriver.idleWindow`), by id. */
  idleWindows?: Record<string, number>
  memory: ConversationMemory
}

/** The conversations the host holds in memory; see `ResidencyBudget`. */
export interface ConversationMemory {
  loaded: number
  /** Let go this host life; each loads again when something reads it. */
  unloaded: number
  /** What `loaded` weighs, by `liveContentWeight`. */
  bytes: number
  /** The part of `bytes` that is running or waiting and cannot go. */
  pinnedBytes: number
  budget: number
  /** Who read conversations in from disk this host life, most first: the work that was running (`HostWork.current`). */
  loads: { by: string; count: number }[]
  /** The largest conversations in memory, with who read each in. */
  held: { conversation: string; title?: string; bytes: number; pinned: boolean; by?: string }[]
}
