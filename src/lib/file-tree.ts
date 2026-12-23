import type { GitFile } from "@/lib/types"

/**
 * A flattened directory tree for the changes list.
 *
 * Flat rather than nested for the same reason the rail is: one array renders,
 * virtualizes, and keyboard-navigates uniformly. Directories that contain
 * exactly one child are folded into their parent ("src/components/rail"
 * instead of three rows), which is what keeps a deep repo readable.
 *
 * `folders` lists one row per folder that has changed files directly in it,
 * with only those files beneath, and no nesting: the flat list editors offer.
 */

interface TreeDir {
  kind: "dir"
  key: string
  /** The collapsed label, e.g. `src/components/rail`. */
  label: string
  depth: number
  files: number
  insertions: number | null
  deletions: number | null
  collapsed: boolean
  /** Every file beneath this directory, so it can be staged as a unit. */
  paths: string[]
  /** How many of `paths` are staged — drives the tri-state checkbox. */
  staged: number
}

interface TreeFile {
  kind: "file"
  key: string
  /** Just the file name; the directory is implied by its parent row. */
  label: string
  depth: number
  file: GitFile
}

export type TreeRow = TreeDir | TreeFile

interface Node {
  name: string
  children: Map<string, Node>
  /** Places in the listed files, in the order they came. */
  files: number[]
  /** Its place in `Outline.folders`, once it has a row. */
  id?: number
}

/** A folder with a row: its own files, the folders with rows below it, and every path beneath it. */
interface Folder {
  own: number[]
  below: number[]
  files: number
  paths: string[]
}

type Step =
  | { kind: "dir"; key: string; label: string; depth: number; folder: number; end: number }
  | { kind: "file"; index: number; label: string; depth: number }

/** Where each listed path goes, which depends only on the paths: the rows in order, and each folder's files. */
interface Outline {
  view: "tree" | "folders"
  paths: string[]
  steps: Step[]
  /** Below before above, so each folder's totals can read its folders'. */
  folders: Folder[]
}

/** A folder's line counts, unknown once one of its files' is, and how many of its files are staged. */
interface Totals {
  insertions: number | null
  deletions: number | null
  staged: number
}

const byName = (a: string, b: string) => a.localeCompare(b)

/**
 * The changes list's rows, built again for each status. While the same paths are listed, as an agent's edits to files
 * already changed leave them, the folders' order and nesting are kept from the last status and only their counts are
 * read again: sorting and nesting thousands of paths was most of what each status push cost the panel.
 */
export class FileTree {
  private outline: Outline | undefined

  rows(files: readonly GitFile[], collapsed: readonly string[], view: "tree" | "folders" = "tree"): TreeRow[] {
    const outline = this.outline && sameOutline(this.outline, files, view) ? this.outline : (this.outline = view === "folders" ? byFolder(files) : nested(files))
    const totals = outline.folders.map((): Totals => ({ insertions: 0, deletions: 0, staged: 0 }))
    outline.folders.forEach((folder, id) => {
      const sum = totals[id]!
      for (const index of folder.own) {
        const file = files[index]!
        sum.insertions = sum.insertions === null || file.insertions === null ? null : sum.insertions + file.insertions
        sum.deletions = sum.deletions === null || file.deletions === null ? null : sum.deletions + file.deletions
        if (file.staged) sum.staged += 1
      }
      for (const below of folder.below) {
        const nested = totals[below]!
        sum.insertions = sum.insertions === null || nested.insertions === null ? null : sum.insertions + nested.insertions
        sum.deletions = sum.deletions === null || nested.deletions === null ? null : sum.deletions + nested.deletions
        sum.staged += nested.staged
      }
    })
    const folded = new Set(collapsed)
    const rows: TreeRow[] = []
    for (let at = 0; at < outline.steps.length; ) {
      const step = outline.steps[at]!
      if (step.kind === "file") {
        const file = files[step.index]!
        rows.push({ kind: "file", key: file.path, label: step.label, depth: step.depth, file })
        at += 1
        continue
      }
      const folder = outline.folders[step.folder]!
      const sum = totals[step.folder]!
      const down = folded.has(step.key)
      rows.push({ kind: "dir", key: step.key, label: step.label, depth: step.depth, files: folder.files, insertions: sum.insertions, deletions: sum.deletions, collapsed: down, paths: folder.paths, staged: sum.staged })
      at = down ? step.end : at + 1
    }
    return rows
  }
}

