import { randomUUID } from "node:crypto"
import { waitInputError } from "./wait-admission.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { MethodTable } from "../base/methods.js"
import { machineCall, NOT_THE_PERSON } from "../base/host-client.js"
import { AskedMoves } from "../base/asked-moves.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { AccessTier } from "../contracts/access.js"
import type { AgentCaller } from "../contracts/agents.js"
import type { AgentToolRole } from "../contracts/agent-tools.js"
import type { MoveTarget, ThreadContinueOutcome, ThreadHandOff, ThreadMoveOutcome, ThreadReturnOutcome } from "../contracts/cloud-threads.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import { toolMeta } from "../contracts/mcp-reach.js"
import type { AgentAskWant } from "../contracts/agent-asks.js"
import type { DeviceMoveCheck } from "../contracts/device-move-check.js"
import { AFTER_MOVE, THREAD_TOOLS, type ThreadMoveRefused, type ThreadToolDefinition, type ThreadsMoveInput, type ThreadsMoveResult } from "../contracts/thread-tools.js"
import { moveCorrelation, namedUuid } from "./cloud-moves.js"
import type { AgentAskGate } from "./agent-ask-gate.js"
import { logMoveDiagnostic, moveDiagnosticReason } from "./move-diagnostics.js"
import { localWords } from "@mako/protocol/computer-words"

/** Where a conversation's Thread runs, as its row says it: here, in the cloud, or on another device. */
export type ThreadPlace = "here" | "cloud" | "device"

/** The host's own moves, as the app presses them: `mako:thread-move`, `mako:thread-return` and `mako:thread-continue`. */
export interface HostMoves {
  /** `to`: another of the person's devices, as `mako:thread-move` takes it; the cloud without it. */
  move(conversationId: string, move: string, handOff?: ThreadHandOff, to?: MoveTarget): Promise<ThreadMoveOutcome>
  /** Why a handoff of the Thread couldn't go now, read without changing anything; undefined when it could. */
  refusal(conversationId: string, to?: MoveTarget): Promise<string | undefined>
  /**
   * Why the tree of agents the Thread is part of keeps it here, once the records of Fins it just started elsewhere
   * settled (`CloudMoves.treeKeepsSettled`); undefined when none does.
   */
  treeKeeps(conversationId: string): Promise<string | undefined>
  /**
   * What a move to another of the person's devices would meet there (`CloudMoves.check`): its harnesses, its Mako and
   * its reach of the remote, each with its fix, weighed before anyone is asked.
   */
  check?(conversationId: string, to: MoveTarget): Promise<DeviceMoveCheck>
  bringBack(conversationId: string, move: string): Promise<ThreadReturnOutcome>
  /**
   * A cloud Thread taken by another of the person's devices: that device's own return (`mako:thread-return`), relayed;
   * absent where this host can't reach them.
   */
  bringTo?(conversationId: string, move: string, to: { device: string; name: string }): Promise<ThreadReturnOutcome>
  continue(conversationId: string, op: string): Promise<ThreadContinueOutcome>
}

export interface ThreadMoveToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  /** The conversation the person's own call names, by its ID or its Thread's handle or ID (`conversationNamed`); as named without it. */
  named?(conversation: string): { conversation: string } | { why: string }
  place(conversationId: string): ThreadPlace | undefined
  tier(conversationId: string): AccessTier | undefined
  /** In a turn, or holding prompts that will start one. */
  busy(conversationId: string): boolean
  /** The Thread works in its own worktree, from which a move hands off. */
  ownWorktree(conversationId: string): boolean
  /** This host is a cloud machine: its Threads are brought back from their Mac. */
  machine: boolean
  moves(): HostMoves | undefined
  /**
   * The person's device a name names (`deviceNamed`): this one, another by its ID and name, or why none does; absent
   * where this host can't reach the person's other devices.
   */
  device?(name: string): Promise<{ here: true } | { device: string; name: string } | { why: string }>
  /** Where an agent's asks wait for the person. */
  gate: AgentAskGate
  /**
   * Why a public API run's Thread may not move itself to `to`: another device, this one (`here`) or the cloud, where
   * its key doesn't name that place, or a device doesn't accept API runs. Undefined where it may, and for every other
   * Thread. Its binding goes with it (`Apexes.carriedNotes`), so it keeps its key's limits where it lands.
   */
  apiRunRefusal?(conversationId: string, to: MoveTarget | "cloud" | "here"): Promise<string | undefined>
  /** Mako's note to an agent, once per `key`: it ended its turn to move and the Thread stayed. */
  tell?(conversationId: string, key: string, text: string): Promise<void>
  /** Where the agents that ended their turns to move are kept (`AskedMoves`); in memory alone without it. */
  asked?: string
  /** How long after an agent's answer its handoff starts, so the answer reaches it first. */
  handOffAfterMs?: number
}

