import { randomUUID } from "node:crypto"
import { onDevice } from "./device-exec.js"
import type { TransferStore } from "./device-transfer.js"
import { type ScratchCopy, ScratchPage, type ScratchEstimate } from "@mako/control/control"
import { DEVICE_TRANSFER_BATCH_BYTES } from "@mako/protocol/device-control"
import { z } from "zod"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { MAX_CHUNK, MAX_ENTRIES, nameKey } from "./device-transfer-manifest.js"
import { SCRATCH_WINDOW, VERIFY_BYTES, Batch, Ranges, ScanOptions, ReceiveOptions, ScratchSource, Hashes, Payloads, portablePath, selected, type Slice, type Check, type Item } from "./device-transfer-scratch.js"
import { spaceAdvice, type ScratchReceiver } from "./device-transfer-receive.js"

type Send = (command: JsonObject) => Promise<JsonValue>
export type ScratchProgress = { bytes: number; sent: number; completed?: number; verified?: number }
export type Estimate = z.infer<typeof ScratchEstimate>
const Count = z.number().int().nonnegative()
const Prepared = z.lazy(() => z.object({ id: z.string(), compare: z.array(Count).max(256) }))
const Estimated = z.lazy(() => z.object({
  available: Count, spent: Count, reserve: Count,
  files: z.array(z.object({
    required: Count, verified: Count, fit: z.boolean(), reuse: z.array(z.number().int().min(-1)),
  })).max(256),
}))
const Staged = z.lazy(() => z.object({ skipped: z.array(z.string()).max(256), verified: Count, available: Count, spent: Count }))
const Committed = z.lazy(() => z.object({ files: Count }))
const Read = z.lazy(() => z.object({ hashes: Hashes, data: Payloads }))
const Manifest = ScratchPage.extend({ id: z.string() })

/** A large file can span any number of calls. No page contains the file's list of chunk hashes. */
export function* windows(items: Item[], include: (index: number, range: Slice) => boolean, limit = DEVICE_TRANSFER_BATCH_BYTES, chunk = MAX_CHUNK) {
  let batch: Slice[] = []
  let bytes = 0
  for (const [index, item] of items.entries()) {
    for (let offset = 0; offset < Math.max(item.size, 1); offset += chunk) {
      const range = { path: item.path, offset, size: Math.min(chunk, item.size - offset) }
      if (!include(index, range)) continue
      if (bytes + range.size > limit || batch.length === 256) {
        yield batch
        batch = []
        bytes = 0
      }
      batch.push(range)
      bytes += range.size
    }
  }
  if (batch.length) yield batch
}

