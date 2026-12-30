import type { ChildProcessWithoutNullStreams } from "node:child_process"
import { z } from "zod"

const limit = 1024 * 1024
const tree = z.lazy(() => z.array(z.strictObject({ role: z.string().min(1), name: z.string(), value: z.string().optional() })))

function words(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => bytes.writeUInt32LE(value, index * 4))
  return bytes
}

function wide(value: bigint) {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64LE(value)
  return bytes
}

function string(value: string) {
  const bytes = Buffer.from(value + "\0")
  return Buffer.concat([words(bytes.length), bytes])
}

export interface CuWindow {
  pid: number
  windowId: number
  birthTicks: bigint
  lifetime: bigint
  title: string
}

export interface CuPress {
  button: string
  label: string
  before: string
  after: string
}

/** A single owner serializes calls. Any interrupted exchange permanently retires both pipes. */
export class CuWorker {
  private id = 0
  private readonly output
  private pending = Buffer.alloc(0)
  private closed = false
  private interrupt?: (reason: Error) => void

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.output = child.stdout[Symbol.asyncIterator]()
    child.stderr.resume()
    child.on("error", () => this.close())
    child.stdin.on("error", () => this.close())
    child.stdout.on("error", () => this.close())
    child.stderr.on("error", () => this.close())
  }

  close() {
    if (this.closed) return
    this.closed = true
    // A descendant can still hold stdout open. Release the caller independently of EOF and exit.
    this.interrupt?.(new Error("CU worker stopped"))
    this.child.stdin.destroy()
    this.child.stdout.destroy()
    this.child.stderr.destroy()
    if (!this.child.killed) this.child.kill("SIGKILL")
  }

  private async read(size: number) {
    const data = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      if (!this.pending.length) {
        const next = await this.output.next()
        if (next.done) throw new Error("CU worker closed")
        this.pending = next.value
      }
      const copied = this.pending.copy(data, offset)
      offset += copied
      this.pending = this.pending.subarray(copied)
    }
    return data
  }

  // One outstanding request, exactly one frame. Never carry bytes into the next request.
  assertBoundary() {
    if (this.closed || this.child.killed || this.pending.length || this.child.stdout.readableLength)
      throw new Error("CU worker stream is out of sync")
  }

  private async request(frame: Buffer, command: number, id: number) {
    this.child.stdin.write(frame)
    const header = await this.read(36)
    const generation = header.readBigUInt64LE(16)
    const size = header.readUInt32LE(24)
    if (header.readUInt32LE() !== id || header.readInt32LE(4) !== 1 || header.readInt32LE(8) !== 0 ||
        header.readUInt32LE(12) !== Number(command === 6) || !generation || header.readBigUInt64LE(28) !== 0n ||
        (command === 3 ? size < 2 || size > limit : size !== 0))
      throw new Error("CU worker did not verify the request")
    const elements = size ? tree.parse(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(await this.read(size)))) : []
    return { generation, elements }
  }

  private async exchange(command: 8 | 3 | 6, fields: Buffer[], signal: AbortSignal) {
    const body = Buffer.concat([words(command, 1000, command === 8 ? 0 : 1), ...fields])
    const id = ++this.id
    const frame = Buffer.concat([words(body.length, id), body])
    const stop = () => this.close()
    const timer = setTimeout(stop, 5000)
    signal.addEventListener("abort", stop, { once: true })
    try {
      signal.throwIfAborted()
      this.assertBoundary()
      const interrupted = new Promise<never>((_, reject) => { this.interrupt = reject })
      const result = await Promise.race([this.request(frame, command, id), interrupted])
      this.assertBoundary()
      signal.throwIfAborted()
      return result
    } catch (error) {
      this.close()
      throw error
    } finally {
      this.interrupt = undefined
      clearTimeout(timer)
      signal.removeEventListener("abort", stop)
    }
  }

  open(target: CuWindow, signal: AbortSignal) {
    // OPEN_EXACT_V1 only. Older workers must refuse, never downgrade to title matching.
    return this.exchange(8, [words(target.pid, 0), wide(BigInt(target.windowId)), wide(target.birthTicks),
      wide(target.lifetime), string(target.title)], signal)
  }

  observe(signal: AbortSignal) {
    return this.exchange(3, [words(limit)], signal)
  }

  press(generation: bigint, action: CuPress, signal: AbortSignal) {
    const predicate = (value: string) => [string("label"), string(action.label), string(value)]
    return this.exchange(6, [words(1), wide(generation), words(1, 0, 0, 0, 0), string("button"),
      string(action.button), words(0), ...predicate(action.before), ...predicate(action.after)], signal)
  }
}
