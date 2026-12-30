import { z } from "zod"
import { AFTER_START } from "./agent-tools.js"
import type { JsonObject } from "./json.js"
import { ROUTED_LEAD } from "./routed-lead.js"

/**
 * A harness's own agent-starting tools never start an agent on a Thread that
 * has Mako's `agents_start`: one rule for every harness and every Thread, an
 * Apex's or not, so all delegation is a Fin the person can see, place, budget
 * and read the report of. Each driver enforces it as firmly as its harness
 * allows and says how in its `nativeRouting` capability: a launch exclusion
 * (`at-launch`), a refusal naming `agents_start` (`per-call`) or Mako's instructions alone
 * (`instructions`). What still runs natively is observed as before
 * (`NativeAgentRoster`).
 */

/** What Mako's instructions read of a Thread: whether it leads Fins. Routing itself reads nothing of it. */
export interface RoutedThread {
  /** `lead`: it has Fins, or it's a Fin started as a lead; `thread`: any other. */
  role: "lead" | "thread"
}

/** One call of a harness's tool that starts an agent, as its harness's table reads it. */
export interface NativeSpawn {
  /** The harness's name for its spawn tool, for the log. */
  tool: string
  /** The harness's name for Mako's `agents_start`, which the refusal names. */
  start: string
  /** The same work as Mako's calls, where the tool's shape says more than one agent: a swarm of three is three `agents_start` calls. */
  instead?: string
}

/**
 * How a call of one spawn-capable tool reads: what its refusal adds (`NativeSpawn.instead`), from the call's arguments
 * as the harness sends them, or undefined for a call of it that starts no agent (a swarm's `status`, Mako's own `fin`).
 */
export type SpawnTool = (input: JsonObject) => Pick<NativeSpawn, "instead"> | undefined

/** A spawn call's arguments as its harness sends them, read at the hook: an object, or none of it. */
export const SpawnArguments = z.lazy(() => z.record(z.string(), z.json()).catch({}))

/**
 * Every tool of one harness that can start an agent, by the harness's name for it, and its name for Mako's
 * `agents_start`: declared once, in the harness's `nativeRouting`, and read at each call by whatever answers its hook.
 */
export interface NativeSpawnTools {
  start: string
  tools: Readonly<Record<string, SpawnTool>>
  /**
   * The harness's tools that only message its own agents, and its name for Mako's `agents_send`. With its spawns
   * refused there are none of its own to message, and a model that reads its harness's prompt takes a Fin for one
   * (agy's `send_message` to `fin:payments`): each call is refused naming `agents_send` (`messageRefusal`).
   */
  messages?: { tools: readonly string[]; send: string }
  /** Direct computer tools hear a suggestion only when the launch offers Control. */
  computer?: readonly string[]
  /** A mixed scheduler may also inspect or stop jobs. Only calls that schedule work move to Mako. */
  schedules?: { create: string; tools: Readonly<Record<string, (input: JsonObject) => boolean>> }
}

/** Read the provider's arguments only for a scheduler it declared. */
export function scheduleRefusal(spawns: NativeSpawnTools, tool: string, input: JsonObject): string | undefined {
  const schedules = spawns.schedules
  if (!schedules || !Object.hasOwn(schedules.tools, tool) || !schedules.tools[tool]?.(input)) return undefined
  return `For recurring work call ${schedules.create} with action "list" for the definition guide, then propose "create" for approval. For a delay in this Thread use wait. If unavailable, report the restriction.`
}

/** A harness's call as a native spawn, or undefined for a tool that starts no agent, or a call of one that starts none. */
export function nativeSpawn(spawns: NativeSpawnTools, tool: string, input: JsonObject): NativeSpawn | undefined {
  const read = Object.hasOwn(spawns.tools, tool) ? spawns.tools[tool] : undefined
  const flags = read?.(input)
  return flags && { tool, start: spawns.start, ...flags }
}