/** The same driver runs both ways. Either endpoint can be the local store or the authenticated peer. */
export async function copyScratch(asked: z.infer<typeof ScratchCopy>, source: Send, dest: Send, check: Check, progress: ScratchProgress, window = SCRATCH_WINDOW) {
  const began = performance.now()
  const { select, revision, preview, direction, reason } = asked
  const path = direction === "pull" ? asked.local : asked.path
  const first = Manifest.parse(await source({
    action: "xfer-manifest", path: direction === "pull" ? asked.path : asked.local, scratch: { select, revision }, ...(reason && { reason }),
  }))
  const files: Item[] = []
  const names = new Set<string>()
  const found = new Set<string>()
  let count = 0
  let page: z.infer<typeof ScratchPage> = first
  for (;;) {
    if (page.count > MAX_ENTRIES || page.revision !== revision || page.count !== first.count || page.bytes !== first.bytes)
      throw new Error("Stale scratch manifest. List the folder again.")
    for (const item of page.entries) {
      portablePath(item.path)
      const key = nameKey(item.path)
      if (!selected(item.path, select) || item.kind === "unsupported" || names.has(key))
        throw new Error("Unexpected or ambiguous path in the scratch selection.")
      names.add(key)
      if (select.includes(item.path)) found.add(item.path)
      if (item.kind === "file") {
        progress.bytes += item.size
        files.push(item)
      }
    }
    count += page.entries.length
    if (page.next === undefined) break
    if (!page.entries.length || page.next !== count || count >= first.count) throw new Error("Out of sequence scratch page.")
    page = ScratchPage.parse(await source({ action: "xfer-range", id: first.id, cursor: page.next }))
  }
  if (!files.length || count !== first.count || progress.bytes !== first.bytes || select.some((name) => !found.has(name)))
    throw new Error("Choose files or non-empty folders from the current scratch manifest.")
  progress.completed = progress.verified = 0
  let written = 0
  let available = Number.MAX_SAFE_INTEGER
  let required = 0
  let reserve = 0
  let skipped = 0
  let spent = 0
  const fitPaths: string[] = []
  const skippedPaths: string[] = []
  let reused = 0
  for (let at = 0; at < files.length;) {
    await check()
    const items = [files[at++]!]
    let size = items[0]!.size
    while (at < files.length && items.length < 256 && size + files[at]!.size <= window.batch) {
      size += files[at]!.size
      items.push(files[at++]!)
    }
    const { id, compare } = Prepared.parse(await dest({
      action: "xfer-plan", dest: path, scratch: { select, preview, overwrite: asked.overwrite ?? false, items }, ...(reason && { reason }),
    }))
    if (compare.length !== items.length) throw new Error("Incomplete scratch plan.")
    for (const ranges of windows(items, (i, range) => range.size > 0 && range.offset + range.size <= compare[i]!, VERIFY_BYTES, window.chunk)) {
      const { hashes } = Read.parse(await source({ action: "xfer-range", id: first.id, ranges, hashesOnly: true }))
      await dest({ action: "xfer-verify", id, ranges, hashes })
    }
    const estimate = Estimated.parse(await dest({ action: "xfer-estimate", id, budget: available, spent }))
    if (estimate.files.length !== items.length) throw new Error("Incomplete scratch estimate.")
    available = estimate.available
    spent = estimate.spent
    reserve = estimate.reserve
    const admitted = new Set<string>()
    const reuse: Set<number>[] = []
    for (const [i, plan] of estimate.files.entries()) {
      const item = items[i]!
      if (plan.verified > item.size || plan.required < item.size - plan.verified) throw new Error("Invalid scratch estimate.")
      required += plan.required
      reused += plan.verified
      progress.verified += plan.verified
      if (plan.fit) admitted.add(item.path)
      reuse.push(new Set(plan.reuse))
    }
    if (!preview) {
      for (const ranges of windows(items, (i, range) => admitted.has(range.path) && !reuse[i]!.has(-1) && !reuse[i]!.has(range.offset), window.batch, window.chunk)) {
        if (!admitted.size) break
        await check()
        const { hashes, data } = Read.parse(await source({ action: "xfer-range", id: first.id, ranges, hashesOnly: false }))
        await check()
        const staged = Staged.parse(await dest({ action: "xfer-stage", id, ranges, hashes, data }))
        for (const name of staged.skipped) if (!admitted.delete(name)) throw new Error("Unexpected skipped scratch file.")
        progress.sent += ranges.reduce((sum, range) => sum + range.size, 0)
        progress.verified += staged.verified
        available = staged.available
        spent = staged.spent
      }
      if (admitted.size) {
        await check()
        await source({ action: "xfer-range", id: first.id, confirm: [...admitted] })
        await check()
        const result = Committed.parse(await dest({ action: "xfer-commit", id }))
        written += result.files
        progress.completed += admitted.size
      }
    }
    for (const item of items) {
      const fit = admitted.has(item.path)
      if (!fit) skipped++
      const paths = fit ? fitPaths : skippedPaths
      if (paths.length < 256) paths.push(item.path)
    }
  }
  const fits = skipped === 0
  const fitFiles = files.length - skipped
  const pathsTruncated = fitPaths.length < fitFiles || skippedPaths.length < skipped
  const ms = Math.round(performance.now() - began)
  const speed = (bytes: number) => Math.round(bytes * 80 / Math.max(ms, 1) / 1000) / 10
  return {
    path, bytes: progress.bytes, files: files.length, sent: progress.sent, reused, written, removed: 0, ms,
    mbps: speed(preview ? 0 : progress.verified), wireMbps: speed(progress.sent),
    scratch: {
      preview, required, available, reserve, verified: progress.verified, fitFiles, fitPaths, skipped, skippedPaths, pathsTruncated, fits,
      ...(!fits && { firstSkipped: skippedPaths[0]!, advice: spaceAdvice }),
    },
  }
}

