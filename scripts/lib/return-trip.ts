import { cpSync, mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { SessionCatalog, type SessionProvider } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { MOVE_RECORD_BASE, moveFolder, type RecordsLink } from "@mako/sessions/record-sync"

/** The one move both computers name, as one cloud Thread holds the records for both. */
const MOVE = "a".repeat(64)
const link: RecordsLink = { id: MOVE, base: MOVE_RECORD_BASE, authorization: "local" }

/** One computer's home, and Mako's own catalog of one harness's sessions there. */
export interface TripHome {
  home: string
  catalog: SessionCatalog
}

/**
 * Two homes a session's records travel between as a Thread's move and return take them: sent by one's catalog, received
 * by the other's into its harness's own store. `reader` reads a home's sessions.
 */
export function returnTrip(root: string, reader: (stores: NativeStores, home: string) => SessionProvider) {
  const stores = new NativeStores(false)
  const at = (name: string): TripHome => {
    const home = join(root, name)
    mkdirSync(home, { recursive: true })
    return { home, catalog: new SessionCatalog([reader(stores, home)], { recordsPath: join(home, "mako-records"), recordsHome: home, readBack: { readers: [], stores } }) }
  }
  const device = at("device"), machine = at("machine")
  const travelling = ({ home }: TripHome) => moveFolder(join(home, "mako-records"), MOVE)
  return {
    device,
    machine,
    /** The session as `from` has it, in `to`'s harness: where it's kept there. */
    async carry(harness: string, nativeId: string, from: TripHome, to: TripHome): Promise<string> {
      await from.catalog.scan()
      const path = from.catalog.list().find((ref) => ref.harness === harness && ref.nativeId === nativeId)?.path
      if (!path) throw new Error(`${harness}'s session isn't listed where it ran`)
      await from.catalog.sendRecords(link, [path])
      rmSync(travelling(to), { recursive: true, force: true })
      cpSync(travelling(from), travelling(to), { recursive: true })
      const [received] = await to.catalog.receiveRecords(link, [{ harness, nativeId }])
      if (received?.restored.kind !== "restored") throw new Error(`it wasn't written there: ${JSON.stringify(received?.restored)}`)
      return received.restored.path
    },
    stop: async () => void await Promise.all([device.catalog.stop(), machine.catalog.stop()]),
  }
}
