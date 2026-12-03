import { z } from "zod"

/**
 * The person's own instruction files on cloud machines: the files each harness reads for every project from the home
 * folder (`HarnessConcepts.instructions.user`: `~/.claude/CLAUDE.md` and its `@` imports, `~/.claude/rules`,
 * `~/.codex/AGENTS.md`, OpenCode's, Gemini's, Grok's and Devin's), which a machine's home never has. They go only once
 * the person said so, asked once for every project, and off until then: a new kind of the person's words leaving this
 * Mac. Each goes as it stands when a Thread moves to the cloud or a Fin starts there, and the machine writes it at the
 * same place under its own home, where its harnesses read it. A file that looks like it holds a secret, a link, or one
 * past the limits stays here, and Settings says which and why.
 */

/** The most one file may weigh, and all of them together. */
export const GLOBAL_INSTRUCTION_FILE_BYTES = 64 * 1024
export const GLOBAL_INSTRUCTION_BYTES = 256 * 1024
/** The most files that go: a rules folder of hundreds stays mostly here. */
export const GLOBAL_INSTRUCTION_FILES = 64

/** One file as it goes: its path under the home folder (`.claude/CLAUDE.md`), and its text. */
export const GlobalInstructionFileSchema = z.lazy(() => z.object({
  path: z.string().min(1).max(300),
  text: z.string().max(GLOBAL_INSTRUCTION_FILE_BYTES),
}))
export type GlobalInstructionFile = z.infer<typeof GlobalInstructionFileSchema>

/** What a move or a placement carries of them: at most the limits, each checked again where it lands. */
export const GlobalInstructionFilesSchema = z.lazy(() => z.array(GlobalInstructionFileSchema).max(GLOBAL_INSTRUCTION_FILES))

/** The person's word: not asked yet, send them to cloud machines, or keep them on this Mac. */
export type GlobalInstructionsDecision = "unasked" | "allowed" | "declined"

/** Why a file stays on this Mac. */
export type GlobalInstructionStays = "secret" | "too-large" | "link" | "unreadable" | "too-many"

/** What Settings shows: the person's word, the files that would go, and those that stay and why. */
export type GlobalInstructionsView = {
  decision: GlobalInstructionsDecision
  files: Array<{ path: string; bytes: number }>
  staying: Array<{ path: string; why: GlobalInstructionStays }>
}

/**
 * The home folders a harness keeps its own files in: the only places a carried file may be written, so a carry can
 * never write `~/.ssh` or a shell's startup file. Every declared user instruction path is under one of them.
 */
export const GLOBAL_INSTRUCTION_ROOTS = [".claude/", ".codex/", ".config/opencode/", ".gemini/", ".grok/", ".config/devin/", ".devin/", ".cursor/"] as const

/** Whether `path`, relative to the home folder, is one a carried instruction file may take: a Markdown file under a harness's own folder. */
export function globalInstructionPath(path: string): boolean {
  if (!/\.(md|mdc)$/.test(path) || path.startsWith("/")) return false
  if (path.split("/").some((part) => !part || part === "." || part === "..")) return false
  return GLOBAL_INSTRUCTION_ROOTS.some((root) => path.startsWith(root))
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
