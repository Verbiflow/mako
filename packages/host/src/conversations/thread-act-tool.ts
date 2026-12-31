import { z } from "zod"
import { machineCall, NOT_THE_PERSON } from "../base/host-client.js"
import type { MethodTable } from "../base/methods.js"
import type { AccessTier } from "../contracts/access.js"
import type { AgentAskWant } from "../contracts/agent-asks.js"
import type { AgentCaller } from "../contracts/agents.js"
import type { JsonValue } from "../contracts/json.js"
import { AFTER_ACT, type ThreadActInput, type ThreadActResult } from "../contracts/thread-tools.js"
import type { AgentAskGate } from "./agent-ask-gate.js"
import { namedUuid } from "./cloud-moves.js"

interface ThreadActToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  /** The conversation the person's own call names, by its ID or its Thread's handle or ID (`conversationNamed`); as named without it. */
  named?(conversation: string): { conversation: string } | { why: string }
  /** The Thread a conversation is in, as `mako:thread-rename` names it. */
  threadOf(conversationId: string): string | undefined
  tier(conversationId: string): AccessTier | undefined
  /** An Apex here by its name, handle or Thread ID (`Apexes.named`). */
  apexNamed?(ref: string): { thread: string; name: string } | undefined
  /** A host call through the table every client calls: Rename, Archive and Part of an Apex as the app presses them. */
  invoke(channel: "mako:thread-rename" | "mako:thread-archive" | "mako:apex-file" | "mako:apex-unfile" | "mako:thread-mark", args: unknown[]): Promise<JsonValue | undefined>
  gate: AgentAskGate
  model?(id: string, key: string, asked?: string): Promise<ThreadActResult>
  /**
   * Keeps the binding of the public API run whose tree a conversation's Thread is in on that Thread itself, so it keeps
   * the key's limits wherever it's filed; nothing for the person's own Threads.
   */
  pinApiRun?(conversationId: string): void
}

const FiledAnswerSchema = z.lazy(() => z.object({ filed: z.literal(true).optional(), name: z.string().optional(), fin: z.string().optional(), refused: z.string().optional(), why: z.string().optional() }).loose())

const ArchiveAnswerSchema = z.lazy(() => z.object({ cloud: z.object({ kind: z.string(), reason: z.string().optional().default("The cloud refused it.") }).loose().optional() }).loose())

type Done = Extract<ThreadActResult, { outcome: "renamed" | "archived" | "restored" | "filed" | "unfiled" }>
type Act = Extract<AgentAskWant, { kind: "rename" | "archive" | "restore" | "file" | "unfile" }>

/**
 * An agent's or a shell's Rename, Archive and Restore of a Thread, through the host calls the app presses. An agent acts
 * on its own Thread: on full access at once, below it once the person allows it. The person's own call (a shell outside
 * a Thread) names the conversation.
 */
export class ThreadActTool {
  readonly #deps: ThreadActToolDeps

  constructor(deps: ThreadActToolDeps) {
    this.#deps = deps
  }

