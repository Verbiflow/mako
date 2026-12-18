import { createHash } from "node:crypto"
import { mkdir, readFile, rename } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { MethodTable } from "../base/methods.js"
import { publishFile } from "../base/published-files.js"
import type { AgentCaller } from "../contracts/agents.js"
import type { ConfigProposalView, ProposalChange, ProposalForm } from "../contracts/config-proposals.js"
import type { GuardedChange, GuardVerdict, ProseSource } from "../contracts/prose-guard.js"
import type { SkillRecord, SkillRegistrySnapshot } from "../contracts/mcp-skills-integrations.js"
import { SKILL_HANDOVER_LIMIT, skillDelivery, skillDeliveryOrigin, UNIVERSAL_SKILL_PROVIDER } from "../contracts/skill-reach.js"
import { SkillNameSchema, type SkillActInput, type SkillActResult, type SkillListed, type SkillProposal, type SkillToolScope } from "../contracts/skill-tool.js"
import { frontmatter } from "./authoring-text.js"
import { ConfigProposals, PROPOSED_NEXT, type ConfigProposalsDeps, type ProposalStore, type RemovalHold } from "../base/config-proposals.js"
import { CREDENTIAL_TEXT } from "./skill-folder.js"
import { discoverSkillRecords, skillBody } from "./skill-registry.js"
import { skillBackupFolder } from "./skill-sync.js"

export interface SkillToolDeps {
  /** The conversation a Session's agent runs in here. */
  conversationOf(session: string): string | undefined
  /** A conversation's checkout, its harness and its Thread's title. */
  cwdOf(conversation: string): string | undefined
  harnessOf(conversation: string): string | undefined
  titleOf?(conversation: string): string | undefined
  /** The Thread's own data folder, made if it isn't there: where its skills are. */
  threadFolder(conversation: string): Promise<string | undefined>
  /** The skills found from a folder (`SkillRegistry.discover`). */
  discover(cwd: string): Promise<SkillRegistrySnapshot>
  /** `~/.agents/skills`: the person's skills, which follow the account. */
  agentsRoot: string
  /** Mako's skill backups (`skillBackups`): where a removed skill goes. */
  backups: string
  /** Whether the person lets agents add skills without asking (`agents.addTools`). */
  addTools(): boolean
  /** Copies a new skill of the person's to the harnesses that don't read `~/.agents/skills` (the account follow). */
  spread(): Promise<void>
  /**
   * A skill was written in `scope` for `conversation`'s agent: what notes say of skills is read again, and its harness
   * takes it in the session it runs where it can (`ProviderLiveDriver.skillsChanged`).
   */
  changed?(conversation: string, scope: SkillToolScope): void
  /** Where proposals are kept, read before the first use (`ProposalFile.load`), and the lifecycle's own deps. */
  store: ProposalStore<SkillProposal> & { load(): Promise<void> }
  proposals: ConfigProposalsDeps
  /** Every kind's run of removals, held for the person together. */
  removals: RemovalHold
  /** Whether a change made at once is the person's, not stored words' (`ProseGuard.check`), and what it read. */
  guard?: { check(conversation: string, change: GuardedChange): Promise<GuardVerdict>; saw(conversation: string, source: ProseSource, text: string): void }
}

/** How many skills `list` names; past it, how many more. */
const LISTED = 60
const STALE_NOTE = "The skill changed after this was proposed, so approving it would undo that change. Nothing was applied."

/** SKILL.md as every harness reads one: its name and when to use it, then its instructions. */
export function skillText(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body.trim()}\n`
}

function fingerprint(text: string | undefined): string | undefined {
  return text === undefined ? undefined : createHash("sha256").update(text).digest("hex")
}

async function manifest(folder: string): Promise<string | undefined> {
  return readFile(join(folder, "SKILL.md"), "utf8").catch(() => undefined)
}

/** What its agent hears of a skill proposal's decision. */
function decisionNote(proposal: SkillProposal): string {
  const what = `your proposal to ${proposal.change} the ${proposal.scope === "you" ? "person's" : "project's"} skill ${proposal.name} (${proposal.id})`
  switch (proposal.status) {
    case "approved":
      return `Mako: the person approved ${what}. It's in place.`
    case "declined":
      return `Mako: the person declined ${what}. Nothing changed.`
    case "expired":
      return `Mako: ${what} expired without a decision. Nothing changed; propose it again if it's still wanted.`
    case "stale":
      return `Mako: ${what} wasn't applied: ${proposal.note ?? "the skill changed after it was proposed"}.`
    case "pending":
      return `Mako: ${what} still waits on the person.`
  }
}

/** An agent's look at the skills its Thread reaches, and its changes to them: its own at once, the rest the person's to approve. */
/** A skill's paragraphs: blank lines part them. */
function paragraphsOf(text: string | undefined): string[] {
  return text === undefined ? [] : skillBody(text).split(/\n[ \t]*\n/).map((each) => each.trim()).filter(Boolean)
}

