import { z } from "zod"
import type { MethodTable } from "../base/methods.js"
import { NOT_THE_PERSON, machineCall } from "../base/host-client.js"
import type { AgentCaller } from "../contracts/agents.js"
import {
  RULE_LAYERS,
  type ApexActInput,
  type ApexActResult,
  type ApexChange,
  type ApexCreateInput,
  type ApexCreateResult,
  type ApexEntry,
  type ApexGatherResult,
  type ApexReleaseResult,
  type ApexPlanReading,
  type BetweenRow,
  type ApexProfileResult,
  type ApexRefused,
  type ApexRulesReading,
  type ApexSuggestions,
  type MemorySaveInput,
  type MemorySaveResult,
  type MemoryRecallInput,
  type MemoryRecallResult,
  type Remembered,
  type RuleLayer,
} from "../contracts/apexes.js"
import type { Memory } from "../contracts/memory.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import type { Apexes } from "./apexes.js"
import { ROUTED_TO_THREAD, unrouted, type ClusterProposal, type RouteAnswer, type RouteAsk, type RouteMove, type RouteMoved, type RoutedSend, type RoutingRecord } from "../contracts/routing.js"
import type { ApexRouter } from "./routing.js"
import type { ApexBelonging } from "./apex-belonging.js"
import type { ApexBelongs, ApexElsewhere, ApexFiled, ApexUnfiled } from "../contracts/apex-belonging.js"
import type { AutomationRoutes } from "./automation-routes.js"
import type { RoutingRecords } from "./routing-records.js"

const UNAVAILABLE: ApexRefused = { refused: "unavailable", why: "Apexes need the Thread store, which didn't open on this host." }
const MACHINE: ApexRefused = { refused: "not-yours", why: NOT_THE_PERSON }
const LayerSchema = z.enum(RULE_LAYERS)
const ThreadsSchema = z.lazy(() => z.array(z.string().min(1).max(512)).max(20))
const TextSchema = z.string()
const ItemSchema = z.number().int().nonnegative()
const ReaderSchema = z.enum(["apex", "fin"])

/**
 * Deliberate Apexes for every window and device (`mako:apex-*`), and the tools an agent calls (`apex`, `memory_save`,
 * `memory_recall`), each the same operation of `Apexes`.
 */
