import type { ChildSource } from "@mako/sessions"
import type { DaemonClient } from "@mako/sessions/daemon"
import { pagedThread } from "@mako/sessions/paged-thread"

/** A reader nobody asked for this long is let go: one started on demand ends once its last client has. */
const IDLE_MS = 60_000
/** A long session's page can be decoded in the reader for seconds, and nothing waits on the writer's read of it; whether a reader is there at all is known sooner. */
const READ_MS = 30_000
const PROBE_MS = 3_000

/** The daemon's client and its wire are loaded as a record is first read: most writers read none for hours. */
async function connect(address: string): Promise<DaemonClient> {
  const { connectDaemon } = await import("@mako/sessions/daemon")
  return connectDaemon(address, READ_MS, { probeMs: PROBE_MS })
}

/**
 * The sessions' records read from the catalog's reader, a process of its own, over the writer's own connection. Through
 * the host, each child agent's whole transcript was parsed and copied on its thread twice, and an ask waited up to 28 s
 * for that thread. The host is asked only while its catalog has no reader another process serves (`address`), or that
 * one can't be reached.
 */
export class CatalogPort implements ChildSource {
  private readonly address: () => string | undefined
  private readonly host: ChildSource
  private link: { address: string; client: Promise<DaemonClient> } | undefined
  private idle: NodeJS.Timeout | undefined

  constructor(address: () => string | undefined, host: ChildSource) {
    this.address = address
    this.host = host
  }

  children(path: string): ReturnType<ChildSource["children"]> {
    return this.read((client) => client.children(path), () => this.host.children(path))
  }

  open(path: string): ReturnType<ChildSource["open"]> {
    return this.read((client) => pagedThread(client, path), () => this.host.open(path))
  }

  close(): void {
    clearTimeout(this.idle)
    const { link } = this
    this.link = undefined
    void link?.client.then((client) => client.close(), () => {})
  }

  private async read<T>(own: (client: DaemonClient) => Promise<T>, host: () => Promise<T>): Promise<T> {
    const client = await this.client().catch(() => undefined)
    if (!client) return host()
    const { link } = this
    try {
      return await own(client)
    } catch (error) {
      // A reader that ended mid-read (its own memory limit, an update) is started again by the host's catalog.
      if (this.link !== link || !link) return await host()
      throw error
    } finally {
      this.rest()
    }
  }

  private client(): Promise<DaemonClient> | Promise<undefined> {
    const address = this.address()
    clearTimeout(this.idle)
    if (this.link && this.link.address !== address) this.close()
    if (address === undefined) return Promise.resolve(undefined)
    if (this.link) return this.link.client
    const link = { address, client: connect(address) }
    this.link = link
    const forget = () => { if (this.link === link) this.link = undefined }
    link.client.then((client) => client.onClose(forget), forget)
    return link.client
  }

  private rest(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.close(), IDLE_MS)
    this.idle.unref()
  }
}
