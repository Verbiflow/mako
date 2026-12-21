/*
 * The build lane at a call's gate (`BuildLane` in `conversations/build-lane.ts`): a build or test run an agent starts
 * from its shell waits there for room on the machine, at most `BUILD_WAIT_MOST_MS`. Each harness's way into the gate
 * says how long its hook may be held, so the wait always ends before the harness gives up on the hook. In front of the
 * lane, any command waits while the machine is out of memory (`MemoryHold` in `conversations/memory-hold.ts`), and one
 * whose wait ends with memory still short is refused.
 */

/** The longest a build waits for a slot before it runs anyway. */
export const BUILD_WAIT_MOST_MS = 3 * 60_000

/**
 * A shell call's hook timeout, in seconds, where its harness lets Mako set one: the wait's bound, and room after it
 * for the checkpoint hold that may follow (`CALL_GATE_HOLD_MS`) and the answer.
 */
export const BUILD_HOOK_SECONDS = BUILD_WAIT_MOST_MS / 1000 + 20

/**
 * The query a command hook adds to the gate's address to say how long it may be held for a build: `?wait=180000`. A
 * hook that doesn't say may be held no longer than the checkpoint's hold, and its build runs at once.
 */
export const BUILD_WAIT_PARAM = "wait"

/** The gate's address for a hook that waits for a build slot: `base` with the wait it may be held for. */
export function buildWaitUrl(base: string): string {
  return `${base}?${BUILD_WAIT_PARAM}=${BUILD_WAIT_MOST_MS}`
}

/** How long a gate's request may be held for a build, from its address: 0 where the hook didn't say. */
export function buildWaitOf(url: string | undefined): number {
  const query = url?.split("?", 2)[1]
  const said = Number(new URLSearchParams(query ?? "").get(BUILD_WAIT_PARAM))
  return Number.isFinite(said) && said > 0 ? Math.min(said, BUILD_WAIT_MOST_MS) : 0
}

/** How a build call went past the lane, and how long it waited. */
export type BuildPass =
  /** Not a build: it went as before. */
  | { kind: "not-build" }
  /** Its conversation already holds a slot: a nested or parallel build of the same call tree. */
  | { kind: "held" }
  /** Memory had room for it, at once or once a slot freed. */
  | { kind: "room"; waitedMs: number }
  /** It waited as long as it could and runs anyway. */
  | { kind: "bound"; waitedMs: number }
  /** The machine is out of memory and stayed so for as long as it could wait (`MemoryHold`): it doesn't run, and `reason` is for its agent. */
  | { kind: "refused"; waitedMs: number; reason: string }
  /** Its call was cancelled while it waited: it never runs, and holds nothing. */
  | { kind: "cancelled"; waitedMs: number }

/** A call's way past the build lane, as every harness's gate takes it. */
export interface BuildGate {
  /**
   * Resolves once `command`, run in `conversation`, may run, or with a `refused` pass where it must not: at once unless
   * it's a build that memory has no room for, else once a slot frees or `budgetMs` passes; and, whatever the command,
   * not while the machine is out of memory. A `signal` that aborts lets it go without taking a slot.
   */
  enter(conversation: string, command: string, budgetMs: number, signal?: AbortSignal): Promise<BuildPass>
  /** A shell call of `conversation` ended: a build's slot frees. Anything else is ignored. */
  ended(conversation: string, command: string): void
}

/** A build waiting for a slot in one conversation, or any command waiting for memory, as its row says it (`build-wait`). */
export interface BuildWait {
  conversation: string
  command: string
  since: number
  /** When it runs anyway, or is refused where it waits for memory. */
  until: number
  /** Builds running now on this machine: the agents' and the app checks'. */
  running: number
  /** It waits for the machine to have memory again (`MemoryHold`), not for a build's slot. */
  memory?: true
}
