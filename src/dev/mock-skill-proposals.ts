import type { SkillProposal, SkillProposalReading } from "@mako/host/contracts/skill-tool"

/** The mock desk's one skill proposal: an agent asks to add a project skill, pending in the Inbox. */
export const SKILL_PROPOSAL_ASK = "a7000000-ask0-4000-8000-0000000000ab"

export function skillProposalMock(cwd: string, conversation: string, now: number) {
  const after = "---\nname: release-notes\ndescription: \"Use when cutting a release: write the notes from merged pull requests.\"\n---\n\nList each merged pull request since the last tag, grouped by area.\nLead with what the person will notice.\n"
  let proposal: SkillProposal = {
    id: "p-skill-release-notes", change: "create", scope: "project", name: "release-notes", folder: `${cwd}/.agents/skills/release-notes`, after,
    why: "Every release this month I wrote the notes by hand the same way; a skill keeps it the same for every Thread.",
    by: { conversation, title: "Speed up the nightly triage", harness: "claude" }, ask: SKILL_PROPOSAL_ASK, at: now - 12 * 60_000, expiresAt: now + 3 * 24 * 60 * 60_000, status: "pending",
  }
  const lines = after.trimEnd().split("\n").map((text, index) => ({ kind: "add" as const, text, after: index + 1 }))
  return {
    want: { kind: "proposal" as const, proposal: proposal.id, of: "skill" as const, change: "create" as const, target: "release-notes", cwd },
    read: (id: string): SkillProposalReading | null => (id === proposal.id ? { proposal, lines } : null),
    decide: (id: string, approve: boolean): SkillProposal | null => {
      if (id !== proposal.id) return null
      proposal = { ...proposal, status: approve ? "approved" : "declined", decidedAt: Date.now() }
      return proposal
    },
  }
}
