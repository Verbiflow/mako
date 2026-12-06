import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { IssueReading } from "../contracts/thread-issues.js"
import type { AgentToolRole } from "../contracts/agent-tools.js"

/**
 * The agent's way to link the Thread it works in to a GitHub issue (`issue_link`), as a person's message does by
 * naming one: the issue's view in Mako lists the Thread, and the Thread is marked Done once its linked issues have all
 * closed. Reading an issue is `gh issue view`, which every agent has; Mako adds only the link.
 */

/** `12`, `#12`, `owner/name#12` or the issue's URL: the repository, when it names one, and the number. */
export function issueReference(text: string): { repository?: string; number: number } | null {
  const trimmed = text.trim()
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)(?:[/?#].*)?$/.exec(trimmed)
  const named = url ?? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(trimmed)
  if (named) return { repository: named[1]!, number: Number(named[2]) }
  const bare = /^#?(\d+)$/.exec(trimmed)
  return bare ? { number: Number(bare[1]) } : null
}

export interface IssueToolDeps {
  /** The conversation's Thread; none outside one. */
  threadOf(conversationId: string): string | undefined
  /** The conversation's folder, where `gh` names the repository a bare number belongs to. */
  cwd(conversationId: string): string | undefined
  /** `owner/name` of the repository `gh` resolves in a folder; null when it names none. */
  repository(cwd: string): Promise<string | null>
  /** One issue read (a conditional GET); null when the number is a pull request's. */
  read(cwd: string, repository: string, number: number): Promise<IssueReading | null>
  link(thread: string, issue: { repository: string; number: number; title: string; url: string; state: "open" | "closed" }): boolean
  unlink(thread: string, repository: string, number: number): boolean
}

export async function linkIssueTool(deps: IssueToolDeps, conversationId: string, input: { issue: string; unlink?: boolean }): Promise<string> {
  const thread = deps.threadOf(conversationId)
  const cwd = deps.cwd(conversationId)
  if (!thread || !cwd) throw new Error("This conversation isn't in a Thread, so there's nothing to link the issue to.")
  const reference = issueReference(input.issue)
  if (!reference) throw new Error(`"${input.issue}" doesn't name an issue: give its number, owner/name#number, or its URL.`)
  const repository = reference.repository ?? (await deps.repository(cwd))
  if (!repository) throw new Error(`This folder has no GitHub repository for #${reference.number}: give it as owner/name#${reference.number}.`)
  const name = `${repository}#${reference.number}`
  if (input.unlink) return deps.unlink(thread, repository, reference.number) ? `Unlinked ${name} from this Thread. The issue itself is unchanged.` : `${name} wasn't linked to this Thread.`
  const reading = await deps.read(cwd, repository, reference.number)
  if (!reading) throw new Error(`${name} is a pull request, not an issue.`)
  const made = deps.link(thread, { repository, number: reference.number, title: reading.title, url: reading.url, state: reading.state })
  return `${made ? "Linked" : "Already linked:"} ${name} (${reading.state}): ${reading.title}. This Thread is marked Done once every issue linked to it is closed.`
}

/**
 * A Fin's Thread works for the Thread that started it, which links the issue the work is for: a Fin isn't listed
 * `issue_link`, which also keeps its listing inside agy's budget.
 */
export function registerIssueTools(server: McpServer, deps: IssueToolDeps, conversationId: () => string, role?: AgentToolRole): void {
  if (role === "fin" || role === "fin-lead") return
  server.registerTool(
    "issue_link",
    {
      description:
        "Link this Thread to a GitHub issue it works on: Mako lists it on the issue and marks it Done once its issues all close. Issues the user attached are already linked. Read issues with gh.",
      inputSchema: z.object({
        issue: z.string().min(1).max(512).describe("Number, owner/name#number, or URL."),
        unlink: z.boolean().optional().describe("Remove the link instead."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (input) => {
      try {
        return { content: [{ type: "text" as const, text: await linkIssueTool(deps, conversationId(), input) }] }
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
      }
    }
  )
}
