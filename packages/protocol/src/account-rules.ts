import { z } from "zod"
import { PreferenceEntrySchema, type PreferenceEntry } from "./preferences.js"

/**
 * The person's rules and the lessons agents saved, as they follow the account (`docs/agent-abilities.md`, "Rules and
 * memory follow the account"), so a Thread reads the same ones on every Mac and on a cloud machine.
 *
 * A project is named by its repository, never a folder's path: `github.com/<owner>/<name>` lowercased, then the folder
 * inside the repository, if any (`projectKey`). A folder with no GitHub remote keeps its rules on its device.
 *
 * Each entry is kept as a preference is (`preferences.ts`): its value with when it was edited (`at`) and the edit's
 * ID (`op`), the later edit winning (`applyPreferenceWrites`), and `null` for one removed, which stays so a device
 * that still holds it doesn't put it back. Entries are named:
 * - `you`: the person's rules for every Thread (a string).
 * - `you:<project>`: theirs for one project (a string).
 * - `shared:<project>`: the project's own, every Thread there reads (a string).
 * - `memory:<id>`: one lesson (`AccountMemory`).
 * - `trust:<harness>:<repository>`: the person trusted the repository's own files for that harness (`true`), as a
 *   harness that reads a project's instructions only in a folder the person trusts asks (Grok's folder trust). Kept by
 *   repository alone (`github.com/<owner>/<name>`), since a harness trusts a checkout whole; read by a cloud machine
 *   with its rules, so a Thread there reads the project's files without asking again.
 */

/** The most characters one layer holds, as the host keeps it (`RULE_LAYER_CHARS`). */
export const ACCOUNT_RULE_CHARS = 8_000
/** The most entries an account keeps, removed ones included. */
export const ACCOUNT_RULES_MAX = 4_000

const PROJECT = String.raw`github\.com/[a-z0-9_.-]+/[a-z0-9_.-]+(?:/[^\s:]+)?`
export const ProjectKeySchema = z.string().max(300).regex(new RegExp(`^${PROJECT}$`))
export type ProjectKey = z.infer<typeof ProjectKeySchema>

const REPOSITORY = String.raw`github\.com/[a-z0-9_.-]+/[a-z0-9_.-]+`
/** A harness's ID as a trust entry names it (`grok`, `claude-code`). */
const HARNESS = String.raw`[a-z][a-z0-9-]{0,39}`
const KEY = new RegExp(`^(?:you|(?:you|shared):${PROJECT}|memory:[A-Za-z0-9_-]{1,80}|trust:${HARNESS}:${REPOSITORY})$`)
const TRUST_KEY = new RegExp(`^trust:(${HARNESS}):(${REPOSITORY})$`)
export const AccountRuleKeySchema = z.string().max(320).regex(KEY)

export const AccountMemorySchema = z.lazy(() => z.object({
  scope: z.enum(["you", "you-folder", "folder"]),
  /** The project, for `you-folder` and `folder`. */
  project: ProjectKeySchema.optional(),
  topic: z.string().trim().min(1).max(80),
  lesson: z.string().trim().min(1).max(600),
  savedAt: z.number().int().nonnegative(),
  confirmedAt: z.number().int().nonnegative(),
  /** The Thread whose agent saved it. */
  by: z.uuid().optional(),
}).strict().refine((memory) => (memory.scope === "you") === (memory.project === undefined), "A project's lesson names its project, and only it"))
export type AccountMemory = z.infer<typeof AccountMemorySchema>

const RuleTextSchema = z.string().max(ACCOUNT_RULE_CHARS)

/** Whether an entry's value is what its name says it holds. */
function entryValid(key: string, entry: PreferenceEntry): boolean {
  if (entry.value === null) return true
  if (key.startsWith("trust:")) return entry.value === true
  return key.startsWith("memory:") ? AccountMemorySchema.safeParse(entry.value).success : RuleTextSchema.safeParse(entry.value).success
}

export const AccountRulesSchema = z.lazy(() => z
  .record(AccountRuleKeySchema, PreferenceEntrySchema)
  .refine((rules) => Object.keys(rules).length <= ACCOUNT_RULES_MAX, `At most ${ACCOUNT_RULES_MAX} rule entries`)
  .refine((rules) => Object.entries(rules).every(([key, entry]) => entryValid(key, entry)), "Each entry holds what its name says"))
export type AccountRules = z.infer<typeof AccountRulesSchema>

/** `/v1/accounts/<account>/rules`: `GET` answers them all, `PATCH` writes those it names and answers them all. */
export function accountRulesPath(account: string): string {
  return `/v1/accounts/${encodeURIComponent(account)}/rules`
}

/** `GET`, and what a `PATCH` answers: every entry, and their revision, which each change raises by one. */
export const AccountRulesAnswerSchema = z.lazy(() => z.object({ rules: AccountRulesSchema, revision: z.number().int().nonnegative(),
  // Older readers strip this field. Keep device IDs out of lesson values and project snapshots.
  writers: z.record(AccountRuleKeySchema, z.object({ original: z.uuid().optional(), editor: z.uuid().optional() })).optional(),
}))
export type AccountRulesAnswer = z.infer<typeof AccountRulesAnswerSchema>

