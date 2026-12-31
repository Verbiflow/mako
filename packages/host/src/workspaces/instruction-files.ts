import { mapLimit } from "@mako/protocol/map-limit"
import { createHash } from "node:crypto"
import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, relative, resolve, sep } from "node:path"
import { hostCommand } from "../base/host-command.js"
import { hostWarn } from "../base/host-log.js"
import { present } from "../base/present.js"
import { gitRoot } from "../tools/index.js"
import {
  FOLDER_FILES, instructionReach, LOCAL_FILES, NO_REACH, QUOTE_LIMIT, RULE_FOLDERS,
  type InstructionFile, type InstructionPlace, type InstructionReach, type ProjectInstructionsCapability, type ProjectInstructions,
} from "../contracts/instruction-reach.js"

/** Imports followed this many hops deep, as Claude Code follows them. */
const IMPORT_HOPS = 4
/** A project folder's repositories looked into, and one rule folder's files read, at most. */
const ENTRIES = 64
/** Git's answers wait this long at most: a launch never waits on a slow repository. */
const GIT_MS = 2_000
/** `@path` in a file's text, outside code: what Claude Code imports. */
const IMPORT = /(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w.\-/]+\.\w+)/g
/** Instruction files below the working directory, for `git ls-files`. */
const BELOW_PATTERNS = FOLDER_FILES.map((name) => `:(glob)**/${name}`)

/** What one file held when it was last read, kept while its size and time are the same. */
interface Reading {
  mtimeMs: number
  size: number
  text?: string
  imports: string[]
  /** The same for a link to it or a copy of it word for word. */
  key: string
}

/**
 * The instruction files around a launch's working directory (`ProjectInstructions`), and what of them a harness
 * doesn't load itself (`instructionReach`). Every look is a stat: a file is read again only when its size or time
 * changed, Git is asked again only when its index or ignore file did, and a folder's files are found by name, never by
 * walking the tree. One per host, held by its live drivers.
 */
export class InstructionFiles {
  private readonly readings = new Map<string, Reading>()
  private readonly below = new Map<string, { index: number; paths: string[] }>()
  private readonly ignored = new Map<string, { mark: number; ignored: boolean }>()
  private readonly home: string

  constructor(home = homedir()) {
    this.home = home
  }

  /** What `capability`'s harness doesn't read itself of the files around `cwd`. Never throws: a failed look hands over nothing. */
  async reach(cwd: string, capability: ProjectInstructionsCapability): Promise<InstructionReach> {
    try {
      return instructionReach(await this.around(cwd), capability)
    } catch (error) {
      hostWarn("instructions", "couldn't look for the project's instruction files; the harness reads its own", { cwd, error: error instanceof Error ? error.message : String(error) })
      return NO_REACH
    }
  }

  async around(cwd: string): Promise<ProjectInstructions> {
    const at = await realpath(cwd)
    const root = await gitRoot(at) ?? undefined
    // Read independent folders together. Their order still decides which import
    // owns a file and which instructions fit in a bounded prompt.
    const files: InstructionFile[] = []
    if (root) {
      const main = await mainCheckout(root)
      const folders = [
        ...parents(main ?? root, this.home).reverse().map(path => ({ path, place: main ? "away" as const : "outer" as const })),
        ...downTo(root, at).map(path => ({ path, place: "scope" as const })),
      ]
      const [above, rules, paths] = await Promise.all([
        mapLimit(folders, 4, ({ path, place }) => this.folder(path, place)),
        this.rules(root, "scope"),
        this.belowOf(root, at),
      ])
      for (const group of above) files.push(...group)
      files.push(...rules)
      const below = await mapLimit(paths, 4, path => this.named(dirname(path), "below", [path.slice(dirname(path).length + 1)], "folder"))
      for (const group of below) files.push(...group)
    } else {
      const [scope, repositories] = await Promise.all([this.withRules(at, "scope"), members(at)])
      files.push(...scope)
      const groups = await mapLimit(repositories, 4, member => this.withRules(member, "member"))
      for (const group of groups) files.push(...group)
    }
    for (const [index, file] of files.entries()) {
      const applies = file.kind === "rule" && file.text !== undefined ? ruleApplies(file.text) : undefined
      if (applies) files[index] = { ...file, applies }
    }
    await this.imports(files)
    await this.markIgnored(root, files)
    // Read outer, the repository's root down, members, then below; imports with their importer's place.
    const order = { away: 0, outer: 0, scope: 1, member: 2, below: 3 } satisfies Record<InstructionPlace, number>
    return { cwd: at, files: files.sort((a, b) => order[a.place] - order[b.place]) }
  }

