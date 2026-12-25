/**
 * What the seal (`harness-seal.mjs`) leaves an entry point that needs it, by the entry point's file name: a variable
 * the top would otherwise take out, kept for that entry point's whole tree. Only GitHub's and ssh's, for scripts that
 * push or fetch on purpose; never a harness's or a model provider's, and never through `MAKO_REAL_MODELS`. A harness
 * those scripts start still runs in a home of its own.
 */
const GIT_REMOTES = ["GH_TOKEN", "GITHUB_TOKEN", "SSH_AUTH_SOCK"]

const PASSES = new Map(
  [
    "prove-cloud-moves",
    "prove-commit-attribution",
    "prove-continue-mac",
    "prove-device-follow",
    "prove-device-reach",
    "prove-fix-checks",
    "prove-loose-ends-github",
    "prove-worktree-target-live",
    "scorecard-sync",
    "test-codex-gate-live",
  ].map((entry) => [entry, GIT_REMOTES]),
)

/** The variables the seal keeps for the script `entry` runs, by its file's name. */
export function passesFor(entry) {
  const name = (entry ?? "").split(/[\\/]/).pop().replace(/\.[cm]?[jt]s$/, "")
  return new Set(PASSES.get(name) ?? [])
}
