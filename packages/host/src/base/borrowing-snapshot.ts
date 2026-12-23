import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { appendFile, readFile, stat, truncate } from "node:fs/promises"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { CapabilitySchema, emptyBroker, SlotsSchema, type BorrowAnswer, type BrokerState } from "@mako/protocol/borrow"
import { inSlices } from "@mako/sessions/slices"
import { compactGrants, type BorrowingState } from "./borrowing-state.js"

const Envelope = z.lazy(() => z.object({ state: z.object({ account: z.string() }).loose() }).loose())
const DEVICES = "devices.json"
const EndedId = z.lazy(() => z.object({ account: z.string(), id: z.string() }))
/** What each device last said of itself, beside the snapshot it was said over (`stamp`): another snapshot has its own. */
const Devices = z.lazy(() => z.object({
  over: z.string(),
  devices: z.record(z.string(), z.object({
    online: z.boolean(),
    lastSeen: z.number().nullable(),
    capabilities: z.array(CapabilitySchema).optional(),
    slots: SlotsSchema.optional(),
  })),
}))
/**
 * What the snapshot in `folder` reads as now, asked of the disk without the lock: every change any broker over the
 * folder writes moves it, since each is a new file put in place by rename.
 */
export function snapshotStamp(folder: string): Promise<string> {
  return stamp(join(folder, "state.json"))
}

async function stamp(file: string) {
  const info = await stat(file, { bigint: true }).catch(error => { if (error.code === "ENOENT") return undefined; throw error })
  return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : "missing"
}

const STATE_OPENS = '{"state":{'

/**
 * A lease's answer as the snapshot keeps it: the lease's ID alone. Every reader since need keys took their `v2` form
 * reads a lease answer only by that ID and takes the lease from the state's leases (the protocol's `clone`), and a
 * reader from before never looks up a `v2` key. Kept whole, the answers were a second copy of every lease: 3.5 MB of a
 * working Mac's 6.9 MB snapshot.
 */
function slimAnswers(answers: BrokerState["answers"]) {
  const slim: Record<string, BorrowAnswer | { lease: { id: string } }> = {}
  for (const key in answers) {
    const answer = answers[key]!
    slim[key] = "lease" in answer ? { lease: { id: answer.lease.id } } : answer
  }
  return slim
}

/** The snapshot's text, encoded once, and the digest of what it says but for its devices. */
function encoded({ state: { devices, answers, ...state }, waiting, unanswered }: BorrowingState) {
  const rest = JSON.stringify({ state: { ...state, answers: slimAnswers(answers) }, waiting, unanswered })
  return {
    digest: createHash("sha256").update(rest).digest("hex"),
    text: () => `${STATE_OPENS}"devices":${JSON.stringify(devices)},${rest.slice(STATE_OPENS.length)}`,
  }
}

/**
 * Legacy JSON stays authoritative. Every method is called under LocalBorrowing's folder lock.
 *
 * The snapshot is megabytes on a Mac whose worktrees borrow thousands of files, and a working Mac says its room every
 * few seconds. So a change that leaves the snapshot as it is writes nothing, and one that changes only what a device
 * says of itself writes `devices.json`, which counts only over the very `state.json` it names. An older host reads
 * the snapshot alone, which holds the devices as they were at its last change.
 */
export class BorrowingSnapshot {
  private readonly folder: string
  private readonly account: string
  private cached: BorrowingState | undefined
  private stamp: string | undefined
  /** The digest of the snapshot on disk but for its devices, once a write has needed it. */
  private saved: string | undefined
  private ended = new Set<string>()
  /** The stamp of `devices.json` the cached state was read or written with. */
  private said: string | undefined
  private endedInode: string | undefined
  private endedSize = 0

  constructor(folder: string, account: string) { this.folder = folder; this.account = account }
  hasEnded(id: string): boolean { return this.ended.has(id) }

