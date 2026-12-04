import assert from "node:assert/strict"
import { MAKO_SERVER_INSTRUCTIONS, primerText } from "@mako/host/contracts/primer"
import { RULES_BUDGET_CHARS } from "@mako/host/contracts/apexes"
import { agentLoad, loadChars } from "../src/lib/agent-load.ts"
import type { McpRegistrySnapshot, SkillRegistrySnapshot } from "../src/lib/types.ts"

// What the next message's agent loads, by the rules a launch reads: one harness loads a skill itself, the other hears it
// in Mako's skills block; a server on Mako's list reaches both; the person's layers are cut to the note's budget.
const provider = (id: "codex" | "claude", label: string, readsUniversalRoot: boolean) => ({ id, label, account: "default", available: true, readsUniversalRoot, readsWorkspace: true })
const skills: SkillRegistrySnapshot = {
  cwd: "/repo", generatedAt: 1,
  skills: [{ id: "s", name: "release", description: "Cut a release", hash: "h", bytes: 40, files: 1, portable: true, origins: [{ provider: "agents", account: "default", scope: "user", provenance: "/home/.agents/skills/release/SKILL.md", hash: "h" }] }],
  providers: [provider("codex", "Codex", true), provider("claude", "Claude", false)],
}
const servers: McpRegistrySnapshot = {
  cwd: "/repo", generatedAt: 1, providers: [],
  servers: [{ id: "m", name: "linear", transport: "http", url: "http://127.0.0.1:9/mcp", envNames: [], headerNames: [], portable: true, origins: [{ provider: "mako", account: "default", scope: "user", provenance: "mcp-servers.json" }] }],
}
const layers = { you: "Be brief.", youFolder: "", folder: "x".repeat(RULES_BUDGET_CHARS + 500), memories: [] }
const read = (harness: string) => agentLoad({ harness, transports: ["stdio", "http", "sse"], skills, servers, layers, folderName: "repo" })

const codex = read("codex")
assert.deepEqual(codex.map((group) => group.title), ["Mako", "Rules", "Skills", "MCP servers"])
assert.deepEqual(codex[0]!.items.map((item) => item.chars), [primerText({ role: "thread", noRecipe: false, computer: true }).length, MAKO_SERVER_INSTRUCTIONS.length])
assert.deepEqual(codex[2]!.items, [{ name: "release", how: "loads it itself", chars: "release".length + "Cut a release".length + 2 }])
assert.deepEqual(read("claude")[2]!.items, [{ name: "release", how: "listed by Mako", chars: "release".length + "Cut a release".length + 2 }], "a skill Claude doesn't load costs its line in Mako's skills block")
assert.deepEqual(codex[3]!.items, [{ name: "linear", how: "on Mako's list" }])
const rules = codex[1]!.items
assert.ok(rules.reduce((sum, item) => sum + (item.chars ?? 0), 0) <= RULES_BUDGET_CHARS, "the rules are what the note carries, within its budget")
assert.ok(rules.some((item) => /cut to fit|left out to fit/.test(item.how)), JSON.stringify(rules.map((item) => item.how)))
assert.equal(loadChars(codex), codex.flatMap((group) => group.items).reduce((sum, item) => sum + (item.chars ?? 0), 0))
assert.deepEqual(agentLoad({ harness: "codex", transports: [], skills: null, servers: null, layers: undefined, folderName: "repo" }).map((group) => group.title), ["Mako"], "before anything is read, Mako's own words")
console.log("Agent load: Mako's words, the rules the note carries, skills by how each harness gets them, and the servers it reaches")
