import { present } from "../base/present.js"
import { cp, readdir, readFile, rename } from "node:fs/promises"
import { basename, dirname, join, relative, sep } from "node:path"
import { BACKUPS_LISTED, type BackupEntry, type BackupRestore } from "../contracts/backup-history.js"
import type { MethodTable } from "../base/methods.js"
import { boundedRead, revisionOf, type AuthoringFiles } from "./authoring-files.js"
import { skillBackupFolder } from "./skill-sync.js"

/** A skill's kept folder: `<name>-<ms>-<uuid>`, as `skillBackupFolder` names it. */
const SKILL_COPY = /^(.+)-(\d{13})-[0-9a-f-]{36}$/
/** A file's kept copy: `<ISO time with - for :>-<8 hex>-<name>`, as `keepBackup` names it. */
const FILE_COPY = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:\.\d+)?Z)-[0-9a-f]{8}-(.+)$/

async function entries(folder: string): Promise<string[]> {
  return readdir(folder).catch(() => [])
}

/** The line a backup folder keeps of where its copies came from (`root.txt`, `path.txt`). */
async function origin(folder: string, file: string): Promise<string | undefined> {
  return (await readFile(join(folder, file), "utf8").catch(() => undefined))?.trim() || undefined
}

export interface BackupHistoryDeps {
  /** `<dataRoot>/backups/skills` (`skillBackups`). */
  skills: string
  /** `<dataRoot>/backups/native-config` (`authoringBackups`). */
  config: string
  /** The one writer of harnesses' files, which keeps what it replaces (`AuthoringFiles`). */
  files: Pick<AuthoringFiles, "write">
  /** A skill came back: what notes say of skills is read again. */
  skillsChanged(): void
}

/** Mako's backups as Settings › Rules & skills lists them, and Restore. */
export class BackupHistory {
  readonly #deps: BackupHistoryDeps

  constructor(deps: BackupHistoryDeps) {
    this.#deps = deps
  }

  /** Every kept skill and file, newest first, at most `BACKUPS_LISTED`. */
  async list(): Promise<BackupEntry[]> {
    const found: BackupEntry[] = []
    for (const hash of await entries(this.#deps.skills)) {
      const folder = join(this.#deps.skills, hash)
      const root = await origin(folder, "root.txt")
      if (!root) continue
      for (const copy of await entries(folder)) {
        const named = SKILL_COPY.exec(copy)
        if (named) found.push({ id: join("skills", hash, copy), kind: "skill", name: named[1]!, target: join(root, named[1]!), at: Number(named[2]) })
      }
    }
    for (const hash of await entries(this.#deps.config)) {
      const folder = join(this.#deps.config, hash)
      const path = await origin(folder, "path.txt")
      if (!path) continue
      for (const copy of await entries(folder)) {
        const named = FILE_COPY.exec(copy)
        const at = named && Date.parse(named[1]!.replace(/T(\d{2})-(\d{2})-(\d{2})/, "T$1:$2:$3"))
        if (named && at) found.push({ id: join("native-config", hash, copy), kind: "config", name: basename(path), target: path, at })
      }
    }
    return found.sort((left, right) => right.at - left.at).slice(0, BACKUPS_LISTED)
  }

  /**
   * Writes a kept copy back over what's at its place now, which is kept in turn: a skill's folder moves into the
   * backups and the copy is copied back (the copy stays listed); a file goes through the writer every edit of Mako's
   * goes through, against what it holds now.
   */
  async restore(id: string): Promise<BackupRestore> {
    const entry = (await this.list()).find((each) => each.id === id)
    if (!entry) return { refused: "missing", why: "That copy isn't kept any more." }
    try {
      if (entry.kind === "skill") {
        const kept = join(this.#deps.skills, relative("skills", entry.id))
        const root = dirname(entry.target)
        if (await present(entry.target)) await rename(entry.target, await skillBackupFolder(this.#deps.skills, root, entry.name))
        await cp(kept, entry.target, { recursive: true, errorOnExist: true, force: false })
        this.#deps.skillsChanged()
      } else {
        const kept = join(this.#deps.config, relative("native-config", entry.id))
        const current = await boundedRead(entry.target)
        await this.#deps.files.write(dirname(entry.target), entry.target, revisionOf(current), await readFile(kept, "utf8"), null)
      }
      return { outcome: "restored", entry }
    } catch (error) {
      return { refused: "failed", why: error instanceof Error ? error.message : String(error) }
    }
  }
}

/** `mako:backups` lists, `mako:backup-restore` writes one back: this device's windows alone. */
export function declareBackupHistoryMethods(methods: MethodTable, history: () => BackupHistory | undefined): void {
  methods.handle("mako:backups", async () => (await history()?.list()) ?? [])
  methods.handle("mako:backup-restore", async (id: string) => {
    // Only what `list` named: never a path the caller made up.
    if (id.split(/[\\/]/).includes("..") || id.startsWith(sep)) return { refused: "missing", why: "That copy isn't kept any more." } satisfies BackupRestore
    return (await history()?.restore(id)) ?? ({ refused: "failed", why: "This host keeps no backups." } satisfies BackupRestore)
  })
}
