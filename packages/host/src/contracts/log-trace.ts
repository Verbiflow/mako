import { z } from "zod"

/**
 * What `mako-host trace`, the `mako:trace` host call and Settings › Diagnostics ask of the logs (`docs/tracing.md`):
 * the lines naming one id, or one area's, in a window, from this device and the person's other paired devices that
 * are online, in one timeline. Read-only everywhere: nothing a trace reads is changed or sent anywhere else.
 */
export type TraceQuery = {
  /** A correlation id, or a Thread, conversation, session or device id: every line naming it. */
  id?: string
  /** One area's lines (a log line's scope, as `docs/tracing.md` lists them). */
  area?: string
  /** The window, in ms since the epoch; an id's defaults to every day kept, an area's to the last hour. */
  since?: number
  until?: number
  /** The most lines a device answers; the newest are kept. */
  limit?: number
}

export const TraceQuerySchema = z.lazy(() => z.object({
  id: z.string().min(8).max(200).optional(),
  area: z.string().min(1).max(80).optional(),
  since: z.number().optional(),
  until: z.number().optional(),
  limit: z.number().int().positive().optional(),
}))

/** One line as written, with when and which log it came from. */
export type TraceLine = {
  at: number
  level: "info" | "warn" | "error"
  scope: string
  /** The whole line as the log holds it, scrubbed and masked again as it was read. */
  text: string
  /** `host` and `syncd` are files; `memory` a line the host holds for a while, such as one a summary counted. */
  source: "host" | "syncd" | "memory"
  /** The device it came from, in a merged trace. */
  device?: string
}

const TraceLineSchema = z.lazy(() => z.object({
  at: z.number(),
  level: z.enum(["info", "warn", "error"]),
  scope: z.string(),
  text: z.string(),
  source: z.enum(["host", "syncd", "memory"]),
  device: z.string().optional(),
}))

/** What one device answers for its own logs. */
export type TraceLines = { lines: TraceLine[]; truncated: boolean }

export const TraceLinesSchema = z.lazy(() => z.object({ lines: z.array(TraceLineSchema), truncated: z.boolean() }))

/** How asking a device went: read, not online, not paired, too old to answer, or failed. */
export type TraceDevice = {
  name: string
  outcome: "read" | "offline" | "unpaired" | "unsupported" | "failed"
  reason?: string
  lines?: number
}

const TraceDeviceSchema = z.lazy(() => z.object({
  name: z.string(),
  outcome: z.enum(["read", "offline", "unpaired", "unsupported", "failed"]),
  reason: z.string().optional(),
  lines: z.number().optional(),
}))

/** A trace across devices: every line in time order, and how each device answered. */
export type TraceAnswer = {
  lines: TraceLine[]
  devices: TraceDevice[]
  truncated: boolean
}

export const TraceAnswerSchema = z.lazy(() => z.object({ lines: z.array(TraceLineSchema), devices: z.array(TraceDeviceSchema), truncated: z.boolean() }))

/** What `mako:trace` takes beyond the query: whether to ask the person's other devices too. */
export type TraceRequest = TraceQuery & { devices?: "here" | "all" }

/** The trust check's name for a trace's read of another device's logs (`DeviceTrustHost.check`). */
export const TRACE_LINES_ACTION = "mako:trace-lines"
