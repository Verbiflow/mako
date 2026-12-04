import { join } from "node:path"
import type { SkillRecord, SkillRegistrySnapshot } from "../contracts/mcp-skills-integrations.js"
import { UNIVERSAL_SKILL_PROVIDER } from "../contracts/skill-reach.js"
import { discoverSkillRecords, type SkillRegistry } from "./skill-registry.js"

/** How long a folder's skills are kept unread: the account follow's own tick, which a skill written by hand waits for. */
export const SKILL_SNAPSHOT_MS = 10 * 60_000
/** Folders and Threads kept at once; the longest kept goes first. */
const KEPT = 64

interface Kept<T> {
  at: number
  value: Promise<T>
}

/**
 * The skills a note says (`skillsBlock`), read off the turn's path: each folder's snapshot and each Thread's own skills
 * are read once and kept until a skill is written through Mako (`changed`: the `skill` tool, a sync, the account
 * follow) or `SKILL_SNAPSHOT_MS` passes, so a prompt reads nothing while they stand.
 */
export class SkillSnapshots {
  readonly #registry: Pick<SkillRegistry, "discover">
  readonly #now: () => number
  readonly #folders = new Map<string, Kept<SkillRegistrySnapshot>>()
  readonly #threads = new Map<string, Kept<SkillRecord[]>>()

  constructor(registry: Pick<SkillRegistry, "discover">, now: () => number = Date.now) {
    this.#registry = registry
    this.#now = now
  }

  /** The skills reached from `cwd`, as last read. */
  folder(cwd: string): Promise<SkillRegistrySnapshot> {
    return this.#kept(this.#folders, cwd, () => this.#registry.discover(cwd))
  }

  /** A Thread's own skills, in its data folder's `skills`. */
  thread(dataFolder: string): Promise<SkillRecord[]> {
    return this.#kept(this.#threads, dataFolder, () => discoverSkillRecords([{ provider: UNIVERSAL_SKILL_PROVIDER, account: "local", scope: "workspace", root: join(dataFolder, "skills") }]))
  }

  /** A skill was written, moved or removed: every snapshot is read again when next asked. */
  changed(): void {
    this.#folders.clear()
    this.#threads.clear()
  }

  #kept<T>(map: Map<string, Kept<T>>, key: string, read: () => Promise<T>): Promise<T> {
    const now = this.#now()
    const held = map.get(key)
    if (held && now - held.at < SKILL_SNAPSHOT_MS) return held.value
    const value = read()
    map.delete(key)
    const oldest = map.size >= KEPT ? map.keys().next().value : undefined
    if (oldest !== undefined) map.delete(oldest)
    map.set(key, { at: now, value })
    // A failed read isn't kept: the next ask reads again.
    value.catch(() => { if (map.get(key)?.value === value) map.delete(key) })
    return value
  }
}