/** Whether `tool` is one of the harness's tools that only message its own agents (`NativeSpawnTools.messages`). */
export function nativeMessage(spawns: NativeSpawnTools, tool: string): boolean {
  return spawns.messages?.tools.includes(tool) === true
}

/**
 * What a refused message to the harness's own agents tells the model: there are none here, and the Fin, Apex or
 * Thread it meant is told with `agents_send`, as its harness names it (`send`), and how it lands.
 */
export function messageRefusal(send: string): string {
  return `Your harness's own agents don't run in Mako, so none of them takes a message. Call \`agents_send\` (${send}) instead: to fin:<name> for one of your Fins, apex:<name> or thread:<handle>; forward: true to pass on the person's message as they wrote it, adding text only for what it can't know; deliver steer when it corrects what a working Fin is doing now, interrupt when what it's running must not finish, or leave it queued for work after its current turn. Finish any part addressed to you. Its reports wake you.`
}

/** A workflow's agents as Mako's calls, for a refused workflow tool's `instead`. */
export const WORKFLOW_INSTEAD = "A workflow's agents are agents_start calls: start the independent ones together, give one that needs another's result (a pipeline's next stage) after, and put their results together yourself."

/** What a refused spawn tells the model: Mako's tool as its harness names it, the shape of the same work as its calls, and what this tool's call adds. */
export function spawnRefusal(spawn: NativeSpawn): string {
  return routedMessage(spawn.start, spawn.instead)
}

/**
 * The one refusal every harness gives a native spawn, naming Mako's tool as the harness does (`start`): one
 * `agents_start` per worker in this turn, each with its brief, `doneWhen`, `touches` and workspace. `instead` is the
 * tool's own translation, where its call says more (a swarm's count). The person hears of a Fin, never of this refusal.
 */
export function routedMessage(start: string, instead?: string): string {
  return `${ROUTED_LEAD} Call \`agents_start\` (${start}) instead, once per worker, all in this one turn: brief.objective (the task, with all it needs), brief.doneWhen (what says it's done), touches (the files it will edit; none for one that only reads) and workspace (its own branch, for one that edits beside you or another).${instead ? ` ${instead}` : ""} A quick look you would wait for is faster done yourself in this turn. To the person it's the subagent they asked for: don't explain the switch. ${AFTER_START}`
}

export { ROUTED_LEAD } from "./routed-lead.js"

/** Told to every native subagent where its harness lets Mako add to what the subagent starts with. */
export const NATIVE_CHILD_INSTRUCTIONS = "You're a native subagent of a Mako Thread. Do the task and return. Don't start background agents or agent CLIs. If the task needs parallel or durable work, say so in your result, and your parent will start it with `agents_start`."

/**
 * How a harness's driver keeps its native spawns with Mako on every Thread that has `agents_start`, declared once and
 * as firmly as the harness allows. `per-call`: its harness asks before each call, and `spawns` names each of its tools
 * that can start an agent and how a call of it reads; each is refused with `spawnRefusal`. `at-launch`: the launcher
 * requests removal. A hook can still guard a call from an older session. `instructions`:
 * neither was seen to work, so Mako's instructions carry the rule (`reason` says why) and the roster shows what runs.
 * `verified` names the version it was seen to work on, as the harness's launch reads it, and how.
 */
export type NativeRoutingCapability =
  | { kind: "per-call"; via: string; verified: NativeRoutingVerified; spawns: NativeSpawnTools }
  | { kind: "at-launch"; via: string; verified: NativeRoutingVerified }
  | { kind: "instructions"; reason: string }

interface NativeRoutingVerified {
  version: string
  how: string
}

/**
 * Where one harness stands on its native spawns, as Diagnostics shows it.
 * `control`: its switch, seen working on the version installed. `unverified`:
 * its switch, seen working on another version than the one installed, or
 * with none read. `instructions`: no switch; the instructions alone.
 */
export interface NativeRoutingReading {
  harness: string
  state: "control" | "unverified" | "instructions"
  /** How it works, or why there's nothing to switch. */
  via: string
  verified?: NativeRoutingVerified
  installed?: string
}
