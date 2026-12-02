import type { AcpLiveFiles, AcpLiveReading } from "./acp-source.js"

/** How often a running turn's files are read: a command's output and a retry show within a second of being written. */
export const LIVE_FILES_MS = 1_000

/**
 * Reads a session's `AcpLiveFiles` while its turn runs: armed as the turn starts, once a second, one read at a time,
 * and not at all while the session is idle.
 */
export class AcpLiveFilesWatch {
  readonly files: AcpLiveFiles
  private readonly running: () => boolean
  private readonly apply: (reading: AcpLiveReading) => void
  private timer: ReturnType<typeof setTimeout> | undefined
  private reading = false
  private disposed = false

  constructor(files: AcpLiveFiles, running: () => boolean, apply: (reading: AcpLiveReading) => void) {
    this.files = files
    this.running = running
    this.apply = apply
  }

  arm(): void {
    if (this.timer || this.reading || this.disposed) return
    this.timer = setTimeout(() => void this.tick(), LIVE_FILES_MS)
    this.timer.unref()
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    this.files.dispose()
  }

  private async tick(): Promise<void> {
    this.timer = undefined
    if (this.disposed || !this.running()) return
    this.reading = true
    try {
      const reading = await this.files.read()
      if (!this.disposed && this.running()) this.apply(reading)
    } catch {
      // A file the agent is rewriting reads next time.
    } finally {
      this.reading = false
    }
    this.arm()
  }
}
