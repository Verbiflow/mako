import { mapLimit } from "@mako/protocol/map-limit"
import { join } from "node:path"
import { UNIVERSAL_SKILL_PROVIDER, type NoteSkill, type SkillReader } from "../contracts/skill-reach.js"
import { noteSkills, type SkillRegistry, type SkillRoot } from "./skill-registry.js"

interface NoteSnapshot {
  skills: NoteSkill[]
  providers: SkillReader[]
}

/** The first description wins, but a native copy in any root keeps the skill off the note. */
function combined(groups: readonly NoteSkill[][]): NoteSkill[] {
  const byName = new Map<string, NoteSkill>()
  for (const group of groups) for (const skill of group) {
    const prior = byName.get(skill.name)
    if (prior) prior.origins.push(...skill.origins)
    else byName.set(skill.name, { ...skill, origins: [...skill.origins] })
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/** How long a folder's skills are kept unread: the account follow's own tick, which a skill written by hand waits for. */
export const SKILL_SNAPSHOT_MS = 10 * 60_000
/** Folders and Threads kept at once; the longest kept goes first. */
const KEPT = 64
/** Skill roots kept at once: every folder's user roots are the same few, and each its own handful of project roots. */
const ROOTS_KEPT = 512

interface Kept<T> {
  at: number
  value: Promise<T>
}

/**
 * The skills a note says (`skillsBlock`), read off the turn's path: each folder's snapshot and each Thread's own skills
 * are read once and kept until a skill is written through Mako (`changed`: the `skill` tool, a sync, the account
 * follow) or `SKILL_SNAPSHOT_MS` passes, so a prompt reads nothing while they stand.
 *
 * Each root a folder's snapshot reads is kept the same way, so a folder first asked for reads only the roots no other
 * folder reached. The note reads manifests once per root and never hashes supporting files.
 */
export class SkillSnapshots {
  readonly #registry: Pick<SkillRegistry, "roots" | "readers">
  readonly #now: () => number
  readonly #folders = new Map<string, Kept<NoteSnapshot>>()
  readonly #threads = new Map<string, Kept<NoteSkill[]>>()
  readonly #roots = new Map<string, Kept<NoteSkill[]>>()

  constructor(registry: Pick<SkillRegistry, "roots" | "readers">, now: () => number = Date.now) {
    this.#registry = registry
    this.#now = now
  }

  /** The skills reached from `cwd`, as last read. */
  folder(cwd: string): Promise<NoteSnapshot> {
    return this.#kept(this.#folders, cwd, async () => {
      const roots = await this.#registry.roots(cwd)
      const groups = await mapLimit(roots, 4, root => this.#root(root))
      return { skills: combined(groups), providers: this.#registry.readers(cwd) }
    })
  }

  /** A Thread's own skills, in its data folder's `skills`. */
  thread(dataFolder: string): Promise<NoteSkill[]> {
    return this.#kept(this.#threads, dataFolder, async () => {
      const own = await noteSkills({ provider: UNIVERSAL_SKILL_PROVIDER, account: "local", scope: "workspace", root: join(dataFolder, "skills") })
      return combined([own])
    })
  }

  /** A skill was written, moved or removed: every snapshot is read again when next asked. */
  changed(): void {
    this.#folders.clear()
    this.#threads.clear()
    this.#roots.clear()
  }

  /** One root's skills as last read, by whose they are and where: the same folder read as two harnesses' is two roots. */
  #root(root: SkillRoot): Promise<NoteSkill[]> {
    return this.#kept(this.#roots, JSON.stringify([root.provider, root.account, root.scope, root.root, root.followsLinks ?? false]), () => noteSkills(root), ROOTS_KEPT)
  }

  #kept<T>(map: Map<string, Kept<T>>, key: string, read: () => Promise<T>, most = KEPT): Promise<T> {
    const now = this.#now()
    const held = map.get(key)
    if (held && now - held.at < SKILL_SNAPSHOT_MS) return held.value
    const value = read()
    map.delete(key)
    const oldest = map.size >= most ? map.keys().next().value : undefined
    if (oldest !== undefined) map.delete(oldest)
    map.set(key, { at: now, value })
    // A failed read isn't kept: the next ask reads again.
    value.catch(() => { if (map.get(key)?.value === value) map.delete(key) })
    return value
  }
}
