import { createHash } from "node:crypto"
import { ConfigProposals, PROPOSED_NEXT, type ConfigProposalsDeps, type ProposalStore } from "../base/config-proposals.js"
import { RULE_LAYER_CHARS, type ApexRefused, type MemorySaveInput, type MemorySaveResult } from "../contracts/apexes.js"
import type { ProposedLayer, RuleProposal } from "../contracts/config-kinds.js"
import type { ConfigProposalView, ProposalChange } from "../contracts/config-proposals.js"

/**
 * An agent's change to a rule layer (`memory_save` with `rule`, `docs/agent-abilities.md` §4): a line added to, or put
 * in place of another in, the project's rules for its folder (`folder`) or the person's (`you-folder`, `you`). The
 * person approves it on an Inbox card that shows the rule it adds or changes, the one it was struck under it, unless their "Agents may change
 * rules" (`agents.editRules`) lets it apply at once. Taking a rule out is the person's, in Settings › Rules & skills. Lessons
 * (`memory_save` without `rule`) stay the agent's to keep, as before.
 */
export interface RuleProposalsDeps {
  /** A layer's words now, and writing them, as the Overview and Settings › Rules & skills do (`Apexes.personLayers`, `saveRule`). */
  read(layer: ProposedLayer, folder: string | undefined): string
  write(layer: ProposedLayer, text: string, folder: string | undefined): { chars: number } | ApexRefused
  /** Whether the person lets agents change rules without asking (`agents.editRules`). */
  editRules(): boolean
  titleOf?(conversation: string): string | undefined
  harnessOf?(conversation: string): string | undefined
  /** The line `CREDENTIAL_TEXT` reads as a secret, which no rule may hold. */
  secret(text: string): boolean
  store: ProposalStore<RuleProposal> & { load(): Promise<void> }
  proposals: ConfigProposalsDeps
}

const STALE_NOTE = "These rules changed after this was proposed, so approving it would undo that change. Nothing was applied."
const RULED_NEXT = "Saved: every Thread these rules cover reads them at its next turn."

/** How the person reads a layer: "the rules for this folder". */
const LAYER_WORDS = { folder: "the rules for this folder", "you-folder": "your rules in this folder", you: "your rules everywhere" } as const satisfies Record<ProposedLayer, string>

function fingerprint(text: string): string {
  return createHash("sha256").update(text.trim()).digest("hex")
}

/** A layer's rules, one a line, as its card reads them: without a list's mark, and without blank lines. */
function rulesOf(text: string | undefined): string[] {
  return (text ?? "").split("\n").map((line) => line.replace(/^\s*[-*•]\s+/, "").trim()).filter(Boolean)
}

/** A line as it's compared: without a list's mark, spaces or case. */
function sameLine(line: string, other: string): boolean {
  const plain = (text: string) => text.replace(/^\s*[-*•]\s*/, "").trim().toLowerCase()
  return plain(line) === plain(other)
}

function decisionNote(proposal: RuleProposal): string {
  const what = `your proposal to change ${LAYER_WORDS[proposal.layer]} (${proposal.id})`
  switch (proposal.status) {
    case "approved":
      return `Mako: the person approved ${what}. Every Thread they cover reads them from its next turn.`
    case "declined":
      return `Mako: the person declined ${what}. Nothing changed.`
    case "expired":
      return `Mako: ${what} expired without a decision. Nothing changed; propose it again if it's still wanted.`
    case "stale":
      return `Mako: ${what} wasn't applied: ${proposal.note ?? "the rules changed after it was proposed"}.`
    case "pending":
      return `Mako: ${what} still waits on the person.`
  }
}

export class RuleProposals {
  readonly #deps: RuleProposalsDeps
  readonly proposals: ConfigProposals<RuleProposal>

  constructor(deps: RuleProposalsDeps) {
    this.#deps = deps
    this.proposals = new ConfigProposals<RuleProposal>({
      name: "rule",
      current: async (proposal) => fingerprint(deps.read(proposal.layer, proposal.folder)),
      apply: async (proposal) => {
        const written = deps.write(proposal.layer, proposal.after ?? "", proposal.folder)
        if ("refused" in written) throw new Error(written.why)
      },
      note: decisionNote,
      staleNote: STALE_NOTE,
      changed: () => deps.store.save(),
    }, deps.store, deps.proposals)
  }

