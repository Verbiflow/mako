import { CLOUD_PLACE, HERE_PLACE } from "@mako/host/contracts/run-places"
import { getMako, hasBridge } from "@/lib/bridge"
import { runPlaceStore } from "@/state/run-place"

/** What the new Thread's place picker does with `runPlaceStore`, loaded with it rather than at the desk's start. */

/** The place chosen, by its key in the place list (`placeList`): `here`, `cloud`, or a device's ID. */
export function runPlaceKey(state: { cloud: boolean; device?: string | undefined }): string {
  return state.cloud ? CLOUD_PLACE : (state.device ?? HERE_PLACE)
}

/**
 * The folder's Git remote, which another device clones to start there (`mako:folder-remote`): null where it has none,
 * undefined where there's no host to ask or it couldn't be read.
 */
export async function folderRemote(folder: string): Promise<string | null | undefined> {
  if (!hasBridge()) return undefined
  return getMako().folderRemote(folder).catch(() => undefined)
}

/** Chooses where the next new Thread runs, by its key; Bring them is asked again for the next cloud start. */
export function chooseRunPlace(key: string): void {
  runPlaceStore.set({ cloud: key === CLOUD_PLACE, device: key === CLOUD_PLACE || key === HERE_PLACE ? undefined : key, bring: false })
}