type Pending = { conversationId: string; move: string; to?: MoveTarget }

const refused = (reason: ThreadMoveRefused["refused"], why: string): ThreadMoveRefused => ({ refused: reason, why })

/**
 * An agent's or a shell's move of a Thread between this Mac and the cloud, through the moves the app presses. An agent
 * moves its own Thread: on full access at once, below it once the person allows it (`AgentAsk`).
 * A Thread in its own worktree hands off, its running turn paused here and going on in the cloud; one in the main
 * checkout waits for its turns to end, then goes onto its own branch and to the cloud, as Move to the cloud does. The
 * person's own call (a shell outside a Thread) names the conversation and waits for the move's end.
 */
export class ThreadMoveTool {
  readonly #deps: ThreadMoveToolDeps
  /** Moves of Threads in the main checkout, waiting for their turns to end. */
  readonly #afterTurn = new Map<string, Pending>()
  /** The agents behind those moves, who go on from Mako's word if the Thread stays. */
  readonly #asked: AskedMoves

  constructor(deps: ThreadMoveToolDeps) {
    this.#deps = deps
    this.#asked = new AskedMoves(deps.asked)
  }

  /** What the last host left is taken up: an agent whose move waited for its turn's end when that host stopped hears it didn't go. */
  resume(): void {
    for (const [id, at] of this.#asked.left()) {
      if (this.#deps.place(id) === "here") this.#stayed(id, `restart\0${at}`, "Mako restarted before it could.")
      this.#asked.heard(id)
    }
  }

  async move(caller: AgentCaller, input: ThreadsMoveInput): Promise<ThreadsMoveResult> {
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (caller.kind === "agent" && !own) {
      if (this.#deps.machine) return this.#fromTheMac(input, undefined)
      return refused("no-thread", "No conversation here has that Session. Call it from a Thread's mako tools, or its shell, where MAKO_SESSION_ID names it.")
    }
    if (own && input.conversation && input.conversation !== own) return refused("not-yours", "An agent moves its own Thread only: leave conversation out.")
    // An API run's agent moves its Thread only where its key allows, whatever its access; the person moves it anywhere.
    const unbound = (to: MoveTarget | "cloud" | "here") => (own ? this.#deps.apiRunRefusal?.(own, to) : undefined)
    const named = own || !input.conversation ? undefined : (this.#deps.named?.(input.conversation) ?? { conversation: input.conversation })
    if (named && "why" in named) return refused("no-thread", named.why)
    const conversationId = own ?? named?.conversation
    if (!conversationId) return refused("no-thread", "Name the conversation whose Thread moves (--conversation), or call it from a Thread's shell.")
    if (this.#deps.machine) return this.#fromTheMac(input, own)
    const moves = this.#deps.moves()
    if (!moves) return refused("unavailable", localWords("Moving to the cloud needs this Mac signed in to Mako Cloud."))
    const place = this.#deps.place(conversationId)
    if (!place) return refused("no-thread", "Mako doesn't know that conversation here.")
    const key = namedUuid(`thread move\0${caller.kind === "agent" ? caller.session : "person"}\0${input.clientKey}`)
    if (input.to === "device") {
      if (!input.device) return refused("no-device", "Name the device: to: device with device set to its name, as the account lists the person's devices.")
      const found = (await this.#deps.device?.(input.device)) ?? { why: "This host can't reach the person's other devices: it isn't signed in to Mako." }
      if ("why" in found) return refused("no-device", found.why)
      // This device named: a Thread here is here already; a cloud Thread comes back, as Bring it back does.
      if ("here" in found) {
        if (place === "here") return refused("already-there", "This Thread runs on this device already.")
        if (place === "device") return refused("not-yours", "This Thread runs on another device: move it from there.")
        const why = await unbound("here")
        if (why) return refused("place-unavailable", why)
        return returned(await moves.bringBack(conversationId, key))
      }
      // A cloud Thread goes straight there: that device takes it, cloned if need be, whichever device it came from.
      if (place === "cloud") {
        if (!moves.bringTo) return refused("unavailable", `This host can't reach ${found.name} to take the Thread there.`)
        const why = await unbound({ device: found.device, name: found.name })
        if (why) return refused("place-unavailable", why)
        return returned(await moves.bringTo(conversationId, key, { device: found.device, name: found.name }))
      }
      if (place === "device") return refused("not-yours", `This Thread runs on another device: move it to ${found.name} from there.`)
      return this.#toPlace(moves, conversationId, key, own, { device: found.device, name: found.name })
    }
    if (input.to === "back") {
      if (place === "here") return refused("already-there", localWords("This Thread runs on this Mac already."))
      if (place === "device") return refused("not-yours", "This Thread runs on another device: bring it back from there, or continue it in the cloud.")
      const why = await unbound("here")
      if (why) return refused("place-unavailable", why)
      return returned(await moves.bringBack(conversationId, key))
    }
    if (place === "cloud") return refused("already-there", "This Thread runs in the cloud already.")
    if (place === "device") {
      if (own) return refused("not-yours", "An agent moves its own Thread only.")
      return continued(await moves.continue(conversationId, key))
    }
    return this.#toPlace(moves, conversationId, key, own)
  }

  /** A Thread here moving to the cloud, or to another of the person's devices (`to`): the same move either way. */
  async #toPlace(moves: HostMoves, conversationId: string, key: string, own: string | undefined, to?: MoveTarget): Promise<ThreadsMoveResult> {
    // A Fin, or an Apex with Fins that haven't ended, stays with its tree: said now, whoever asks, before the person is
    // asked to allow a move that can't happen or a turn's end is waited for.
    const kept = await moves.treeKeeps(conversationId)
    if (kept) return refused("kept-here", kept)
    // An API run's agent moves its Thread only where its key allows, whatever its access; the person moves it anywhere.
    const bound = own ? await this.#deps.apiRunRefusal?.(conversationId, to ?? "cloud") : undefined
    if (bound) return refused("place-unavailable", bound)
    // What the device would refuse is said now, with its fix, before the person is asked to allow it or a turn waits:
    // a harness it lacks or hasn't signed in, a Mako to update, a remote it can't reach.
    const check = to ? await moves.check?.(conversationId, to) : undefined
    if (check && check.kind !== "ready") return refused("kept-here", check.reason)
    if (!own) return moved(await moves.move(conversationId, key, this.#deps.busy(conversationId) ? { why: "asked" } : undefined, to))
    const handsOff = this.#deps.ownWorktree(conversationId)
    if (handsOff) {
      const refusal = await moves.refusal(conversationId, to)
      if (refusal) return refused("kept-here", refusal)
    }
    if (this.#deps.tier(conversationId) !== "full") return this.#ask(conversationId, key, handsOff, to)
    return this.#go(conversationId, key, handsOff, to)
  }

  /** The person allowed an agent's ask: the Thread moves as a full-access agent's would, if it's still here. */
  allowed(conversationId: string, want: Extract<AgentAskWant, { kind: "move" }>): void {
    if (this.#deps.place(conversationId) === "here") this.#go(conversationId, want.move, this.#deps.ownWorktree(conversationId), want.to)
  }

  /** Acknowledge the person's choice on its cloud owner; the answering client opens Bring it back on their Mac. */
  allowedBack(conversationId: string): void {
    if (!this.#deps.machine || !this.#deps.place(conversationId)) throw new Error(localWords("That cloud Thread is no longer here to answer. Open its Thread on your Mac to bring it back."))
    // No host move runs here, and this acknowledgement says nothing of whether the client completed its return.
  }

  /** A conversation's turn ended: a move waiting for it goes now. */
  settled(conversationId: string): void {
    const pending = this.#afterTurn.get(conversationId)
    if (!pending || this.#deps.busy(conversationId)) return
    this.#afterTurn.delete(conversationId)
    this.#asked.heard(conversationId)
    this.#start(pending.conversationId, pending.move, undefined, pending.to)
  }

  /** The agent ended its turn to go on where the Thread moved: it stayed, so nothing else would start its next turn. */
  #stayed(conversationId: string, move: string, why: string): void {
    void this.#deps.tell?.(conversationId, `thread move stayed\0${conversationId}\0${move}`, `This Thread didn't move: ${why} It's still here, with everything as you left it. Carry on here, or call thread_move again if it should still go and nothing above stands in the way.`)
      .catch((error: Error) => hostWarn("thread-moves", "an agent couldn't be told its Thread stayed", { conversation: conversationId, error: error.message }))
  }

  /** Whether a move of this conversation's Thread waits: on the person, or on its turns. */
  pending(conversationId: string): boolean {
    return this.#afterTurn.has(conversationId) || this.#deps.gate.open(conversationId).some((ask) => ask.want.kind === "move")
  }

  #ask(conversationId: string, move: string, handsOff: boolean, to?: MoveTarget): ThreadsMoveResult {
    const place = to && { device: to.device, name: to.name ?? to.device }
    const ask = this.#deps.gate.ask(conversationId, { kind: "move", move, handsOff, ...place && { to: place } }, (open) => open.kind === "move")
    const asked = ask.want.kind === "move" ? ask.want : undefined
    return { outcome: "asked", ask: ask.id, next: AFTER_MOVE.asked(asked?.handsOff ?? handsOff, asked?.to?.name) }
  }

  #go(conversationId: string, move: string, handsOff: boolean, to?: MoveTarget): ThreadsMoveResult {
    const name = to && (to.name ?? to.device)
    if (handsOff) {
      // After the agent's answer reaches it: the handoff pauses the very turn that asked.
      setTimeout(() => this.#start(conversationId, move, { why: "asked" }, to), this.#deps.handOffAfterMs ?? 1_000).unref?.()
      return { outcome: "handing-off", move, next: name ? AFTER_MOVE.handingOffTo(name) : AFTER_MOVE.handingOff }
    }
    this.#afterTurn.set(conversationId, { conversationId, move, ...to && { to } })
    this.#asked.asks(conversationId)
    this.settled(conversationId)
    return { outcome: "after-turn", move, next: name ? AFTER_MOVE.afterTurnTo(name) : AFTER_MOVE.afterTurn }
  }

  #start(conversationId: string, move: string, handOff?: ThreadHandOff, to?: MoveTarget): void {
    // A handoff's turn goes on here when it's kept; one that ended to move hears it stayed.
    const stayed = (why: string) => { if (!handOff) this.#stayed(conversationId, move, why) }
    const moves = this.#deps.moves()
    if (!moves) {
      const why = localWords("Moving to the cloud needs this Mac signed in to Mako Cloud.")
      stayed(why)
      return logMoveDiagnostic(() => hostWarn("thread-moves", "an agent's move found this Mac signed out of the cloud", { op: "host.thread-move", correlationId: moveCorrelation(move), outcome: "failed", stage: "dispatch", ...moveDiagnosticReason({ error: why }) }))
    }
    // Its steps reach the window as the app's own move's do (`thread-move-step`).
    void Promise.resolve().then(() => moves.move(conversationId, move, handOff, to)).then(
      (outcome) => {
        if (outcome.kind === "kept-here") stayed(outcome.reason)
        logMoveDiagnostic(() => hostLog("thread-moves", "an agent's move ended", { op: "host.thread-move", correlationId: moveCorrelation(move), stage: "move-result", outcome: outcome.kind, ...outcome.kind === "kept-here" && moveDiagnosticReason({ error: outcome.reason }) }))
      },
      (error) => {
        stayed(errorMessage({ error }))
        logMoveDiagnostic(() => hostWarn("thread-moves", "an agent's move failed", { op: "host.thread-move", correlationId: moveCorrelation(move), outcome: "failed", stage: "move-call", ...moveDiagnosticReason({ error }) }))
      },
    )
  }

  /** A cloud machine can't reach its Mac: its agent asks, and the person's allow presses Bring it back where they are. */
  #fromTheMac(input: ThreadsMoveInput, own: string | undefined): ThreadsMoveResult {
    if (input.to === "cloud") return refused("already-there", "This Thread runs in the cloud already.")
    if (input.to === "device" && !input.device) return refused("no-device", "Name the device: to: device with device set to its name, as the account lists the person's devices.")
    if (!own) return refused("from-the-mac", localWords("A cloud Thread comes back from the Mac it came from: the person presses Bring it back to this Mac there, or runs `mako thread move back --conversation <id>` in a shell on it."))
    // A machine can't reach the person's devices: the person's allow sends it there, from where they answer.
    if (input.to === "device" && input.device) return { outcome: "asked", ask: this.#deps.gate.ask(own, { kind: "back", to: { name: input.device } }).id, next: AFTER_MOVE.askedTo(input.device) }
    return { outcome: "asked", ask: this.#deps.gate.ask(own, { kind: "back" }).id, next: AFTER_MOVE.askedBack }
  }
}

function moved(outcome: ThreadMoveOutcome): ThreadsMoveResult {
  if (outcome.kind === "moved" || outcome.kind === "released") return { outcome: "moved", cloudThread: outcome.cloudThread, ...(outcome.kind === "moved" && outcome.conversation && { conversation: outcome.conversation }), ...(outcome.device && { device: outcome.device.name ?? outcome.device.id }) }
  return { outcome: outcome.kind, reason: outcome.reason }
}

function returned(outcome: ThreadReturnOutcome): ThreadsMoveResult {
  if (outcome.kind === "back") return { outcome: "back", ...(outcome.landed && { landed: outcome.landed }) }
  return { outcome: outcome.kind, reason: outcome.reason }
}

function continued(outcome: ThreadContinueOutcome): ThreadsMoveResult {
  if (outcome.kind === "continued") return { outcome: "continued", cloudThread: outcome.cloudThread }
  return outcome.kind === "failed" ? { outcome: "failed", reason: outcome.reason } : { outcome: "unsettled", reason: "This host stopped following the continue; its steps say how it ends." }
}

/** `mako:threads-move`, and the person's answers to agents' asks. */
export function declareThreadMoveMethods(methods: MethodTable, tool: () => Pick<ThreadMoveTool, "move"> | undefined): void {
  methods.handle("mako:threads-move", (caller: AgentCaller, input: ThreadsMoveInput) =>
    caller.kind === "person" && machineCall() ? refused("not-yours", NOT_THE_PERSON) : (tool()?.move(caller, input) ?? refused("unavailable", "This host doesn't move Threads.")))
}

/** Each Thread tool's MCP schema, built once: it follows from the definition alone. */
const threadToolSchemas = new WeakMap<ThreadToolDefinition, z.ZodType>()

/**
 * The MCP input schema of a Thread tool: its host call's generated schema, less what the door fills in. Built once
 * per definition: an HTTP harness's every request builds a `mako` server, and building these anew there took 67 ms of
 * the host's thread a call (`npm run bench:mako-mcp`).
 */
export function threadToolSchema(tool: ThreadToolDefinition): z.ZodType {
  let schema = threadToolSchemas.get(tool)
  if (!schema) threadToolSchemas.set(tool, (schema = builtThreadToolSchema(tool)))
  return schema
}

function builtThreadToolSchema(tool: ThreadToolDefinition): z.ZodType {
  const input = hostCallSchema(tool.channel).def.items[1]
  if (!(input instanceof z.ZodObject)) throw new Error(`${tool.channel}'s input isn't an object`)
  const generated = z.toJSONSchema(input, { io: "input" })
  const asked = (field: string) => !tool.filled.some((filled) => filled === field)
  const properties = Object.entries(generated.properties ?? {}).flatMap(([field, schema]): [string, z.core.JSONSchema._JSONSchema][] => {
    if (!asked(field)) return []
    const description = tool.mcp.fields[field]
    // Any JSON, as zod writes it, is a recursive union of every JSON type: some 450 tokens for one field.
    const listed = tool.mcp.objects?.includes(field) ? { type: "object" as const } : schema
    return [[field, description && listed !== true && listed !== false ? { ...listed, description } : listed]]
  })
  const { definitions, $defs, ...rest } = generated
  // Shared schemas that only a field left out or listed as an object referred to go with it.
  const shared = JSON.stringify(properties).includes("\"$ref\"") ? { definitions, $defs } : {}
  const schema = z.fromJSONSchema({ ...rest, ...shared, properties: Object.fromEntries(properties), required: generated.required?.filter(asked) })
  if (!(schema instanceof z.ZodObject)) throw new Error(`${tool.channel} needs an object schema`)
  if (tool.channel === "mako:threads-move") {
    return schema.strict().refine((move) => move.device === undefined || move.to === "device", {
      message: 'Use to: "device" with device, or omit device for cloud or back.',
    })
  }
  if (tool.channel !== "mako:turn-wait") return schema
  // A loose union accepts the first matching event and silently drops the rest, even a command's destination.
  const wait = hostCallSchema("mako:turn-wait").def.items[1]
  const on = generated.properties?.on
  const items = on && on !== true ? on.items : undefined
  if (!items || items === true || Array.isArray(items) || !items.anyOf) throw new Error("wait needs a union of events")
  const events = items.anyOf.map((option) => z.fromJSONSchema({ ...option, additionalProperties: false }))
  const event = z.union(events, {
    error: 'Use one event per object in on, e.g. {run: "npm test"}. For a remote command include device in that object. Choose fin, pull, check, device with ask, run, job or passes.',
  })
  return schema.strict().extend({ on: z.array(event).optional().describe(tool.mcp.fields.on!) }).superRefine((value, context) => {
    const message = waitInputError(wait.parse(value))
    if (message) context.addIssue({ code: "custom", message })
  })
}

/** A move's answer as a door relays it: the JSON the host sent, a refusal named by `refused`. */
export const ThreadMoveAnswerSchema = z.lazy(() => z.looseObject({ refused: z.string().optional(), outcome: z.string().optional() }))
type ThreadMoveAnswer = z.infer<typeof ThreadMoveAnswerSchema>

interface ThreadToolDoor {
  /** Calls the host as a client would, its answer parsed (`ThreadMoveAnswerSchema`). */
  invoke(channel: ThreadToolDefinition["channel"], args: unknown[]): Promise<ThreadMoveAnswer>
  caller(): AgentCaller
}

const ToolArgumentsSchema = z.lazy(() => z.record(z.string(), z.json()))

/** What a door says back: the answer as one line of JSON (indentation was a third of its tokens), a refusal's first line naming it. */
export function threadToolText(answer: ThreadMoveAnswer): string {
  const json = JSON.stringify(answer)
  return answer.refused === undefined ? json : `refused: ${answer.refused}\n${json}`
}

/**
 * Every Thread tool on a `mako` server, each projected from its definition. A Fin is listed `apex` too: its role is
 * read once, as its server is built, and a Fin that starts Fins of its own later keeps a plan and rules from its first
 * (`Apexes.keeperOf`), which it writes with `apex`. Until then its notes calls are refused, saying why, as making an
 * Apex always is for a Fin. `inRun`: an automation's run works in this Thread, which alone lists `automation_run`.
 */
export function registerThreadTools(server: McpServer, door: ThreadToolDoor, role?: AgentToolRole, inRun = false): void {
  for (const tool of THREAD_TOOLS) {
    if (tool.notForFins && (role === "fin" || role === "fin-lead")) continue
    if (tool.onlyInRuns && !inRun) continue
    const { mcp } = tool
    server.registerTool(mcp.name, { description: mcp.description, inputSchema: threadToolSchema(tool), annotations: mcp.annotations, ...toolMeta(mcp.name) }, async (input) => {
      try {
        const args = ToolArgumentsSchema.parse(input)
        // A transport retry of this call keeps its key. A new call from a legacy client gets a new one.
        if (tool.channel === "mako:turn-wait" && (args.action ?? "start") === "start") args.clientKey ??= randomUUID()
        const answer = await door.invoke(tool.channel, [door.caller(), args])
        return { ...(answer.refused !== undefined && { isError: true }), content: [{ type: "text" as const, text: threadToolText(answer) }] }
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
      }
    })
  }
}
