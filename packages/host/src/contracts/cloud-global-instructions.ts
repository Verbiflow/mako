/**
 * The person's own instruction files on cloud machines: the files each harness reads for every project from the home
 * folder (`HarnessConcepts.instructions.user`: `~/.claude/CLAUDE.md` and its `@` imports, `~/.claude/rules`,
 * `~/.codex/AGENTS.md`, OpenCode's, Gemini's, Grok's and Devin's), which a machine's home never has. They go only once
 * the person said so, asked once for every project, and off until then: a new kind of the person's words leaving this
 * Mac. Each goes as it stands when a Thread moves to the cloud or a Fin starts there, and the machine writes it at the
 * same place under its own home, where its harnesses read it. A file that looks like it holds a secret, a link, or one
 * past the limits stays here, and Settings says which and why.
 */

export {
  GLOBAL_INSTRUCTION_BYTES, GLOBAL_INSTRUCTION_FILE_BYTES, GLOBAL_INSTRUCTION_FILES, GLOBAL_INSTRUCTION_ROOTS, GlobalInstructionFileSchema,
  GlobalInstructionFilesSchema, globalInstructionPath, type GlobalInstructionFile,
} from "@mako/protocol/account-home"

/** The person's word: not asked yet, send them to cloud machines, or keep them on this Mac. */
export type GlobalInstructionsDecision = "unasked" | "allowed" | "declined"

/** Why a file stays on this Mac. */
export type GlobalInstructionStays = "secret" | "too-large" | "link" | "unreadable" | "too-many"

/** What Settings shows: the person's word, the files that would go, and those that stay and why. */
export type GlobalInstructionsView = {
  decision: GlobalInstructionsDecision
  files: Array<{ path: string; bytes: number }>
  staying: Array<{ path: string; why: GlobalInstructionStays }>
  /**
   * The account's copy, for Threads started in the cloud: the set it keeps and when this Mac read it, none, or (just
   * turned off) one still to be deleted, which this Mac deletes as soon as it reaches the account.
   */
  account?: { kept: { at: number; files: number } | null; removing?: true }
}

/**
 * Whether a file's text looks like it holds a secret: a bearer token, a private key, a provider's key by its shape, or
 * a value given to a name that says it's one. Such a file stays on this Mac whole; nothing of it is cut out and sent.
 */
export function looksSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text))
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bxai-[A-Za-z0-9]{30,}/,
  /\b(?:api[_-]?key|secret|token|password|passwd)\b\s*[:=]\s*["']?[A-Za-z0-9_\-./+=]{12,}/i,
]