  async act(caller: AgentCaller, input: ThreadActInput): Promise<ThreadActResult> {
    const own = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (caller.kind === "agent" && !own) return { refused: "no-thread", why: "No conversation here has that Session. Call it from a Thread's mako tools, or its shell, where MAKO_SESSION_ID names it." }
    if (own && input.conversation && input.conversation !== own) return { refused: "not-yours", why: "An agent acts on its own Thread only: leave conversation out." }
    const named = own || !input.conversation ? undefined : (this.#deps.named?.(input.conversation) ?? { conversation: input.conversation })
    if (named && "why" in named) return { refused: "no-thread", why: named.why }
    const conversationId = own ?? named?.conversation
    if (!conversationId) return { refused: "no-thread", why: "Name the conversation (--conversation), or call it from a Thread's shell." }
    if (input.action === "model") {
      if (!own) return { refused: "not-yours", why: "Only the active Thread can select its own model." }
      if (!this.#deps.model) return { refused: "unavailable", why: "This host cannot select a model." }
      return this.#deps.model(own, input.clientKey, input.model).catch(() => ({ refused: "failed" as const, why: "Could not confirm the model change. Check this Thread's current choice before doing anything else." }))
    }
    if (input.action === "rename" && !input.title?.trim()) return { refused: "no-title", why: "Rename needs a title." }
    const op = namedUuid(`thread act\0${caller.kind === "agent" ? caller.session : "person"}\0${input.clientKey}`)
    // Marks are the list's own bookkeeping, as the menu's Status and Mark as unread: they go at once, at any access.
    if (input.action === "status" || input.action === "unread") return this.#mark(conversationId, op, input).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
    // An API run's Thread filed under an Apex, or out of its lead, takes the run's binding with it.
    if (own && (input.action === "file" || input.action === "unfile")) this.#deps.pinApiRun?.(own)
    let want: Act
    if (input.action === "file") {
      if (!input.apex?.trim()) return { refused: "no-apex", why: "file needs the Apex: apex with action list names them." }
      const apex = this.#deps.apexNamed?.(input.apex)
      if (!apex) return { refused: "no-apex", why: `No Apex here is called ${input.apex}: apex with action list names them.` }
      want = { kind: "file", op, apex: apex.thread, name: apex.name }
    } else want = input.action === "rename" ? { kind: "rename", op, title: input.title?.trim() ?? "" } : { kind: input.action, op }
    if (own && this.#deps.tier(conversationId) !== "full") {
      const ask = this.#deps.gate.ask(conversationId, want, (open) => open.kind === want.kind && (want.kind !== "rename" || (open.kind === "rename" && open.title === want.title)) && (want.kind !== "file" || (open.kind === "file" && open.apex === want.apex)))
      return { outcome: "asked", ask: ask.id, next: AFTER_ACT.asked }
    }
    return this.run(conversationId, want).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
  }

  async #mark(conversationId: string, op: string, input: ThreadActInput): Promise<ThreadActResult> {
    const thread = this.#deps.threadOf(conversationId)
    if (!thread) throw new Error("This conversation has no Thread to mark.")
    if (input.action === "status") {
      if (!input.status) return { refused: "no-status", why: "status needs one: backlog, in-progress, in-review, done or none." }
      const status = input.status === "none" ? null : input.status
      await this.#deps.invoke("mako:thread-mark", [op, thread, { status }])
      return { outcome: "marked", status }
    }
    await this.#deps.invoke("mako:thread-mark", [op, thread, { unread: true }])
    return { outcome: "marked", unread: true }
  }

  /** Rename, Archive, Restore or Part of an Apex, as the app presses them; a repeat under one key is one operation. */
  async run(conversationId: string, want: Act): Promise<Done> {
    if (want.kind === "file" || want.kind === "unfile") {
      const thread = this.#deps.threadOf(conversationId)
      if (!thread) throw new Error("This conversation has no Thread to file.")
      const answer = FiledAnswerSchema.parse(await this.#deps.invoke(want.kind === "file" ? "mako:apex-file" : "mako:apex-unfile", want.kind === "file" ? [thread, want.apex] : [thread]))
      if (answer.refused !== undefined) throw new Error(answer.why ?? "Mako couldn't file it.")
      return want.kind === "file" ? { outcome: "filed", apex: answer.name ?? want.name, fin: answer.fin ?? "", next: AFTER_ACT.filed } : { outcome: "unfiled" }
    }
    if (want.kind === "rename") {
      const thread = this.#deps.threadOf(conversationId)
      if (!thread) throw new Error("This conversation has no Thread to rename.")
      await this.#deps.invoke("mako:thread-rename", [want.op, thread, want.title])
      return { outcome: "renamed", title: want.title }
    }
    const archived = want.kind === "archive"
    // A cloud Thread's archive is its object's to refuse, which the host answers rather than throws.
    const cloud = ArchiveAnswerSchema.safeParse(await this.#deps.invoke("mako:thread-archive", [{ id: want.op, target: { kind: "live", id: conversationId }, archived }])).data?.cloud
    if (cloud?.kind === "refused") throw new Error(cloud.reason)
    return archived ? { outcome: "archived", next: AFTER_ACT.archived } : { outcome: "restored" }
  }
}

/** `mako:threads-act`. */
export function declareThreadActMethods(methods: MethodTable, tool: () => Pick<ThreadActTool, "act"> | undefined): void {
  methods.handle("mako:threads-act", (caller: AgentCaller, input: ThreadActInput) =>
    caller.kind === "person" && machineCall() ? { refused: "not-yours" as const, why: NOT_THE_PERSON } : tool()?.act(caller, input) ?? { refused: "unavailable", why: "This host doesn't act on Threads." })
}
