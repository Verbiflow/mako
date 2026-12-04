import { z } from "zod"

/**
 * The person's own instruction files, as their account keeps them for cloud Threads: the files each harness reads for
 * every project from the home folder (`~/.claude/CLAUDE.md` and its `@` imports, `~/.claude/rules`, `~/.codex/AGENTS.md`
 * and the others' own), which a cloud machine's home never has. Off until the person says so, once, for every project;
 * while it's on, their Mac keeps the account's copy as the files stand (`PUT`), and a machine reads it with the rules of
 * its Thread's project (`home` on the machine's rules answer), so a Thread started in the cloud has them, even from a
 * phone with the Mac off. Turned off, the Mac deletes the account's copy (`DELETE`), which answers that none is kept.
 *
 * The account seals the files at rest under a key of the person's account. A file that looks like it holds a secret, a
 * link, or one past the limits stays on the Mac and is never sent; the account takes nothing past the limits either, and
 * a machine writes each only where `globalInstructionPath` allows.
 */

/** The most one file may weigh, and all of them together. */
export const GLOBAL_INSTRUCTION_FILE_BYTES = 64 * 1024
export const GLOBAL_INSTRUCTION_BYTES = 256 * 1024
/** The most files that go: a rules folder of hundreds stays mostly on the Mac. */
export const GLOBAL_INSTRUCTION_FILES = 64

/**
 * The home folders a harness keeps its own files in: the only places a carried file may be written, so nothing that
 * comes can write `~/.ssh` or a shell's startup file. Every declared user instruction path is under one of them.
 */
export const GLOBAL_INSTRUCTION_ROOTS = [".claude/", ".codex/", ".config/opencode/", ".gemini/", ".grok/", ".config/devin/", ".devin/", ".cursor/"] as const

/** Whether `path`, relative to the home folder, is one an instruction file may take: a Markdown file under a harness's own folder. */
export function globalInstructionPath(path: string): boolean {
  if (!/\.(md|mdc)$/.test(path) || path.startsWith("/")) return false
  if (path.split("/").some((part) => !part || part === "." || part === "..")) return false
  return GLOBAL_INSTRUCTION_ROOTS.some((root) => path.startsWith(root))
}

/** One file as it goes: its path under the home folder (`.claude/CLAUDE.md`), and its text. */
export const GlobalInstructionFileSchema = z.lazy(() => z.object({
  path: z.string().min(1).max(300),
  text: z.string().max(GLOBAL_INSTRUCTION_FILE_BYTES),
}))
export type GlobalInstructionFile = z.infer<typeof GlobalInstructionFileSchema>

/** What a move or a placement carries of them: at most the limits, each path checked again where it lands. */
export const GlobalInstructionFilesSchema = z.lazy(() => z.array(GlobalInstructionFileSchema).max(GLOBAL_INSTRUCTION_FILES))

/** A set as the account keeps it: each path one a file may take, and no more than the limits in all. */
export const AccountHomeFilesSchema = z.lazy(() => GlobalInstructionFilesSchema
  .refine((files) => files.every((file) => globalInstructionPath(file.path)), "Each file is a Markdown file under a harness's own folder")
  .refine((files) => files.reduce((sum, file) => sum + new TextEncoder().encode(file.text).byteLength, 0) <= GLOBAL_INSTRUCTION_BYTES, `At most ${GLOBAL_INSTRUCTION_BYTES / 1024} KiB in all`))

/** `/v1/accounts/<account>/home-instructions`: a desktop's `GET`, `PUT` and `DELETE` of the account's copy. */
export function accountHomePath(account: string): string {
  return `/v1/accounts/${encodeURIComponent(account)}/home-instructions`
}

/** `PUT`: the files as they stand on the Mac, when it read them, and their digest (`homeDigest`), which the account checks. */
export const AccountHomeSchema = z.lazy(() => z.object({
  files: AccountHomeFilesSchema,
  at: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict())
export type AccountHome = z.infer<typeof AccountHomeSchema>

/** Every answer: what the account keeps (when its Mac read them, their digest, how many), or none. */
export const AccountHomeAnswerSchema = z.lazy(() => z.object({
  kept: z.object({ at: z.number().int().nonnegative(), sha256: z.string().regex(/^[0-9a-f]{64}$/), files: z.number().int().nonnegative() }).strict().nullable(),
}).strict())
export type AccountHomeAnswer = z.infer<typeof AccountHomeAnswerSchema>

/** What a machine's rules answer carries of them (`home`): the files and when its Mac read them. */
export const MachineHomeSchema = z.lazy(() => z.object({ files: AccountHomeFilesSchema, at: z.number().int().nonnegative() }).strict())
export type MachineHome = z.infer<typeof MachineHomeSchema>

/**
 * The digest of a set of files, the same wherever it's taken: each path and text in path order. A Mac sends a set only
 * when this differs from the last it sent; the account checks a `PUT`'s against the files it carries.
 */
export async function homeDigest(files: readonly GlobalInstructionFile[]): Promise<string> {
  const ordered = [...files].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  const bytes = new TextEncoder().encode(JSON.stringify(ordered.map((file) => [file.path, file.text])))
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}