export function buildFileTree(files: readonly GitFile[], collapsed: readonly string[], view: "tree" | "folders" = "tree"): TreeRow[] {
  return new FileTree().rows(files, collapsed, view)
}

function sameOutline(outline: Outline, files: readonly GitFile[], view: "tree" | "folders"): boolean {
  if (outline.view !== view || outline.paths.length !== files.length) return false
  for (let index = 0; index < files.length; index += 1) if (outline.paths[index] !== files[index]!.path) return false
  return true
}

function nested(files: readonly GitFile[]): Outline {
  const root: Node = { name: "", children: new Map(), files: [] }
  files.forEach((file, index) => {
    let node = root
    let start = 0
    for (let slash = file.path.indexOf("/"); slash >= 0; slash = file.path.indexOf("/", start)) {
      const part = file.path.slice(start, slash)
      start = slash + 1
      let next = node.children.get(part)
      if (!next) {
        next = { name: part, children: new Map(), files: [] }
        node.children.set(part, next)
      }
      node = next
    }
    node.files.push(index)
  })

  const steps: Step[] = []
  const folders: Folder[] = []
  const byPath = (a: number, b: number) => byName(files[a]!.path, files[b]!.path)

  /** The folder a row stands for: its files, then each of its folders', in the order they came. */
  const folderOf = (node: Node): number => {
    if (node.id !== undefined) return node.id
    const below: number[] = []
    const paths = node.files.map((index) => files[index]!.path)
    let count = node.files.length
    for (const child of node.children.values()) {
      const id = folderOf(child)
      below.push(id)
      count += folders[id]!.files
      for (const path of folders[id]!.paths) paths.push(path)
    }
    node.id = folders.push({ own: node.files, below, files: count, paths }) - 1
    return node.id
  }

  const walk = (node: Node, prefix: string, depth: number) => {
    // Fold a chain of single-child directories into one row.
    let label = node.name
    let cursor = node
    while (cursor.files.length === 0 && cursor.children.size === 1) {
      const only = cursor.children.values().next().value!
      label = label ? `${label}/${only.name}` : only.name
      cursor = only
    }
    const key = prefix ? `${prefix}/${label}` : label
    const step = label ? { kind: "dir" as const, key, label, depth, folder: folderOf(cursor), end: 0 } : undefined
    if (step) steps.push(step)
    const childDepth = label ? depth + 1 : depth
    for (const child of [...cursor.children.values()].sort((a, b) => byName(a.name, b.name))) walk(child, key, childDepth)
    for (const index of [...cursor.files].sort(byPath)) {
      const path = files[index]!.path
      steps.push({ kind: "file", index, label: path.slice(path.lastIndexOf("/") + 1), depth: childDepth })
    }
    if (step) step.end = steps.length
  }

  walk(root, "", 0)
  return { view: "tree", paths: files.map((file) => file.path), steps, folders }
}

function byFolder(files: readonly GitFile[]): Outline {
  const inside = new Map<string, number[]>()
  files.forEach((file, index) => {
    const slash = file.path.lastIndexOf("/")
    const folder = slash < 0 ? "" : file.path.slice(0, slash)
    const listed = inside.get(folder)
    if (listed) listed.push(index)
    else inside.set(folder, [index])
  })
  const steps: Step[] = []
  const folders: Folder[] = []
  const byPath = (a: number, b: number) => byName(files[a]!.path, files[b]!.path)
  // The repository's own top-level files come first, under no folder row.
  for (const folder of [...inside.keys()].sort(byName)) {
    const own = inside.get(folder)!.sort(byPath)
    const step = folder ? { kind: "dir" as const, key: folder, label: folder, depth: 0, folder: folders.push({ own, below: [], files: own.length, paths: own.map((index) => files[index]!.path) }) - 1, end: 0 } : undefined
    if (step) steps.push(step)
    for (const index of own) steps.push({ kind: "file", index, label: files[index]!.path.slice(folder ? folder.length + 1 : 0), depth: folder ? 1 : 0 })
    if (step) step.end = steps.length
  }
  return { view: "folders", paths: files.map((file) => file.path), steps, folders }
}
