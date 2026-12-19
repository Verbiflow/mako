import type { ThreadRef } from "@/lib/types"

/**
 * `?app=project-identity`: one project's Threads wherever they run, each under its one heading (`project-names.ts`).
 * `simulator` has its main checkout, a worktree this device has no record of (a folder named for its branch), a Git
 * worktree a harness made, and a Thread another device lists from its own checkout (added in `mock-bridge.ts`).
 * `platform` is a project folder of two repositories, with a Thread in the folder and one in a repository inside it;
 * `mako` is a clone of one of those repositories on its own, which stays its own project.
 */
export const PROJECT_IDENTITY_SCENE = "project-identity"

const home = "/Users/you"
export const SIMULATOR = `${home}/simulator`
export const SIMULATOR_ELSEWHERE = "C:\\Users\\someone\\.mako\\projects\\simulator"

/** Each folder's identity, as the host reads it from its Git files (`ProjectIdentities`). */
const IDENTITIES = new Map<string, string | null>([
  [SIMULATOR, "github.com/acme/simulator"],
  [`${home}/.mako/worktrees/simulator-6f5c/feat-interaction-lab`, "github.com/acme/simulator"],
  [`${home}/.codex/worktrees/a1b2/simulator`, "github.com/acme/simulator"],
  [`${home}/platform`, "github.com/acme/mako/.."],
  [`${home}/platform/mako-backend`, "github.com/acme/mako/.."],
  [`${home}/code/mako`, "github.com/acme/mako"],
  [home, null],
])

/** The identity the scene's host would say for `folder`; undefined for a folder it doesn't name. */
export function sceneIdentity(folder: string): string | null | undefined {
  return IDENTITIES.get(folder)
}

export function projectIdentityRefs(): ThreadRef[] {
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const ref = (id: string, cwd: string, title: string, minutes: number): ThreadRef => ({
    harness: "codex", nativeId: `pi-${id}`, path: `/mock/project-identity/${id}.jsonl`, cwd, title, updatedAt: at(minutes), startedAt: at(minutes + 30), bytes: 8_000,
  })
  return [
    ref("main", SIMULATOR, "Tune the contact solver", 12),
    ref("unmapped", `${home}/.mako/worktrees/simulator-6f5c/feat-interaction-lab`, "Review the interaction realism lab", 5),
    ref("outside", `${home}/.codex/worktrees/a1b2/simulator`, "Measure the contact trials", 40),
    ref("folder", `${home}/platform`, "Plan the platform release", 20),
    ref("member", `${home}/platform/mako-backend`, "Fix the gateway's retry", 25),
    ref("clone", `${home}/code/mako`, "Try the composer on its own", 60),
    ref("home", home, "Free up disk space", 90),
  ]
}