const OpenRead = z.lazy(() => z.object({ action: z.literal("xfer-manifest"), path: z.string().min(1).max(4096), scratch: ScanOptions }).strict())
const OpenWrite = z.lazy(() => z.object({ action: z.literal("xfer-plan"), dest: z.string().min(1).max(4096), scratch: ReceiveOptions.extend({ items: Batch }) }).strict())
const Step = z.object({ id: z.uuid() }).strict()
const ReadStep = z.lazy(() => z.union([
  Step.extend({ action: z.literal("xfer-range"), confirm: z.array(z.string().max(4096)).min(1).max(256) }),
  Step.extend({ action: z.literal("xfer-range"), cursor: Count }),
  Step.extend({ action: z.literal("xfer-range"), ranges: Ranges, hashesOnly: z.boolean() }),
]))
const WriteStep = z.lazy(() => z.discriminatedUnion("action", [
  Step.extend({ action: z.literal("xfer-verify"), ranges: Ranges, hashes: Hashes }),
  Step.extend({ action: z.literal("xfer-estimate"), budget: Count, spent: Count }),
  Step.extend({ action: z.literal("xfer-stage"), ranges: Ranges, hashes: Hashes, data: Payloads }),
  Step.extend({ action: z.literal("xfer-commit") }),
]))

export class ScratchEndpoint {
  readonly id = randomUUID()
  readonly #scope: string
  readonly #tier: string
  readonly #store: TransferStore
  #source?: ScratchSource
  #receiver?: ScratchReceiver

  constructor(store: TransferStore, scope: string, tier = "") {
    this.#store = store
    this.#scope = scope
    this.#tier = tier
  }

  async run(command: JsonObject, check: Check): Promise<JsonValue> {
    await check()
    const id = this.id
    if (command.action === "xfer-manifest") {
      const { path, scratch } = OpenRead.parse(command)
      const root = onDevice(path)
      if (!scratch.select) return this.#store.listScratch(root, JSON.stringify([this.#scope, this.#tier]), scratch, check)
      this.#source = new ScratchSource(root, this.#store.window)
      return { id, ...await this.#source.scan(scratch, check) }
    }
    if (command.action === "xfer-plan") {
      const { dest, scratch } = OpenWrite.parse(command)
      this.#receiver = this.#store.receive(onDevice(dest), this.#scope, scratch)
      return { id, ...await this.#receiver.prepare(scratch.items) }
    }
    if (command.id !== id) throw new Error("Wrong scratch transfer.")
    if (this.#source) {
      const step = ReadStep.parse(command)
      if ("confirm" in step) {
        await this.#source.confirm(step.confirm)
        return null
      }
      return "cursor" in step ? this.#source.page(step.cursor) : this.#source.read(step.ranges, step.hashesOnly, check)
    }
    const receiver = this.#receiver
    if (!receiver) throw new Error("Open a scratch transfer first.")
    const step = WriteStep.parse(command)
    if (step.action === "xfer-commit") return receiver.commit(check).write()
    return receiver.exclusive(async () => {
      switch (step.action) {
        case "xfer-verify":
          await receiver.verify(step.ranges, step.hashes)
          return null
        case "xfer-estimate": return receiver.estimate(step.budget, step.spent)
        case "xfer-stage": return receiver.stage(step.ranges, step.hashes, step.data, check)
      }
    })
  }

  take(check: Check) {
    if (!this.#receiver) throw new Error("No scratch destination.")
    return this.#receiver.commit(check)
  }
}
