import { readFileSync } from "node:fs"
import { z } from "zod"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import {
  CLUSTER_MUTE_MS,
  CLUSTER_PROPOSES_AT,
  CLUSTER_WINDOW_MS,
  ROUTE_RECENT,
  ROUTED_TO_THREAD,
  ROUTING_KEPT,
  ROUTING_KEPT_MS,
  RoutingRecordSchema,
  clusterKey,
  ownerNow,
  routedAt,
  type ClusterProposal,
  type RecentRoute,
  type RoutedOwner,
  type RoutingRecord,
} from "../contracts/routing.js"

const FileSchema = z.lazy(() => z.object({
  version: z.literal(1),
  records: z.array(z.unknown()).catch([]),
  /** Clusters the person waved off, by `clusterKey`, and until when. */
  muted: z.record(z.string(), z.number()).catch({}),
}))

/**
 * The routing records this host keeps (`contracts/routing.ts`, design §7.3 and §27): one per routed task, keyed by its
 * source's key, with every owner since the router's. The router reads the newest few of a source as `recent`; a
 * task's first card draws its "why here" from its record; and tasks no Apex took that share a cluster propose a new
 * Apex once there are enough of them. Kept in `<dataRoot>/routing/records.json`, at most `ROUTING_KEPT` for
 * `ROUTING_KEPT_MS`; a record that can't be read is passed over, never the file.
 */
export class RoutingRecords {
  readonly #path: string
  readonly #now: () => number
  #records: RoutingRecord[] = []
  #muted: Record<string, number> = {}
  #writing: Promise<void> = Promise.resolve()
  #loaded = false

  constructor(path: string, now: () => number = Date.now) {
    this.#path = path
    this.#now = now
  }