export function declareApexMethods(methods: MethodTable, apexes: () => Apexes | undefined, router: () => ApexRouter | undefined = () => undefined, belonging: () => ApexBelonging | undefined = () => undefined): void {
  const machineAsPerson = (caller: AgentCaller) => caller.kind === "person" && machineCall()
  methods.handle("mako:apexes", (): ApexEntry[] => apexes()?.list() ?? [])
  // Which Apex a draft belongs to: nothing to offer where there's no router, as there's no utility model.
  methods.handle("mako:apex-route", async (ask: RouteAsk): Promise<RouteAnswer> => router()?.route(ask) ?? unrouted("no router on this host"))
  // A description drafted for a Thread being made an Apex; none where there's no utility model.
  methods.handle("mako:apex-describe-draft", async (conversation: string): Promise<string | null> => {
    const work = apexes()?.workOf(conversation)
    return (work && (await router()?.draftDescription(work))) ?? null
  })
  // Which Apex a Thread of its own belongs to, and an Apex's latest work elsewhere: the router's word, kept per Thread.
  methods.handle("mako:apex-belongs", async (thread: string): Promise<ApexBelongs | null> => (await belonging()?.belongs(thread)) ?? null)
  methods.handle("mako:apex-elsewhere", async (apex: string): Promise<ApexElsewhere[]> => (await belonging()?.elsewhere(apex)) ?? [])
  // The person files a Thread of its own under an Apex, takes it back out (Undo), or says it isn't the Apex's.
  methods.handle("mako:apex-file", async (thread: string, apex: string): Promise<ApexFiled> => (await belonging()?.file(thread, apex)) ?? UNAVAILABLE)
  methods.handle("mako:apex-unfile", (thread: string): ApexUnfiled => belonging()?.unfile(thread) ?? UNAVAILABLE)
  methods.handle("mako:apex-belongs-dismiss", (thread: string): void => belonging()?.dismiss(thread))
  methods.handle("mako:apex-create", async (input: ApexCreateInput): Promise<ApexCreateResult> => apexes()?.create(input, "person") ?? UNAVAILABLE)
  methods.handle("mako:apex-promote", (conversation: string, change: ApexChange): ApexProfileResult => apexes()?.promote(conversation, change, "person") ?? UNAVAILABLE)
  methods.handle("mako:apex-update", (thread: string, change: ApexChange): ApexProfileResult => apexes()?.update(ThreadIdSchema.parse(thread), change) ?? UNAVAILABLE)
  // An Apex's proposed description, the person's to use or dismiss (`Apexes.propose`).
  methods.handle("mako:apex-describe-use", (thread: string): ApexProfileResult => apexes()?.useProposal(ThreadIdSchema.parse(thread)) ?? UNAVAILABLE)
  methods.handle("mako:apex-describe-dismiss", (thread: string): ApexProfileResult => apexes()?.dismissProposal(ThreadIdSchema.parse(thread)) ?? UNAVAILABLE)
  methods.handle("mako:apex-demote", (thread: string): { released: string[] } | ApexRefused => apexes()?.demote(ThreadIdSchema.parse(thread)) ?? UNAVAILABLE)
  methods.handle("mako:apex-gather", async (apex: string, threads: string[], confirm?: boolean): Promise<ApexGatherResult> =>
    apexes()?.gather(ThreadIdSchema.parse(apex), ThreadsSchema.parse(threads), confirm === true, "person") ?? UNAVAILABLE)
  // Remove from Apex: a Fin is a Thread of its own again, and isn't offered as "Part of" that Apex again.
  methods.handle("mako:apex-release", (thread: string): ApexReleaseResult => {
    const released: ApexReleaseResult = apexes()?.release(ThreadIdSchema.parse(thread)) ?? { refused: "unavailable", why: UNAVAILABLE.why }
    if ("released" in released) belonging()?.dismiss(released.released.thread)
    return released
  })
  methods.handle("mako:apex-seen", (thread: string): void => apexes()?.seen(ThreadIdSchema.parse(thread)))
  methods.handle("mako:apex-plan-read", (thread: string): ApexPlanReading => apexes()?.plan(ThreadIdSchema.parse(thread)) ?? { text: "", chars: 0 })
  /** An Apex's Between Apexes list, for its Overview here or on the phone (`Apexes.between`). */
  methods.handle("mako:apex-between", (thread: string): BetweenRow[] => apexes()?.between(ThreadIdSchema.parse(thread)) ?? [])
  methods.handle("mako:apex-plan-save", (thread: string, text: string): ApexPlanReading | ApexRefused => apexes()?.savePlan(ThreadIdSchema.parse(thread), TextSchema.parse(text)) ?? UNAVAILABLE)
  methods.handle("mako:apex-plan-answer", (thread: string, section: string, item: number, answer: string): ApexPlanReading | ApexRefused =>
    apexes()?.answerPlan(ThreadIdSchema.parse(thread), section, ItemSchema.parse(item), TextSchema.parse(answer)) ?? UNAVAILABLE)
  methods.handle("mako:apex-plan-check", (thread: string, section: string, item: number, done: boolean): ApexPlanReading | ApexRefused =>
    apexes()?.checkPlan(ThreadIdSchema.parse(thread), section, ItemSchema.parse(item), done) ?? UNAVAILABLE)
  methods.handle("mako:apex-rules-read", (thread: string, as: "apex" | "fin"): ApexRulesReading | ApexRefused => apexes()?.rules(ThreadIdSchema.parse(thread), ReaderSchema.parse(as)) ?? UNAVAILABLE)
  methods.handle("mako:apex-rule-save", (layer: RuleLayer, text: string, at: { thread?: string; folder?: string }): { chars: number } | ApexRefused =>
    apexes()?.saveRule(LayerSchema.parse(layer), text, at) ?? UNAVAILABLE)
  methods.handle("mako:rule-layers", (folder?: string): { you: string; youFolder: string; folder: string; memories: Memory[] } =>
    apexes()?.personLayers(folder) ?? { you: "", youFolder: "", folder: "", memories: [] })
  methods.handle("mako:memory-forget", (id: string): boolean => apexes()?.forgetMemory(id) ?? false)
  // Settings › Rules & skills: everything agents are told to remember here, and a lesson the person edited or put back.
  methods.handle("mako:remembered", (): Remembered => apexes()?.remembered() ?? { layers: [], memories: [], notes: [], titles: {} })
  methods.handle("mako:memory-put", (memory: Memory): boolean => apexes()?.putMemory(memory) ?? false)
  // The tools, the caller named by the door.
  methods.handle("mako:apex-act", async (caller: AgentCaller, input: ApexActInput): Promise<ApexActResult> => machineAsPerson(caller) ? MACHINE : (await apexes()?.act(caller, input)) ?? UNAVAILABLE)
  methods.handle("mako:memory-save", (caller: AgentCaller, input: MemorySaveInput): MemorySaveResult | Promise<MemorySaveResult> =>
    machineAsPerson(caller) ? MACHINE : (input.rule ? apexes()?.ruleAct(caller, input) : input.merges?.length ? apexes()?.mergeAct(caller, input) : apexes()?.memoryAct(caller, input)) ?? UNAVAILABLE)
  // Reads only: the lessons this Thread reads, found by the query.
  methods.handle("mako:memory-recall", (caller: AgentCaller, input: MemoryRecallInput): Promise<MemoryRecallResult> | MemoryRecallResult => machineAsPerson(caller) ? MACHINE : apexes()?.recall(caller, input) ?? UNAVAILABLE)
}

