import { z } from "zod"
import { PROPOSAL_FIELDS } from "./config-proposals.js"
import { MAKO_COMPUTER_SERVER, MAKO_EXTERNAL_SERVER, MAKO_THREAD_SERVER } from "./mcp-reach.js"
import type { McpListServer } from "./mcp-skills-integrations.js"

/**
 * The config proposals that aren't automations' or skills' (`docs/agent-abilities.md`, "One scope-and-approval model"):
 * a server on Mako's MCP list, a rule layer, a harness's hook. Each keeps the lifecycle's fields and what its card
 * shows; the kind's code (`McpProposals`, `RuleProposals`, `HookTool`) supplies `current`, `apply` and its note.
 */

/** A server's name on Mako's list: what every harness's config can hold, and a segment of a secret's name. */
export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/
/** A secret's name: an environment variable's or a header's. */
export const MCP_SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const RESERVED = new Set([MAKO_THREAD_SERVER, MAKO_COMPUTER_SERVER, MAKO_EXTERNAL_SERVER])

export const McpServerNameSchema = z.string().regex(MCP_SERVER_NAME, "A name is lowercase letters, digits, `_`, `.` and `-`, up to 64").refine((name) => !RESERVED.has(name), "That name is Mako's own")
const SecretsSchema = z.lazy(() => z.array(z.string().regex(MCP_SECRET_NAME, "A secret's name is letters, digits, `_` and `-`")).max(16)
  .refine((names) => new Set(names.map((name) => name.toLowerCase())).size === names.length, "Each secret is named once")
  .default([]))
const ProjectSchema = z.string().min(1).max(4096).optional()

/** One server on Mako's list as its file keeps it (`tools/mcp-list.ts`): names its secrets, never holds a value. */
export const McpListServerSchema: z.ZodType<McpListServer, unknown> = z.lazy(() => z.discriminatedUnion("transport", [
  z.object({ name: McpServerNameSchema, enabled: z.boolean(), secrets: SecretsSchema, project: ProjectSchema, transport: z.literal("stdio"), command: z.string().trim().min(1).max(1024), args: z.array(z.string().max(4096)).max(64) }).strict(),
  z.object({ name: McpServerNameSchema, enabled: z.boolean(), secrets: SecretsSchema, project: ProjectSchema, transport: z.enum(["http", "sse"]), url: z.url({ protocol: /^https?$/ }).max(2048), auth: z.literal("oauth").optional() }).strict(),
]))

const ScopeSchema = z.enum(["project", "you"])

/**
 * An agent's change to a server on Mako's list: the server as it was and as it would be (absent for a create's
 * before and a remove's after), and, for the project's, the checkout it was proposed from.
 */
export const McpProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  scope: ScopeSchema,
  name: McpServerNameSchema,
  /** The proposing Thread's checkout: where a project's server is shown as going. */
  cwd: z.string().min(1).max(4096).optional(),
  before: McpListServerSchema.optional(),
  after: McpListServerSchema.optional(),
}))
export type McpProposal = z.infer<typeof McpProposalSchema>

/** The rule layers an agent may propose a change to: the project's (`folder`) and the person's two. */
export const PROPOSED_LAYERS = ["folder", "you-folder", "you"] as const
export type ProposedLayer = (typeof PROPOSED_LAYERS)[number]

/** An agent's change to one of the rule layers (`rule-layers.json`): the layer's words before and after. */
export const RuleProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  scope: ScopeSchema,
  layer: z.enum(PROPOSED_LAYERS),
  /** The folder a folder layer is for; absent for the person's rules everywhere. */
  folder: z.string().min(1).max(4096).optional(),
  before: z.string().max(16_000).optional(),
  after: z.string().max(16_000).optional(),
}))
export type RuleProposal = z.infer<typeof RuleProposalSchema>

/** A hook as an agent asks for it: what fires it and the command it runs. */
export const HookDraftSchema = z.lazy(() => z.object({
  kind: z.literal("hook"),
  event: z.string().min(1).max(80),
  matcher: z.string().max(400).optional(),
  type: z.string().min(1).max(40),
  run: z.string().min(1).max(4000),
  timeout: z.number().int().positive().max(3600).optional(),
}).strict())

/** What a hook proposal does in its harness's file, as native authoring takes it (`AuthoringChange`). */
export const HookChangeSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), sourceId: z.string().min(1).max(400), draft: HookDraftSchema }).strict(),
  z.object({ kind: z.literal("edit"), entryId: z.string().min(1).max(400), draft: HookDraftSchema }).strict(),
  z.object({ kind: z.literal("remove"), entryId: z.string().min(1).max(400) }).strict(),
]))

const DiffLineSchema = z.lazy(() => z.object({ kind: z.enum(["context", "add", "remove"]), text: z.string().max(4000), before: z.number().optional(), after: z.number().optional() }))

/**
 * An agent's change to a harness's hooks, previewed through native authoring as Settings previews one: the file it
 * writes, the preview's diff (credentials redacted), and, as `base`, the file's revision the preview read (absent for a
 * file not there yet). Approved, the same change is applied only while the file is still that revision.
 */
export const HookProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  scope: ScopeSchema,
  harness: z.string().min(1).max(40),
  cwd: z.string().min(1).max(4096),
  hook: HookChangeSchema,
  /** The hook's event, as the card names it. */
  event: z.string().min(1).max(80),
  /** The hook an edit or a removal changes, as it was: the card shows it struck. */
  was: z.lazy(() => HookDraftSchema.unwrap().omit({ kind: true })).optional(),
  path: z.string().min(1).max(4096),
  lines: z.array(DiffLineSchema).max(2000),
}))
export type HookProposal = z.infer<typeof HookProposalSchema>

/** A lesson as a merge proposal keeps it: what the card shows of it, before and after. */
const ProposedLessonSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(80),
  topic: z.string().max(80),
  lesson: z.string().max(600),
}))

/**
 * An agent's merge of the person's lessons (`memory_save` with `merges`): the lesson it would keep, and the lessons it
 * folds in, each kept and marked replaced by it once the person approves (`supersededBy`), never removed. `base` is
 * the fingerprint of those lessons as proposed: one edited, forgotten or replaced since makes it stale.
 */
export const MemoryProposalSchema = z.lazy(() => z.object({
  ...PROPOSAL_FIELDS,
  scope: ScopeSchema,
  /** The lesson's own scope, as `memory_save` names it. */
  memoryScope: z.enum(["you", "you-folder", "folder"]),
  /** The folder a folder scope's lesson is kept for. */
  folder: z.string().min(1).max(4096).optional(),
  /** The Thread whose agent proposed it: the lesson's `by`. */
  thread: z.string().max(200).optional(),
  topic: z.string().min(1).max(80),
  lesson: z.string().min(1).max(600),
  kind: z.enum(["lesson", "decision"]).optional(),
  quote: z.string().max(400).optional(),
  merges: z.array(ProposedLessonSchema).min(1).max(12),
}))
export type MemoryProposal = z.infer<typeof MemoryProposalSchema>
