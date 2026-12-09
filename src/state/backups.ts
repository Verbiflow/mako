import type { BackupEntry, BackupRestore } from "@mako/host/contracts/backup-history"
import { getMako } from "@/lib/bridge"

/** Settings › Rules & skills: what Mako's writes replaced, newest first; undefined when the host couldn't read them. */
export async function readBackups(): Promise<BackupEntry[] | undefined> {
  return getMako().backups().catch(() => undefined)
}

/** Writes a kept copy back over what's at its place now, which is kept in turn. */
export async function restoreBackup(id: string): Promise<BackupRestore> {
  return getMako().restoreBackup(id).catch((error: Error) => ({ refused: "failed" as const, why: error.message }))
}
