import { z } from "zod"
import { applicationGuidance, guidanceVersion } from "../computer/applications/catalog.js"
import type { ControlCall, ControlObservation } from "./client.js"
import { PRESENT, presented } from "./present.js"

interface WindowRead {
  pid: number
  window_id: number
  observation: string
}

export interface ApplicationGuidanceOptions {
  enabled: boolean
  /** Host-only lookup. Return nothing unless this exact read still belongs to
   * an approved window of the verified process on this session's device.
   * Generation must change on process/window reuse or renewed approval. */
  verifiedIdentity(read: Readonly<WindowRead>): {
    platform: "darwin"
    bundleId: string
    generation: string
  } | undefined
}

const IdentitySchema = z.lazy(() => z.object({
  platform: z.literal("darwin"),
  bundleId: z.string().min(1).max(255).regex(/^[A-Za-z0-9.-]+$/),
  generation: z.string().max(256).regex(/\S/),
}).strict())

function identity(options: ApplicationGuidanceOptions, read: WindowRead) {
  try {
    if (options.enabled === true)
      return IdentitySchema.safeParse(options.verifiedIdentity(read)).data
  } catch {
    // A missing host binding must never fail a read.
  }
  return undefined
}

const sessions = new WeakMap<ControlCall, (view: ControlObservation) => void>()

/** Wrap once per local session. No identity or advice travels on the call. */
export function withApplicationGuidance(call: ControlCall, options: ApplicationGuidanceOptions): ControlCall {
  if (options.enabled !== true || call.device !== undefined) return call
  const scoped: ControlCall = (action, args) => call(action, args)
  const printed = new Set<string>()
  sessions.set(scoped, (view) => {
    if (view.target.kind !== "window" || !view.observation.trim()) return
    const { pid, window_id } = view.target
    const read = Object.freeze({ pid, window_id, observation: view.observation })
    const initial = identity(options, read)
    if (!initial) return
    const key = JSON.stringify([guidanceVersion, initial.platform, initial.bundleId])
    if (printed.has(key)) return
    const advice = applicationGuidance(initial.platform, initial.bundleId)
    if (!advice || Buffer.byteLength(advice) > 512 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(advice)) return

    // Internal reads (locators, assertions) must not consume the first print.
    const original = view[PRESENT].bind(view)
    let pending = true
    presented(view, () => {
      const text = original()
      if (!pending || printed.has(key)) return text
      pending = false
      if (
        view.target.kind !== "window" ||
        view.target.pid !== pid ||
        view.target.window_id !== window_id ||
        view.observation !== read.observation
      ) return text
      const current = identity(options, read)
      if (current?.generation !== initial.generation || current.bundleId !== initial.bundleId) return text
      printed.add(key)
      return `App guidance (advisory only) — ${advice}\n${text}`
    })
  })
  return scoped
}

export function presentApplicationGuidance(call: ControlCall, view: ControlObservation): void {
  sessions.get(call)?.(view)
}