/** SKILL.md as its card reads it: its name and description as fields, its instructions as paragraphs. */
function skillForm(before: string | undefined, after: string | undefined): ProposalForm {
  const was = before === undefined ? undefined : frontmatter(before)
  const now = after === undefined ? undefined : frontmatter(after)
  const field = (label: string, key: string) => {
    const old = was?.get(key) || undefined
    const value = now?.get(key) || undefined
    return { label, ...(old !== undefined && { before: old }), ...(value !== undefined && { after: value }) }
  }
  return {
    fields: [field("Name", "name"), field("Description", "description")].filter((each) => each.before !== undefined || each.after !== undefined),
    prose: { unit: "paragraph", before: paragraphsOf(before), after: paragraphsOf(after) },
  }
}

export class SkillTool {
  readonly #deps: SkillToolDeps
  readonly proposals: ConfigProposals<SkillProposal>

  constructor(deps: SkillToolDeps) {
    this.#deps = deps
    this.proposals = new ConfigProposals<SkillProposal>({
      name: "skill",
      current: async (proposal) => fingerprint(await manifest(proposal.folder)),
      apply: (proposal) => this.#apply(proposal.by.conversation, proposal.scope, proposal.folder, proposal.change, proposal.after),
      note: decisionNote,
      staleNote: STALE_NOTE,
      changed: () => deps.store.save(),
    }, deps.store, deps.proposals)
  }

