import { z } from "zod"
import { ControlFault } from "@mako/control/control"
import { NativeDriveAnswerSchema, type NativeDriveAnswer, type NativeDriveRequest, type PersonInput } from "./contracts/native-drive.js"

/**
 * Before each input an agent sends to an app's window, its control session asks the host whether the input may go
 * (`NativeDrives` in the host). The host shows the person which window Mako drives, with Stop, and pauses the Thread
 * when they take over with their own keyboard, mouse or trackpad. A paused or stopped Thread's input is refused here,
 * before the driver is asked, with words that say it is the person's decision and how it resumes.
 *
 * Standalone control has no host. Once a host is configured, losing its answer cannot undo a person's Stop.
 */

const AnswerSchema = z.lazy(() => z.object({ ok: z.literal(true), value: NativeDriveAnswerSchema }))

/** The longest an input waits for the host's answer; it answers from memory, in a millisecond or two. */
export const DRIVE_ANSWER_LIMIT_MS = 1_000

const TOOK_OVER = {
  press: "clicked in the window you were driving",
  scroll: "scrolled in the window you were driving",
  key: "typed in the app you were driving",
  escape: "pressed Escape",
} satisfies Record<PersonInput, string>

/** The person's own decisions: a program that ends on one ended as they asked, not on a failure. */
export const PERSON_FAULTS: ReadonlySet<string> = new Set(["person-paused", "person-stopped"])

/** The refusal for an input the person's pause or Stop holds back, or nothing when it may go. */
export function driveRefusal(answer: NativeDriveAnswer): ControlFault | undefined {
  if (answer.state === "paused")
    return new ControlFault(
      "person-paused",
      `Paused by the person: they ${TOOK_OVER[answer.input]}, so Mako paused your computer use and sent nothing. This is ` +
        "not an error, and nothing is broken or needs retrying. Stop using the computer for this turn and tell them what " +
        "you were doing and what is left; you can go on when they reply.",
      "not-dispatched"
    )
  if (answer.state === "stopped")
    return new ControlFault(
      "person-stopped",
      "Stopped by the person: they pressed Stop on the bar under the window, which ends your computer use for this turn. " +
        "Nothing was sent. This is not an error. Tell them what you were doing and what is left, and use the computer " +
        "again only once they ask in a new message.",
      "not-dispatched"
    )
}

function unavailable(): never {
  throw new ControlFault("drive-unavailable", "Cannot confirm that computer control is still active. Reconnect and observe the window again. Nothing was sent.", "not-dispatched")
}

export class NativeDriveGate {
  private readonly env: NodeJS.ProcessEnv
  private readonly send: typeof fetch
  constructor(env: NodeJS.ProcessEnv = process.env, send: typeof fetch = fetch) {
    this.env = env
    this.send = send
  }

  async before(request: NativeDriveRequest, signal?: AbortSignal, mode: "show" | "check" = "show"): Promise<NativeDriveAnswer> {
    const url = this.env.MAKO_CONTROL_URL
    const token = this.env.MAKO_CONTROL_TOKEN
    signal?.throwIfAborted()
    if (!url && !token) return { state: "active" }
    if (!url || !token) unavailable()
    try {
      const endpoint = new URL(url)
      if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1") unavailable()
      endpoint.pathname = "/computer-drive"
      const timeout = AbortSignal.timeout(DRIVE_ANSWER_LIMIT_MS)
      const response = await this.send(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(mode === "check" && { "x-mako-drive": "check" }),
        },
        body: JSON.stringify(request),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      const answer = AnswerSchema.safeParse(await response.json())
      if (response.ok && answer.success) return answer.data.value
    } catch {
      signal?.throwIfAborted()
    }
    unavailable()
  }
}
