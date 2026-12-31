import { realpath, stat } from "node:fs/promises"
import { basename } from "node:path"
import { sessionAccessTier } from "../contracts/access.js"
import { childAccess, type AgentCaller } from "../contracts/agents.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import { boundTreeOf } from "./api-runs.js"
import type { ApexesDeps } from "./apexes.js"
import { APEX_NAME_CHARS, type ApexActInput, type ApexActResult } from "../contracts/apexes.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import { checkoutKey } from "../contracts/worktree-paths.js"
import type { ThreadStore } from "../threads/index.js"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { projectKeyOf, type ProjectBinding, type ProjectRelease } from "../contracts/project-identity.js"
import { ProjectOwners, type ProjectAuthority } from "./project-owners.js"
import { namedUuid } from "./cloud-moves.js"

interface Dependencies {
  store(): ThreadStore | undefined
  account(): string | undefined
  publicationOwner?(): string | undefined
  project(folder: string): string
  identity?(folder: string): Promise<string | undefined>
  authority?(): ProjectAuthority | undefined
  listing?(session: string): ListedSession | undefined
  recipient?(conversation: string): ListedSession | undefined
  archived?(id: string): boolean
}

const changed = "Open the project again to check its Apex before sending."

/** The first journal is the binding. Follow its Thread through Session changes, even after a restart. */
export class ProjectApexes {
  private readonly owners = new ProjectOwners()

  admit(id: string, proof?: string) { this.owners.admit(id, proof) }
  reset() { this.owners.reset() }
  unlisted(sessions: readonly string[]) { this.owners.unlisted(sessions) }
  listed(rows: readonly ListedSession[]) { this.owners.listed(rows) }

  private readonly starting = new Set<string>()

  private readonly deps: Dependencies

  constructor(deps: Dependencies) {
    this.deps = deps
  }

  private async localKey(folder: string, account: string | null) {
    const store = this.deps.store()
    if (!store || (this.deps.account() ?? null) !== account) throw new Error(changed)
    const project = this.deps.project(folder)
    const canonical = await realpath(project).catch(() => undefined)
    if (!canonical || !(await stat(canonical).catch(() => undefined))?.isDirectory()) throw new Error("Reconnect the project folder and reopen the project.")
    if (store !== this.deps.store() || (this.deps.account() ?? null) !== account) throw new Error(changed)
    const scope = [store.localPrincipal, account, checkoutKey(canonical)]
    const local = namedUuid("project-apex:" + JSON.stringify(scope))
    const identity = account && this.deps.identity ? await this.deps.identity(project) : undefined
    if (store !== this.deps.store() || (this.deps.account() ?? null) !== account) throw new Error(changed)
    const portable = projectKeyOf(identity)
    const conversation = !portable || store.journalPlacement(local) ? local : namedUuid(JSON.stringify(["project-owner", local, portable]))
    return { store, conversation, portable }
  }

  async localDraft(folder: string, account: string | null) {
    return (await this.localKey(folder, account)).conversation
  }

  private async key(folder: string, account: string | null) {
    const { store, conversation, portable } = await this.localKey(folder, account)
    if (!portable) return { store, conversation }
    const authority = this.deps.authority?.()
    const owner = this.deps.publicationOwner?.()
    if (!authority || !authority.current() || !owner || store !== this.deps.store() || this.deps.account() !== account) throw new Error(changed)
    // Pin the draft to the exact project seen at open. Losing that identity must never turn its send into a local start.
    const shared = {
      project: portable, account: authority, owner, store, local: conversation,
      current: () => store === this.deps.store() && this.deps.account() === account && this.deps.publicationOwner?.() === owner,
      binding: (first: string) => this.binding(store, first),
    }
    return { store, conversation, shared }
  }

  async lookup(folder: string, account: string | null, expected?: string, link?: string): Promise<ProjectBinding> {
    const { store, conversation, shared } = await this.key(folder, account)
    if (shared) return this.owners.resolve(shared, id => this.deps.recipient?.(id), expected, link)
    if (link) throw new Error(changed)
    return this.binding(store, conversation)
  }

  async release(folder: string, account: string | null, choice?: string): Promise<ProjectRelease> {
    const { shared } = await this.key(folder, account)
    if (!shared) {
      if (choice !== undefined) throw new Error(changed)
      return { kind: "unlinked" }
    }
    return this.owners.release(shared, session => this.deps.listing?.(session), choice)
  }

