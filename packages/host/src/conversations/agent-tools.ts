import type { AgentListPages } from "../base/agent-list-pages.js"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { Json } from "@mako/protocol"
import { accountCall, GATEWAY_CLIENT, hostClient, machineCall, NOT_THE_PERSON } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import { toolMeta } from "../contracts/mcp-reach.js"
import { isStartPlace, START_PLACE_WORDS } from "../contracts/agents.js"
import type { AgentCaller, AgentRefused, AgentsCancelInput, AgentsNoticeCall, AgentsPlaceInput, ApexFinRelayed, ApexCloudFinRelayed, ApexMailAcked, ApexMailCall } from "../contracts/agents.js"
import {
  AGENT_TOOLS,
  ANSWER_FIELDS,
  validDecision,
  ROLE_HIDES,
  type AgentOperations,
  type AgentToolRole,
  type AgentVerb,
  type AgentToolDefinition,
  type AgentToolFilled,
  type AgentsAnswerInput,
  type AgentsLinkInput,
  type AgentsListInput,
  type AgentsMoveInput,
  type AgentsReadCall,
  type ReportSelection,
  type AgentsReadInput,
  type AgentsReportInput,
  type AgentsSettleInput,
  type AgentsSendInput,
  type AgentsStartInput,
  type AgentsStatusInput,
  type AgentsStopInput,
  type PlacementOperations,
} from "../contracts/agent-tools.js"
import { ReportDispositionSchema } from "../contracts/report-actions.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import type { TurnWaitInput, TurnWaitResult } from "../contracts/thread-tools.js"
import { AgentListResults } from "./agent-list-results.js"
import { compactAnswer, statusForModel } from "./agent-tool-compact.js"
import { KeylessCalls } from "./keyless-calls.js"

const UNAVAILABLE: AgentRefused = { refused: "unavailable", why: "Children need the Thread store, which didn't open on this host." }

const MACHINE_AS_PERSON: AgentRefused = { refused: "access", why: NOT_THE_PERSON }
const APEX_LINKS_NOTHING: AgentRefused = { refused: "access", why: "A Thread on another device links nothing here: it reaches this device only for the Fins it placed, under the grant this device gave it." }
const APEX_STARTS_BY_PLACING: AgentRefused = { refused: "access", why: "A Thread on another device starts a Fin here by placing it, under the grant this device gave it." }
/**
 * A report, a settle, a status and a turn's wait are a Thread's own acts here, held to no grant: a caller that
 * says it's another device's Apex would read or act as whatever Thread it names, so none is answered.
 */
const APEX_ACTS_THROUGH_ITS_GRANT: AgentRefused = { refused: "access", why: "A Thread on another device reaches this device only for the Fins it placed, through the calls this device's grant to it holds: place, cancel, list, read, send, answer, stop and move." }
/**
 * Another device's Apex reaches the Fins it placed here only from that device, held to the grant this device gave it:
 * a call that says it's one from anywhere else (a browser, a phone, this computer's own socket) is held to no grant.
 */
const APEX_FROM_ITS_DEVICE: AgentRefused = { refused: "access", why: "A Thread on another device reaches the Fins it placed here only from that device, under the grant this device gave it." }

// A newer stdio client can reach a host whose schema drops requires. Such a host must
// see an invalid place, never an ordinary start. Only unwrap it with the requirements intact.
const REQUIRED_PLACE = "requires:v1:"

/** An older host drops unknown fields. Give it a harness it cannot launch if it drops the account. */
const ACCOUNT_HARNESS = "account:v1:"

export function accountHarness(harness: string, account?: string): string {
  return account === undefined ? harness : ACCOUNT_HARNESS + harness
}

function unpackAccount<T extends AgentsStartInput | AgentsMoveInput>(input: T): T {
  if (input.account === undefined || !input.harness?.startsWith(ACCOUNT_HARNESS)) return input
  const harness = input.harness.slice(ACCOUNT_HARNESS.length)
  if (!harness && "brief" in input) {
    const start = { ...input }
    delete start.harness
    return start
  }
  return { ...input, harness }
}

/**
 * `mako:agents-<verb>`: every door's one way in, each the engine's operation of the same name. A machine runtime's call
 * that names the person as its caller is refused before the engine hears it (`machineCall`).
 */
