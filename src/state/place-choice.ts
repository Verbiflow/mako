import { CLOUD_PLACE, HERE_PLACE } from "@mako/host/contracts/run-places"
import { getMako, hasBridge } from "@/lib/bridge"
import type { FolderSource } from "@mako/host/contracts/place-checkout"
import { runPlaceStore } from "@/state/run-place"
import type { ProjectDevice } from "@/state/synced-project"

/** What the new Thread's place picker does with `runPlaceStore`, loaded with it rather than at the desk's start. */

/** The place chosen, by its key in the place list (`placeList`): `here`, `cloud`, or a device's ID. */
export function runPlaceKey(state: { cloud: boolean; device?: string | undefined }): string {
  return state.cloud ? CLOUD_PLACE : (state.device ?? HERE_PLACE)
}

/**
 * What another device would clone of the folder to start there (`mako:folder-source`), and the folder's project
 * identity, by which another device's own folder of the project is found (`identityOwners`): undefined where there's
 * no host to ask or it couldn't be read.
 */
export async function folderPlaces(folder: string): Promise<{ source: FolderSource; identity: string | undefined } | undefined> {
  if (!hasBridge()) return undefined
  const [source, identities] = await Promise.all([getMako().folderSource(folder).catch(() => undefined), getMako().projectIdentities([folder]).catch(() => undefined)])
  return source && { source, identity: identities?.[folder] ?? undefined }
}

/**
 * Chooses where the next new Thread runs, by its key, and on a device its own folder of the project when it has one
 * (`owner`); Bring them is asked again for the next cloud start.
 */
export function chooseRunPlace(key: string, owner?: ProjectDevice): void {
  const device = key === CLOUD_PLACE || key === HERE_PLACE ? undefined : key
  runPlaceStore.set({ cloud: key === CLOUD_PLACE, device, bring: false, owner: device && owner?.source.device === device ? owner : undefined })
}
