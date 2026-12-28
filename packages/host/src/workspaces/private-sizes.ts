import { endChildInput } from "@mako/sessions/child-input"
import type { BigIntStats } from "node:fs"
import { fileEventsHelper } from "./mac-file-events.js"

/** A bounded batch of large files. Never scale the result up to the rest of the tree. */
export class PrivateSizes {
  readonly #files: { path: Buffer; identity: string; bytes: number }[] = []

  offer(path: string, info: BigIntStats, bytes: number): void {
    if (bytes < 1024 ** 2 || info.nlink !== 1n || this.#files.length >= 128 || Buffer.byteLength(path) >= 1024) return
    this.#files.push({ path: Buffer.from(path), identity: `${info.dev}:${info.ino}:${info.ctimeNs}`, bytes })
  }

  /** Only on the walk worker. A missing or older helper, an unsupported volume or a changed file gives no estimate. */
  async measure(helper = fileEventsHelper()) {
    if (!helper || !this.#files.length) return undefined
    const input = Buffer.concat(this.#files.flatMap(({ path }) => {
      const length = Buffer.alloc(4)
      length.writeUInt32LE(path.length)
      return [length, path]
    }))
    const { hostCommand } = await import("../base/host-command.js")
    const command = hostCommand(helper, ["--private-sizes"], { timeout: 1000, maxBuffer: 16_384 })
    endChildInput(command.child, input)
    const result = await command.catch(() => undefined)
    if (!result) return undefined
    const lines = result.stdout.trimEnd().split("\n")
    if (lines.length !== this.#files.length) return undefined
    let covered = 0, privateBytes = 0
    for (const [index, file] of this.#files.entries()) {
      const [identity, value] = lines[index]!.split(" ")
      if (identity !== file.identity || !value || !/^\d+$/.test(value)) continue
      const bytes = Number(value)
      if (bytes > file.bytes) continue
      covered += file.bytes
      privateBytes += bytes
    }
    return covered ? { covered, privateBytes } : undefined
  }
}