  /** Its proposals, read from their file. */
  async ready(): Promise<ConfigProposals<RuleProposal>> {
    await this.#deps.store.load()
    return this.proposals
  }

  /** `memory_save` with `rule`: the lesson as a line of its scope's layer, applied at once where the person's switch allows it, else proposed. */
  async act(conversation: string, folder: string | undefined, input: MemorySaveInput, how: { propose?: true } = {}): Promise<MemorySaveResult> {
    await this.#deps.store.load()
    const layer: ProposedLayer = input.scope
    if (layer !== "you" && !folder) return { refused: "invalid", why: "This Thread has no folder for those rules: use scope you." }
    const at = layer === "you" ? undefined : folder
    const rule = input.lesson.trim()
    const out = input.replaces?.trim()
    if (!rule || rule.includes("\n") || rule.length > 600) return { refused: "invalid", why: "A rule is one line of at most 600 characters, in lesson." }
    if (this.#deps.secret(rule)) return { refused: "invalid", why: "It holds what looks like a key or a token: a rule names a secret, never holds one." }
    const before = this.#deps.read(layer, at).trim()
    const lines = before ? before.split("\n") : []
    let next: string[]
    if (out) {
      const index = lines.findIndex((line) => sameLine(line, out))
      if (index === -1) return { refused: "invalid", why: `No line of ${LAYER_WORDS[layer]} reads "${out}".` }
      next = lines.map((line, each) => (each === index ? rule : line))
    } else {
      if (lines.some((line) => sameLine(line, rule))) return { refused: "invalid", why: "That rule is there already." }
      next = [...lines, rule]
    }
    const after = next.join("\n").trim()
    if (after.length > RULE_LAYER_CHARS) return { refused: "invalid", why: `A layer is at most ${RULE_LAYER_CHARS} characters; this would be ${after.length}.` }
    const change: ProposalChange = "update"
    // Another folder's rules (`MemorySaveInput.folder`) are always proposed: the person's switch is for a Thread's own.
    if (!how.propose && this.#deps.editRules()) {
      const written = this.#deps.write(layer, after, at)
      if ("refused" in written) return written
      return { outcome: "ruled", scope: layer, chars: written.chars, next: RULED_NEXT }
    }
    const title = this.#deps.titleOf?.(conversation)
    const harness = this.#deps.harnessOf?.(conversation)
    const proposal = await this.proposals.offer(conversation, input.clientKey, { ...(title && { title }), ...(harness && { harness }), ...(input.quote && { why: `"${input.quote.trim()}"` }) },
      () => ({ change, scope: layer === "folder" ? "project" as const : "you" as const, layer, ...(at && { folder: at }), ...(before && { before }), after, base: fingerprint(before) }),
      (id) => ({ kind: "proposal", proposal: id, of: "rule", change, target: layer, name: LAYER_WORDS[layer].replace(/^(the|your) rules ?/, "") || "everywhere", ...(at && { cwd: at }) }))
    return { outcome: "proposed", proposal: proposal.id, status: "pending", expiresAt: new Date(proposal.expiresAt).toISOString(), next: PROPOSED_NEXT }
  }

  /** What its Inbox card shows: the layer and its folder, and its rules before and after, which the card compares. */
  view(proposal: RuleProposal): ConfigProposalView {
    return {
      of: "rule", id: proposal.id, change: proposal.change, status: proposal.status, scope: proposal.scope, target: LAYER_WORDS[proposal.layer],
      ...(proposal.folder && { path: proposal.folder, project: proposal.folder }),
      ...(proposal.why && { why: proposal.why }), ...(proposal.note && { note: proposal.note }),
      form: { fields: [], prose: { unit: "rule", before: rulesOf(proposal.before), after: rulesOf(proposal.after) } },
    }
  }
}
