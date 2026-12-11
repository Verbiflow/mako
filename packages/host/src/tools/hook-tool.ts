import { compareFormValues, ConfigProposals, PROPOSED_NEXT, type CardKind, type FormValues, type ConfigProposalsDeps, type ProposalCards, type ProposalStore, type RemovalHold } from "../base/config-proposals.js"
import type { MethodTable } from "../base/methods.js"
import type { AgentCaller } from "../contracts/agents.js"
import type { HookProposal } from "../contracts/config-kinds.js"
import type { ConfigProposalView, ProposalChange } from "../contracts/config-proposals.js"
import type { HookActInput, HookActResult, HookListed } from "../contracts/hook-tool.js"
import type { GuardedChange, GuardVerdict } from "../contracts/prose-guard.js"
import type { AuthoringChange, AuthoringScope, AuthoringTarget, AuthoringView, HookFields } from "../contracts/native-authoring.js"
import type { NativeAuthoring } from "./native-authoring.js"
import { CREDENTIAL_TEXT } from "./skill-folder.js"

/**
 * An agent's look at a harness's hooks and its changes to them (`contracts/hook-tool.ts`): each change previewed
 * through native authoring as Settings previews one, then applied at once where the person's switch allows it, else
 * proposed with that preview's diff and the file's revision as its base. Approved, the same change is applied only while
 * the file is still that revision (`NativeAuthoring.apply`), so what the card showed is what's written.
 */
export interface HookToolDeps {
  conversationOf(session: string): string | undefined
  cwdOf(conversation: string): string | undefined
  harnessOf(conversation: string): string | undefined
  titleOf?(conversation: string): string | undefined
  /** A harness's name as the person reads it: "Claude Code". */
  label(harness: string): string
  authoring: Pick<NativeAuthoring, "view" | "preview" | "apply">
  /** Whether the person lets agents change hooks without asking (`agents.editHooks`). */
  editHooks(): boolean
  /** Whether a change made at once is the person's, not stored words' (`ProseGuard.check`). */
  guard?(conversation: string, change: GuardedChange): Promise<GuardVerdict>
  removals: RemovalHold
  store: ProposalStore<HookProposal> & { load(): Promise<void> }
  proposals: ConfigProposalsDeps
}

/** How many hooks `list` names. */
const LISTED = 40
/** How much of a hook's command `list` shows. */
const RUN_SHOWN = 200
const STALE_NOTE = "The harness's file changed after this was proposed, so approving it would undo that change. Nothing was applied."
const DONE_NEXT = "It's in the harness's file: the harness runs it from its next session."

/** Whose a hook's file is: the project's, the person's, or one Mako doesn't change (managed by an organization). */
function scopeOf(scope: AuthoringScope): HookListed["scope"] {
  return scope === "project" ? "project" : scope === "user" || scope === "local" ? "you" : "managed"
}

/** The hook an edit or a removal changes, as its proposal keeps it; a command that holds a secret keeps only that it does. */
function hookWas(hook: HookFields): NonNullable<HookProposal["was"]> {
  const run = CREDENTIAL_TEXT.test(hook.run) ? "(a command holding a secret, not shown)" : hook.run.slice(0, 4000)
  return { event: hook.event, type: hook.type, run, ...(hook.matcher && { matcher: hook.matcher.slice(0, 400) }), ...(hook.timeout !== undefined && hook.timeout <= 3600 && { timeout: hook.timeout }) }
}

type HookShown = Pick<HookFields, "event" | "matcher" | "type" | "run" | "timeout">

/** A hook's settings as its card's form labels them. */
function hookFields(hook: HookShown | undefined): FormValues {
  const fields: FormValues = new Map()
  if (!hook) return fields
  fields.set("Event", { value: hook.event })
  fields.set("Matches", { value: hook.matcher || "Everything" })
  if (hook.type === "command") fields.set("Runs", { value: hook.run, code: true })
  else if (hook.type === "http") fields.set("Calls", { value: hook.run, code: true })
  else fields.set(hook.type === "prompt" ? "Asks" : "Runs", { value: hook.run })
  if (hook.timeout !== undefined) fields.set("Gives up after", { value: `${hook.timeout} ${hook.timeout === 1 ? "second" : "seconds"}` })
  return fields
}

function verbOf(change: ProposalChange): string {
  return change === "create" ? "add" : change === "delete" ? "remove" : "change"
}

export class HookTool {
  readonly #deps: HookToolDeps
  readonly proposals: ConfigProposals<HookProposal>

