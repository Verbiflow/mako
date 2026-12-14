import { appendFile, mkdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { MOVE_LIMIT_MESSAGE, MOVE_TEMP_BYTES, MOVE_TEMP_FILES } from "@mako/sessions/record-sync"
import { MOVE_CHECKPOINT_MAX_BYTES } from "@mako/protocol/moves"
import { RECORD_PACK_BYTES } from "@mako/protocol/records"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { ScratchEndpoint, copyScratch } from "./device-transfer-copy.js"
import { ScratchSource, Batch, type Check } from "./device-transfer-scratch.js"
import { TransferStore } from "./device-transfer.js"
import type { Capacity } from "./device-transfer-receive.js"

// A host operation must fit the direct route's 4 MiB frame after base64, range metadata and the envelope.
const MOVE_WINDOW = { chunk: 2 * 1024 ** 2, batch: 2 * 1024 ** 2 }

type Send = (command: JsonObject) => Promise<JsonValue>

/** Only the move's private output goes on this route. Optional scratch is selected and copied separately. */
export async function sendMoveFiles(folder: string, send: Send, check: Check) {
  const { revision, bytes, count } = await new ScratchSource(folder).scan({}, check)
  if (bytes > MOVE_TEMP_BYTES || count > MOVE_TEMP_FILES + 1) throw new Error(MOVE_LIMIT_MESSAGE)
  const local = new ScratchEndpoint(new TransferStore(folder, undefined, MOVE_WINDOW), revision)
  const copy = async (preview: boolean) => {
    const result = await copyScratch({ direction: "push", path: "required", local: folder, select: ["required"], revision, preview },
      command => local.run(command, check), send, check, { sent: 0, bytes: 0 }, MOVE_WINDOW)
    const { fits, skipped, fitFiles, required, available } = result.scratch
    if (!fits || skipped || fitFiles !== result.files)
      throw new Error(`Only ${fitFiles} of ${result.files} required move files fit. They need ${required} bytes and ${available} are available after the reserve. Free space or choose another device. Optional scratch can follow separately.`)
    return result
  }
  // Count every batch before sending any payload. A partial file still needs to be published even if all ranges match.
  await copy(true)
  return copy(false)
}

const Plan = z.lazy(() => z.object({
  action: z.literal("xfer-plan"), dest: z.literal("required"),
  scratch: z.object({ select: z.tuple([z.literal("required")]), items: Batch, preview: z.boolean(), overwrite: z.literal(false) }).strict(),
}).strict())

/** No reads, caller-chosen roots, overwrites or arbitrary filenames. The shared receiver verifies each range. */
export class MoveFiles {
  readonly #folder: string
  readonly #store: TransferStore
  readonly #files = new Map<string, string>()
  #bytes = 0
  #loaded = false
  #endpoint?: ScratchEndpoint

  constructor(folder: string, capacity?: Capacity) {
    this.#folder = folder
    this.#store = new TransferStore(join(folder, "state"), capacity, MOVE_WINDOW)
  }

  /** A restart must not reset the byte budget or let a second version leave another partial file. */
  #remember(items: z.infer<typeof Batch>) {
    const added = []
    for (const item of items) {
      const match = /^required\/[0-9a-f]{64}\.(bundle|pack|[1-9]\d{0,5})$/.exec(item.path)
      const limit = match?.[1] === "bundle" ? MOVE_CHECKPOINT_MAX_BYTES : match?.[1] === "pack" ? 128 * 1024 : RECORD_PACK_BYTES
      if (!match || item.size > limit || item.kind !== "file") throw new Error("Invalid required move file.")
      const previous = this.#files.get(item.path)
      const version = JSON.stringify([item.size, item.version])
      if (previous && previous !== version) throw new Error("A required move file changed.")
      if (!previous) {
        added.push(item)
        this.#files.set(item.path, version)
        this.#bytes += item.size
      }
      if (this.#files.size > MOVE_TEMP_FILES || this.#bytes > MOVE_TEMP_BYTES) throw new Error(MOVE_LIMIT_MESSAGE)
    }
    return added
  }

  async run(command: JsonObject, check: Check) {
    if (command.action === "xfer-plan") {
      const plan = Plan.parse(command)
      const file = join(this.#folder, "manifest")
      if (!this.#loaded) {
        const saved = await stat(file).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error
        })
        if (saved) {
          if (saved.size > MOVE_TEMP_FILES * 256) throw new Error("The saved move manifest is too large.")
          for (const line of (await readFile(file, "utf8")).trimEnd().split("\n")) this.#remember(Batch.parse(JSON.parse(line)))
        }
        this.#loaded = true
      }
      const added = this.#remember(plan.scratch.items)
      if (added.length) {
        await check()
        await mkdir(this.#folder, { recursive: true, mode: 0o700 })
        await appendFile(file, JSON.stringify(added) + "\n", { mode: 0o600 })
      }
      this.#endpoint = new ScratchEndpoint(this.#store, this.#folder)
      return this.#endpoint.run({ ...plan, dest: this.#folder }, check)
    }
    if (!this.#endpoint || !["xfer-verify", "xfer-estimate", "xfer-stage", "xfer-commit"].includes(String(command.action))) throw new Error("Resume the required move files first.")
    return this.#endpoint.run(command, check)
  }
}