  /** A file's size, text and imports, read only when it changed; undefined when it isn't a file. */
  private async file(path: string): Promise<Reading | undefined> {
    const stats = await stat(path).catch(() => undefined)
    if (!stats?.isFile()) return undefined
    const kept = this.readings.get(path)
    if (kept?.mtimeMs === stats.mtimeMs && kept.size === stats.size) return kept
    const text = stats.size <= QUOTE_LIMIT ? await readFile(path, "utf8").catch(() => undefined) : undefined
    const reading: Reading = {
      mtimeMs: stats.mtimeMs, size: stats.size, ...text !== undefined && { text },
      imports: text ? await importsOf(path, text, this.home) : [],
      key: text !== undefined ? `text:${createHash("sha256").update(text).digest("hex")}` : `path:${await realpath(path)}`,
    }
    this.readings.set(path, reading)
    return reading
  }

  /** The files a found file imports, each found once, `IMPORT_HOPS` deep, with its importer's folder and place. */
  private async imports(files: InstructionFile[]): Promise<void> {
    const known = new Set(files.map((file) => file.path))
    let next = files.slice()
    for (let hop = 0; hop < IMPORT_HOPS && next.length; hop++) {
      const found: InstructionFile[] = []
      for (const importer of next) for (const path of importer.imports) {
        if (known.has(path)) continue
        known.add(path)
        const reading = await this.file(path)
        if (!reading) continue
        found.push({ path, folder: importer.folder, names: [relative(importer.folder, path)], place: importer.place, kind: "import", bytes: reading.size, imports: reading.imports, ...reading.text !== undefined && { text: reading.text } })
      }
      files.push(...found)
      next = found
    }
  }

  private async named(folder: string, place: InstructionPlace, names: readonly string[], kind: InstructionFile["kind"]): Promise<InstructionFile[]> {
    const files: InstructionFile[] = []
    const found = await mapLimit(names, 4, name => this.file(join(folder, name)))
    const keys = new Map<string, number>()
    for (const [index, name] of names.entries()) {
      const reading = found[index]
      if (!reading) continue
      // The same file under another name in one folder (a link, or a copy word for word) is one file, read by either.
      const same = keys.get(reading.key)
      if (same !== undefined) files[same] = { ...files[same]!, names: [...files[same]!.names, name] }
      else keys.set(reading.key, files.push({ path: join(folder, name), folder, names: [name], place, kind, bytes: reading.size, imports: reading.imports, ...reading.text !== undefined && { text: reading.text } }) - 1)
    }
    return files
  }

  private async folder(path: string, place: InstructionPlace): Promise<InstructionFile[]> {
    const [usual, local] = await Promise.all([this.named(path, place, FOLDER_FILES, "folder"), this.named(path, place, LOCAL_FILES, "local")])
    return [...usual, ...local]
  }

  private async withRules(path: string, place: InstructionPlace): Promise<InstructionFile[]> {
    const [files, rules] = await Promise.all([this.folder(path, place), this.rules(path, place)])
    return [...files, ...rules]
  }

  /** A root's rule folders' files, each a rule, with what its frontmatter says it applies to. */
  private async rules(root: string, place: InstructionPlace): Promise<InstructionFile[]> {
    const groups = await Promise.all(RULE_FOLDERS.map(async folder => {
      const entries = await readdir(join(root, folder), { recursive: true, withFileTypes: true }).catch(() => [])
      const names = entries.filter((entry) => entry.isFile() && /\.mdc?$/.test(entry.name)).slice(0, ENTRIES)
        .map((entry) => relative(root, join(entry.parentPath, entry.name)))
      return this.named(root, place, names, "rule")
    }))
    return groups.flat()
  }