  #load(): void {
    if (this.#loaded) return
    this.#loaded = true
    let text: string
    try {
      text = readFileSync(this.#path, "utf8")
    } catch {
      return
    }
    let parsed: z.infer<typeof FileSchema> | undefined
    try {
      parsed = FileSchema.safeParse(JSON.parse(text)).data
    } catch {
      parsed = undefined
    }
    if (!parsed) {
      hostWarn("routing", "the routing records couldn't be read; starting afresh", { path: this.#path })
      return
    }
    this.#records = parsed.records.flatMap((each) => RoutingRecordSchema.safeParse(each).data ?? [])
    this.#muted = parsed.muted
  }

  #save(): void {
    const now = this.#now()
    this.#records = this.#records.filter((record) => now - record.at < ROUTING_KEPT_MS).slice(-ROUTING_KEPT)
    for (const [key, until] of Object.entries(this.#muted)) if (until <= now) delete this.#muted[key]
    const text = `${JSON.stringify({ version: 1, records: this.#records, muted: this.#muted })}\n`
    this.#writing = this.#writing.then(() => publishFile(this.#path, text, { mode: 0o600, dirMode: 0o700 })).catch((error: Error) => {
      hostWarn("routing", "the routing records couldn't be written", { error: error.message })
    })
  }

  /** Resolves once every change so far is on disk. */
  flushed(): Promise<void> {
    return this.#writing
  }

  get(key: string): RoutingRecord | undefined {
    this.#load()
    return this.#records.find((record) => record.key === key)
  }

  /** Keeps a task's record: a repeat of its key keeps the first, so a retry never routes it twice. */
  keep(record: RoutingRecord): RoutingRecord {
    this.#load()
    const kept = this.get(record.key)
    if (kept) return kept
    const parsed = RoutingRecordSchema.parse(record)
    this.#records.push(parsed)
    this.#save()
    hostLog("routing", "record kept", { key: parsed.key, source: parsed.source, level: parsed.level, to: ownerNow(parsed)?.to, ...(parsed.cluster && { cluster: parsed.cluster }) })
    return parsed
  }

  /** A task moved: its new owner and where it landed now. Owners past the limit drop their oldest but the router's. */
  moved(key: string, owner: RoutedOwner, landed: { conversation?: string; request?: string }): RoutingRecord | undefined {
    this.#load()
    const at = this.#records.findIndex((record) => record.key === key)
    const record = this.#records[at]
    if (!record) return undefined
    const owners = [...record.owners, owner]
    const moves = landed.conversation !== undefined && record.conversation !== undefined && landed.conversation !== record.conversation
    const was = moves ? [...(record.was ?? []), { conversation: record.conversation!, ...(record.request && { request: record.request }) }].slice(-8) : record.was
    const next: RoutingRecord = {
      ...record,
      ...(was && { was }),
      owners: owners.length > 8 ? [owners[0]!, ...owners.slice(-7)] : owners,
      ...(landed.conversation !== undefined && { conversation: landed.conversation }),
      ...(landed.request !== undefined && { request: landed.request }),
    }
    this.#records[at] = next
    this.#save()
    hostLog("routing", "record moved", { key, to: owner.to, by: owner.by })
    return next
  }

  /** The records whose task is in `conversation`, or was before a move, oldest first. */
  of(conversation: string): RoutingRecord[] {
    this.#load()
    return this.#records.filter((record) => routedAt(record, conversation))
  }

  /**
   * How the newest few tasks of a source went, newest first, as the router's `recent`: where each is now and who put
   * it there. Handles come from `handleOf`; an owner that's no longer an Apex reads as a Thread of its own.
   */
  recent(sourceKey: string, handleOf: (thread: string) => string | undefined, except?: string): RecentRoute[] {
    this.#load()
    return this.#records
      .filter((record) => record.sourceKey === sourceKey && record.key !== except)
      .slice(-ROUTE_RECENT)
      .reverse()
      .map((record) => {
        const owner = ownerNow(record)
        const to = owner && owner.to !== ROUTED_TO_THREAD ? handleOf(owner.to) ?? null : null
        return { task: record.title, to, level: record.level, by: owner?.by === "person" ? "person" : "router" }
      })
  }

  /**
   * Tasks no Apex took that share a cluster, in the last 14 days, as proposals for a new Apex: three or more, not waved
   * off, and still unowned (one the person since sent to an Apex doesn't count). Biggest first.
   */
  clusters(): ClusterProposal[] {
    this.#load()
    const now = this.#now()
    const groups = new Map<string, RoutingRecord[]>()
    for (const record of this.#records) {
      if (!record.cluster || now - record.at > CLUSTER_WINDOW_MS) continue
      if (record.level !== "none") continue
      const owner = ownerNow(record)
      if (owner && owner.to !== ROUTED_TO_THREAD) continue
      const key = clusterKey(record.cluster)
      if (!key || (this.#muted[key] ?? 0) > now) continue
      groups.set(key, [...(groups.get(key) ?? []), record])
    }
    return [...groups.entries()]
      .filter(([, records]) => records.length >= CLUSTER_PROPOSES_AT)
      .map(([key, records]) => {
        const folders = new Map<string, number>()
        for (const record of records) if (record.folder) folders.set(record.folder, (folders.get(record.folder) ?? 0) + 1)
        const folder = [...folders.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
        return {
          key,
          cluster: records.at(-1)!.cluster!,
          count: records.length,
          since: records[0]!.at,
          titles: records.slice(-5).reverse().map((record) => record.title),
          ...(folder && { folder }),
        }
      })
      .sort((a, b) => b.count - a.count || b.since - a.since)
  }

  /** The person waved a cluster's proposal off, or made its Apex: it stays quiet 30 days. */
  mute(key: string): void {
    this.#load()
    this.#muted[clusterKey(key)] = this.#now() + CLUSTER_MUTE_MS
    this.#save()
  }

  /** The person waved an Apex suggestion off (`suggestionKey`): it stays quiet for good. */
  quiet(key: string): void {
    this.#load()
    this.#muted[key] = Number.MAX_SAFE_INTEGER
    this.#save()
  }

  /** Whether the person waved a suggestion off. */
  quieted(key: string): boolean {
    this.#load()
    return (this.#muted[key] ?? 0) > this.#now()
  }
}
