import { realpath, stat } from "node:fs/promises"
import { basename } from "node:path"
import { APEX_NAME_CHARS } from "../contracts/apexes.js"
import type { LiveStartOptions } from "../contracts/live-conversations.js"
import { checkoutKey } from "../contracts/worktree-paths.js"
import type { ThreadStore } from "../threads/index.js"
import { namedUuid } from "./cloud-moves.js"

interface Dependencies {
  store(): ThreadStore | undefined
  account(): string | undefined
  project(folder: string): string
  archived?(id: string): boolean
}

const changed = "Open the project again to check its Apex before sending."

/** The first journal is the binding. Follow its Thread through Session changes, even after a restart. */
export class ProjectApexes {
  private readonly starting = new Set<string>()

  private readonly deps: Dependencies

  constructor(deps: Dependencies) {
    this.deps = deps
  }

  private async key(folder: string, account: string | null) {
    const store = this.deps.store()
    if (!store || (this.deps.account() ?? null) !== account) throw new Error(changed)
    const project = this.deps.project(folder)
    const canonical = await realpath(project).catch(() => undefined)
    if (!canonical || !(await stat(canonical).catch(() => undefined))?.isDirectory()) throw new Error("Reconnect the project folder and reopen the project.")
    if (store !== this.deps.store() || (this.deps.account() ?? null) !== account) throw new Error(changed)
    const scope = [store.localPrincipal, account, checkoutKey(canonical)]
    return { store, conversation: namedUuid("project-apex:" + JSON.stringify(scope)) }
  }

  async lookup(folder: string, account: string | null): Promise<{ conversation: string; thread?: string; first?: string }> {
    const { store, conversation } = await this.key(folder, account)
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

  async start<T>(folder: string, options: LiveStartOptions, launch: (input: LiveStartOptions, check: () => Promise<void>) => Promise<T>) {
    const account = options.projectApexAccount
    if (account === undefined || !options.initialRequest || options.resume || options.session || options.parent || options.apiRun ||
        options.apex || options.cloud || options.device || options.threadPath || options.webSource || options.purpose) throw new Error(changed)
    const { store, conversation } = await this.key(folder, account)
    if (conversation !== options.conversationId || this.starting.has(conversation) || store.journalPlacement(conversation)) throw new Error(changed)
    this.starting.add(conversation)
    try {
      const name = (basename(folder) || "Project").slice(0, APEX_NAME_CHARS)
      return await launch({ ...options, title: name, placeholderTitle: false, apex: { name, from: "new", by: "person" } }, async () => {
        const next = await this.key(folder, account)
        if (conversation !== next.conversation || next.store.journalPlacement(conversation)) throw new Error(changed)
      })
    } finally {
      this.starting.delete(conversation)
    }
  }
}