export function declareAgentMethods(methods: MethodTable, agents: () => (AgentOperations & PlacementOperations & Partial<TurnWaitOperations & ReportReader>) | undefined, trust?: AgentCallTrust, hidden: <T>(value: T) => T = (value) => value): void {
  const listResults = new AgentListResults()
  const machineAsPerson = (caller: AgentCaller) => caller.kind === "person" && machineCall()
  // A call from another of the person's devices that acts here is held to the grant this device gave its Apex first.
  // One that says it's another device's Apex (`apex`) comes only that way: from anywhere else it's refused. The kind in
  // the stamp is the caller's own word (the gateway vouches for its device ID alone), so it only sorts calls: what holds
  // them is the grant's signature on a device, and the account's list of its hosts on a cloud machine.
  const held = async (channel: string, args: readonly AgentCallArgument[], apex: boolean): Promise<AgentRefused | undefined> => {
    const client = hostClient()
    if (!trust || !client.startsWith(`${GATEWAY_CLIENT}desktop:`)) return apex ? APEX_FROM_ITS_DEVICE : undefined
    return trust(client.slice(GATEWAY_CLIENT.length), channel, ArgsJson.parse(args))
  }
  // What an agent writes to other agents and the person (a brief, a report, a message, an answer) hides the held values
  // as its names, as its transcript does: it travels to other devices, the account and pull requests.
  // Between hosts, for Fins placed across the person's devices: no door shows these to an agent.
  methods.handle("mako:agents-capabilities", () => agents()?.capabilities() ?? UNAVAILABLE)
  methods.handle("mako:agents-place", async (input: AgentsPlaceInput) => {
    // Admitted under the account this device is signed in to as the call arrives: its grant can wait on the person,
    // who may switch accounts meanwhile, and the Fin is never the account switched to.
    const place = agents()?.placing()
    return (await held("mako:agents-place", [input], true)) ?? place?.(input) ?? UNAVAILABLE
  })
  // Who sent a notice is read from how the call came (`accountCall`), never from the notice: only the account's own
  // delivery may say `from`.
  methods.handle("mako:agents-notice", (input: AgentsNoticeCall) => agents()?.notice(input, accountCall()) ?? UNAVAILABLE)
  // Mail from another host's Apex: only the account delivers it, so who's calling is read the same way.
  methods.handle("mako:apex-mail", (input: ApexMailCall): Promise<ApexMailAcked> | ApexMailAcked => agents()?.mail(input, accountCall()) ?? { refused: "unknown-recipient", why: "This host keeps no Threads." })
  methods.handle("mako:agents-cancel", async (input: AgentsCancelInput) => (await held("mako:agents-cancel", [input], true)) ?? agents()?.cancel(input) ?? UNAVAILABLE)
  methods.handle("mako:agents-start", (caller: AgentCaller, input: AgentsStartInput) => {
    if (machineAsPerson(caller)) return MACHINE_AS_PERSON
    // An Apex on another device starts a Fin here only by placing it (`mako:agents-place`), held to the grant this device
    // gave it: a caller that only says it's one is anyone's.
    if (caller.kind === "apex") return APEX_STARTS_BY_PLACING
    const start = input.requires && input.place?.startsWith(REQUIRED_PLACE)
      ? { ...input, place: input.place.slice(REQUIRED_PLACE.length) } : input
    return agents()?.start(caller, hidden(unpackAccount(start))) ?? UNAVAILABLE
  })
  methods.handle("mako:agents-move", async (caller: AgentCaller, input: AgentsMoveInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : (await held("mako:agents-move", [caller, input], caller.kind === "apex")) ?? agents()?.move(caller, hidden(unpackAccount(input))) ?? UNAVAILABLE)
  // A link is a Thread's own act on a session here: a caller that says it's another device's Apex is held to no grant.
  methods.handle("mako:agents-link", (caller: AgentCaller, input: AgentsLinkInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : caller.kind === "apex" ? APEX_LINKS_NOTHING : agents()?.link(caller, hidden(input)) ?? UNAVAILABLE)
  methods.handle("mako:agents-list", async (caller: AgentCaller, input: AgentsListInput) => {
    if (machineAsPerson(caller)) return MACHINE_AS_PERSON
    const refused = await held("mako:agents-list", [caller, input], caller.kind === "apex")
    if (refused) return refused
    const result = await agents()?.list(caller, input) ?? UNAVAILABLE
    return input.presentation === "summary" ? listResults.summarize(caller, result) : result
  })
  methods.handle("mako:agents-read", async (caller: AgentCaller, input: AgentsReadCall) => {
    if (machineAsPerson(caller)) return MACHINE_AS_PERSON
    const refused = await held("mako:agents-read", [caller, input], caller.kind === "apex")
    if (refused) return refused
    const service = agents()
    if (!service) return UNAVAILABLE
    if (input.select) return service.selectReports?.(caller, input) ?? UNAVAILABLE
    if (input.view === "pulls" && input.afterAction !== undefined) return { refused: "conflict", why: "afterAction applies to report follow-up pages, not PR snapshots." } satisfies AgentRefused
    if (input.view === "pulls") return listResults.read(caller, await service.read(caller, { child: input.child, view: "report", maxChars: 200 }), input)
    if (input.snapshot !== undefined || input.offset !== undefined || input.limit !== undefined)
      return { refused: "conflict", why: "snapshot, offset and limit apply only to view pulls." } satisfies AgentRefused
    return service.read(caller, input)
  })
  methods.handle("mako:agents-report", (caller: AgentCaller, input: AgentsReportInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : caller.kind === "apex" ? APEX_ACTS_THROUGH_ITS_GRANT : agents()?.report(caller, hidden(input)) ?? UNAVAILABLE)
  methods.handle("mako:agents-send", async (caller: AgentCaller, input: AgentsSendInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : (await held("mako:agents-send", [caller, input], caller.kind === "apex")) ?? agents()?.send(caller, hidden(input)) ?? UNAVAILABLE)
  methods.handle("mako:agents-settle", (caller: AgentCaller, input: AgentsSettleInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : caller.kind === "apex" ? APEX_ACTS_THROUGH_ITS_GRANT : agents()?.settle(caller, hidden(input)) ?? UNAVAILABLE)
  methods.handle("mako:agents-answer", async (caller: AgentCaller, input: AgentsAnswerInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : (await held("mako:agents-answer", [caller, input], caller.kind === "apex")) ?? agents()?.answer(caller, hidden(input)) ?? UNAVAILABLE)
  methods.handle("mako:agents-stop", async (caller: AgentCaller, input: AgentsStopInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : (await held("mako:agents-stop", [caller, input], caller.kind === "apex")) ?? agents()?.stop(caller, input) ?? UNAVAILABLE)
  methods.handle("mako:agents-status", (caller: AgentCaller, input: AgentsStatusInput) => machineAsPerson(caller) ? MACHINE_AS_PERSON : caller.kind === "apex" ? APEX_ACTS_THROUGH_ITS_GRANT : agents()?.status(caller, input) ?? UNAVAILABLE)
  methods.handle("mako:turn-wait", async (caller: AgentCaller, input: TurnWaitInput): Promise<TurnWaitResult> =>
    machineAsPerson(caller) ? { refused: "not-yours", why: NOT_THE_PERSON } : caller.kind === "apex" ? APEX_ACTS_THROUGH_ITS_GRANT : (await agents()?.turnWait?.(caller, input)) ?? { refused: "unavailable", why: "This host keeps no waits." })
  // An Apex in the cloud's operation on a Fin it placed here: only the account relays one, so who's calling is read the same way.
  methods.handle("mako:apex-fin-call", (call: ApexFinRelayed) => agents()?.relayed(call, accountCall()) ?? UNAVAILABLE)
  methods.handle("mako:apex-cloud-fin-call", (call: ApexCloudFinRelayed) => agents()?.relayedCloud(call, accountCall()) ?? UNAVAILABLE)
}

/**
 * A call from another of the person's devices on its Fins here, held to the grant this device gave its Apex (control's
 * `DeviceTrustHost`): a refusal to answer with, or nothing when it may go on. `via` is `desktop:<device>`.
 */
export type AgentCallTrust = (via: string, channel: string, args: Json[]) => Promise<AgentRefused | undefined>
/** What crosses as an agents call's argument: a caller or an input, read as the JSON it is to be checked. */
type AgentCallArgument = AgentCaller | AgentsPlaceInput | AgentsCancelInput | AgentsMoveInput | AgentsListInput | AgentsReadInput | AgentsSendInput | AgentsAnswerInput | AgentsStopInput
const ArgsJson = z.lazy(() => z.array(z.json()))

/** Local projections share the read verb but never cross a placement. */
interface ReportReader {
  selectReports(caller: AgentCaller, input: AgentsReadCall): ReportSelection
}

/** A turn's wait (`wait` on the `mako` server), which the agents engine keeps. */
interface TurnWaitOperations {
  turnWait(caller: AgentCaller, input: TurnWaitInput): Promise<TurnWaitResult>
}

/** Each operation's MCP schema, built once: it follows from the definition alone, and building it took 3-8 ms a tool. */
const agentToolSchemas = new WeakMap<AgentToolDefinition, z.ZodType>()

/**
 * The MCP input schema of an operation: its host call's generated schema for
 * the input, as JSON Schema, less what the door fills in, each field
 * described for the model. A key is never required: the door makes one (`KeylessCalls`).
 * Built once per definition: an HTTP harness's every request builds a `mako` server, and building these anew there
 * took 90 ms of the host's thread a call (`npm run bench:mako-mcp`).
 */
export function agentToolSchema(tool: AgentToolDefinition): z.ZodType {
  let schema = agentToolSchemas.get(tool)
  if (!schema) agentToolSchemas.set(tool, (schema = builtAgentToolSchema(tool)))
  return schema
}

function builtAgentToolSchema(tool: AgentToolDefinition): z.ZodType {
  const input = hostCallSchema(tool.channel).def.items[1]
  if (!(input instanceof z.ZodObject)) throw new Error(`${tool.channel}'s input isn't an object`)
  const generated = z.toJSONSchema(input, { io: "input" })
  const asked = (field: string) => !tool.filled.some((filled) => filled === field)
  const advertisedValues = new Map<string, string[]>()
  const properties = Object.entries(generated.properties ?? {}).flatMap(([field, schema]): [string, z.core.JSONSchema._JSONSchema][] => {
    if (!asked(field)) return []
    const description = tool.mcp.fields[field]
    const aliases = tool.aliases?.[field]
    const values = aliases ? literalsOf(schema).filter((value) => !(value in aliases)) : undefined
    if (values) advertisedValues.set(field, values)
    const advertised: z.core.JSONSchema._JSONSchema = values ? { type: "string", enum: values } : schema
    return [[field, description && advertised !== true && advertised !== false ? { ...advertised, description } : advertised]]
  })
  const projected = z.fromJSONSchema({ ...generated, properties: Object.fromEntries(properties), required: generated.required?.filter((field) => asked(field) && field !== "clientKey") })
  if (!(projected instanceof z.ZodObject)) throw new Error(`${tool.channel}'s MCP schema isn't an object`)
  if (tool.verb === "answer") return projected.refine(validDecision, ANSWER_FIELDS)
  if (tool.verb === "settle") {
    return projected.extend({ disposition: ReportDispositionSchema.describe(tool.mcp.fields.disposition!) })
  }
  let schema = projected
  if (tool.verb === "start") {
    // Validate the model's own destination before adding compatibility prefixes or allocating a key.
    const place = z.string({ error: START_PLACE_WORDS }).refine(isStartPlace, START_PLACE_WORDS).describe(tool.mcp.fields.place!).optional()
    schema = projected.clone({
      ...projected.def,
      error: (issue: z.core.$ZodRawIssue) => issue.code === "unrecognized_keys" ? `Unknown agents_start fields (${issue.keys.join(", ")}). ${START_PLACE_WORDS}` : undefined,
    }).extend({ place })
  }
  if (tool.verb === "list") schema = projected.extend({ cursor: z.string().optional() })
  if (!advertisedValues.size) return schema
  // An aliased field is advertised as its own values alone and still takes its aliases (`AgentToolDefinition.aliases`).
  return schema.extend(Object.fromEntries([...advertisedValues].map(([field, values]) => {
    const accepted = new Set([...values, ...Object.keys(tool.aliases?.[field] ?? {})])
    const description = tool.mcp.fields[field]
    const taken = z.string().refine((value) => accepted.has(value)).meta({ enum: values, ...(description && { description }) })
    return [field, generated.required?.includes(field) ? taken : taken.optional()]
  })))
}

/** The string literals a generated union names (`{ anyOf: [{ const: "shiver" }, …] }`). */
function literalsOf(schema: z.core.JSONSchema._JSONSchema): string[] {
  const union = UnionSchema.safeParse(schema)
  return union.success ? union.data.anyOf.flatMap((option) => option.const === undefined ? [] : [option.const]) : []
}

const UnionSchema = z.lazy(() => z.looseObject({ anyOf: z.array(z.looseObject({ const: z.string().optional() })) }))


/** An operation's answer as a door relays it: the JSON the host sent, a refusal named by `refused`. */
export const AgentAnswerSchema = z.looseObject({ refused: z.string().optional() })
export type AgentAnswer = z.infer<typeof AgentAnswerSchema>

/**
 * What a door says back: the operation's answer as JSON on one line (indentation was a third of a list's tokens), with
 * what repeats cut for the model where `tool` names one (`compactAnswer`: `agents_list` rows, `agents_move { all }`);
 * a refusal's first line names it, so an agent reads why before the fields.
 */
export function agentToolText(answer: AgentAnswer, tool?: string): string {
  const json = JSON.stringify(compactAnswer(tool, answer))
  return answer.refused === undefined ? json : `refused: ${answer.refused}\n${json}`
}

/** A model's arguments to a tool, as the MCP schema let them through. */
const AccountTargetSchema = z.lazy(() => z.object({ account: z.string().min(1), harness: z.string().optional() }))
const ListCursor = z.lazy(() => z.strictObject({ cursor: z.string() }))
const ToolArgumentsSchema = z.lazy(() => z.record(z.string(), z.json()))

export interface AgentToolDoor {
  pages?: AgentListPages
  /** Calls the host as a client would (`HostMethods.invoke`), its answer parsed (`AgentAnswerSchema`). */
  invoke(channel: AgentToolDefinition["channel"], args: unknown[]): Promise<AgentAnswer>
  /** Who calls: in a Thread, its Session from the grant its server was opened with. */
  caller(): AgentCaller
  /** What the door fills in (`AgentToolDefinition.filled`), such as the folder the caller works in. */
  filled(): AgentToolFilled
  /** The host's keys for calls that name none; absent, this server's own. */
  keys?: KeylessCalls
}

/**
 * Every operation on a `mako` server, projected from `AGENT_TOOLS`: the only place any server registers them. With a
 * `role`, the verbs it would only be refused (`ROLE_HIDES`) are left out; without one (a role nobody could read, the
 * `mako mcp` command), every verb is.
 */
export function registerAgentTools(server: McpServer, door: AgentToolDoor, role?: AgentToolRole): void {
  const hidden = new Set<AgentVerb>(role ? ROLE_HIDES[role] : [])
  const keys = door.keys ?? new KeylessCalls()
  for (const tool of AGENT_TOOLS) {
    if (hidden.has(tool.verb)) continue
    server.registerTool(
      tool.mcp.name,
      { description: tool.mcp.description, inputSchema: agentToolSchema(tool), annotations: tool.mcp.annotations, ...toolMeta(tool.mcp.name) },
      async (input) => {
        try {
          const known = door.filled()
          const filled = Object.fromEntries(tool.filled.map((field) => [field, known[field]]))
          const args = ToolArgumentsSchema.parse(input)
          if ((tool.verb === "start" || tool.verb === "move") && args.account !== undefined) {
            const target = AccountTargetSchema.parse(args)
            args.harness = accountHarness(target.harness ?? "", target.account)
          }
          if (tool.verb === "start" && args.requires !== undefined) args.place = REQUIRED_PLACE + (args.place ?? "here")
          if (tool.mcp.fields.clientKey && args.clientKey === undefined) args.clientKey = keys.keyFor(JSON.stringify([door.caller(), tool.channel, args]))
          const caller = door.caller()
          const pages = tool.verb === "list" ? door.pages : undefined
          if (tool.verb === "list" && args.cursor !== undefined) {
            const page = ListCursor.safeParse(args)
            if (!pages || !page.success) throw new Error("Pass the agents_list more object alone on the original grant.")
            return { content: [{ type: "text" as const, text: pages.read(JSON.stringify([caller, role]), page.data.cursor) }] }
          }
          const answer = await door.invoke(tool.channel, [caller, { ...filled, ...args }])
          // Older hosts strip unknown fields. Never pass off an ordinary read as the requested batch.
          if (tool.verb === "read" && args.select && !answer.refused && !Array.isArray(answer.results))
            return { isError: true, content: [{ type: "text" as const, text: agentToolText({ refused: "unsupported", why: "This host only supports ordinary report reads." }) }] }
          const text = tool.verb === "status" ? JSON.stringify(statusForModel(answer, args["detail"] === true)) : agentToolText(answer, tool.mcp.name)
          if (pages && !answer.refused) return { content: [{ type: "text" as const, text: await pages.first(JSON.stringify([caller, role]), text) }] }
          return { ...(answer.refused !== undefined && { isError: true }), content: [{ type: "text" as const, text }] }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return { isError: true, content: [{ type: "text" as const, text: tool.verb === "status" ? JSON.stringify({ error: message }) : message }] }
        }
      }
    )
  }
}
