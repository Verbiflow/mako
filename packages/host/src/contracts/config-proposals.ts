import { z } from "zod"

/**
 * An agent's change to the person's configuration beyond its own Thread, saved pending until the person decides
 * (`docs/agent-abilities.md`, "One scope-and-approval model"). Every kind keeps one lifecycle (`ConfigProposals`,
 * `workspaces/config-proposals.ts`): its agent isn't held, the call answers at once with the proposal, an ask carries it
 * to the person, who approves it only where its change is shown, and its agent hears the decision as Mako's note.
 * `stale`: what it changes changed after it was proposed, so approving it would undo that change; it's never applied.
 */

/** What a proposal changes: an automation, a skill, an MCP server, a rule layer, a hook, the person's lessons. */
export const PROPOSAL_KINDS = ["automation", "skill", "mcp", "rule", "hook", "memory"] as const
export const ProposalKindSchema = z.enum(PROPOSAL_KINDS)
export type ProposalKind = z.infer<typeof ProposalKindSchema>

/** What an agent asks to do to it. */
export const ProposalChangeSchema = z.enum(["create", "update", "delete", "enable"])
export type ProposalChange = z.infer<typeof ProposalChangeSchema>

export const ProposalStatusSchema = z.enum(["pending", "approved", "declined", "expired", "stale"])
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>

/** A proposal no one decides on in this long expires. */
export const PROPOSAL_TTL_MS = 3 * 24 * 60 * 60_000

/** Who proposed it: the agent's conversation, which hears the decision, its Thread's title and harness as the card names them. */
export const ProposerSchema = z.lazy(() => z.object({
  conversation: z.string().max(200),
  title: z.string().max(200).optional(),
  harness: z.string().max(40).optional(),
}))
export type Proposer = z.infer<typeof ProposerSchema>

/**
 * What every kind's proposal holds besides what it changes: the lifecycle `ConfigProposals` keeps. A kind's schema
 * spreads it (`z.object({ ...PROPOSAL_FIELDS, ... })`).
 */
export const PROPOSAL_FIELDS = {
  id: z.string().min(1).max(80),
  change: ProposalChangeSchema,
  /** The fingerprint of what it changes when proposed (absent for a create): one that's changed since makes it stale. */
  base: z.string().max(80).optional(),
  /** The agent's reason, in its words. */
  why: z.string().max(2000).optional(),
  by: ProposerSchema,
  /** The ask in the proposer's conversation that carries it to the Inbox. */
  ask: z.string().max(80).optional(),
  at: z.number(),
  expiresAt: z.number(),
  status: ProposalStatusSchema,
  decidedAt: z.number().optional(),
  /** Why approving it didn't apply, why it went stale, or, on one approved, why nothing more was needed (it held already). */
  note: z.string().max(1000).optional(),
  /** Whether its agent was told of the decision. */
  told: z.boolean().optional(),
  /**
   * On a cloud machine's host, whose agent proposed it: it's applied on the person's Mac, never in the machine's copy.
   * `awaiting` once decided here (from the ask's card in its Thread) until the Mac applies it; `settled` once the Mac
   * said how it went.
   */
  relay: z.enum(["awaiting", "settled"]).optional(),
  /** On the person's Mac: forwarded from the cloud Thread whose agent proposed it, which hears the decision. */
  from: z.object({ thread: z.string().max(200) }).optional(),
}

/** The lifecycle's part of any kind's proposal. */
export type ProposalCore = z.infer<z.ZodObject<typeof PROPOSAL_FIELDS>>

/**
 * Where an ask is approved instead of from its card: the proposal, what it changes (`of`, `target`), and the project
 * it applies in. A Fin's ask kept before proposals had kinds named its automation (`automation`), and reads as one.
 */
export const AskReviewSchema = z.lazy(() => z.union([
  z.object({ of: ProposalKindSchema, target: z.string().max(200), proposal: z.string().max(200), project: z.string().max(4096).optional() }).strict(),
  z.object({ project: z.string().max(4096), automation: z.string().max(200), proposal: z.string().max(200) }).strict()
    .transform(({ project, automation, proposal }) => ({ of: "automation" as const, target: automation, proposal, project })),
]))
export type AskReview = z.infer<typeof AskReviewSchema>

/** How a forwarded proposal went on the person's Mac, as its cloud Thread's host is told. */
export const ForwardedOutcomeSchema = z.lazy(() => z.object({ status: z.enum(["approved", "declined", "expired", "stale"]), note: z.string().max(1000).optional() }))
export type ForwardedOutcome = z.infer<typeof ForwardedOutcomeSchema>

/** Where a change beyond a Thread applies: the Thread's project (its files, or its repository), or the person everywhere. */
export type ProposalScope = "project" | "you"

/** A labelled setting on a proposal's card, as it was and as it would be: absent on the side it isn't. */
export interface ProposalFormField {
  label: string
  before?: string
  after?: string
  /** A command or an address, which keeps its own letters: shown as inline code. */
  code?: boolean
}

/**
 * What a proposal changes as the card's form reads it, never as a file's lines: its settings by label, and its prose
 * as one item per rule (a rule layer's lines) or per paragraph (a skill's instructions), both sides whole so the card
 * marks what changed in place.
 */
export interface ProposalForm {
  fields: ProposalFormField[]
  prose?: { unit: "rule" | "paragraph"; before: string[]; after: string[] }
}

/**
 * A proposal of every kind but automations' (whose card is Automations' own) as the Inbox's card shows it
 * (`mako:config-proposal`): what it changes and where, the agent's reason, and the change as a form.
 */
export interface ConfigProposalView {
  of: Exclude<ProposalKind, "automation">
  id: string
  change: ProposalChange
  status: ProposalStatus
  scope: ProposalScope
  /** What it changes, by name: the skill, the server, the rule layer, the hook's event. */
  target: string
  /** The file or folder it writes, or the project it applies in: the card's tooltip. */
  path?: string
  /** The project folder it applies in, which the card names by its last part. */
  project?: string
  why?: string
  /** Why approving it didn't apply. */
  note?: string
  form: ProposalForm
  /** A server's values by name, which the person gives on its secure card once it's in place: never on this card. */
  secrets?: string[]
}
