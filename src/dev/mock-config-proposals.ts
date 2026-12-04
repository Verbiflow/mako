import type { ConfigProposalView, ProposalKind } from "@mako/host/contracts/config-proposals"
import type { AgentAskWant } from "@mako/host/contracts/agent-asks"

type CardKind = Exclude<ProposalKind, "automation">

/** The asks that carry the mock desk's proposals, one of each kind but automations'. */
export const PROPOSAL_ASKS = {
  skill: "a7000000-ask0-4000-8000-0000000000ab",
  mcp: "a7000000-ask0-4000-8000-0000000000ac",
  rule: "a7000000-ask0-4000-8000-0000000000ad",
  hook: "a7000000-ask0-4000-8000-0000000000ae",
} as const satisfies Record<CardKind, string>

/** Lines that are all added: a create's change. */
function added(text: string): ConfigProposalView["lines"] {
  return text.trimEnd().split("\n").map((line, index) => ({ kind: "add" as const, text: line, after: index + 1 }))
}

/** The mock desk's pending proposals: an agent asks to add a project skill, a server, a project rule and a hook. */
export function configProposalsMock(cwd: string) {
  const skill = "---\nname: release-notes\ndescription: \"Use when cutting a release: write the notes from merged pull requests.\"\n---\n\nList each merged pull request since the last tag, grouped by area.\nLead with what the person will notice.\n"
  const views = new Map<string, ConfigProposalView>([
    ["p-skill-release-notes", {
      of: "skill", id: "p-skill-release-notes", change: "create", status: "pending", scope: "project", target: "release-notes", path: `${cwd}/.agents/skills/release-notes`,
      why: "Every release this month I wrote the notes by hand the same way; a skill keeps it the same for every Thread.", lines: added(skill),
    }],
    ["p-mcp-linear", {
      of: "mcp", id: "p-mcp-linear", change: "create", status: "pending", scope: "you", target: "linear",
      why: "You asked for the Linear MCP server: its tools read and update issues from any Thread.",
      lines: added("name: linear\nhttp: https://mcp.linear.app/mcp\nneeds: Authorization\nfor: every project\non: yes"), secrets: ["Authorization"],
    }],
    ["p-rule-lint", {
      of: "rule", id: "p-rule-lint", change: "update", status: "pending", scope: "project", target: "the rules for this folder", path: cwd,
      why: "\"always run lint before committing here\"",
      lines: [{ kind: "context", text: "Keep pull requests under 400 lines.", before: 1, after: 1 }, { kind: "add", text: "Run npm run lint before every commit.", after: 2 }],
    }],
    ["p-hook-lint", {
      of: "hook", id: "p-hook-lint", change: "create", status: "pending", scope: "project", target: "PreToolUse in Claude Code", path: `${cwd}/.claude/settings.json`,
      why: "A hook runs lint before each commit whatever the agent remembers.",
      lines: [
        { kind: "context", text: "{", before: 1, after: 1 },
        { kind: "add", text: "  \"hooks\": {", after: 2 },
        { kind: "add", text: "    \"PreToolUse\": [{ \"matcher\": \"Bash\", \"hooks\": [{ \"type\": \"command\", \"command\": \"npm run lint\" }] }]", after: 3 },
        { kind: "add", text: "  },", after: 4 },
        { kind: "context", text: "  \"permissions\": {}", before: 2, after: 5 },
        { kind: "context", text: "}", before: 3, after: 6 },
      ],
    }],
  ])
  const ids = { skill: "p-skill-release-notes", mcp: "p-mcp-linear", rule: "p-rule-lint", hook: "p-hook-lint" } as const satisfies Record<CardKind, string>
  const wants: AgentAskWant[] = [
    { kind: "proposal", proposal: ids.skill, of: "skill", change: "create", target: "release-notes", cwd },
    { kind: "proposal", proposal: ids.mcp, of: "mcp", change: "create", target: "linear" },
    { kind: "proposal", proposal: ids.rule, of: "rule", change: "update", target: "folder", name: "for this folder", cwd },
    { kind: "proposal", proposal: ids.hook, of: "hook", change: "create", target: "PreToolUse", name: "PreToolUse in Claude Code", cwd },
  ]
  return {
    wants,
    read: (of: CardKind, id: string): ConfigProposalView | null => (views.get(id)?.of === of ? views.get(id)! : null),
    decide: (of: CardKind, id: string, approve: boolean): ConfigProposalView | null => {
      const view = views.get(id)
      if (view?.of !== of) return null
      const decided: ConfigProposalView = { ...view, status: approve ? "approved" : "declined" }
      views.set(id, decided)
      return decided
    },
    /** The ask that carries a proposal, by its id. */
    askOf: (id: string): string | undefined => {
      const of = views.get(id)?.of
      return of && PROPOSAL_ASKS[of]
    },
  }
}
