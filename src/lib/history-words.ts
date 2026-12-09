import type { BackupEntry } from "@mako/host/contracts/backup-history"
import { copyAge } from "@/lib/format"

/**
 * What Settings › Rules & skills says of a kept copy under its name: what it is, where it goes back to, and when Mako kept
 * it ("Skill · ~/.agents/skills/triage · 2 days ago"). Apart from the section, so `test-history-words.ts` checks it.
 */
const KIND_WORDS = { skill: "Skill", config: "Settings file" } as const

/** A path as a person reads it: the home folder as `~`. */
export function homeShown(path: string): string {
  const home = /^\/(?:Users|home)\/[^/]+/.exec(path)?.[0]
  return home ? `~${path.slice(home.length)}` : path
}

export function backupEntryWords(entry: Pick<BackupEntry, "kind" | "target" | "at">, now = Date.now()): string {
  return `${KIND_WORDS[entry.kind]} · ${homeShown(entry.target)} · ${copyAge(entry.at, now)}`
}
