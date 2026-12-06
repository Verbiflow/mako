import { StringDecoder } from "node:string_decoder"

/**
 * Splits a socket's chunks into NDJSON lines, scanning each chunk once.
 *
 * The first version appended every chunk to one string and searched and
 * measured the whole string again: a 7 MB thread arriving in 64 KB pieces
 * was rescanned a hundred times over, and a frame the loopback socket
 * carries in ten milliseconds took 2.7 s to assemble. Pieces are kept apart
 * until a newline arrives and joined once; the pending byte count is a
 * running total, so the frame limit costs nothing per chunk.
 *
 * A module of its own: what only reads lines off a socket (the desktop's main
 * process, a client of the host) would otherwise load the daemon's whole wire,
 * and with it every harness's tool names.
 */
export class LineAssembler {
  private readonly parts: string[] = []
  private readonly decoder = new StringDecoder("utf8")
  /** Bytes of the line still being assembled. */
  pendingBytes = 0

  constructor(private readonly limit: number) {}

  /** Complete lines in this chunk, or `null` once the pending line exceeds the limit. */
  push(chunk: Buffer): string[] | null {
    let text = this.decoder.write(chunk)
    let at = text.indexOf("\n")
    if (at === -1) {
      this.pendingBytes += chunk.length
      if (this.pendingBytes > this.limit) return null
      this.parts.push(text)
      return []
    }
    const lines: string[] = []
    while (at !== -1) {
      const head = text.slice(0, at)
      this.pendingBytes += Buffer.byteLength(head)
      if (this.pendingBytes > this.limit) return null
      if (this.parts.length) {
        this.parts.push(head)
        lines.push(this.parts.join(""))
        this.parts.length = 0
      } else lines.push(head)
      this.pendingBytes = 0
      text = text.slice(at + 1)
      at = text.indexOf("\n")
    }
    if (text) {
      this.pendingBytes = Buffer.byteLength(text)
      if (this.pendingBytes > this.limit) return null
      this.parts.push(text)
    }
    return lines
  }
}
