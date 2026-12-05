import type { CloudStartPlan } from "@mako/host/contracts/cloud-start"
import type { EnvironmentSetupView } from "@mako/host/contracts/environment-setup"
import { getMako, hasBridge } from "@/lib/bridge"
import { createHook, createStore } from "@/state/store"

/**
 * What a cloud start of each folder starts from and leaves here (`mako:cloud-start-plan`), as the Cloud choice shows
 * it: read when the choice shows, again as the folder's Git changes, and again when the person comes back from
 * GitHub after giving access. The host keeps the truth; this mirrors its last answer.
 */
interface CloudStartState {
  byFolder: Record<string, CloudStartPlan>
  /** A setup Thread started from the Cloud choice, by folder, so the line says where it runs. */
  settingUp: Record<string, string>
}

export const cloudStartStore = createStore<CloudStartState>({ byFolder: {}, settingUp: {} })
export const useCloudStart = createHook(cloudStartStore)

/** Each folder's read under way, so a burst of Git changes asks once at a time and once more after. */
const reading = new Map<string, { again: boolean }>()

export async function readCloudStartPlan(folder: string): Promise<void> {
  if (!hasBridge() || !folder) return
  const under = reading.get(folder)
  if (under) {
    under.again = true
    return
  }
  const read = { again: false }
  reading.set(folder, read)
  try {
    do {
      read.again = false
      const plan = await getMako().cloudStartPlan(folder).catch(() => undefined)
      if (plan) cloudStartStore.set((state) => ({ ...state, byFolder: { ...state.byFolder, [folder]: plan } }))
    } while (read.again)
  } finally {
    reading.delete(folder)
  }
}

/**
 * The page on GitHub where the person gives Mako's GitHub App the folder's repository, in their browser; the plan is
 * read again as this window comes back to the front, so the line goes by itself once they have.
 */
export function giveStartAccess(folder: string, install: string): void {
  void getMako().openUrl(install)
  window.addEventListener("focus", () => void readCloudStartPlan(folder), { once: true })
}

export function noteSettingUp(folder: string, title: string): void {
  cloudStartStore.set((state) => ({ ...state, settingUp: { ...state.settingUp, [folder]: title } }))
}

/**
 * What a project's cloud setup needs before a cloud Thread runs it well, from its Settings view
 * (`EnvironmentSetupView`): no recipe, a recipe that doesn't read, a snapshot built with an older published version,
 * or a last build that failed; undefined when it's in order or the cloud keeps no builds to say.
 */
export type CloudSetupNeed =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "behind"; version: number }
  | { kind: "failed"; why?: string }

export function cloudSetupNeed(view: EnvironmentSetupView | undefined): CloudSetupNeed | undefined {
  if (!view) return undefined
  const recipe = view.app.recipe
  if (recipe.kind === "none") return { kind: "none" }
  if (recipe.kind === "invalid") return { kind: "invalid" }
  if (!("status" in view.cloud)) return undefined
  const { status } = view.cloud
  if (status.building) return undefined
  const last = status.builds.find((build) => build.kind !== "test")
  if (last && !last.ok) return { kind: "failed", ...last.failed && { why: last.failed } }
  const published = recipe.source === "mako" ? recipe.version : undefined
  if (published !== undefined && status.current && status.current.setup?.version !== published) return { kind: "behind", version: published }
  return undefined
}
