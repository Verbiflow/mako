import { open } from "node:fs/promises"
import { StringDecoder } from "node:string_decoder"
import type { OpenCodeEvent } from "@opencode/client"
import type { LiveUpdate } from "@mako/sessions/live-content"
import { z } from "zod"

/** How often a running command's file is read. */
export const SHELL_OUTPUT_MS = 1_000
/** The most of one call's output streamed before its end; its call's result carries the whole of it. */
export const SHELL_OUTPUT_LIMIT = 256 * 1024
/** The most read from one file at a time. */
const READ_BYTES = 64 * 1024

/** Undefined for anything but a call's shell, rather than a failed `safeParse`, which builds an `Error`. */
const ShellOwner = z.lazy(() => z.object({ sessionID: z.string(), callID: z.string() }).optional().catch(undefined))
const CallShell = z.lazy(() => z.object({ shellID: z.string() }).optional().catch(undefined))

interface Running {
  file: string
  /** The row it streams into: the decoder's id for the call (`<session>:<call>`). */
  row: string
  offset: number
  sent: number
  decoder: StringDecoder
}

/**
 * A running command's output as it runs. OpenCode 2.x runs a shell call's command as a native shell that writes its
 * output to its own file (`ShellInfo.file`, named on `shell.created` with the call it runs for) and says nothing of
 * it until the call returns (opencode 2.4.3's `stopped-shell` pair: one `shell.created`, then the call's end). This
 * reads each file of the root session's calls once a second while the call runs and appends what it grew by to the
 * call's row; the call's own result then replaces it whole. A shell that outlives its call is background work, read
 * by the roster, not the call's.
 */
export class OpenCodeShellOutput {
  private readonly running = new Map<string, Running>()
  private timer: NodeJS.Timeout | undefined
  private reading: Promise<void> | undefined

  private readonly root: () => string | undefined
  private readonly emit: (updates: LiveUpdate[]) => void
  private readonly everyMs: number

  /** `root`: the conversation's own session, whose calls are its rows; `emit`: their updates. */
  constructor(root: () => string | undefined, emit: (updates: LiveUpdate[]) => void, everyMs = SHELL_OUTPUT_MS) {
    this.root = root
    this.emit = emit
    this.everyMs = everyMs
  }

  observe(event: OpenCodeEvent): void {
    switch (event.type) {
      case "shell.created": {
        const { info } = event.data
        const owner = ShellOwner.parse(info.metadata)
        if (info.status !== "running" || !info.file || !owner || owner.sessionID !== this.root()) return
        this.running.set(info.id, { file: info.file, row: `${owner.sessionID}:${owner.callID}`, offset: 0, sent: 0, decoder: new StringDecoder("utf8") })
        this.timer ??= setInterval(() => void this.read(), this.everyMs)
        this.timer.unref?.()
        return
      }
      case "shell.exited":
        this.forget(event.data.id)
        return
      case "shell.deleted":
        this.forget(event.data.id)
        return
      case "session.tool.success":
      case "session.tool.failed": {
        const row = `${event.data.sessionID}:${event.data.id}`
        const shell = CallShell.parse(event.data.metadata)?.shellID
        for (const [id, running] of this.running) if (id === shell || running.row === row) this.forget(id)
        return
      }
      default:
    }
  }

  /** Reads every running file once; what it grew by goes to its row. Runs one read at a time. */
  read(): Promise<void> {
    this.reading ??= this.readAll().finally(() => { this.reading = undefined })
    return this.reading
  }

  close(): void {
    this.running.clear()
    this.stop()
  }

  private async readAll(): Promise<void> {
    const updates: LiveUpdate[] = []
    for (const [id, running] of this.running) {
      const text = await grown(running).catch(() => undefined)
      // A shell that ended or was forgotten while its file was read says nothing more.
      if (!text || this.running.get(id) !== running) continue
      updates.push({ kind: "tool-update", id: running.row, outputAppend: text })
    }
    if (updates.length) this.emit(updates)
  }

  private forget(id: string): void {
    this.running.delete(id)
    if (!this.running.size) this.stop()
  }

  private stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }
}

/** What `running`'s file grew by since the last read, up to what one call streams, as whole characters. */
async function grown(running: Running): Promise<string> {
  const room = Math.min(READ_BYTES, SHELL_OUTPUT_LIMIT - running.sent)
  if (room <= 0) return ""
  const file = await open(running.file, "r")
  try {
    const buffer = Buffer.alloc(room)
    const { bytesRead } = await file.read(buffer, 0, room, running.offset)
    running.offset += bytesRead
    running.sent += bytesRead
    return running.decoder.write(buffer.subarray(0, bytesRead))
  } finally {
    await file.close()
  }
}
