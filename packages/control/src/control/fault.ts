import { z } from "zod"
export const ControlFaultSchema = z.lazy(() => z.object({
  code: z.string().min(1),
  outcome: z.enum(["not-dispatched", "rejected", "unknown"]),
}))
export type ControlFaultData = z.infer<typeof ControlFaultSchema>
/** Evidence about the failing call alone. Earlier effects belong to the cell's report. */
export type ControlRecovery = {
  dispatch: "not-sent" | "sent" | "unknown"
  next: "stop" | "observe" | "screenshot" | "correct-request" | "ask-user" | "use-different-tool"
}

/** Derive the same advice after a worker or socket hop from the two fields every build preserves. */
export function controlRecovery({ code, outcome }: ControlFaultData): ControlRecovery {
  if (code === "person-paused" || code === "person-stopped")
    return { dispatch: outcome === "not-dispatched" ? "not-sent" : "unknown", next: "stop" }
  if (outcome !== "not-dispatched") {
    // A rejection alone doesn't say whether input reached the target.
    const sent = code === "step-unmet" || code === "step-interrupted"
    return { dispatch: sent ? "sent" : "unknown", next: "observe" }
  }
  switch (code) {
    case "window-changed":
    case "stale-view":
      return { dispatch: "not-sent", next: "screenshot" }
    case "destructive-step":
      return { dispatch: "not-sent", next: "ask-user" }
    case "page-input-required":
    case "foreground-unavailable":
    case "desktop-unavailable":
    case "driver-unavailable":
      return { dispatch: "not-sent", next: "use-different-tool" }
    case "invalid-request":
    case "syntax-error":
      return { dispatch: "not-sent", next: "correct-request" }
    default:
      return { dispatch: "not-sent", next: "observe" }
  }
}

export class ControlFault extends Error {
  get recovery(): ControlRecovery {
    return controlRecovery(this)
  }

  constructor(
    readonly code: string,
    message: string,
    readonly outcome: ControlFaultData["outcome"]
  ) {
    super(message)
    this.name = "ControlFault"
  }
}
export function controlFaultData(cause: unknown): ControlFaultData | undefined {
  const direct = ControlFaultSchema.safeParse(cause)
  if (direct.success) return direct.data
  const wrapped = z.object({ detail: ControlFaultSchema }).safeParse(cause)
  return wrapped.success ? wrapped.data.detail : undefined
}

/** Only for caller input, before dispatch. Never use for a backend response. */
export function controlInput<T>(
  result: z.ZodSafeParseResult<T>,
  operation: string,
  hint: string
): T {
  if (result.success) return result.data
  throw new ControlFault(
    "invalid-request",
    controlInputMessage(result.error, operation, hint),
    "not-dispatched"
  )
}

/** Bounded diagnostics describe fields, never serialize the submitted payload. */
export function controlInputMessage(
  error: z.ZodError,
  operation: string,
  hint: string
): string {
  const issues = error.issues.slice(0, 3).map((issue) => {
    const path = issue.path.map(String).join(".").slice(0, 100) || "input"
    const detail =
      issue.code === "unrecognized_keys"
        ? `Unknown fields: ${issue.keys
            .slice(0, 3)
            .map((key) => JSON.stringify(key.slice(0, 60)))
            .join(", ")}`
        : issue.message.replace(/\s+/g, " ").slice(0, 220)
    return `${path}: ${detail}`
  })
  return `Invalid ${operation}. ${issues.join("; ")}. ${hint}`
}
