import type { CloudHistoryAnswer, CloudHistoryRequest, HistoryRow } from "@mako/host/contracts/cloud-history"
import type { ThreadRef } from "@/lib/types"

/**
 * `?app=project-identity`: one project's Threads wherever they run, each under its one heading (`project-names.ts`).
 * `simulator` has its main checkout, a worktree this device has no record of (a folder named for its branch), a Git
 * worktree a harness made, and a Thread another device lists from its own checkout (added in `mock-bridge.ts`).
 * `platform` is a project folder of two repositories, with a Thread in the folder and one in a repository inside it;
 * `mako` is a clone of one of those repositories on its own, which stays its own project. `tools` is only on another
 * device, in a worktree named for its branch. With `&cloud=signed-in&invited`, `docs` (cloned here once) and a
 * scratch folder have only Cloud copies of this device's older Threads, each under a heading of its own.
 *
 * With `&one-project`, one project folder the account recorded as `platform` instead: here in a folder named `mako`,
 * on Studio Mac in one named `platform`, with Threads there in its worktrees listed by the repository inside it and no
 * identity, and two cloud machines' folders named `mako` that are no part of it. It is one heading, `platform`.
 */
export const PROJECT_IDENTITY_SCENE = "project-identity"

/** Whether the scene is `&one-project`'s. */
export function oneProjectScene(): boolean {
  return new URLSearchParams(globalThis.location?.search).has("one-project")
}

const PLATFORM = "github.com/acme/mako/.."
/** The account's record of the project folder (`projects.folders`), by the name it was first seen in elsewhere. */
export const ONE_PROJECT_RECORDS = { [PLATFORM]: { members: ["github.com/acme/mako", "github.com/acme/mako-backend"], name: "platform", at: 1 } }

const home = "/Users/you"
export const SIMULATOR = `${home}/simulator`
export const SIMULATOR_ELSEWHERE = "C:\\Users\\someone\\.mako\\projects\\simulator"
const TOOLS_WORKTREE = "C:\\Users\\someone\\.mako\\worktrees\\tools-9f8e\\fix-login"

/** A Thread another device lists, with its project's identity where it says one; `own` gives it IDs of its own, past the fixture's. */
interface ElsewhereRow {
  cwd: string
  folder: string
  identity?: string
  title: string
  /** The device that lists it; Studio PC unless said. */
  device?: string
  own?: { conversation: string; nativeId: string; thread: string; session: string }
}

const own = (n: number) => ({ conversation: `pi-one-${n}`, nativeId: `019a0000-0000-7000-8000-00000000710${n}`, thread: `7101d000-8000-4000-8000-00000000000${n}`, session: `7101d000-8000-4000-8000-00000000001${n}` })
const STUDIO = "/Users/someone/platform"

/** `&one-project`'s Threads elsewhere: Studio Mac's of the project, and two cloud machines' of folders named `mako`. */
export const ONE_PROJECT_ROWS: readonly ElsewhereRow[] = [
  { cwd: "/Users/someone/.mako/worktrees/platform-1/fix-sync", folder: STUDIO, identity: PLATFORM, device: "Studio Mac", title: "Fix the sync retry", own: own(1) },
  { cwd: "/Users/someone/.mako/worktrees/platform-1/control-safety/mako", folder: `${STUDIO}/mako`, device: "Studio Mac", title: "Check the control safety", own: own(2) },
  { cwd: "/Users/someone/.mako/worktrees/platform-1/recording-polish/mako", folder: `${STUDIO}/mako`, device: "Studio Mac", title: "Polish the recording", own: own(3) },
  { cwd: "/home/node/work/acme/mako", folder: "/home/node/work/acme/mako", device: "a cloud machine", title: "Fix failing checks", own: own(4) },
  { cwd: "/Users/someone/.mako/worktrees/platform-1/capacity/mako", folder: "/Users/someone/.mako/worktrees/platform-1/capacity/mako", device: "a cloud machine", title: "Measure cloud capacity", own: own(5) },
]

export const ELSEWHERE_ROWS: readonly ElsewhereRow[] = [
  { cwd: `${SIMULATOR_ELSEWHERE}\\feat-measured-contact`, folder: SIMULATOR_ELSEWHERE, identity: "github.com/acme/simulator", title: "Validate the measured contact trials" },
  {
    cwd: TOOLS_WORKTREE, folder: TOOLS_WORKTREE, identity: "github.com/acme/tools", title: "Fix the login retry",
    own: { conversation: "pi-tools", nativeId: "019a0000-0000-7000-8000-00000000700d", thread: "7001d000-8000-4000-8000-000000000001", session: "7001d000-8000-4000-8000-000000000002" },
  },
]

const DAY = 86_400_000
/** This device's older Threads, as Cloud copies only: of Docs, cloned here once, and of a scratch folder with no remote. */
const CLOUD_COPIES = [
  { id: "project:github.com/acme/docs", name: "docs", project: "github.com/acme/docs", rows: ["Rewrite the setup guide", "Fix the broken links"] },
  { id: "folder:5f2c", name: "scratch", rows: ["Try the parser idea"] },
]

/** The scene's Cloud history: the projects with only Cloud copies, and each one's copies. */
export async function projectIdentityCloudHistory(request: CloudHistoryRequest): Promise<CloudHistoryAnswer> {
  const activity = Date.now() - 40 * DAY
  if (request.kind === "projects") return { kind: "projects", projects: CLOUD_COPIES.map(({ id, name, project }, i) => ({ id, name, ...project && { project }, activity: activity - i * DAY })) }
  if (request.kind !== "find") return { kind: "unavailable" }
  const copies = CLOUD_COPIES.find((project) => project.id === request.cloud)?.rows ?? []
  const rows: HistoryRow[] = copies.map((title, i) => ({ id: `${request.cloud}-${i}`, session: `copy-${i}`, activity: activity - i * DAY, harness: "codex", owner: "This Mac", title }))
  return { kind: "list", rows, partial: false }
}

/** Each folder's identity, as the host reads it from its Git files (`ProjectIdentities`). */
const IDENTITIES = new Map<string, string | null>([
  [SIMULATOR, "github.com/acme/simulator"],
  [`${home}/.mako/worktrees/simulator-6f5c/feat-interaction-lab`, "github.com/acme/simulator"],
  [`${home}/.codex/worktrees/a1b2/simulator`, "github.com/acme/simulator"],
  [`${home}/platform`, "github.com/acme/mako/.."],
  [`${home}/platform/mako-backend`, "github.com/acme/mako/.."],
  [`${home}/code/mako`, "github.com/acme/mako"],
  [`${home}/mako`, PLATFORM],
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
  if (oneProjectScene()) return [ref("here", `${home}/mako`, "Evaluate the terminal fixes", 3), ref("here-older", `${home}/mako`, "Look at the chat view", 30), ref("home", home, "Free up disk space", 90)]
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
