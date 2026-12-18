import { randomUUID } from "node:crypto"
import type { z } from "zod"
import type { ComputerObservationSchema } from "./contracts/control-preview.js"

type Observation = z.infer<typeof ComputerObservationSchema>

/** Conflate preview updates; delivery cannot hold up or fail a native tool call. */
export class ComputerObservationClient {
  private pending?: { value: Observation; visit?: string }
  private source?: { pid: number; windowId: number; visit: string }
  private sending: Promise<void> | undefined
  private closed = false
  private readonly env: NodeJS.ProcessEnv
  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env
  }

  submit(observation: Observation, expected?: string) {
    if (
      this.closed ||
      !this.env.MAKO_CONTROL_URL ||
      !this.env.MAKO_CONTROL_TOKEN
    )
      return
    if (expected && this.source?.visit !== expected) return
    // Conflation can hide the whole intermediate visit in A → B → A. Assign identity before it happens.
    const target = observation.window
    if (target && (this.source?.pid !== target.pid || this.source.windowId !== target.windowId))
      this.source = { ...target, visit: randomUUID() }
    const visit = target && this.source?.visit
    this.pending = { value: observation, visit }
    this.send()
    return visit
  }

  private send() {
    this.sending ??= this.flush().finally(() => {
      this.sending = undefined
      if (this.pending && !this.closed) this.send()
    })
  }

  private async flush() {
    while (this.pending && !this.closed) {
      const { value, visit } = this.pending
      this.pending = undefined
      try {
        const endpoint = new URL(this.env.MAKO_CONTROL_URL ?? "")
        if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1")
          return
        endpoint.pathname = "/computer-observation"
        await fetch(endpoint, {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: `Bearer ${this.env.MAKO_CONTROL_TOKEN}`,
            "content-type": "application/json",
            // Older hosts validate the body strictly and ignore this header.
            ...(visit && { "x-mako-preview-visit": visit }),
          },
          body: JSON.stringify(value),
          signal: AbortSignal.timeout(1500),
        }).then((response) => response.body?.cancel())
      } catch {
        /* Agent output remains authoritative when its optional preview is unavailable. */
      }
    }
  }

  close() {
    this.closed = true
    this.pending = undefined
  }
}
