import { z } from "zod"
import { backgroundRole } from "./harnesses/background.js"
import type { BackgroundAct, BackgroundWork } from "./harnesses/vocabulary.js"
import type { ToolArguments, ToolKind } from "./tool-identity.js"

export type { BackgroundAct, BackgroundWork } from "./harnesses/vocabulary.js"

/**
 * What one call does to work that outlives a call, read from its harness's declaration (`BACKGROUND_ROLES`) and else
 * its kind: it starts a command or an agent, named for later calls by `handle` where it says one; or it acts on
 * earlier work, named by `handles`; `over` marks a stop that failed only because its work had already finished.
 */
export type BackgroundCall =
  | { starts: BackgroundWork; handle?: string }
  | { acts: BackgroundAct; on: BackgroundWork | "either"; handles: string[]; over?: true }

export interface BackgroundSource {
  harness?: string
  /** The tool that ran: a wrapper's inner tool where there is one. */
  name: string
  kind: ToolKind
  args?: ToolArguments
  result?: string
}

/** The arguments that name earlier work, by kind, where its harness declares none. */
const COMMAND_KEYS = ["shell_id", "shellId", "bash_id", "task_id", "taskId", "task_ids", "session_id", "sessionId", "cell_id", "id"]
const AGENT_KEYS = ["agent_id", "agentId", "target", "to", "task_id", "task_ids", "id"]

const KIND_ACTS: ReadonlyMap<ToolKind, readonly [BackgroundAct, BackgroundWork]> = new Map([
  ["shell-output", ["read", "command"]],
  ["shell-input", ["input", "command"]],
  ["shell-stop", ["stop", "command"]],
  ["agent-wait", ["read", "agent"]],
  ["agent-message", ["input", "agent"]],
])

/** A handle as a call names it: text, or a number (Codex's session), alone or in a list (Grok's `task_ids`). */
const Handle = z.lazy(() => z.union([z.string().trim().min(1), z.number().transform(String)]))
const Handles = z.lazy(() => z.union([Handle.transform((one) => [one]), z.array(Handle)]))

/** The texts under `keys` in `args`, a list's each. */
function texts(args: ToolArguments | undefined, keys: readonly string[]): string[] {
  for (const key of keys) {
    const found = Handles.safeParse(args?.[key]).data
    if (found?.length) return found
  }
  return []
}

export function backgroundCall({ harness, name, kind, args, result }: BackgroundSource): BackgroundCall | undefined {
  const role = backgroundRole(harness, name)
  const declared = role?.handle?.args
  const keys = declared === undefined ? undefined : [declared].flat()
  const byKind = KIND_ACTS.get(kind)
  const chosen = role?.by && texts(args, [role.by.key])[0]
  let act = role?.by ? (chosen && role.by.values[chosen.toLowerCase()]) || "read" : role?.acts ?? byKind?.[0]
  if (act) {
    if (act === "input" && role?.input !== undefined && !texts(args, [role.input]).length) act = "read"
    const on = role?.on ?? byKind?.[1] ?? "command"
    const handles = act === "list" ? [] : texts(args, keys ?? (on === "agent" ? AGENT_KEYS : COMMAND_KEYS))
    return { acts: act, on, handles, ...(act === "stop" && result !== undefined && role?.over?.test(result) && { over: true as const }) }
  }
  const starts = kind === "shell" || kind === "code" ? "command" : kind === "agent" ? "agent" : undefined
  if (!starts) return undefined
  const handle = texts(args, keys ?? []).at(0) ?? (result && role?.handle?.result?.exec(result)?.[1])
  return handle ? { starts, handle } : { starts }
}