const KeySchema = z.string().min(1).max(400)
const ConversationSchema = z.string().min(1).max(200)
const RouteMoveSchema = z.lazy(() => z.object({ to: z.string().min(1).max(200) }))

/**
 * Where routed tasks went (`mako:routing-*`, design §7 and §27): the records a Thread's lines read, the composer's
 * routed sends, the person's moves, and the clusters of unowned work that propose a new Apex. A move and a send are
 * the person's own, never a machine's on their behalf.
 */
export function declareRoutingMethods(methods: MethodTable, at: { routes(): AutomationRoutes | undefined; records(): RoutingRecords | undefined; router(): ApexRouter | undefined; apexes(): Apexes | undefined }): void {
  methods.handle("mako:routing-of", (conversation: string): RoutingRecord[] => at.records()?.of(ConversationSchema.parse(conversation)) ?? [])
  methods.handle("mako:routing-sent", (send: RoutedSend): RoutingRecord | null => (machineCall() ? null : at.routes()?.sent(send) ?? null))
  methods.handle("mako:routing-move", async (key: string, move: RouteMove): Promise<RouteMoved> => {
    if (machineCall()) return { refused: NOT_THE_PERSON }
    const parsed = RouteMoveSchema.parse(move)
    return (await at.routes()?.move(KeySchema.parse(key), parsed.to === ROUTED_TO_THREAD ? { to: ROUTED_TO_THREAD } : { to: ThreadIdSchema.parse(parsed.to) })) ?? { refused: "Routing isn't open on this host." }
  })
  methods.handle("mako:routing-clusters", (): ClusterProposal[] => at.records()?.clusters() ?? [])
  // Threads that keep starting Fins, offered as Apexes, and Apexes whose Fins work in several projects; × quiets one for good.
  methods.handle("mako:apex-suggestions", (): ApexSuggestions => at.apexes()?.suggestions((key) => at.records()?.quieted(key) ?? false) ?? { leads: [], splits: [] })
  methods.handle("mako:apex-suggestion-quiet", (key: string): void => {
    if (!machineCall()) at.records()?.quiet(KeySchema.parse(key))
  })
  methods.handle("mako:routing-mute", (key: string): void => {
    if (!machineCall()) at.records()?.mute(KeySchema.parse(key))
  })
  // A description for the Apex a cluster proposes, drafted from the tasks in it: none without a utility model.
  methods.handle("mako:routing-cluster-draft", async (key: string): Promise<string | null> => {
    const proposal = at.records()?.clusters().find((each) => each.key === KeySchema.parse(key))
    if (!proposal) return null
    return (await at.router()?.draftDescription({ title: proposal.cluster, recent: proposal.titles, ...(proposal.folder && { folder: proposal.folder }) })) ?? null
  })
}
