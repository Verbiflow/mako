/**
 * Settings › Rules & skills: what Mako replaced or removed, from its backups (`<dataRoot>/backups`), newest first. A skill
 * folder a sync, an agent's `skill` change or a remove took away (`backups/skills`), and a harness's own configuration
 * file as it was before Mako wrote it (`backups/native-config`). Restore writes one back over what's there now, which
 * is kept in turn, so a restore is a change of its own.
 */
export type BackupKind = "skill" | "config"

export interface BackupEntry {
  /** Where it's kept, under the backups folder: what Restore names. */
  id: string
  kind: BackupKind
  /** The skill's name, or the file's. */
  name: string
  /** Where it goes back to: the skill's folder, or the file. */
  target: string
  /** When Mako kept it. */
  at: number
}

/** The newest this many are listed. */
export const BACKUPS_LISTED = 200

export type BackupRestore =
  | { outcome: "restored"; entry: BackupEntry }
  | { refused: "missing" | "failed"; why: string }
