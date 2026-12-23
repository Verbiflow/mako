import { readFile, stat } from "node:fs/promises"
import { isAbsolute, join, resolve } from "node:path"

/**
 * Whether a project's HEAD may have moved, told from files rather than a `git` process: what a commit trigger's tick
 * looks at before it runs git. Git moves HEAD by writing `HEAD` itself (detached) or the branch's ref file through a
 * lock file renamed into place, or `packed-refs`, so a commit, reset, checkout or pack changes one of them.
 *
 * The signature covers a checkout whose folder holds its `.git` (a folder, or a worktree's `gitdir:` file) with files
 * for refs. Anything else (a project that's a folder inside its repository, the reftable format, a HEAD that isn't a
 * branch or a commit) has none, and is read with git every time, as before.
 */
export async function headSignature(project: string): Promise<string | undefined> {
  const layout = layouts.get(project) ?? (await layoutOf(project))
  if (!layout) return undefined
  const head = (await readFile(join(layout.gitDir, "HEAD"), "utf8").catch(() => undefined))?.trim()
  if (!head) {
    // Moved or gone: looked for again next time.
    layouts.delete(project)
    return undefined
  }
  layouts.set(project, layout)
  if (/^[0-9a-f]{40,64}$/.test(head)) return `detached ${head}`
  const branch = /^ref: (refs\/heads\/\S+)$/.exec(head)?.[1]
  if (!branch) return undefined
  const [loose, packed] = await Promise.all([mark(join(layout.common, branch)), mark(join(layout.common, "packed-refs"))])
  // A branch with neither a ref file nor packed refs is one git keeps some other way: read it.
  if (loose === "-" && packed === "-") return undefined
  return `${head}\0${loose}\0${packed}`
}

interface Layout {
  /** Where `HEAD` is: `.git`, or a worktree's own folder under the repository's. */
  gitDir: string
  /** Where the refs are: the repository's `.git`. */
  common: string
}

/** Each project's git folders, found once: a tick reads only `HEAD` and two stats. Bounded by the projects served. */
const layouts = new Map<string, Layout>()

async function layoutOf(project: string): Promise<Layout | undefined> {
  const dotGit = join(project, ".git")
  const kind = await stat(dotGit).catch(() => undefined)
  if (!kind) return undefined
  let gitDir = dotGit
  if (kind.isFile()) {
    const pointer = /^gitdir: (.+)$/m.exec(await readFile(dotGit, "utf8").catch(() => ""))?.[1]?.trim()
    if (!pointer) return undefined
    gitDir = isAbsolute(pointer) ? pointer : resolve(project, pointer)
  }
  const common = await readFile(join(gitDir, "commondir"), "utf8").then((text) => resolve(gitDir, text.trim()), () => gitDir)
  if (await stat(join(common, "reftable")).then(() => true, () => false)) return undefined
  return { gitDir, common }
}

function mark(path: string): Promise<string> {
  return stat(path).then((info) => `${info.ino}:${info.size}:${info.mtimeMs}`, () => "-")
}