  async act(caller: AgentCaller, input: SkillActInput): Promise<SkillActResult> {
    await this.#deps.store.load()
    const conversation = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (!conversation) return { refused: "no-thread", why: "Call it from a Thread's mako tools." }
    const cwd = this.#deps.cwdOf(conversation)
    if (input.action === "list") return this.#list(conversation, cwd)
    const name = SkillNameSchema.safeParse(input.name).data
    if (!name) return { refused: "invalid", why: "Name the skill: lowercase words joined by hyphens, at most 64 characters." }
    if (input.action === "read") return this.#read(conversation, cwd, name)
    const scope = input.scope ?? "thread"
    const folder = await this.#folder(conversation, cwd, scope, name)
    if (!folder) return { refused: scope === "project" ? "no-thread" : "unavailable", why: scope === "project" ? "This Thread has no checkout for a project skill." : "This Thread keeps no data folder here." }
    const before = await manifest(folder)
    let after: string | undefined
    if (input.action === "remove") {
      if (before === undefined) return { refused: "missing", why: `No ${scope} skill is named ${name}.` }
    } else {
      if (input.action === "create" && before !== undefined) return { refused: "invalid", why: `${name} exists in ${scope} already: edit it.` }
      if (input.action === "edit" && before === undefined) return { refused: "missing", why: `No ${scope} skill is named ${name}: create it.` }
      const description = input.description?.trim()
      const body = input.body?.trim()
      if (!description || description.length > 1024 || !body) return { refused: "invalid", why: "Give its description (when to use it, at most 1,024 characters) and its body (its instructions)." }
      after = skillText(name, description, body)
      if (after === before) return { refused: "invalid", why: "That changes nothing." }
      if (CREDENTIAL_TEXT.test(after)) return { refused: "secret", why: "It holds what looks like a key or a token: a skill names a secret, never holds one." }
    }
    const change: ProposalChange = input.action === "create" ? "create" : input.action === "edit" ? "update" : "delete"
    // A skill written because a lesson, another skill or a prompt says to waits for the person (`ProseGuard`).
    const verdict = after === undefined ? undefined : await this.#deps.guard?.check(conversation, { kind: "skill", key: `${scope}\0${name}\0${fingerprint(after)}`, names: [name], text: after })
    if (verdict && !verdict.ok && scope === "thread") return { refused: "needs-person", why: verdict.why }
    if (scope === "thread" || (this.#deps.addTools() && !(change === "delete" && this.#deps.removals.held(conversation)) && !(verdict && !verdict.ok))) {
      await this.#apply(conversation, scope, folder, change, after)
      return { outcome: "done", action: input.action, name, scope, path: folder, next: scope === "thread" ? "It's this Thread's: read it with skill read; your harness may list it after a restart." : "It's in place." }
    }
    return this.#propose(conversation, input, { scope, name, folder, change, before, after })
  }

  /** Its proposals, read from their file. */
  async ready(): Promise<ConfigProposals<SkillProposal>> {
    await this.#deps.store.load()
    return this.proposals
  }

  /** Each pending one past its time expires; one whose agent couldn't be told is told again. */
  async expire(now: number): Promise<void> {
    await (await this.ready()).expire(now)
  }

  async #propose(conversation: string, input: SkillActInput, change: Pick<SkillProposal, "scope" | "name" | "folder" | "change" | "before" | "after">): Promise<SkillActResult> {
    const title = this.#deps.titleOf?.(conversation)
    const harness = this.#deps.harnessOf(conversation)
    const proposal = await this.proposals.offer(conversation, input.clientKey, { ...(title && { title }), ...(harness && { harness }), ...(input.why && { why: input.why }) },
      () => ({ ...change, ...(change.before !== undefined && { base: fingerprint(change.before) }) }),
      (id) => ({ kind: "proposal", proposal: id, of: "skill", change: change.change, target: change.name, ...(change.scope === "project" && { cwd: dirname(dirname(dirname(change.folder))) }) }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  /** What its Inbox card shows: where it goes, and SKILL.md as its name, description and instructions, before and after. */
  view(proposal: SkillProposal): ConfigProposalView {
    return {
      of: "skill", id: proposal.id, change: proposal.change, status: proposal.status, scope: proposal.scope, target: proposal.name, path: proposal.folder,
      ...(proposal.scope === "project" && { project: dirname(dirname(dirname(proposal.folder))) }),
      ...(proposal.why && { why: proposal.why }), ...(proposal.note && { note: proposal.note }),
      form: skillForm(proposal.before, proposal.after),
    }
  }

  async #apply(conversation: string, scope: SkillToolScope, folder: string, change: ProposalChange, after: string | undefined): Promise<void> {
    if (change === "delete") await rename(folder, await skillBackupFolder(this.#deps.backups, dirname(folder), basename(folder)))
    else {
      if (after === undefined) throw new Error("A skill's change names what it writes.")
      await mkdir(folder, { recursive: true })
      await publishFile(join(folder, "SKILL.md"), after, { mode: 0o644 })
    }
    if (scope === "you" && change === "create") await this.#deps.spread()
    this.#deps.changed?.(conversation, scope)
  }

  async #folder(conversation: string, cwd: string | undefined, scope: SkillToolScope, name: string): Promise<string | undefined> {
    if (scope === "you") return join(this.#deps.agentsRoot, name)
    if (scope === "project") return cwd && join(cwd, ".agents", "skills", name)
    const thread = await this.#deps.threadFolder(conversation)
    return thread && join(thread, "skills", name)
  }

  async #threadSkills(conversation: string): Promise<SkillRecord[]> {
    const thread = await this.#deps.threadFolder(conversation)
    return thread ? discoverSkillRecords([{ provider: UNIVERSAL_SKILL_PROVIDER, account: "local", scope: "workspace", root: join(thread, "skills") }]) : []
  }

  async #list(conversation: string, cwd: string | undefined): Promise<SkillActResult> {
    const harness = this.#deps.harnessOf(conversation) ?? ""
    const own = await this.#threadSkills(conversation)
    const snapshot = cwd ? await this.#deps.discover(cwd) : undefined
    const listed: SkillListed[] = [
      ...own.map((skill) => ({ name: skill.name, description: skill.description, scope: "thread" as const, loads: "skill read" as const })),
      ...(snapshot?.skills ?? []).filter((skill) => !own.some((each) => each.name === skill.name)).map((skill) => {
        const origin = skillDeliveryOrigin(skill, harness, snapshot!.providers)?.origin
        const scope = origin?.provider !== UNIVERSAL_SKILL_PROVIDER ? "harness" : origin.scope === "user" ? "you" : "project"
        return { name: skill.name, description: skill.description, scope, loads: skillDelivery(skill, harness, snapshot!.providers).kind === "native" ? "itself" : "skill read" } satisfies SkillListed
      }),
    ]
    return { outcome: "listed", skills: listed.slice(0, LISTED), ...(listed.length > LISTED && { more: listed.length - LISTED }) }
  }

  async #read(conversation: string, cwd: string | undefined, name: string): Promise<SkillActResult> {
    const own = (await this.#threadSkills(conversation)).find((skill) => skill.name === name)
    const snapshot = own || !cwd ? undefined : await this.#deps.discover(cwd)
    const record = own ?? snapshot?.skills.find((skill) => skill.name === name)
    const origin = own ? own.origins[0] : record && snapshot && skillDeliveryOrigin(record, this.#deps.harnessOf(conversation) ?? "", snapshot.providers)?.origin
    if (!origin) return { refused: "missing", why: `No skill this Thread reaches is named ${name}: list names them.` }
    const text = await readFile(origin.provenance, "utf8")
    const body = skillBody(text)
    this.#deps.guard?.saw(conversation, "skill", body)
    const cut = body.length > SKILL_HANDOVER_LIMIT
    return { outcome: "read", name, path: dirname(origin.provenance), body: cut ? `${body.slice(0, SKILL_HANDOVER_LIMIT)}\n\n[Cut here: read the rest from SKILL.md in its folder.]` : body, ...(cut && { cut: true as const }) }
  }
}

/** `mako:skill-act` for agents; the person reads and decides their proposals on the Inbox's card (`mako:config-proposal`). */
export function declareSkillToolMethods(methods: MethodTable, tool: () => SkillTool | undefined): void {
  methods.handle("mako:skill-act", (caller: AgentCaller, input: SkillActInput): Promise<SkillActResult> | SkillActResult => tool()?.act(caller, input) ?? { refused: "unavailable", why: "This host keeps no skills." })
}
