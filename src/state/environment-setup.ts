import type { EnvironmentSetupView } from "@mako/host/contracts/environment-setup"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * Each project's setup as Settings › Projects & Git › Environment shows it (`mako:environment-setup`): the recipe's setup and
 * refresh, this Mac's last refresh, and the cloud snapshot's builds with their logs. The host keeps the truth; this
 * mirrors its answers, and while a build runs reads them again every few seconds until it ends.
 */
/** A build's log as read: its text, or why it couldn't be. */
export type SetupLogRead = { kind: "read"; text: string } | { kind: "failed"; why: string }

interface EnvironmentSetupState {
  byFolder: Record<string, EnvironmentSetupView>
  /** A change asked and not answered yet, by folder: `rollback`, `rebuild` or `test`. */
  busy: Record<string, string>
  failed: Record<string, string>
  /** Builds' logs as read, by folder and build. */
  logs: Record<string, Record<string, SetupLogRead>>
}

export const environmentSetupStore = createStore<EnvironmentSetupState>({ byFolder: {}, busy: {}, failed: {}, logs: {} })
export const useEnvironmentSetup = createHook(environmentSetupStore)

/** How often a build under way is read again. */
const BUILDING_READ_MS = 3_000
const following = new Map<string, ReturnType<typeof setTimeout>>()

function settled(folder: string, view: EnvironmentSetupView | undefined, failure?: string) {
  environmentSetupStore.set((state) => {
    const busy = { ...state.busy }
    delete busy[folder]
    const failed = { ...state.failed }
    if (failure) failed[folder] = failure
    else delete failed[folder]
    return { ...state, byFolder: view ? { ...state.byFolder, [folder]: view } : state.byFolder, busy, failed }
  })
  if (view) follow(folder, view)
}

/** A build under way is read again until it ends, so its result appears without anyone asking. */
function follow(folder: string, view: EnvironmentSetupView) {
  clearTimeout(following.get(folder))
  following.delete(folder)
  if (!("status" in view.cloud) || !view.cloud.status.building) return
  following.set(folder, setTimeout(() => {
    following.delete(folder)
    void readEnvironmentSetup(folder)
  }, BUILDING_READ_MS))
}

/** Stops reading a project's builds again, as its page closes. */
export function unfollowEnvironmentSetup(folder: string) {
  clearTimeout(following.get(folder))
  following.delete(folder)
}

export async function readEnvironmentSetup(folder: string): Promise<EnvironmentSetupView | undefined> {
  if (!hasBridge()) return undefined
  try {
    const view = await getMako().environmentSetup(folder)
    settled(folder, view)
    return view
  } catch (error) {
    settled(folder, undefined, error instanceof Error ? error.message : String(error))
    return undefined
  }
}

async function change(folder: string, busy: string, run: () => Promise<EnvironmentSetupView>) {
  environmentSetupStore.set((state) => ({ ...state, busy: { ...state.busy, [folder]: busy } }))
  try {
    settled(folder, await run())
  } catch (error) {
    settled(folder, undefined, error instanceof Error ? error.message : String(error))
  }
}

/** Brings back the previous published version and builds the snapshot with it. */
export function rollBackSetup(folder: string) {
  return change(folder, "rollback", () => getMako().environmentSetupRollback(folder))
}

/** Builds the snapshot again with the setup published now. */
export function rebuildSetup(folder: string) {
  return change(folder, "rebuild", () => getMako().environmentSetupRebuild(folder))
}

/** Builds the setup at a branch or commit, to see that it passes; Threads never start from it. */
export function testSetup(folder: string, ref: string) {
  return change(folder, "test", () => getMako().environmentSetupTest(folder, ref))
}

export async function readSetupLog(folder: string, build: string) {
  const keep = (log: SetupLogRead) =>
    environmentSetupStore.set((state) => ({ ...state, logs: { ...state.logs, [folder]: { ...state.logs[folder], [build]: log } } }))
  try {
    keep({ kind: "read", text: await getMako().environmentSetupLog(folder, build) })
  } catch (error) {
    keep({ kind: "failed", why: error instanceof Error ? error.message : String(error) })
  }
}