  private binding(store: ThreadStore, conversation: string): ProjectBinding {
    if (this.starting.has(conversation)) throw new Error("The project Apex is starting. Reopen the project when it finishes.")
    const thread = store.journalPlacement(conversation)?.thread
    if (!thread) return { conversation }
    // The Fin index can still hold the last Session after the person adds a tab. Read just
    // this Thread against the store revision, skipping empty tabs but never a stopped journal.
    const sessions = store.threadConversations([thread]).get(thread)
    let current: string | undefined
    if (sessions) for (let i = sessions.length - 1; i >= 0 && !current; i--) current = sessions[i]?.at(-1)
    if (sessions?.[0]?.[0] !== conversation || !store.apex(thread) || store.edges().of(thread) || !current || this.deps.archived?.(current) ||
        store.journalPlacement(current)?.thread !== thread)
      throw new Error("Open the original Thread from project details to check its status.")
    return { thread, conversation: current, first: conversation }
  }

  /** A deliberate handoff to an independent root. No parent edge, promotion, inferred recipient or history read. */
  async coordinate(runtime: ApexesDeps, caller: Extract<AgentCaller, { kind: "agent" }>, own: { thread: string; conversation: string }, input: ApexActInput): Promise<ApexActResult> {
    const store = this.deps.store()
    const agents = runtime.agents()
    const source = runtime.live.session(own.conversation)
    const tier = sessionAccessTier(source)
    const account = this.deps.account()
    const owner = this.deps.publicationOwner?.()
    const unavailable = { refused: "unavailable", why: "Check the active Thread and its project before delegating. No other Thread was selected." } as const
    if (!store || !source || !tier || !agents?.sendProject || Boolean(account) !== Boolean(owner)) return unavailable
    const text = input.text?.trim()
    const name = input.name?.trim()
    const to = input.to?.trim().replace(/^thread:/, "")
    if (!text || !input.clientKey.trim() || (input.to !== undefined ? input.name !== undefined || !ThreadIdSchema.safeParse(to).success : !name) ||
        input.harness || input.model || input.folder || input.threads)
      return { refused: "invalid", why: "Give the task as text, a stable clientKey and either an existing Thread ID in to or a new name." }
    const folder = this.deps.project(source.cwd)
    const binding = await this.lookup(folder, account ?? null).catch(() => undefined)
    if (binding?.link || binding?.ownerSession || binding?.thread !== own.thread || binding.conversation !== own.conversation) return unavailable
    const canLead = () => !runtime.live.pauseAllState?.() && runtime.live.session(own.conversation)?.connection === "connected" &&
      store === this.deps.store() && account === this.deps.account() && owner === this.deps.publicationOwner?.() &&
      store.journalBelongsTo(own.conversation, owner) && store.liveSession(own.thread) === caller.session &&
      store.conversationsOf(caller.session).at(-1) === own.conversation && !!store.apex(own.thread) &&
      !store.edges().of(own.thread) && !this.deps.archived?.(own.conversation) && !boundTreeOf(store, own.thread) &&
      sessionAccessTier(runtime.live.session(own.conversation)) === tier
    if (!canLead()) return unavailable
    const key = namedUuid(JSON.stringify(["coordinate", own.thread, input.clientKey]))
    try {
      const { first, result } = store.reserveProjectHandoff(key, caller.session, { to, name, text })
      if (first && store.journalPlacement(key)) return unavailable
      if (first && name) {
        const worktree = await runtime.worktrees?.(key, folder, name)
        if (!canLead()) return unavailable
        await runtime.startLive(source.harness, folder, {
          conversationId: key, title: name.slice(0, APEX_NAME_CHARS), modeId: source.launchMode ?? source.currentMode ?? undefined,
          ...(worktree && { worktree: true }),
        })
      }
      const thread = to ?? store.journalPlacement(key)?.thread
      if (!thread && !first) return { outcome: "handoff-status", status: "unconfirmed", next: "No launch confirmed. Check this same key later. Do not repeat the task." }
      if (!thread || thread === own.thread) return unavailable
      const id = ThreadIdSchema.parse(thread)
      const sessions = store.thread(id)?.sessions
      const sessionId = sessions?.length === 1 ? sessions[0] : undefined
      const conversation = sessionId && store.conversationsOf(sessionId).at(-1)
      if (!sessionId || !conversation || (!to && conversation !== key)) return unavailable
      const inScope = () => !this.deps.archived?.(conversation) && !store.apex(id) && !store.edges().of(id) && !boundTreeOf(store, id) &&
        store.markEntry(id)?.status !== "done" && store.journalBelongsTo(conversation, owner) &&
        store.thread(id)?.sessions.length === 1 && store.journalPlacement(conversation)?.thread === id &&
        store.conversationsOf(sessionId).at(-1) === conversation
      if (!first) {
        // Listed metadata suffices even after restart. Never load or wake a recipient to check a receipt.
        const session = runtime.live.session(conversation)
        const access = sessionAccessTier(session)
        if (!session || !access || !childAccess(tier, access) || !inScope() || checkoutKey(this.deps.project(session.cwd)) !== checkoutKey(folder) ||
            (result !== true && "conversation" in result && result.conversation !== conversation)) return unavailable
        if (result !== true && result.stage === "accepted")
          return { outcome: "handoff-status", status: "accepted", thread, request: result.request, next: "The Thread accepted this request. Check its reply for progress. Do not resend." }
        if (!to && result !== true && result.stage === "reserved")
          return { outcome: "handoff-status", status: "launched", thread, next: "The Thread was created. No send was recorded yet. Inspect this Thread before assigning work. Do not start another." }
        return { outcome: "handoff-status", status: "unconfirmed", thread, next: "Check this Thread for the assignment. Do not repeat it automatically." }
      }
      const ready = (selected: string) => {
        const session = runtime.live.session(conversation)
        // An empty new root can still be launching. Only its own first handoff can queue
        // under the mode just requested. An existing Thread must already be connected.
        const launching = !to && conversation === key && session?.connection === "starting" && session.status === "starting"
        const access = sessionAccessTier(session) ?? (launching ? tier : undefined)
        const held = runtime.live.held(conversation)
        return selected === conversation && canLead() && !!session && !!access && !!childAccess(tier, access) &&
          !!held && !held.elsewhere && !held.permissions?.length &&
          (launching || (session.connection === "connected" && (session.status === "ready" || session.status === "running"))) &&
          !/cancel|interrupt|abort|fail/i.test(session.lastStop ?? "") && !held.requests.some(request => request.status === "held") &&
          inScope() && checkoutKey(this.deps.project(session.cwd)) === checkoutKey(folder)
      }
      if (!ready(conversation)) return unavailable
      const sent = await agents.sendProject(caller, { to: "thread:" + thread, text, kind: "handoff", clientKey: key }, ready)
      if ("refused" in sent) return { refused: "unavailable", why: sent.why }
      return { outcome: "coordinated", thread: sent.child, request: sent.request, delivery: sent.delivery, hears: sent.hears, deduped: sent.deduped }
    } catch (error) {
      if (error instanceof Error && error.name === "ThreadOperationConflictError")
        return { refused: "invalid", why: "This key belongs to a different handoff. Inspect it with the original inputs." }
      return { refused: "failed", why: "The handoff could not be confirmed. Inspect it with the same inputs and key before taking further action." }
    }
  }

