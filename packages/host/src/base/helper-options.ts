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
