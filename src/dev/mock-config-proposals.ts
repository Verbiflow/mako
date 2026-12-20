import type { ConfigProposalView, ProposalKind } from "@mako/host/contracts/config-proposals"
import type { AgentAskWant } from "@mako/host/contracts/agent-asks"

type CardKind = Exclude<ProposalKind, "automation">

/** The asks that carry the mock desk's proposals, one of each kind but automations', and a harness's server moved onto Mako's list. */
export const PROPOSAL_ASKS = {
  skill: "a7000000-ask0-4000-8000-0000000000ab",
  mcp: "a7000000-ask0-4000-8000-0000000000ac",
  rule: "a7000000-ask0-4000-8000-0000000000ad",
  hook: "a7000000-ask0-4000-8000-0000000000ae",
  memory: "a7000000-ask0-4000-8000-0000000000af",
  move: "a7000000-ask0-4000-8000-0000000000b0",
} as const satisfies Record<CardKind | "move", string>

/**
 * The mock desk's pending proposals: an agent asks to add a project skill, a server, a project rule and a hook, and to
 * move a harness's own server onto Mako's list.
 */
export function configProposalsMock(cwd: string) {
  const views = new Map<string, ConfigProposalView>([
    ["p-skill-release-notes", {
      of: "skill", id: "p-skill-release-notes", change: "create", status: "pending", scope: "project", target: "release-notes", path: `${cwd}/.agents/skills/release-notes`, project: cwd,
      why: "Every release this month I wrote the notes by hand the same way; a skill keeps it the same for every Thread.",
      form: {
        fields: [{ label: "Name", after: "release-notes" }, { label: "Description", after: "Use when cutting a release: write the notes from merged pull requests." }],
        prose: { unit: "paragraph", before: [], after: ["List each merged pull request since the last tag, grouped by area.\nLead with what the person will notice.", "Run `git log --merges` from the last tag to find them."] },
      },
    }],
    ["p-mcp-linear", {
      of: "mcp", id: "p-mcp-linear", change: "create", status: "pending", scope: "you", target: "linear",
      why: "You asked for the Linear MCP server: its tools read and update issues from any Thread.",
      form: { fields: [{ label: "Connects to", after: "https://mcp.linear.app/mcp", code: true }, { label: "Over", after: "HTTP" }, { label: "For", after: "Every Thread" }, { label: "Turned on", after: "Yes" }] },
      secrets: ["Authorization"],
    }],
    ["p-mcp-move-budget", {
      of: "mcp", id: "p-mcp-move-budget", change: "create", status: "pending", scope: "you", target: "budget",
      why: "Every Thread's Claude Code starts its own copy of budget; on Mako's list one copy serves them all.",
      form: { fields: [{ label: "Runs", after: "node budget-mcp/dist/index.js", code: true }, { label: "For", after: "Every Thread" }, { label: "Turned on", after: "Yes" }, { label: "Moves from", after: "Claude Code (~/.claude.json); Codex (~/.codex/config.toml)" }] },
      secrets: ["BUDGET_TOKEN"],
    }],
    ["p-rule-lint", {
      of: "rule", id: "p-rule-lint", change: "update", status: "pending", scope: "project", target: "the rules for this folder", path: cwd, project: cwd,
      why: "\"always pnpm in this repo, so pnpm dev\"",
      form: { fields: [], prose: { unit: "rule", before: ["Keep pull requests under 400 lines."], after: ["Keep pull requests under 400 lines.", "Always use pnpm in this repo, never npm or yarn: `pnpm test`, `pnpm dev`."] } },
    }],
    ["p-hook-lint", {
      of: "hook", id: "p-hook-lint", change: "create", status: "pending", scope: "project", target: "PreToolUse in Claude Code", path: `${cwd}/.claude/settings.json`, project: cwd,
      why: "A hook runs lint before each commit whatever the agent remembers.",
      form: { fields: [{ label: "Event", after: "PreToolUse" }, { label: "Matches", after: "Bash" }, { label: "Runs", after: "npm run lint", code: true }] },
    }],
    ["p-memory-tests", {
      of: "memory", id: "p-memory-tests", change: "update", status: "pending", scope: "project", target: "tests", path: cwd, project: cwd,
      why: "Three lessons say the same about running tests; one keeps it and the note has room for others.",
      form: { fields: [], prose: { unit: "rule", before: ["tests: Run npm test before a pull request.", "test command: Use npm test, not vitest directly.", "testing: Run the tests before pushing."], after: ["tests: Run npm test, never vitest directly, before pushing or opening a pull request."] } },
    }],
  ])
  const ids = { skill: "p-skill-release-notes", mcp: "p-mcp-linear", rule: "p-rule-lint", hook: "p-hook-lint", memory: "p-memory-tests", move: "p-mcp-move-budget" } as const satisfies Record<keyof typeof PROPOSAL_ASKS, string>
  const wants: AgentAskWant[] = [
    { kind: "proposal", proposal: ids.skill, of: "skill", change: "create", target: "release-notes", cwd },
    { kind: "proposal", proposal: ids.mcp, of: "mcp", change: "create", target: "linear" },
    { kind: "proposal", proposal: ids.rule, of: "rule", change: "update", target: "folder", name: "for this folder", cwd },
    { kind: "proposal", proposal: ids.hook, of: "hook", change: "create", target: "PreToolUse", name: "PreToolUse in Claude Code", cwd },
    { kind: "proposal", proposal: ids.memory, of: "memory", change: "update", target: "tests", cwd },
    { kind: "proposal", proposal: ids.move, of: "mcp", change: "create", target: "budget" },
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
      const key = Object.entries(ids).find(([, each]) => each === id)?.[0]
      return Object.entries(PROPOSAL_ASKS).find(([each]) => each === key)?.[1]
    },
  }
}
