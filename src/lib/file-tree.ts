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
  files: GitFile[]
  /** Its totals, once read: a folder's are its files' and its folders', each counted once. */
  totals?: Totals
}

const byName = (a: string, b: string) => a.localeCompare(b)
const byPath = (a: GitFile, b: GitFile) => byName(a.path, b.path)

export function buildFileTree(files: GitFile[], collapsed: string[], view: "tree" | "folders" = "tree"): TreeRow[] {
  const folded = new Set(collapsed)
  if (view === "folders") return byFolder(files, folded)
  const root: Node = { name: "", children: new Map(), files: [] }

  for (const file of files) {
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
    node.files.push(file)
  }

  const rows: TreeRow[] = []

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

    if (label) {
      const stats = totals(cursor)
      const down = folded.has(key)
      rows.push({
        kind: "dir",
        key,
        label,
        depth,
        files: stats.files,
        insertions: stats.insertions,
        deletions: stats.deletions,
        collapsed: down,
        paths: stats.paths,
        staged: stats.staged,
      })
      if (down) return
    }

    const childDepth = label ? depth + 1 : depth
    for (const child of [...cursor.children.values()].sort((a, b) => byName(a.name, b.name))) {
      walk(child, key, childDepth)
    }
    for (const file of cursor.files.sort(byPath)) {
      rows.push({
        kind: "file",
        key: file.path,
        label: file.path.slice(file.path.lastIndexOf("/") + 1),
        depth: childDepth,
        file,
      })
    }
  }

  walk(root, "", 0)
  return rows
}

function byFolder(files: GitFile[], collapsed: ReadonlySet<string>): TreeRow[] {
  const folders = new Map<string, GitFile[]>()
  for (const file of files) {
    const slash = file.path.lastIndexOf("/")
    const folder = slash < 0 ? "" : file.path.slice(0, slash)
    const inside = folders.get(folder)
    if (inside) inside.push(file)
    else folders.set(folder, [file])
  }
  const rows: TreeRow[] = []
  // The repository's own top-level files come first, under no folder row.
  for (const folder of [...folders.keys()].sort(byName)) {
    const inside = folders.get(folder)!.sort(byPath)
    if (folder) {
      const down = collapsed.has(folder)
      rows.push({ kind: "dir", key: folder, label: folder, depth: 0, collapsed: down, ...totals({ name: folder, children: new Map(), files: inside }) })
      if (down) continue
    }
    for (const file of inside)
      rows.push({ kind: "file", key: file.path, label: file.path.slice(folder ? folder.length + 1 : 0), depth: folder ? 1 : 0, file })
  }
  return rows
}

interface Totals {
  files: number
  insertions: number | null
  deletions: number | null
  paths: string[]
  staged: number
}

/** A folder's files first, in the order they came, then each of its folders' in turn. */
function totals(node: Node): Totals {
  if (node.totals) return node.totals
  let files = node.files.length
  let insertions: number | null = 0
  let deletions: number | null = 0
  let staged = 0
  const paths: string[] = []
  for (const file of node.files) {
    insertions = insertions === null || file.insertions === null ? null : insertions + file.insertions
    deletions = deletions === null || file.deletions === null ? null : deletions + file.deletions
    if (file.staged) staged += 1
    paths.push(file.path)
  }
  for (const child of node.children.values()) {
    const nested = totals(child)
    files += nested.files
    insertions = insertions === null || nested.insertions === null ? null : insertions + nested.insertions
    deletions = deletions === null || nested.deletions === null ? null : deletions + nested.deletions
    staged += nested.staged
    for (const path of nested.paths) paths.push(path)
  }
  node.totals = { files, insertions, deletions, paths, staged }
  return node.totals
}
