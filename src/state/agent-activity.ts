import type { Entry } from "@mako/sessions/entries"
import { isTurnStart, liveToolFinished } from "@mako/sessions/live-content"
import { entryToolIdentity } from "@/lib/tools"
import { toolKindActivity, type ToolKind } from "@mako/sessions/tool-identity"
import type { NativeActivity } from "@/lib/types"
import type { WorktreeStep } from "@mako/host/contracts/thread-worktrees"
import type { CloudStartStep } from "@mako/host/contracts/cloud-threads"

export type AgentActivityKind = "working" | "connecting" | "reasoning" | "searching" | "executing" | "editing" | "responding" | "waiting" | "failed" | "complete" | "idle"

export interface AgentActivity {
  kind: AgentActivityKind
  label: string
  /** Quieter words after the label. */
  detail?: string
  /**
   * Set when the provider itself reported what the turn is doing, rather
   * than Mako reading it from output: host epoch ms it began, and the row
   * counts up from it. Primitive fields keep the activity `shallowEqual`.
   */
  since?: number
  /** Host epoch ms of the provider's next attempt; the row counts down to it. */
  retryAt?: number
}

/**
 * How long a running turn goes without output before it reads as quiet.
 * Models reason silently and tools run long, so a quiet turn is reported,
 * never ended or sent again.
 */
export const QUIET_AFTER_MS = 60_000

const WORKTREE_STEPS = {
  checkout: "Checking out files",
  carry: "Copying files from your folder",
} satisfies Record<WorktreeStep, string>

/**
 * What a starting conversation's row says, in words about the person's project and harness: a cloud Thread's
 * project coming up (its machine and its copy of the repository), Mako's copy of the harness coming down (`copy`, its
 * runtime row while that installs, with how far it got), then the harness starting, as a local one's does.
 */
export function startLabel(harnessName: string | undefined, cloudStep?: { step: CloudStartStep; project: string }, copy?: { progress?: number }): string {
  if (cloudStep?.step === "preparing") return `Getting ${cloudStep.project} ready`
  if (cloudStep?.step === "bringing") return "Bringing your changes"
  if (copy) return `Getting ${harnessName ?? "the agent"} ready…${copy.progress === undefined ? "" : ` ${copy.progress}%`}`
  return harnessName ? `Starting ${harnessName}` : "Starting"
}

/** A harness's runtime row as `startLabel` reads it: its copy coming down, or undefined when none is. */
export function copyComing(row: { phase?: string; progress?: number } | undefined): { progress?: number } | undefined {
  return row?.phase === "installing" ? { ...row.progress !== undefined && { progress: row.progress } } : undefined
}

/** A conversation as `switchLabel` reads it: its harness, and the switches it has asked for. */
interface Switching {
  session: { harness: string }
  control?: { transfers: readonly { input: { provider: string }; state: { kind: string } }[] }
}

/**
 * What a conversation going on to another harness says while it waits for that, "Switching to Codex", whatever the
 * harness it leaves is doing meanwhile; undefined when no such switch is under way.
 */
export function switchLabel(live: Switching, harnessName: (harness: string) => string | undefined): string | undefined {
  const to = live.control?.transfers.findLast((transfer) => (transfer.state.kind === "queued" || transfer.state.kind === "preparing") && transfer.input.provider !== live.session.harness)
  return to && `Switching to ${harnessName(to.input.provider) ?? to.input.provider}`
}

/**
 * What a running step is doing, as the verb its live row sweeps: "Running"
 * a command, "Reading" a file. What it acts on follows in the row's own
 * words, as the step's row would show it.
 */
const LIVE_VERBS = {
  shell: "Running",
  "shell-output": "Reading output",
  "shell-input": "Typing into",
  "shell-stop": "Stopping",
  read: "Reading",
  edit: "Editing",
  write: "Writing",
  delete: "Deleting",
  move: "Moving",
  list: "Listing",
  search: "Searching",
  find: "Finding",
  "web-fetch": "Fetching",
  "web-search": "Searching the web",
  code: "Running a script",
  computer: "Using",
  agent: "Running an agent",
  "agent-message": "Messaging an agent",
  "agent-wait": "Waiting for an agent",
  agents: "Checking agents",
  todo: "Updating the plan",
  plan: "Planning",
  "plan-exit": "Proposing a plan",
  question: "Asking",
  review: "Reviewing",
  "tool-search": "Finding a tool",
  skill: "Using",
  mcp: "Using",
  mode: "Switching mode",
  think: "Thinking",
  image: "Generating an image",
  wait: "Waiting",
  other: "Using",
} as const satisfies Record<ToolKind, string>

