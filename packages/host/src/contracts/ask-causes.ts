import { namesWords, type AgentAskWant, type VariablesProvide } from "./agent-asks.js"

/**
 * What an ask waits on that other Threads may wait on too, so one answer can go to each (the Inbox's row of a cause, a
 * Fin's Apex told once): `variables:<project>:<NAMES>` for a project's values. A Thread's own variable, and every other
 * kind of ask, is its Thread's alone. Worked out from what the ask carries, never kept, so every device and build says
 * the same. `secrets:<server>` for a server on Mako's list that waits on its values (a Thread's own server is its
 * alone). Kinds that join name theirs here: `device:<device>`.
 */
export function askCause(want: AgentAskWant): string | undefined {
  return want.kind === "variables" ? variablesCause(want) : undefined
}

/** A `variables` ask's cause, from what its card takes (`FinAsk.provide` for a Fin's). */
export function variablesCause(provide: VariablesProvide): string | undefined {
  if (provide.server) return provide.scope === "project" ? `secrets:${provide.server}` : undefined
  return provide.scope === "project" ? `variables:${provide.cwd}:${[...provide.names].sort().join(",")}` : undefined
}

/** A cause as a row says what it waits on: "STRIPE_KEY", "STRIPE_KEY and DATABASE_URL", "values for linear". */
export function causeWords(cause: string): string {
  const [kind, ...rest] = cause.split(":")
  if (kind === "secrets") return `values for ${rest.join(":")}`
  return kind === "variables" ? namesWords(rest.at(-1)?.split(",") ?? []) : rest.join(":")
}
