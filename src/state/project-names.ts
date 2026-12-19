import { portableProjectName, projectNameToken } from "@mako/host/contracts/rail-choices"
import { folderRemote } from "@/state/place-choice"
import { createStore } from "@/state/store"

/**
 * Each project folder's name on every device (`portableProjectName`, from its Git remote) and the token the account
 * keeps for it (`projectNameToken`), so a pin, a hide or a place follows the person to every device with a clone of the
 * repository. A folder is asked about once; one with no remote, a remote only this device reaches, or a name another
 * folder here shares has no token, and its choices stay on this device (`rail-projects.ts` says so when it does).
 */
export interface ProjectNames {
  /** Folder key → token, for each folder with a name no other folder here has. */
  tokens: ReadonlyMap<string, string>
}

export const projectNamesStore = createStore<ProjectNames>({ tokens: new Map() })

/** Folder key → its name and token; null where it has none or it's being read. Undefined while it hasn't been asked about. */
const named = new Map<string, { name: string; token: string } | null>()
const reading = new Set<string>()

/** The folders the rail lists now: a name two of them share knows neither, and a folder gone since shares nothing. */
let listed: ReadonlySet<string> = new Set()

/** The rail lists `folders` now: each not asked about yet is asked for its remote. */
export function learnProjectNames(folders: Iterable<string>): void {
  listed = new Set(folders)
  for (const folder of listed) {
    if (named.has(folder)) continue
    named.set(folder, null)
    reading.add(folder)
    void nameOf(folder).then((known) => {
      reading.delete(folder)
      if (!known) return
      named.set(folder, known)
      publish()
    })
  }
  publish()
}

async function nameOf(folder: string): Promise<{ name: string; token: string } | null> {
  const remote = await folderRemote(folder)
  const name = remote ? portableProjectName(remote) : undefined
  return name ? { name, token: await projectNameToken(name) } : null
}

function publish(): void {
  const counts = new Map<string, number>()
  for (const folder of listed) {
    const known = named.get(folder)
    if (known) counts.set(known.name, (counts.get(known.name) ?? 0) + 1)
  }
  const tokens = new Map<string, string>()
  for (const folder of listed) {
    const known = named.get(folder)
    if (known && counts.get(known.name) === 1) tokens.set(folder, known.token)
  }
  const held = projectNamesStore.get().tokens
  if (held.size === tokens.size && [...tokens].every(([folder, token]) => held.get(folder) === token)) return
  projectNamesStore.set({ tokens })
}

/** Whether `folder`'s remote was read and gave no name the account can keep its choices by (none, or one shared here). */
export function unnamedProject(folder: string): boolean {
  return named.has(folder) && !reading.has(folder) && !projectNamesStore.get().tokens.has(folder)
}
