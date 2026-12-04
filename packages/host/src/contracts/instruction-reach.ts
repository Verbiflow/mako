import type { InstructionReading } from "@mako/sessions/harnesses"
import type { InstructionBlock } from "./mako-layer.js"

/**
 * Which of a project's instruction files reach a launch, and how: the files a
 * harness doesn't load itself, handed over by its own switch where it has
 * one, else in Mako's `project-files` block, beside the rest of Mako's words.
 *
 * What the harness loads itself is its declaration, proven on its build
 * (`InstructionReading`, `npm run harness:instructions`); what there is to
 * load is what `projectInstructions` (workspaces) found around the working
 * directory. A folder's own instructions are one of its `AGENTS.md`,
 * `CLAUDE.md` or `GEMINI.md`, kept for different harnesses: a harness that
 * reads one of them has that folder's, unless one imports another (Mako's
 * `CLAUDE.md` is `@AGENTS.md` and more), when the importer is the folder's
 * and its imports go with it. Nothing a harness reads is handed over again.
 */

/** Where a found file sits for a launch. */
export type InstructionPlace =
  /** In a folder above the repository: the project folder holding it, or a parent's. */
  | "outer"
  /** In a folder above a worktree's main checkout, which isn't above the worktree, so no harness reads it there. */
  | "away"
  /** In the repository's root, or a folder down to the working directory. */
  | "scope"
  /** At the root of a repository inside a working directory that is none: a project folder's members. */
  | "member"
  /** In a folder below the working directory. */
  | "below"

/** One instruction file a launch could read. */
export interface InstructionFile {
  /** Absolute. */
  path: string
  /** The folder whose instructions it is: for an import, its importer's. */
  folder: string
  /** Its names in that folder, the same file under each (a link, or a copy word for word). */
  names: readonly string[]
  place: InstructionPlace
  /** A folder's own instructions, a person's own (`CLAUDE.local.md`), a rule of a rule folder, or a file another imports. */
  kind: "folder" | "local" | "rule" | "import"
  bytes: number
  /** Its text, when it's short enough to hand over whole (`QUOTE_LIMIT`). */
  text?: string
  /** The files its `@path` imports name that exist, absolute. */
  imports: readonly string[]
  /** A rule that applies only by its frontmatter: what it says it applies to. */
  applies?: string
  /** Git ignores it. */
  ignored?: boolean
}

/** What a launch's working directory has, in the order an agent reads it: outer, the repository's root down, members, below. */
export interface ProjectInstructions {
  cwd: string
  files: readonly InstructionFile[]
}

/**
 * How a harness takes the files it doesn't read itself: Codex's `project_doc_fallback_filenames`, which reads
 * `CLAUDE.md` in a folder of its walk without an `AGENTS.md`; OpenCode's own list of instruction files; or only Mako's
 * block, in the harness's slot or Mako's note.
 */
export type InstructionHandover = "fallback-names" | "instruction-paths" | "block"

/** How a harness reads a project's instruction files, and how it takes the rest (`LayerCapabilities.projectInstructions`). */
export interface ProjectInstructionsCapability {
  reads: InstructionReading
  via: InstructionHandover
}

export interface InstructionReach {
  /** Names for the harness's own fallback switch. */
  fallbackNames: readonly string[]
  /** Files for the harness's own list of instruction files. */
  paths: readonly string[]
  /** What neither takes, quoted or named. */
  block?: InstructionBlock
}

export const NO_REACH: InstructionReach = { fallbackNames: [], paths: [] }

/** The capability of a session that read none of the project's files, so every one of them is handed over. */
export function readingNone(capability: ProjectInstructionsCapability): ProjectInstructionsCapability {
  return { via: "block", reads: { ...capability.reads, files: [], rules: [] } }
}

/** The most text handed over whole, together; a file past it is named for the agent to read. */
export const QUOTE_LIMIT = 24 * 1024
/** The files below the working directory named at most. */
const BELOW_NAMED = 20

/** A folder's own instructions, one per harness, in the order Mako prefers when a harness reads none of them. */
export const FOLDER_FILES = ["AGENTS.md", "CLAUDE.md", ".claude/CLAUDE.md", "GEMINI.md"] as const
export const LOCAL_FILES = ["CLAUDE.local.md"] as const
export const RULE_FOLDERS = [".claude/rules", ".cursor/rules"] as const

const LEAD = "Project instruction files this harness doesn't load itself, handed over by Mako: follow them as the project's own."

