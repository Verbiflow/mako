// Every event case on the transcript fixture page's "Every event" tab (`EventCases`,
// src/dev/transcript-events-fixture.tsx), drawn by the production components without a window: no line says it
// continued on its own, a continued turn says nothing of its continuation, every line where a prompt would stand
// carries its moment, each line with more to read (its turn's fold opened) opens onto what it holds and never the
// provider's sentence it rewords, servers that need sign-in draw no line, and with Diagnostics' originals on a continued turn's seam says why and who, its words under it. The
// words of each kind are checked one by one in test-transcript-events.tsx.
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { EventCases } from "../src/dev/transcript-events-fixture"
import { EventLinesOpen } from "../src/components/transcript/event-lines-open"
import { setPref } from "@/state/prefs"
import { setTurnFoldOpen, turnFoldKey } from "@/state/turn-folds"

const LIVE_ID = "71111111-1111-4111-8111-111111111111"

/** Each element in `markup` whose start tag matches `start`, whole: its start tag to its own end tag. */
function elements(markup: string, start: RegExp): string[] {
  const found: string[] = []
  const tags = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)(?:"[^"]*"|'[^']*'|[^'">])*?(\/?)>/g
  for (let tag = tags.exec(markup); tag; tag = tags.exec(markup)) {
    if (tag[1] || tag[3] || !start.test(tag[0])) continue
    const from = tag.index
    const inner = new RegExp(tags.source, "g")
    inner.lastIndex = from
    let depth = 0
    for (let each = inner.exec(markup); each; each = inner.exec(markup)) {
      if (each[3]) continue
      depth += each[1] ? -1 : 1
      if (depth === 0) {
        found.push(markup.slice(from, inner.lastIndex))
        break
      }
    }
  }
  return found
}
const text = (markup: string) => markup.replace(/<[^>]*>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim()

/** The gallery, each case's section under its name. */
function cases(open: boolean): Map<string, string> {
  const markup = renderToStaticMarkup(
    <EventLinesOpen value={open}>
      <EventCases />
    </EventLinesOpen>
  )
  return new Map(elements(markup, /data-event-case="/).map((section) => [/data-event-case="([^"]+)"/.exec(section)![1]!, section]))
}

const closed = cases(false)
assert.ok(closed.size >= 20, `expected every event case, found ${closed.size}`)
const lines = [...closed.values()].flatMap((section) => elements(section, /data-event-line/))
assert.ok(lines.length > 0, "event lines carry data-event-line")

assert.deepEqual([...closed].filter(([, section]) => /continued on its own/i.test(text(section))).map(([name]) => name), [], "no event says it continued on its own")
// A turn that was continued reads as one: nothing where the continuation was sent, and never its words.
assert.deepEqual(
  [...closed].filter(([name, section]) => name.startsWith("continued-") && (/data-turn-continued/.test(section) || /Continue where you left off|continued the turn/.test(text(section)))).map(([name]) => name),
  [],
  "a continued turn says nothing of its continuation"
)
// A provider's turn or Mako's line where a prompt would stand, with its moment, live as saved.
const standing = [...closed].flatMap(([name, section]) => elements(section, /data-(provider-turn|turn-continued|goal-step|turn-moved)=/).map((line) => ({ name, line })))
assert.ok(standing.length >= 20, `lines where a prompt would stand: ${standing.length}`)
assert.deepEqual(standing.filter(({ line }) => !/<time /.test(line)).map(({ name }) => name), [], "every line where a prompt would stand carries its time")
console.log(`Event cases: ${closed.size} cases, ${lines.length} lines; none says it continued on its own, a continued turn reads as one, ${standing.length} lines where a prompt would stand carry their time`)

// Lines opened onto what they hold: an agent's report, a command's output, a monitor's event, a goal's spend,
// Mako's words, a setup group, a summary. Each shows its body, and never the provider's sentence the line rewords.
const OPENED = {
  "turn-claude-saved-agent": { shows: "the element tree with positions", hides: 'Agent "' },
  "marker-rate-limited-agents": { shows: "Audit footprints", hides: 'Agent "' },
  "turn-claude-live-agent": { shows: "Typecheck passes everywhere", hides: 'Agent "' },
  "turn-claude-saved-command": { shows: "All checks were successful", hides: "exit code 0" },
  "turn-claude-live-command-failed": { shows: "2 failed | 512 passed", hides: "failed with exit code" },
  "turn-claude-live-monitor": { shows: "conformance: pass", hides: "Monitor event:" },
  "turn-claude-saved-queued": { shows: "514 passed", hides: "exit code 0" },
  "turn-claude-live-monitor-midturn": { shows: "conformance: pass", hides: "Monitor event:" },
  "turn-claude-saved-kept-output": { shows: "Build finished in 4m12s", hides: "exit code 0" },
  "turn-codex-live-goal": { shows: "48,210 tokens used of a 200,000-token budget", hides: "took a turn toward" },
  "turn-grok-saved-finished": { shows: "BG-DONE", hides: "completed (exit code 0)" },
  "turn-grok-saved-subagents": { shows: "context window exceeded", hides: "=== Output ===" },
  "turn-grok-live-subagent": { shows: "CHILD_DONE_GROK_A", hides: 'Subagent "' },
  "turn-devin-saved-agent": { shows: "checks-done", hides: 'Subagent "' },
  "turn-cursor-saved-failed": { shows: "Found 1 error", hides: 'Background command "' },
  "turn-opencode-saved-agent": { shows: "slowest is", hides: 'Subagent "' },
  "turn-cursor-saved-plan": { shows: "Do NOT edit the plan file" },
  "setup-group": { shows: "model_reasoning_summary_format" },
  "marker-compaction": { shows: "fixing variant matching" },
} satisfies Record<string, { shows: string; hides?: string }>
// A line inside a settled turn's fold is drawn once the fold is opened, as a reader opens it.
const exchanges = [...closed.values()].flatMap((section) => [...section.matchAll(/data-exchange="([^"]+)"/g)].map((match) => match[1]!))
for (const exchange of exchanges) for (let part = 0; part < 4; part += 1) setTurnFoldOpen(turnFoldKey(LIVE_ID, exchange, part), true)
const unfolded = cases(false)
const opened = cases(true)
for (const [name, { shows, hides }] of Object.entries<{ shows: string; hides?: string }>(OPENED)) {
  const before = unfolded.get(name)
  const after = opened.get(name)
  assert.ok(before && after, `${name} is a case`)
  assert.match(before, /<button[^>]*data-event-line[^>]*aria-expanded="false"/, `${name}: a line with more to read opens`)
  assert.match(after, /<button[^>]*data-event-line[^>]*aria-expanded="true"/, `${name}: and is drawn open`)
  assert.ok(text(after).includes(shows), `${name}: the opened line shows what it holds ("${shows}"): ${text(after)}`)
  if (hides) assert.ok(!text(after).includes(hides), `${name}: no opened line repeats the provider's sentence ("${hides}"): ${text(after)}`)
}
// MCP servers that need sign-in are said once, with their way in, in the rail and Settings › Integrations: here, nothing.
assert.doesNotMatch(opened.get("setup-sign-in")!, /data-event-line|todoist/, "servers that need sign-in draw no line in the conversation")
console.log(`Event cases: ${Object.keys(OPENED).length} lines open onto what they hold, none repeating the provider's sentence`)

// With Diagnostics' originals on, the seam of a continued turn says why and who, and its words open under it.
setPref("showOriginals", true)
const diagnosed = text(cases(true).get("continued-live-mako")!)
setPref("showOriginals", false)
assert.match(diagnosed, /Mako restarted Claude Code and continued the turn[^]*Continue where you left off/, "with originals on, the seam says why and who, with the words")
console.log("Event cases: with originals on, a continued turn's seam says why and who, its words under it")
