import type { NativeDriveAnswer, NativeDriveRequest, PersonInput } from "@mako/control-runtime/contracts"
import type { DesktopDriveFrame, ScreenDrive } from "../contracts/desktop-channel.js"

/**
 * Which app windows agents drive on the person's own screen, and whether the person let them go on. An agent's control
 * session asks here before each input it sends to an app (`native-drive.ts` in the control runtime). The first input
 * of a turn shows the person that Mako drives the window: the desktop app draws a glow around it and a small bar with
 * Stop (`agent-drive-electron.ts`), and watches the person's own keyboard, mouse and trackpad.
 *
 * When the person takes over (a press or a scroll in that window, a key while its app is in front, or Escape
 * anywhere), the desktop says so and the Thread's computer use pauses at once: every input after it is refused before
 * it is sent, naming why and how it resumes. It resumes when the person presses Resume on the bar, or with the
 * Thread's next turn, which their next message starts. Stop ends it for the rest of the turn. A pause is the person's
 * decision, never a failure: the Thread's turn goes on, its tools stay connected, and nothing is retried.
 *
 * Reads never ask: the person taking over doesn't stop an agent from looking.
 */

export interface NativeDrivesOptions {
  /** The desktop app's overlay on the person's screen, where one is attached: answers whether it showed the drive. */
  screen?(drive: ScreenDrive): Promise<boolean>
  now?: () => number
  /** How often a Thread's turn is checked while it drives, so the glow leaves and a pause ends with the turn. */
  checkMs?: number
  /** The glow leaves after this long without an input, even mid-turn: an agent that long without one has moved on. */
  idleMs?: number
}

type DriveState = "active" | "paused" | "stopped"

interface Drive {
  pid: number
  windowId?: number
  state: DriveState
  /** What the person did that paused it. */
  input?: PersonInput
  lastAt: number
  /** Whether the desktop shows it now. */
  shown: boolean
  /** Throws once the Thread's turn has ended. */
  authorize: () => void
  timer?: ReturnType<typeof setInterval>
}

export class NativeDrives {
  private readonly drives = new Map<string, Drive>()
  private readonly options: NativeDrivesOptions
  private readonly now: () => number
  constructor(options: NativeDrivesOptions = {}) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  /** Before an input: shows the drive and answers whether the input may go. `authorize` throws once the turn ended. */
  drive(conversationId: string, request: NativeDriveRequest, authorize: () => void): NativeDriveAnswer {
    let drive = this.drives.get(conversationId)
    if (!drive) {
      drive = { pid: request.pid, state: "active", lastAt: this.now(), shown: false, authorize }
      this.drives.set(conversationId, drive)
    }
    if (drive.pid !== request.pid) {
      // Another app: its window is the one shown, and the last app's glow goes with the move.
      drive.pid = request.pid
      drive.windowId = request.windowId
    } else if (request.windowId !== undefined) drive.windowId = request.windowId
    drive.authorize = authorize
    drive.lastAt = this.now()
    this.watchTurn(conversationId, drive)
    if (drive.state === "active") this.show(conversationId, drive, true)
    return answerOf(drive)
  }

  /** A pointer already on its way checks again without showing a second action or moving the glow. */
  check(conversationId: string): NativeDriveAnswer {
    const drive = this.drives.get(conversationId)
    return drive ? answerOf(drive) : { state: "active" }
  }

  /** What the person did on the desktop's overlay or with their own input. */
  heard(frame: DesktopDriveFrame) {
    const drive = this.drives.get(frame.conversationId)
    if (!drive) return
    if (frame.event === "person") {
      if (drive.state !== "active") return
      drive.state = "paused"
      drive.input = frame.input
      this.show(frame.conversationId, drive, false)
    } else if (frame.event === "resume") {
      if (drive.state !== "paused") return
      drive.state = "active"
      drive.input = undefined
      drive.lastAt = this.now()
      this.show(frame.conversationId, drive, false)
    } else {
      drive.state = "stopped"
      drive.input = undefined
      this.hide(frame.conversationId, drive)
    }
  }

  /** What a Thread's computer use is now, for a test or a readout. */
  state(conversationId: string): DriveState | undefined {
    return this.drives.get(conversationId)?.state
  }

  /** The Thread's turn ended or its grant went: its glow leaves, and its next turn starts unpaused. */
  leave(conversationId: string) {
    const drive = this.drives.get(conversationId)
    if (!drive) return
    clearInterval(drive.timer)
    this.drives.delete(conversationId)
    this.hide(conversationId, drive)
  }

  close() {
    for (const conversationId of this.drives.keys()) this.leave(conversationId)
  }

  private show(conversationId: string, drive: Drive, acted: boolean) {
    const screen = this.options.screen
    if (!screen || drive.windowId === undefined) return
    const state = drive.state === "paused" ? "paused" : "active"
    drive.shown = true
    void screen({ conversationId, pid: drive.pid, windowId: drive.windowId, state, acted }).then(
      (shown) => {
        // A later answer may have hidden it since.
        if (this.drives.get(conversationId) === drive && drive.state !== "stopped") drive.shown = shown
      },
      () => undefined
    )
  }

  private hide(conversationId: string, drive: Drive) {
    if (!drive.shown) return
    drive.shown = false
    void this.options.screen?.({ conversationId, leave: true }).catch(() => false)
  }

  private watchTurn(conversationId: string, drive: Drive) {
    if (drive.timer) return
    const idleMs = this.options.idleMs ?? 30_000
    drive.timer = setInterval(() => {
      if (this.drives.get(conversationId) !== drive) return
      try {
        drive.authorize()
      } catch {
        this.leave(conversationId)
        return
      }
      // A pause stays on screen until the turn ends, so the person can resume it; an idle agent's glow leaves.
      if (drive.state === "active" && drive.shown && this.now() - drive.lastAt > idleMs) this.hide(conversationId, drive)
    }, this.options.checkMs ?? 1_000)
    drive.timer.unref?.()
  }
}

function answerOf(drive: Drive): NativeDriveAnswer {
  if (drive.state === "paused") return { state: "paused", input: drive.input ?? "press" }
  if (drive.state === "stopped") return { state: "stopped" }
  return { state: "active" }
}