  constructor(deps: HookToolDeps) {
    this.#deps = deps
    const target = (proposal: HookProposal): AuthoringTarget => ({ provider: proposal.harness, family: "hooks", cwd: proposal.cwd })
    this.proposals = new ConfigProposals<HookProposal>({
      name: "hook",
      // The file's revision now; a change that no longer previews (its hook gone) reads as changed.
      current: async (proposal) => (await deps.authoring.preview(proposal.cwd, target(proposal), proposal.hook).then((plan) => plan.revision ?? undefined, () => "gone")),
      stale: (proposal, current) => current !== proposal.base,
      apply: async (proposal) => void (await deps.authoring.apply(proposal.cwd, target(proposal), proposal.hook, proposal.base ?? null)),
      note: (proposal) => this.#note(proposal),
      staleNote: STALE_NOTE,
      changed: () => deps.store.save(),
    }, deps.store, deps.proposals)
  }

  /** Its proposals, read from their file. */
  async ready(): Promise<ConfigProposals<HookProposal>> {
    await this.#deps.store.load()
    return this.proposals
  }

  async act(caller: AgentCaller, input: HookActInput): Promise<HookActResult> {
    await this.#deps.store.load()
    const conversation = caller.kind === "agent" ? this.#deps.conversationOf(caller.session) : undefined
    if (!conversation) return { refused: "no-thread", why: "Call it from a Thread's mako tools." }
    const cwd = this.#deps.cwdOf(conversation)
    if (!cwd) return { refused: "no-thread", why: "This Thread has no folder for a harness's hooks." }
    const harness = input.harness?.trim() || this.#deps.harnessOf(conversation)
    if (!harness) return { refused: "invalid", why: "Name the harness." }
    const target: AuthoringTarget = { provider: harness, family: "hooks", cwd }
    let view: AuthoringView
    try {
      view = await this.#deps.authoring.view(cwd, target)
    } catch (error) {
      return { refused: "unavailable", why: error instanceof Error ? error.message : String(error) }
    }
    if (view.absent) return { refused: "unavailable", why: view.absent.reason }
    if (input.action === "list") return this.#list(harness, view)
    const entry = input.id ? view.entries.find((each) => each.id === input.id) : undefined
    if (input.action !== "add" && !entry?.hook) return { refused: "missing", why: "Name the hook by the id list gives it." }
    const source = entry ? view.sources.find((each) => each.id === entry.sourceId) : this.#source(view, input.scope ?? "project")
    if (!source) return { refused: "unavailable", why: `${this.#deps.label(harness)} keeps no ${input.scope === "you" ? "settings of yours" : "project file"} Mako can write hooks to.` }
    const scope = scopeOf(source.scope)
    if (scope === "managed") return { refused: "invalid", why: "That hook is managed by your organization: Mako doesn't change it." }
    let change: AuthoringChange
    if (input.action === "remove") change = { kind: "remove", entryId: entry!.id }
    else {
      const was = entry?.hook
      const event = input.event?.trim() || was?.event
      const run = input.command?.trim() || was?.run
      if (!event || !run) return { refused: "invalid", why: `Give its event and command. ${this.#deps.label(harness)}'s events: ${(view.hooks?.events ?? []).join(", ")}.` }
      if (view.hooks && !view.hooks.events.includes(event)) return { refused: "invalid", why: `${this.#deps.label(harness)} has no event ${event}; its events: ${view.hooks.events.join(", ")}.` }
      if (CREDENTIAL_TEXT.test(run)) return { refused: "secret", why: "Its command holds what looks like a key or a token: a hook names a secret, never holds one." }
      const type = was?.type ?? view.hooks?.handlers.find((handler) => handler.run === "command")?.type ?? "command"
      const matcher = input.matcher?.trim() || was?.matcher
      const draft = { kind: "hook" as const, event, type, run, ...(matcher && { matcher }), ...(was?.timeout !== undefined && { timeout: was.timeout }) }
      change = entry ? { kind: "edit", entryId: entry.id, draft } : { kind: "create", sourceId: source.id, draft }
    }
    let plan
    try {
      plan = await this.#deps.authoring.preview(cwd, target, change)
    } catch (error) {
      return { refused: "invalid", why: error instanceof Error ? error.message : String(error) }
    }
    if (plan.effect === "unchanged") return { refused: "invalid", why: "That changes nothing." }
    const proposed: ProposalChange = change.kind === "create" ? "create" : change.kind === "remove" ? "delete" : "update"
    const action = input.action === "add" ? "add" : input.action === "edit" ? "edit" : "remove"
    // A hook added, changed or taken out because a lesson, a skill or a prompt says to is proposed instead (`ProseGuard`).
    const command = change.kind === "remove" ? entry!.hook!.run : change.draft.kind === "hook" ? change.draft.run : ""
    const verdict = await this.#deps.guard?.(conversation, { kind: "hook", key: `${harness}\0${plan.path}\0${JSON.stringify(change)}`, names: [], runs: [command] })
    if (this.#deps.editHooks() && !(proposed === "delete" && this.#deps.removals.held(conversation)) && !(verdict && !verdict.ok)) {
      try {
        await this.#deps.authoring.apply(cwd, target, change, plan.revision)
      } catch (error) {
        return { refused: "invalid", why: error instanceof Error ? error.message : String(error) }
      }
      return { outcome: "done", action, path: plan.path, next: DONE_NEXT }
    }
    const title = this.#deps.titleOf?.(conversation)
    const event = change.kind === "remove" ? entry!.hook!.event : change.draft.kind === "hook" ? change.draft.event : ""
    // SAFETY: a hook's change is one of the three the schema reads (`HookChangeSchema`), its draft a hook's.
    const hook = change as HookProposal["hook"]
    const proposal = await this.proposals.offer(conversation, input.clientKey, { ...(title && { title }), harness, ...(input.why && { why: input.why }) },
      () => ({ change: proposed, scope, harness, cwd, hook, event, ...(entry?.hook && { was: hookWas(entry.hook) }), path: plan.path, lines: plan.lines.slice(0, 2000), ...(plan.revision && { base: plan.revision }) }),
      (id) => ({ kind: "proposal", proposal: id, of: "hook", change: proposed, target: event, name: `${event} in ${this.#deps.label(harness)}`, ...(scope === "project" && { cwd }) }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  /** What its Inbox card shows: the file and its project, and the hook as it was and would be, as settings. */
  view(proposal: HookProposal): ConfigProposalView {
    return {
      of: "hook", id: proposal.id, change: proposal.change, status: proposal.status, scope: proposal.scope, target: `${proposal.event} in ${this.#deps.label(proposal.harness)}`,
      path: proposal.path, ...(proposal.scope === "project" && { project: proposal.cwd }), ...(proposal.why && { why: proposal.why }), ...(proposal.note && { note: proposal.note }),
      form: { fields: compareFormValues(hookFields(proposal.was), hookFields(proposal.hook.kind === "remove" ? undefined : proposal.hook.draft)) },
    }
  }

  #list(harness: string, view: AuthoringView): HookActResult {
    const sources = new Map(view.sources.map((source) => [source.id, source]))
    const hooks: HookListed[] = view.entries.flatMap((entry) => {
      const hook = entry.hook
      const source = sources.get(entry.sourceId)
      if (!hook || !source) return []
      return [{ id: entry.id, event: hook.event, ...(hook.matcher && { matcher: hook.matcher }), run: hook.run.slice(0, RUN_SHOWN), scope: scopeOf(source.scope), enabled: entry.enabled }]
    })
    return { outcome: "listed", harness, hooks: hooks.slice(0, LISTED), events: view.hooks?.events ?? [] }
  }

  /** The file an added hook goes in: the first the harness reads of that scope that Mako writes. */
  #source(view: AuthoringView, scope: "project" | "you") {
    if (!view.operations.create.supported) return undefined
    return [...view.sources].sort((left, right) => left.rank - right.rank).find((source) => source.writable.supported && (scope === "project" ? source.scope === "project" : source.scope === "user"))
  }

  #note(proposal: HookProposal): string {
    const what = `your proposal to ${verbOf(proposal.change)} the hook ${proposal.event} in ${this.#deps.label(proposal.harness)} (${proposal.id})`
    switch (proposal.status) {
      case "approved":
        return `Mako: the person approved ${what}. It's in ${proposal.path}: the harness runs it from its next session.`
      case "declined":
        return `Mako: the person declined ${what}. Nothing changed.`
      case "expired":
        return `Mako: ${what} expired without a decision. Nothing changed; propose it again if it's still wanted.`
      case "stale":
        return `Mako: ${what} wasn't applied: ${proposal.note ?? "the file changed after it was proposed"}.`
      case "pending":
        return `Mako: ${what} still waits on the person.`
    }
  }
}

/** `mako:hook-act` for agents. */
export function declareHookToolMethods(methods: MethodTable, tool: () => HookTool | undefined): void {
  methods.handle("mako:hook-act", (caller: AgentCaller, input: HookActInput): Promise<HookActResult> | HookActResult => tool()?.act(caller, input) ?? { refused: "unavailable", why: "This host edits no harness's hooks." })
}

/** The Inbox's card of an agent's proposal of every kind but automations': read it, and decide it where it's shown. */
export function declareConfigProposalMethods(methods: MethodTable, cards: () => ProposalCards | undefined): void {
  methods.handle("mako:config-proposal", async (of: CardKind, id: string): Promise<ConfigProposalView | null> => (await cards()?.read(of, id)) ?? null)
  methods.handle("mako:config-proposal-decide", async (of: CardKind, id: string, approve: boolean): Promise<ConfigProposalView | null> => (await cards()?.decide(of, id, approve)) ?? null)
}
