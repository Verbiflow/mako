import type { BackupEntry, BackupRestore } from "@mako/host/contracts/backup-history"

/**
 * The mock desk's History: a skill an agent removed, one a sync replaced, and a harness's settings file Mako wrote,
 * held in memory as the host keeps them. Restore puts one back and keeps what was there, at the top.
 */
const now = Date.now()
const held: BackupEntry[] = [
  { id: "skills/a1/release-notes-1", kind: "skill", name: "release-notes", target: "/Users/you/code/acme/.agents/skills/release-notes", at: now - 12 * 60_000 },
  { id: "native-config/b2/2026-claude-settings", kind: "config", name: "settings.json", target: "/Users/you/.claude/settings.json", at: now - 3 * 3_600_000 },
  { id: "skills/c3/triage-1", kind: "skill", name: "triage", target: "/Users/you/.agents/skills/triage", at: now - 2 * 86_400_000 },
]

export const mockBackups = {
  backups: async (): Promise<BackupEntry[]> => [...held],
  restoreBackup: async (id: string): Promise<BackupRestore> => {
    const entry = held.find((each) => each.id === id)
    if (!entry) return { refused: "missing", why: "That copy isn't kept any more." }
    held.unshift({ ...entry, id: `${entry.id}-replaced-${held.length}`, at: Date.now() })
    return { outcome: "restored", entry }
  },
}