  async start<T>(folder: string, options: LiveStartOptions, launch: (input: LiveStartOptions, check: () => Promise<void>) => Promise<T>) {
    const account = options.projectApexAccount
    if (account === undefined || !options.initialRequest || options.resume || options.session || options.parent || options.apiRun ||
        options.apex || options.cloud || options.device || options.threadPath || options.webSource || options.purpose) throw new Error(changed)
    const { store, conversation: draft, shared } = await this.key(folder, account)
    const conversation = options.conversationId
    if ((!shared && conversation !== draft) || this.starting.has(conversation) || store.journalPlacement(conversation)) throw new Error(changed)
    this.starting.add(conversation)
    try {
      const name = (basename(folder) || "Project").slice(0, APEX_NAME_CHARS)
      return await launch({ ...options, title: name, placeholderTitle: false, apex: { name, from: "new", by: "person" } }, async () => {
        const next = await this.key(folder, account)
        if (store !== next.store || draft !== next.conversation || shared?.project !== next.shared?.project || next.store.journalPlacement(conversation)) throw new Error(changed)
        if (shared) {
          await this.owners.reserve(shared, conversation)
          if (store.journalPlacement(conversation) || !shared.current() || !shared.account.current()) throw new Error(changed)
        }
      })
    } finally {
      this.starting.delete(conversation)
    }
  }
}