/** Describe the observed action in the opaque operation ID. Older accounts accept it unchanged. */
export function memoryOperation(op: string, action: "created" | "edited" | "confirm"): string {
  return op + ":" + action
}

/** A confirmation may refresh the same lesson but cannot replace another edit or undo Forget. */
export function sameAccountLesson(left: PreferenceEntry["value"] | undefined, right: PreferenceEntry["value"]): boolean {
  const a = AccountMemorySchema.safeParse(left).data
  const b = AccountMemorySchema.safeParse(right).data
  return !!a && !!b && a.scope === b.scope && a.project === b.project && a.savedAt === b.savedAt && a.topic === b.topic && a.lesson === b.lesson
}

/** Only the account calls this with the authenticated desktop and the writes that won reconciliation. */
export function memoryWriters(held: AccountRulesAnswer, changed: AccountRules, device?: string): NonNullable<AccountRulesAnswer["writers"]> {
  const writers = { ...held.writers }
  for (const [key, entry] of Object.entries(changed)) {
    if (!key.startsWith("memory:")) continue
    const next = AccountMemorySchema.safeParse(entry.value).data
    const previous = AccountMemorySchema.safeParse(held.rules[key]?.value).data
    const prior = previous && previous.scope === next?.scope && previous.project === next.project && previous.savedAt === next.savedAt ? writers[key] : undefined
    delete writers[key]
    if (!next) continue
    const created = entry.op.endsWith(":created")
    // Independently created lessons can share a topic-derived key. Follow the winning creation.
    const original = created && previous?.savedAt !== next.savedAt ? device : prior?.original
    const edited = created || entry.op.endsWith(":edited")
    const editor = edited ? device : previous?.lesson === next.lesson && previous.topic === next.topic ? prior?.editor : undefined
    if (original || editor) writers[key] = { ...(original && { original }), ...(editor && { editor }) }
  }
  return writers
}

/** `PATCH`: each entry named is kept where it's a later edit than the account's (`applyPreferenceWrites`). */
export const AccountRulesWritesSchema = z.lazy(() => z.object({ rules: AccountRulesSchema }).strict())
export type AccountRulesWrites = z.infer<typeof AccountRulesWritesSchema>

/** What one project's Thread reads: the person's layers, the project's, and the lessons for either. */
export interface ProjectRules {
  you?: string
  youInProject?: string
  shared?: string
  memories: AccountMemory[]
  /** The harnesses the person trusted this project's repository for (`trust:<harness>:<repository>`). */
  trusted?: string[]
}

/** The entry that says the person trusted `repository`'s own files for `harness`. */
export function trustKey(harness: string, repository: ProjectKey): string {
  return `trust:${harness}:${repositoryOf(repository)}`
}

/** A project's repository: its key without the folder inside it. */
export function repositoryOf(project: ProjectKey): string {
  return project.split("/").slice(0, 3).join("/")
}

/** The part of the account's rules a Thread in `project` reads, removed entries left out. */
export function rulesForProject(rules: AccountRules, project: ProjectKey | undefined): ProjectRules {
  const text = (key: string): string | undefined => RuleTextSchema.min(1).safeParse(rules[key]?.value).data
  const memories: AccountMemory[] = []
  const trusted: string[] = []
  const repository = project && repositoryOf(project)
  for (const [key, entry] of Object.entries(rules)) {
    const trust = TRUST_KEY.exec(key)
    if (trust) {
      if (entry.value === true && trust[2] === repository) trusted.push(trust[1]!)
      continue
    }
    if (!key.startsWith("memory:") || entry.value === null) continue
    const memory = AccountMemorySchema.safeParse(entry.value).data
    if (memory && (memory.project === undefined || memory.project === project)) memories.push(memory)
  }
  return {
    ...text("you") !== undefined && { you: text("you") },
    ...project && text(`you:${project}`) !== undefined && { youInProject: text(`you:${project}`) },
    ...project && text(`shared:${project}`) !== undefined && { shared: text(`shared:${project}`) },
    memories,
    ...trusted.length && { trusted },
  }
}

/** A project's key from its GitHub URL and the folder inside the repository (`git rev-parse --show-prefix`). */
export function projectKey(githubUrl: string, prefix: string): ProjectKey | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(githubUrl.trim())
  if (!match) return undefined
  const folder = trimSlashes(prefix.trim())
  return `github.com/${match[1]!.toLowerCase()}/${match[2]!.toLowerCase()}${folder ? `/${folder}` : ""}`
}

/** `text` without its leading and trailing slashes, in one pass (a regular expression here backtracks on long runs of `/`). */
function trimSlashes(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && text[start] === "/") start++
  while (end > start && text[end - 1] === "/") end--
  return text.slice(start, end)
}
