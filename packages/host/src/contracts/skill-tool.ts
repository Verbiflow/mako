import { z } from "zod"
import { PROPOSAL_FIELDS } from "./config-proposals.js"
import type { AuthoringDiffLine } from "./native-authoring.js"

/**
 * The `skill` tool (`docs/agent-abilities.md`, "Skills"): an agent lists, reads, makes, changes and removes skills in
 * three scopes. A Thread's own skill (`thread`, in its data folder, gone with it) is written at once; the project's
 * (`.agents/skills` in the Thread's checkout) and the person's (`~/.agents/skills`, which follow the account) are
 * config proposals the person approves, unless they let agents add skills (`agents.addTools`).
 */
export const SKILL_SCOPES = ["thread", "project", "you"] as const
export type SkillToolScope = (typeof SKILL_SCOPES)[number]

export type SkillAction = "list" | "read" | "create" | "edit" | "remove"

export interface SkillActInput {
  action: SkillAction
  /** The skill's name: lowercase words joined by hyphens. */
  name?: string
  /** create, edit, remove: where it is or goes; thread when absent. */
  scope?: SkillToolScope
  /** create, edit: when an agent should use it, in a sentence. */
  description?: string
  /** create, edit: SKILL.md's instructions, after its frontmatter. */
  body?: string
  /** create, edit, remove at project or you: the reason the person reads on its card. */
  why?: string
  conversation?: string
  clientKey: string
}

/** One skill as `list` says it: where it is, and whether this Thread's harness loads it itself or reads it here. */
export interface SkillListed {
  name: string
  description: string
  scope: SkillToolScope | "harness"
  loads: "itself" | "skill read"
}

export type SkillActResult =
  | { outcome: "listed"; skills: SkillListed[]; more?: number }
  | { outcome: "read"; name: string; path: string; body: string; cut?: true }
  | { outcome: "done"; action: "create" | "edit" | "remove"; name: string; scope: SkillToolScope; path: string; next: string }
  | { outcome: "proposed"; proposal: string; status: "pending"; expiresAt: string; next: string }
  | { refused: "unavailable" | "no-thread" | "invalid" | "missing" | "secret"; why: string }

/** A skill name as every harness reads one. */
export const SkillNameSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64)

/**
 * An agent's change to a project's or the person's skill: the config proposal's fields, the skill, the folder it
 * writes, and SKILL.md before and after (absent for a create's before and a remove's after).
 */
export const SkillProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  scope: z.enum(["project", "you"]),
  name: SkillNameSchema,
  folder: z.string().min(1).max(4096),
  before: z.string().max(256 * 1024).optional(),
  after: z.string().max(256 * 1024).optional(),
}))
export type SkillProposal = z.infer<typeof SkillProposalSchema>

/** A skill proposal as its card shows it (`mako:skill-proposal`): the proposal, and SKILL.md's change line by line. */
export interface SkillProposalReading {
  proposal: SkillProposal
  lines: AuthoringDiffLine[]
}
