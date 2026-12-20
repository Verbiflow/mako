/**
 * Process warnings Node drops in the host by their code (`--disable-warning`),
 * each one a check a dependency makes of how Mako calls it, which Mako has
 * proven doesn't hold for that use. Every other warning still prints to the
 * host's output. Both ways the host starts pass them: `hostCommand`, and the
 * `mako-host` program's own first line (`scripts/test-host-node.ts` holds the
 * two equal).
 */
export const DISABLED_HOST_WARNINGS = [
  {
    code: "CLAUDE_SDK_CAN_USE_TOOL_SHADOWED",
    why: "The Agent SDK warns that canUseTool won't be invoked whenever a query starts in bypassPermissions, from the launch options alone. Claude Code still asks it for AskUserQuestion, and for ExitPlanMode once the session is in Plan, and a session's mode can change after launch: Mako's questions and plan approvals reach the person in full access (scripts/test-full-access-questions-live.ts).",
  },
] as const

/**
 * How far the host's heap grows past what's live before it's collected. Left to itself V8 lets it run on: with a limit
 * of 4 GB and no pressure, a host with 130 MB of conversations sat at 2.7 GB, then held its loop 4.7 s. This leaves the
 * limit alone, so a burst can still reach it and can't run the host out of memory, as a lower limit could.
 */
export const HOST_HEAP_GROWTH = "--heap-growing-percent=30"

/**
 * How large the host's young generation may grow: each of its two halves 16 MB. Left to itself V8 grows them to 64 MB
 * each as the host allocates, and keeps them: a host at rest after a day of 5,336 sessions and 8 Fins at work held
 * 128 MB of young generation with 4 MB in it. A scavenge then comes every 16 MB allocated rather than every 64, each
 * as quick, since what it copies is what's live, not what's allocated. V8 takes the flag over a worker's own
 * `maxYoungGenerationSizeMb`, so the host clears it once its own heap is made (`releaseWorkerYoungGenerations`) and
 * each worker names its size (`workerLimits`).
 */
export const HOST_YOUNG_GENERATION = "--max-semi-space-size=16"

/**
 * A helper process's young generation (the watcher child, the git helper): each half 2 MB. The watcher child reads
 * `ps`'s whole table per ask (336 KB for 954 processes) and sends it on, and at V8's own sizes its young generation
 * grew to some 160 MB holding next to nothing: 240 MB of footprint after half an hour at 300 worktrees. At 2 MB its
 * heap stays near 20 MB, for some 15% more of the little CPU it uses.
 */
export const HELPER_YOUNG_GENERATION = "--max-semi-space-size=2"

/** Node's options for a helper the host forks from `entry`: under tsx the host's own come first, for its loader. */
export function helperExecArgv(entry: string): string[] {
  return [...(entry.endsWith(".ts") ? process.execArgv : []), HELPER_YOUNG_GENERATION]
}

/** Node's options for the host process, before its program. */
export const HOST_NODE_OPTIONS: readonly string[] = [...DISABLED_HOST_WARNINGS.map(({ code }) => `--disable-warning=${code}`), HOST_HEAP_GROWTH, HOST_YOUNG_GENERATION]