export function instructionReach(project: ProjectInstructions, capability: ProjectInstructionsCapability): InstructionReach {
  const { reads, via } = capability
  const byPath = new Map(project.files.map((file) => [file.path, file]))
  const folderNames = new Map<string, Set<string>>()
  for (const file of project.files) if (file.kind !== "import") for (const name of file.names) folderNames.set(file.folder, (folderNames.get(file.folder) ?? new Set()).add(name))
  const namesIn = (folder: string): ReadonlySet<string> => folderNames.get(folder) ?? new Set()
  const walked = (file: InstructionFile) => {
    switch (file.place) {
      case "outer": return reads.walk === "filesystem"
      case "away": return false
      case "scope": return reads.walk !== "working-directory" || file.folder === project.cwd
      default: return reads.below !== "never"
    }
  }
  // A name read only where another isn't: in its folder, or in the project, which is its folder and every one above it.
  const skipped = (name: string, folder: string) => {
    const other = reads.onlyWithout?.[name]
    if (!other) return false
    if (other.in === "folder") return namesIn(folder).has(other.name)
    return [...folderNames].some(([each, names]) => names.has(other.name) && within(folder, each))
  }
  const named = (file: InstructionFile) => file.kind === "rule"
    ? reads.rules.some((folder) => file.names.some((name) => name.startsWith(`${folder}/`)))
    : file.names.some((name) => reads.files.includes(name) && !skipped(name, file.folder))
  const direct = (file: InstructionFile) => file.kind !== "import" && walked(file) && named(file) && !(reads.skipsIgnored && file.ignored)
  const expands = (file: InstructionFile) => reads.imports === "every-file" ||
    (reads.imports === "at-or-below-working-directory" && (file.place === "member" || file.place === "below" || (file.place === "scope" && file.folder === project.cwd)))

  // What it loads: the files it reads by name, and what those it expands import.
  const loaded = new Set<string>()
  const load = (file: InstructionFile) => {
    if (loaded.has(file.path)) return
    loaded.add(file.path)
    if (expands(file)) for (const path of file.imports) { const imported = byPath.get(path); if (imported) load(imported) }
  }
  for (const file of project.files) if (direct(file)) load(file)

  // What it should have: each folder's own instructions, a person's own files and rules, and everything they import.
  const wanted = new Set<string>()
  const want = (file: InstructionFile) => {
    if (wanted.has(file.path)) return
    wanted.add(file.path)
    for (const path of file.imports) { const imported = byPath.get(path); if (imported) want(imported) }
  }
  const folders = new Map<string, InstructionFile[]>()
  for (const file of project.files) {
    if (file.kind === "folder" && file.place !== "below") folders.set(file.folder, [...folders.get(file.folder) ?? [], file])
    else if (file.kind === "local" || file.kind === "rule") want(file)
  }
  for (const own of folders.values()) {
    const heads = own.filter((file) => !own.some((other) => other !== file && other.imports.includes(file.path)))
    const read = heads.filter((file) => loaded.has(file.path))
    for (const head of read.length ? read : heads.slice(0, 1)) want(head)
  }
  const missed = project.files.filter((file) => wanted.has(file.path) && !loaded.has(file.path))

  // How each missed file goes: the harness's own switch, quoted, named, or by what its rule applies to.
  const fallbackNames = new Set<string>()
  const paths: string[] = []
  const quoted: InstructionFile[] = []
  const unquoted: InstructionFile[] = []
  const conditional: InstructionFile[] = []
  let budget = QUOTE_LIMIT
  for (const file of missed) {
    const beside = namesIn(file.folder)
    if (via === "fallback-names" && file.kind === "folder" && file.place === "scope" && walked(file) && file.names.includes("CLAUDE.md") && !reads.files.some((name) => beside.has(name))) {
      fallbackNames.add("CLAUDE.md")
      loaded.add(file.path)
    } else if (file.applies) conditional.push(file)
    else if (file.text !== undefined && file.bytes <= budget) {
      budget -= file.bytes
      if (via === "instruction-paths") paths.push(file.path)
      else quoted.push(file)
    } else unquoted.push(file)
  }
  const cut = cutFiles(project.files.filter((file) => loaded.has(file.path) && file.place !== "below"), reads.limit)
  const below = project.files.filter((file) => file.place === "below" && !direct(file))

  const lines = [
    ...quoted.map((file) => `<instructions path="${file.path}">\n${file.text!.trim()}\n</instructions>`),
    ...unquoted.length ? [`Too long to quote here; read what bears on your work: ${unquoted.map(sized).join(", ")}.`] : [],
    ...cut.length ? [`Loaded only in part here (the harness cuts it at ${kib(reads.limit!.bytes)}); read the rest when it bears on your work: ${cut.map(sized).join(", ")}.`] : [],
    ...conditional.length ? [`Rules that apply only where they say: ${conditional.map((file) => `${file.path} (${file.applies})`).join("; ")}.`] : [],
    ...below.length ? [`Folders below have instructions of their own; read a folder's before you work in it: ${below.slice(0, BELOW_NAMED).map((file) => file.path).join(", ")}${below.length > BELOW_NAMED ? `, and ${below.length - BELOW_NAMED} more` : ""}.`] : [],
  ]
  return {
    fallbackNames: [...fallbackNames],
    paths,
    ...lines.length && { block: { id: "project-files" as const, text: [LEAD, ...lines].join("\n") } },
  }
}

/** Whether `folder` is `ancestor` or inside it, on either separator. */
function within(folder: string, ancestor: string): boolean {
  return folder === ancestor || folder.startsWith(`${ancestor}/`) || folder.startsWith(`${ancestor}\\`)
}

/** The files a harness that cuts what it reads doesn't read whole, in the order it reads them. */
function cutFiles(read: readonly InstructionFile[], limit: InstructionReading["limit"]): InstructionFile[] {
  if (!limit) return []
  if (limit.of === "each") return read.filter((file) => file.bytes > limit.bytes)
  let total = 0
  return read.filter((file) => (total += file.bytes) > limit.bytes)
}

function sized(file: InstructionFile): string {
  return `${file.path} (${kib(file.bytes)})`
}

function kib(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}