export function liveVerb(kind: ToolKind): string {
  return LIVE_VERBS[kind]
}

export function agentActivity({ blocks, waiting, connecting, starting, switching, makingWorktree = false, worktreeStep, preparing, checkingOwner = false, switchingAccount = false, quietForMs = 0, native, harness }: { blocks: readonly Entry[]; waiting: boolean; connecting: boolean; /** What a start says while `connecting`. */ starting?: string; /** A switch to another harness under way (`switchLabel`): said over the start and the send it waits on. */ switching?: string; makingWorktree?: boolean; worktreeStep?: WorktreeStep; preparing: boolean; /** The message being sent waits, and has a while, for this Mac to hear its account (`LiveRequest.ownerCheck`). */ checkingOwner?: boolean; switchingAccount?: boolean; quietForMs?: number; native?: NativeActivity; harness?: string }): AgentActivity {
  if (waiting) return { kind: "waiting", label: "Waiting for your approval" }
  if (connecting) return { kind: "connecting", label: makingWorktree ? WORKTREE_STEPS[worktreeStep ?? "checkout"] : (switching ?? starting ?? "Starting") }
  if (switchingAccount) return { kind: "waiting", label: "Waiting to switch account" }
  if (preparing) return { kind: "connecting", label: checkingOwner ? "Checking with your account" : (switching ?? "Sending") }
  if (native) return nativeAgentActivity(native)
  const quiet = quietForMs >= QUIET_AFTER_MS ? `No output for ${quietDuration(quietForMs)}` : undefined
  const tool = pendingTool(blocks)
  if (tool) {
    const identity = entryToolIdentity(tool, harness)
    const label = identity.running ?? (!identity.target ? identity.label : identity.kind === "shell" ? identity.target : `${identity.label} · ${identity.target}`)
    return { kind: toolKindActivity(identity.kind), label: quiet ? `${quiet} · ${label}` : label }
  }
  const last = blocks.at(-1)
  if (last?.type === "thinking" && last.text.length > 0) return { kind: "reasoning", label: quiet ?? "Reasoning" }
  if (last?.type === "text" && last.text.length > 0) return quiet ? { kind: "working", label: quiet } : { kind: "responding", label: "Responding" }
  return { kind: "working", label: quiet ?? "Working" }
}

/**
 * The call still running in the turn at the end: read back only to that turn's prompt, since an earlier turn's call is
 * never still running, and reading back through a long conversation's every block was much of what a batch cost.
 */
function pendingTool(blocks: readonly Entry[]): Extract<Entry, { type: "tool" }> | undefined {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]!
    if (block.type === "tool" && !block.unfinished && !liveToolFinished(block.status)) return block
    // A steer lands inside the running turn; any other prompt began the turn.
    if (isTurnStart(block)) return undefined
  }
  return undefined
}

function nativeAgentActivity(activity: NativeActivity): AgentActivity {
  switch (activity.kind) {
    case "compacting":
      return { kind: "working", label: "Compacting context", detail: "Making room to continue", since: activity.since }
    case "retrying": {
      const attempt = activity.attempt
        ? activity.maxAttempts ? `attempt ${activity.attempt} of ${activity.maxAttempts}` : `attempt ${activity.attempt}`
        : undefined
      const detail = [attempt, activity.reason].filter(Boolean).join(" · ") || undefined
      return { kind: "working", label: "Retrying", detail, since: activity.since, retryAt: activity.retryAt }
    }
    case "waiting":
      return { kind: "working", label: activity.label, since: activity.since }
  }
}

/** How long a turn has gone without output, at the minute: "3m", "1h 5m". */
export function quietDuration(milliseconds: number): string {
  const minutes = Math.floor(milliseconds / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
}