  private async readEnded(): Promise<void> {
    const file = join(this.folder, "ended-grants.jsonl")
    const info = await stat(file).catch(error => { if (error.code === "ENOENT") return undefined; throw error })
    const inode = info ? `${info.dev}:${info.ino}` : "missing"
    if (inode !== this.endedInode || (info?.size ?? 0) < this.endedSize) { this.ended.clear(); this.endedSize = 0 }
    let size = info?.size ?? 0
    if (info && size > this.endedSize) {
      const stream = createReadStream(file, { encoding: "utf8", start: this.endedSize, end: info.size - 1 })
      const lines = createInterface({ input: stream, crlfDelay: Infinity })
      let consumed = this.endedSize
      try {
        for await (const line of lines) {
          const next = consumed + Buffer.byteLength(line) + 1
          // A crashed append cannot have published a compacted snapshot without its final newline.
          if (next > size) { await truncate(file, consumed); size = consumed; break }
          consumed = next
          if (!line) continue
          const saved = EndedId.parse(JSON.parse(line))
          if (saved.account === this.account) this.ended.add(saved.id)
        }
      } finally { lines.close(); stream.destroy() }
    }
    this.endedInode = inode; this.endedSize = size
  }

  async read(): Promise<BorrowingState> {
    await this.readEnded()
    const file = join(this.folder, "state.json"), current = await stamp(file)
    const said = await stamp(join(this.folder, DEVICES))
    if (this.cached && current === this.stamp) {
      // Another broker over this folder said only what a device is now: the rest needn't be read again.
      if (said !== this.said) {
        this.cached = { ...this.cached, state: { ...this.cached.state, devices: await this.devicesOver(current) ?? this.cached.state.devices } }
        this.said = said
      }
      return this.cached
    }
    this.saved = undefined
    const text = current === "missing" ? undefined : await readFile(file, "utf8")
    const value: unknown = text ? JSON.parse(text) : { state: emptyBroker(this.account), waiting: [], unanswered: [] }
    Envelope.parse(value)
    // SAFETY: the legacy broker writes this private snapshot whole, by rename, under the same folder lock. A lease's
    // answer may be its ID alone (`slimAnswers`): only a step reads the answers, and it takes the lease by that ID.
    const saved = value as BorrowingState
    const kept = saved.state.account === this.account ? { ...saved, waiting: saved.waiting ?? [], unanswered: saved.unanswered ?? [] } : { state: emptyBroker(this.account), waiting: [], unanswered: [] }
    kept.state.devices = await this.devicesOver(current) ?? kept.state.devices
    const count = Object.keys(kept.state.grants).length
    await this.rememberEnded(kept)
    await inSlices(compactGrants(kept))
    if (Object.keys(kept.state.grants).length !== count) await this.write(kept)
    else { this.cached = kept; this.stamp = current; this.said = said }
    return kept
  }

  /** What `devices.json` says over the snapshot stamped `current`; undefined where it says nothing of that one. */
  private async devicesOver(current: string) {
    const said = await readFile(join(this.folder, DEVICES), "utf8").then((text) => Devices.parse(JSON.parse(text))).catch(() => undefined)
    return said?.over === current ? said.devices : undefined
  }

  private async rememberEnded(kept: BorrowingState): Promise<void> {
    const fresh: string[] = []
    const ids: string[] = []
    const account = this.account, ended = this.ended
    function* collect() {
      for (const [id, held] of Object.entries(kept.state.grants)) {
        if (held.ended && !ended.has(id)) { fresh.push(`${JSON.stringify({ account, id })}\n`); ids.push(id) }
        yield
      }
    }
    await inSlices(collect())
    if (!fresh.length) return
    const file = join(this.folder, "ended-grants.jsonl")
    await appendFile(file, fresh.join(""), { mode: 0o600 })
    for (const id of ids) this.ended.add(id)
    const info = await stat(file)
    this.endedInode = `${info.dev}:${info.ino}`; this.endedSize = info.size
  }

  /** On disk before answering, whole and by rename; no deferred write escapes the folder lock. */
  async write(kept: BorrowingState): Promise<void> {
    try {
      await this.rememberEnded(kept)
      await inSlices(compactGrants(kept))
      const file = join(this.folder, "state.json"), said = join(this.folder, DEVICES)
      const over = await stamp(file)
      const was = over === this.stamp && await stamp(said) === this.said ? this.cached : undefined
      const { digest, text } = encoded(kept)
      if (!was || (this.saved ?? encoded(was).digest) !== digest) await writeFileAtomically(file, text(), { mode: 0o600 })
      else if (JSON.stringify(was.state.devices) !== JSON.stringify(kept.state.devices)) await writeFileAtomically(said, JSON.stringify({ over, devices: kept.state.devices }), { mode: 0o600 })
      this.cached = kept; this.stamp = await stamp(file); this.said = await stamp(said); this.saved = digest
    } catch (error) { this.cached = undefined; this.stamp = undefined; this.said = undefined; this.saved = undefined; throw error }
  }
}
