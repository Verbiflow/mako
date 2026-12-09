import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { readToolRefusals, refusalCode, refusalTallyText, tallyToolRefusals, ToolRefusals, TOOL_REFUSALS_FILE } from "@mako/host/base/tool-refusals"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { sinceSpan } from "../packages/client/src/diagnostics.ts"

/**
 * Each refused or failed `mako` tool call is one line of `tool-refusals.jsonl`: the tool, why, the harness and how many
 * times in a row the conversation's call of that tool had failed, and never what the agent passed. A call that goes
 * after failures is one line more, as recovered. `mako diagnostics refusals` tallies the lines by tool and why.
 */
const SECRET = "hunter2-value-never-kept"
const logs = await mkdtemp(join(tmpdir(), "mako-tool-refusals-"))
let now = Date.parse("2026-12-08T10:00:00Z")
const refusals = new ToolRefusals(logs, () => now)

assert.equal(refusalCode({ isError: true, content: [{ type: "text", text: "refused: overlap\n{\"refused\":\"overlap\"}" }] }), "overlap", "a refusal's code, as every door writes its first line")
assert.equal(refusalCode({ isError: true, content: [{ type: "text", text: "MCP error -32602: Input validation error: Invalid arguments for tool wait" }] }), "invalid-input", "arguments the schema refused")
assert.equal(refusalCode({ isError: true, content: [{ type: "text", text: "No file at /somewhere" }] }), "failed", "any other failure")
assert.equal(refusalCode({ content: [{ type: "text", text: "{\"outcome\":\"armed\"}" }] }), undefined, "an answer that went")

const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server) => {
  server.registerTool("agents_probe", { description: "probe", inputSchema: { mode: z.enum(["ok", "refuse", "throw"]), words: z.string().optional() } }, async ({ mode }) =>
    mode === "ok" ? { content: [{ type: "text", text: "went" }] }
      : mode === "refuse" ? { isError: true, content: [{ type: "text", text: `refused: overlap\n{"refused":"overlap","why":"It overlaps ${SECRET}."}` }] }
        : { isError: true, content: [{ type: "text", text: `It broke on ${SECRET}` }] })
}], undefined, undefined, undefined, undefined, { heard: (call) => refusals.heard(call), harnessOf: (conversation) => conversation === "conversation" ? "claude" : undefined })
try {
  const grant = tools.mint("binding", "conversation")
  let id = 0
  const call = async (args: Record<string, string>) => {
    const response = await fetch(grant.makoUrl!, {
      method: "POST",
      headers: { authorization: `Bearer ${grant.token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "agents_probe", arguments: args } }),
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  await call({ mode: "refuse", words: SECRET })
  now += 1_000
  await call({ mode: "refuse", words: SECRET })
  now += 1_000
  await call({ mode: "ok", words: SECRET })
  now += 1_000
  await call({ mode: "ok" })
  await call({ mode: SECRET })
  await call({ mode: "throw" })
  now += 11 * 60_000
  await call({ mode: "throw" })
} finally {
  tools.close()
}
refusals.heard({ door: "cli", tool: "agents_start", code: "usage" })
refusals.heard({ door: "cli", tool: "agents_start", code: "not a code!" })
await refusals.flush()

const written = await readFile(join(logs, TOOL_REFUSALS_FILE), "utf8")
assert.ok(!written.includes(SECRET), "no argument's value, and no refusal's words, reach the file")
const lines = await readToolRefusals(logs, 0)
assert.deepEqual(lines.map(({ door, tool, code, harness, repeat, recovered }) => ({ door, tool, code, harness, repeat, recovered })), [
  { door: "mcp", tool: "agents_probe", code: "overlap", harness: "claude", repeat: 0, recovered: undefined },
  { door: "mcp", tool: "agents_probe", code: "overlap", harness: "claude", repeat: 1, recovered: undefined },
  { door: "mcp", tool: "agents_probe", code: "overlap", harness: "claude", repeat: 2, recovered: true },
  { door: "mcp", tool: "agents_probe", code: "invalid-input", harness: "claude", repeat: 0, recovered: undefined },
  { door: "mcp", tool: "agents_probe", code: "failed", harness: "claude", repeat: 1, recovered: undefined },
  // Eleven minutes on, the same tool is new work, not a retry.
  { door: "mcp", tool: "agents_probe", code: "failed", harness: "claude", repeat: 0, recovered: undefined },
  { door: "cli", tool: "agents_start", code: "usage", harness: undefined, repeat: 0, recovered: undefined },
], "two refusals and the call that went after them, a schema's refusal, a streak of two, a new streak after a pause, and the command's; a code that isn't a word is dropped")

const tallies = tallyToolRefusals(lines, 0, now)
assert.equal(tallies.refused, 6)
assert.equal(tallies.repeated, 2, "the second refusal and the failure straight after a schema's refusal")
assert.equal(tallies.recovered, 1)
assert.deepEqual(tallies.tallies[0], { tool: "agents_probe", code: "failed", count: 2, repeated: 1, recovered: 0, harnesses: { claude: 2 }, doors: { mcp: 2 } })
assert.match(refusalTallyText(tallies), /6 refused, 2 of them repeats, 1 streaks recovered/)
assert.equal(tallyToolRefusals(await readToolRefusals(logs, now - 60_000), now - 60_000, now).refused, 2, "only the span asked for: the failure after the pause and the command's")
assert.match(refusalTallyText(tallyToolRefusals([], 0, now)), /No mako tool call was refused/)

assert.equal(sinceSpan(undefined), 24 * 3_600_000)
assert.equal(sinceSpan("36h"), 36 * 3_600_000)
assert.equal(sinceSpan("2d"), 48 * 3_600_000)
assert.throws(() => sinceSpan("yesterday"), /hours or days/)

await rm(logs, { recursive: true, force: true })
console.log("tool refusals: each refused mako call is one line with its tool, code, harness and streak, never a value; a call that goes after is recovered; the tally counts them by tool and code")
