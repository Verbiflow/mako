import assert from "node:assert/strict"
import type { UnreadRow } from "@mako/host/contracts/unread-records"
import { savedSessionPlaceholder } from "@/lib/composer-action"
import { harnessLabel } from "@/lib/harness-label"
import { keptSessionText } from "@/lib/kept-session"
import { restoreNoticeView } from "@/lib/restore-plan"
import { unreadByHarness, unreadOrigins } from "@/lib/unread-records"
import { threadsStore } from "@/state/thread-store"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"

/**
 * What the window says of a kept session and the versions that wrote it, beside `test-restore-versions.ts`'s rules:
 * the offer above the composer and its action, a deleted session's lines and what a reply does, and Settings ›
 * Diagnostics' unread records under each harness with what each row's Original opens.
 */

// The harnesses' names as the host describes them.
threadsStore.set({ descriptors: fixtureHarnesses })

const outdated = { harness: "codex", wrote: { version: "0.163.0", source: "record" as const }, installed: "0.159.3", offer: { kind: "update" as const, runtimeId: "codex", label: "Update with npm" } }
const imported = { harness: "cursor", installed: "2026.09.03", line: "cursor-agent", reader: "Mako's @cursor/sdk 1.0.31, published 2026.09.03", offer: { kind: "owner" as const, owner: "Mako" } }
const row: UnreadRow = { harness: "codex", version: "0.163.0", source: "record", from: "saved", kind: "response_item web_search_preview_call", reason: "unknown", count: 14, sessions: 3, newestAt: 1, example: { kind: "none" } }
// The notice above the composer: Update where an update can settle it, its line while it runs and after it failed, and
// no Update where the writer is unknown or the records are another program's that Mako's own build reads.
{
  const offered = restoreNoticeView("Codex", outdated, { updating: false, problem: undefined })
  assert.equal(offered.line, "Codex 0.163.0 wrote this session; this Mac has 0.159.3.", "both versions")
  assert.equal(offered.words.detail, "Update Codex to resume it here, or reply now to go on from its transcript.", "what each choice does, behind its info")
  assert.deepEqual(offered.action, { kind: "update", label: "Update Codex" }, "and the update it runs")
  assert.equal(restoreNoticeView("Codex", outdated, { updating: true, problem: undefined }).line, "Updating Codex…", "while it runs")
  const failed = restoreNoticeView("Codex", outdated, { updating: false, problem: "npm exited 1" })
  assert.equal(failed.line, "Codex wasn't updated")
  assert.deepEqual(failed.action, { kind: "update", label: "Try again" })
  const unknown = restoreNoticeView("Codex", { harness: "codex", installed: "0.159.3", offer: outdated.offer }, { updating: false, problem: undefined })
  assert.equal(unknown.line, "Mako can't tell which Codex version wrote this session; this Mac has 0.159.3.", "honest about what Mako can't tell")
  assert.equal(unknown.words.detail, "A reply goes on from its transcript in a new session.")
  assert.equal(unknown.action, undefined, "no Update that couldn't settle it")
  const cursor = restoreNoticeView("Cursor", { ...imported, upTo: "2026.10.15" }, { updating: false, problem: undefined })
  assert.equal(cursor.action, undefined, "no Update: updating cursor-agent doesn't change what Mako's SDK reads")
  assert.deepEqual(restoreNoticeView("Claude Code", { ...outdated, offer: { kind: "owner", owner: "Mako" } }, { updating: false, problem: undefined }).action, { kind: "updates", label: "Updates" }, "Mako's own build: its Updates")
  assert.deepEqual(restoreNoticeView("OpenCode", { ...outdated, offer: { kind: "manual", command: "npm i -g opencode-ai" } }, { updating: false, problem: undefined }).action, { kind: "copy", label: "Copy command", command: "npm i -g opencode-ai" }, "an install Mako can't place: the command")
}

// Settings › Maintenance lists unread records under each harness in the host's order; a row's Original opens the
// newest one's bytes, a saved one from its session's record, a live one from its stream line alone.
{
  // SAFETY: a byte range is a start and an end.
  const saved = { ...row, example: { kind: "entry" as const, path: "/s/a.jsonl", id: "e-9", record: { ranges: [[48213, 48391]] as [number, number][] } } }
  // SAFETY: a byte range is a start and an end.
  const live = { ...row, harness: "grok", from: "live" as const, example: { kind: "stream" as const, frame: { file: "mako-streams:grok/7f1e.jsonl", ranges: [[4100, 4290]] as [number, number][] } } }
  assert.deepEqual(unreadByHarness([saved, { ...row, harness: "claude" }, live, { ...row, version: null }]).map(([harness, rows]) => [harness, rows.length]), [["codex", 2], ["claude", 1], ["grok", 1]])
  assert.deepEqual(unreadOrigins(saved), [{ path: "/s/a.jsonl", entries: [{ id: "e-9", type: "unread", label: row.kind, record: { ranges: [[48213, 48391]] } }] }])
  assert.deepEqual(unreadOrigins(live), [{ entries: [{ type: "unread", label: row.kind, stream: { file: "mako-streams:grok/7f1e.jsonl", ranges: [[4100, 4290]] } }] }], "no record side")
  assert.deepEqual(unreadOrigins(row), [])
}

// A session its harness deleted says who keeps it, in its rail row's tip and at the top of its history, and the
// composer says where a reply goes: Mako's copy goes on from its transcript in a new session; one whose records Mako
// kept is restored for its harness to resume, or, while a newer version of the harness wrote them, goes on from its
// transcript until the update lands.
{
  assert.deepEqual(keptSessionText({ harness: "codex", archived: true, copyOnly: true }), {
    line: "Mako's copy · Codex deleted this session",
    detail: "Mako kept this conversation as it read it at the time. The original records are gone, so Codex can't resume it and newer versions of Mako can't read it again. A reply continues it in a new session, from this transcript.",
  })
  assert.deepEqual(keptSessionText({ harness: "codex", archived: true }), {
    line: "Kept by Mako · Codex deleted this session",
    detail: "Mako kept the session's own records, so it reads as Codex wrote it. A reply puts it back in Codex, which resumes it as the same session.",
  })
  assert.equal(keptSessionText({ harness: "codex" }), null, "a session its harness still has says nothing")
  const reply = (fields: Partial<Parameters<typeof savedSessionPlaceholder>[0]>) => savedSessionPlaceholder({ routed: "codex", chosen: "codex", title: harnessLabel, resumeUnavailable: false, kept: null, outdated: false, running: false, fins: null, ...fields })
  assert.equal(reply({ kept: "copy" }), "Reply — continues from this transcript in a new Codex session")
  assert.equal(reply({ kept: "records" }), "Reply — Mako restores this session and Codex resumes it")
  assert.equal(reply({ kept: "records", outdated: true }), "Reply — continues from its transcript in a new Codex session", "before the update")
  assert.equal(reply({ kept: "copy", chosen: "claude" }), "Reply — moves this conversation to Claude Code", "another harness chosen moves it, whatever keeps it")
  assert.equal(reply({ resumeUnavailable: true, kept: "records" }), "Reply — continues in a new Codex session")
  assert.equal(reply({ running: true }), "Queue for Codex")
  assert.equal(reply({ fins: "Fin" }), "Ask anything, or @ a Fin")
  assert.equal(reply({}), "Ask anything")
}

console.log("Kept session words: the version offer and its action, a deleted session's lines and replies, unread records by harness and their originals")
