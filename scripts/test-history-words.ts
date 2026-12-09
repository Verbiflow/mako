import assert from "node:assert/strict"
import { backupEntryWords, homeShown } from "../src/lib/history-words.ts"

/**
 * Settings › Rules & skills's rows (`history-words.ts`): each kept copy says what it is, where it goes back to with the home
 * folder as `~`, and when Mako kept it. The list itself, newest first and a restore keeping what it replaced, is the
 * host's (`test-backup-history.ts`).
 */
const now = Date.parse("2026-12-08T12:00:00Z")
assert.equal(backupEntryWords({ kind: "skill", target: "/Users/you/code/acme/.agents/skills/release-notes", at: now - 12 * 60_000 }, now), "Skill · ~/code/acme/.agents/skills/release-notes · 12 minutes ago", "a skill: its kind, where it goes back to and when")
assert.equal(backupEntryWords({ kind: "config", target: "/Users/you/.claude/settings.json", at: now - 3 * 3_600_000 }, now), "Settings file · ~/.claude/settings.json · 3 hours ago", "a harness's settings file")
assert.equal(backupEntryWords({ kind: "skill", target: "/Users/you/.agents/skills/triage", at: now - 2 * 86_400_000 }, now), "Skill · ~/.agents/skills/triage · 2 days ago")
assert.equal(backupEntryWords({ kind: "skill", target: "/Users/you/.agents/skills/triage", at: now - 5_000 }, now), "Skill · ~/.agents/skills/triage · a moment ago", "what a restore just replaced")
assert.equal(homeShown("/home/dev/.codex/config.toml"), "~/.codex/config.toml", "a Linux home too")
assert.equal(homeShown("/etc/claude/settings.json"), "/etc/claude/settings.json", "outside a home, the path as it is")
console.log("History words: each kept copy's kind, where it goes back to under ~, and when")
