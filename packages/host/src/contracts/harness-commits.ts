/**
 * How a commit its agent makes names the harness. `signs`: the harness adds its own co-author trailer, under `name`,
 * which Mako only looks for so it never adds a second; otherwise Mako adds `Co-Authored-By: <name> <email>` with the
 * model (`git/commit-attribution.ts`).
 */
export type HarnessCommits =
  | { signs: true; name: string }
  | { signs: false; name: string; email: string }