  /** The instruction files Git knows below `at`, asked again only when the index changed. */
  private async belowOf(root: string, at: string): Promise<string[]> {
    const index = (await stat(join(await gitDir(root), "index")).catch(() => undefined))?.mtimeMs ?? 0
    let known = this.below.get(root)
    if (!known || known.index !== index) {
      const listed = await hostCommand("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...BELOW_PATTERNS], { cwd: root, timeout: GIT_MS })
        .then(({ stdout }) => stdout.split("\0").filter(Boolean).map((path) => join(root, path)), () => [])
      known = { index, paths: listed }
      this.below.set(root, known)
    }
    return known.paths.filter((path) => inside(dirname(path), at) && dirname(path) !== at)
  }

  /** Marks a person's own files Git ignores, asked again only when the root's ignore file changed. */
  private async markIgnored(root: string | undefined, files: InstructionFile[]): Promise<void> {
    if (!root) return
    const mark = (await stat(join(root, ".gitignore")).catch(() => undefined))?.mtimeMs ?? 0
    for (const [index, file] of files.entries()) {
      if (file.kind !== "local") continue
      let known = this.ignored.get(file.path)
      if (!known || known.mark !== mark) {
        const ignored = await hostCommand("git", ["check-ignore", "-q", "--", file.path], { cwd: root, timeout: GIT_MS }).then(() => true, () => false)
        known = { mark, ignored }
        this.ignored.set(file.path, known)
      }
      if (known.ignored) files[index] = { ...file, ignored: true }
    }
  }
}

/** The folder of a repository's Git data: `.git`, or where a worktree's `.git` file points. */
async function gitDir(root: string): Promise<string> {
  const dotGit = join(root, ".git")
  const pointer = await readFile(dotGit, "utf8").catch(() => undefined)
  const at = pointer?.match(/^gitdir:\s*(.+)$/m)?.[1]
  return at ? resolve(root, at.trim()) : dotGit
}

/** A worktree's main checkout, from its Git data's common folder; undefined for a main checkout. */
async function mainCheckout(root: string): Promise<string | undefined> {
  const dir = await gitDir(root)
  if (dir === join(root, ".git")) return undefined
  const common = await readFile(join(dir, "commondir"), "utf8").then((text) => resolve(dir, text.trim()), () => undefined)
  return common?.endsWith(`${sep}.git`) ? dirname(common) : undefined
}

/** Every folder above `from`, nearest first, below the home folder or the filesystem's root, whichever comes first. */
function parents(from: string, home: string): string[] {
  const found: string[] = []
  for (let folder = dirname(from); folder !== home && dirname(folder) !== folder; folder = dirname(folder)) found.push(folder)
  return found
}

/** `root`, then each folder down to `at`. */
function downTo(root: string, at: string): string[] {
  const steps = relative(root, at).split(sep).filter(Boolean)
  return [root, ...steps.map((_, index) => join(root, ...steps.slice(0, index + 1)))]
}

/** The repositories directly inside a folder that is none: a project folder's. */
async function members(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const repositories = await Promise.all(entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).slice(0, ENTRIES)
    .map(async (entry) => (await present(join(folder, entry.name, ".git"))) ? join(folder, entry.name) : undefined))
  return repositories.filter((path) => path !== undefined)
}

/**
 * What a rule says it applies to, from its frontmatter, when not always: Claude Code's `paths`, Cursor's `globs` or
 * `description` without `alwaysApply: true`. Undefined for a rule that always applies.
 */
function ruleApplies(text: string): string | undefined {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1]
  if (!front || /^alwaysApply:\s*true\s*$/m.test(front)) return undefined
  const field = (name: string) => new RegExp(`^${name}:\\s*(.+(?:\\n\\s+-.+)*)`, "m").exec(front)?.[1]?.replace(/\s*\n\s*-\s*/g, ", ").replace(/^-\s*/, "").trim()
  const paths = field("paths") ?? field("globs")
  const description = field("description")
  return paths ? `for ${paths}` : description || (/^alwaysApply:/m.test(front) ? "when asked for" : undefined)
}

/** The files `text` imports that exist, absolute; nothing inside a code block. */
async function importsOf(path: string, text: string, home: string): Promise<string[]> {
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "")
  const named = [...prose.matchAll(IMPORT)].map((match) => match[1]!)
    .map((name) => name.startsWith("~/") ? join(home, name.slice(2)) : resolve(dirname(path), name))
  const found = await Promise.all([...new Set(named)].map(async (each) => (await stat(each).then((stats) => stats.isFile(), () => false)) ? each : undefined))
  return found.filter((each) => each !== undefined)
}

function inside(path: string, folder: string): boolean {
  const from = relative(folder, path)
  return from === "" || (!from.startsWith("..") && !from.startsWith(sep))
}
