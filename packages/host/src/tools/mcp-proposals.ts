import { createHash } from "node:crypto"
import { basename } from "node:path"
import { compareFormValues, ConfigProposals, type ConfigProposalsDeps, type FormValues, type ProposalStore } from "../base/config-proposals.js"
import type { McpProposal } from "../contracts/config-kinds.js"
import type { ConfigProposalView } from "../contracts/config-proposals.js"
import type { McpListServer } from "../contracts/mcp-skills-integrations.js"
import type { McpList } from "./mcp-list.js"

/**
 * Agents' changes to servers on Mako's MCP list (`tools/mcp-list.ts`) beyond their own Thread, the person's to approve
 * on an Inbox card: a project's (a server only Threads there get) or the person's (every Thread). The card shows the
 * server's settings as they were and as they would be; it never holds a value, only the names of the secrets it needs.
 */
export interface McpProposalsDeps {
  list: Pick<McpList, "server" | "change">
  /** Where they're kept, read before the first use (`ProposalFile.load`), and the lifecycle's own deps. */
  store: ProposalStore<McpProposal> & { load(): Promise<void> }
  proposals: ConfigProposalsDeps
  /** After a change applied: what reads the servers reads them again. */
  changed?(): void
}

const STALE_NOTE = "The server on Mako's list changed after this was proposed, so approving it would undo that change. Nothing was applied."

/** A server's fingerprint: its definition, keys in one order, so the same server reads the same however it was written. */
export function serverFingerprint(server: McpListServer | undefined): string | undefined {
  if (!server) return undefined
  const sorted = Object.fromEntries(Object.entries(server).sort(([left], [right]) => left.localeCompare(right)))
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex")
}

/** A server's settings as its card's form labels them: what it runs or where it connects, and where it's on. The secrets it needs are the card's own line. */
function serverFields(server: McpListServer | undefined): FormValues {
  const fields: FormValues = new Map()
  if (!server) return fields
  if (server.transport === "stdio") fields.set("Runs", { value: [server.command, ...server.args].join(" "), code: true })
  else {
    fields.set("Connects to", { value: server.url, code: true })
    fields.set("Over", { value: server.transport === "sse" ? "Server-sent events" : "HTTP" })
    if (server.auth === "oauth") fields.set("Signs in", { value: "In the browser, once" })
  }
  fields.set("For", { value: server.project ? `Threads in ${basename(server.project)}` : "Every Thread" })
  fields.set("Turned on", { value: server.enabled ? "Yes" : "No" })
  return fields
}

function decisionNote(proposal: McpProposal, asked: readonly string[] = []): string {
  const verb = proposal.change === "delete" ? "remove" : proposal.change === "create" ? "add" : "change"
  const what = `your proposal to ${verb} the MCP server ${proposal.name} on Mako's list (${proposal.id})`
  switch (proposal.status) {
    case "approved":
      return proposal.change === "delete"
        ? `Mako: the person approved ${what}. It's off the list.`
        : `Mako: the person approved ${what}. It's on the list: Threads ${proposal.scope === "project" ? "in this project " : ""}get it from their next start.${asked.length ? ` It needs ${asked.join(", ")}: the person is asked for them on a secure card, and you hear once they're given.` : ""}`
    case "declined":
      return `Mako: the person declined ${what}. Nothing changed.`
    case "expired":
      return `Mako: ${what} expired without a decision. Nothing changed; propose it again if it's still wanted.`
    case "stale":
      return `Mako: ${what} wasn't applied: ${proposal.note ?? "the server changed after it was proposed"}.`
    case "pending":
      return `Mako: ${what} still waits on the person.`
  }
}

export class McpProposals {
  readonly #deps: McpProposalsDeps
  /**
   * Once the person approved a server into place: its agent's values are asked for (`McpTool.askValues`), answering the
   * names asked. Set by the `mcp` tool's maker, which needs these proposals first.
   */
  approved?: (proposal: McpProposal, server: McpListServer) => Promise<string[]>
  readonly proposals: ConfigProposals<McpProposal>
  /** The values asked of the person as an approved server went into place, for its agent's note. */
  readonly #asked = new Map<string, string[]>()

  constructor(deps: McpProposalsDeps) {
    this.#deps = deps
    this.proposals = new ConfigProposals<McpProposal>({
      name: "mcp",
      current: async (proposal) => serverFingerprint(await deps.list.server(proposal.name)),
      apply: async (proposal) => {
        await this.apply(proposal)
        const asked = proposal.after ? await this.approved?.(proposal, proposal.after).catch(() => []) : []
        if (asked?.length) this.#asked.set(proposal.id, asked)
      },
      note: (proposal) => decisionNote(proposal, this.#asked.get(proposal.id)),
      staleNote: STALE_NOTE,
      changed: () => deps.store.save(),
    }, deps.store, deps.proposals)
  }

  /** Its proposals, read from their file. */
  async ready(): Promise<ConfigProposals<McpProposal>> {
    await this.#deps.store.load()
    return this.proposals
  }

  /** Writes one change to the list, as the person approved it or as their switch lets an agent make it. */
  async apply(change: Pick<McpProposal, "name" | "before" | "after">): Promise<void> {
    if (change.after) await this.#deps.list.change({ action: "put", server: change.after, ...(change.before && { replaces: change.before.name }) })
    else await this.#deps.list.change({ action: "remove", name: change.name })
    this.#deps.changed?.()
  }

  /** What its Inbox card shows: where it goes, its settings as they were and would be, and the values it'll need by name. */
  view(proposal: McpProposal): ConfigProposalView {
    const server = proposal.after ?? proposal.before
    return {
      of: "mcp", id: proposal.id, change: proposal.change, status: proposal.status, scope: proposal.scope, target: proposal.name,
      ...(server?.project && { path: proposal.cwd ?? server.project, project: proposal.cwd ?? server.project }),
      ...(proposal.why && { why: proposal.why }), ...(proposal.note && { note: proposal.note }),
      form: { fields: compareFormValues(serverFields(proposal.before), serverFields(proposal.after)) },
      ...(proposal.after?.secrets.length && { secrets: [...proposal.after.secrets] }),
    }
  }
}
