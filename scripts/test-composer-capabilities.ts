import assert from "node:assert/strict"
import {
  capabilityToken,
  hasReferences,
  mentionAt,
  replaceMention,
  tokenize,
} from "../src/lib/mentions.ts"
import {
  capabilityCatalog,
  isMakoServerName,
  mcpItems,
  skillItems,
} from "../src/lib/composer-capabilities.ts"
import {
  mcpTransportsFor,
  projectedMcpServers,
  reachableMcpServers,
} from "@mako/host/contracts/mcp-reach"
import type { McpRegistrySnapshot, McpServerRecord, SkillRecord, SkillRegistrySnapshot } from "@mako/host/contracts/mcp-skills-integrations"

/* Tokens ------------------------------------------------------------------ */

assert.deepEqual(tokenize("$unslop please"), [
  { kind: "skill", name: "unslop", raw: "$unslop" },
  { kind: "text", text: " please" },
])
assert.deepEqual(tokenize("use $mcp:example-browser here"), [
  { kind: "text", text: "use " },
  { kind: "mcp", name: "example-browser", raw: "$mcp:example-browser" },
  { kind: "text", text: " here" },
])
assert.deepEqual(
  tokenize("use $grilling, then $mcp:github. Done $5)."),
  [
    { kind: "text", text: "use " },
    { kind: "skill", name: "grilling", raw: "$grilling" },
    { kind: "text", text: ", then " },
    { kind: "mcp", name: "github", raw: "$mcp:github" },
    { kind: "text", text: ". Done " },
    { kind: "skill", name: "5", raw: "$5" },
    { kind: "text", text: ")." },
  ],
  "sentence punctuation after a capability token stays prose"
)
assert.deepEqual(tokenize("costs $."), [{ kind: "text", text: "costs $." }], "a sigil with nothing left after the trim is prose")
assert.deepEqual(tokenize("/frontend-design make it sing"), [
  { kind: "skill", name: "frontend-design", raw: "/frontend-design" },
  { kind: "text", text: " make it sing" },
])
assert.deepEqual(tokenize("/mcp:docs list skills"), [
  { kind: "mcp", name: "docs", raw: "/mcp:docs" },
  { kind: "text", text: " list skills" },
])
assert.deepEqual(tokenize("/frontend-design"), [
  { kind: "skill", name: "frontend-design", raw: "/frontend-design" },
])
assert.deepEqual(
  tokenize("/Users/me/repo/file.ts is broken"),
  [{ kind: "text", text: "/Users/me/repo/file.ts is broken" }],
  "a leading path is prose, not a skill"
)
assert.deepEqual(tokenize("/ alone"), [{ kind: "text", text: "/ alone" }])
assert.deepEqual(
  tokenize("see /unslop later"),
  [{ kind: "text", text: "see " }, { kind: "skill", name: "unslop", raw: "/unslop" }, { kind: "text", text: " later" }],
  "a slash invocation reads anywhere a word starts"
)
assert.deepEqual(
  tokenize("use /mcp:github, then"),
  [{ kind: "text", text: "use " }, { kind: "mcp", name: "github", raw: "/mcp:github" }, { kind: "text", text: ", then" }],
  "an MCP server too, with its sentence punctuation left as prose"
)
assert.deepEqual(
  tokenize("read /tmp/out.log and /Users/me"),
  [{ kind: "text", text: "read /tmp/out.log and /Users/me" }],
  "a path later in a sentence stays a path"
)
assert.deepEqual(tokenize("and/or"), [{ kind: "text", text: "and/or" }], "a slash inside a word starts nothing")
assert.deepEqual(
  tokenize("/unslop later", false),
  [{ kind: "skill", name: "unslop", raw: "/unslop" }, { kind: "text", text: " later" }],
  "a slice that does not start the draft still reads its invocations"
)
assert.deepEqual(tokenize("/unslop @src/a.ts $mcp:x"), [
  { kind: "skill", name: "unslop", raw: "/unslop" },
  { kind: "text", text: " " },
  { kind: "file", path: "src/a.ts", raw: "@src/a.ts" },
  { kind: "text", text: " " },
  { kind: "mcp", name: "x", raw: "$mcp:x" },
])
assert.equal(hasReferences("/unslop"), true)
assert.equal(hasReferences("plain"), false)
assert.equal(hasReferences("$5 budget"), true, "the tokenizer is permissive; chips decide")

assert.equal(capabilityToken("$", "skill", "unslop"), "$unslop")
assert.equal(capabilityToken("/", "skill", "unslop"), "/unslop")
assert.equal(capabilityToken("$", "mcp", "docs"), "$mcp:docs")
assert.equal(capabilityToken("/", "mcp", "docs"), "/mcp:docs")

/* Mentions at the caret --------------------------------------------------- */

assert.deepEqual(mentionAt("See @New name", 13), { sigil: "@", query: "New name", start: 4, end: 13 })
for (const query of ["Node.js review", "v1.2 launch", "Build #2422"]) {
  assert.deepEqual(mentionAt("@" + query, query.length + 1), { sigil: "@", query, start: 0, end: query.length + 1 })
}
for (const text of ["@thread:example:id now", "@ctx:123 now", "@src/file.ts now", "@title\nmore", "test@example.com now"]) {
  assert.equal(mentionAt(text, text.length), null, "a name never consumes prose after a token, path, newline or address")
}
assert.deepEqual(mentionAt("/", 1), { sigil: "/", query: "", start: 0, end: 1 })
assert.deepEqual(mentionAt("/fro", 4), { sigil: "/", query: "fro", start: 0, end: 4 })
assert.equal(mentionAt("/fro", 2)?.query, "f", "the query ends at the caret")
assert.deepEqual(mentionAt("fix /this", 9), { sigil: "/", query: "this", start: 4, end: 9 }, "a slash mid-sentence opens skills and MCP")
assert.equal(mentionAt("open /tmp/lo", 12), null, "a path opens nothing")
assert.deepEqual(mentionAt("see #12", 7), { sigil: "#", query: "12", start: 4, end: 7 }, "a hash names a numbered thing")
assert.equal(mentionAt("issue#12", 8), null)
assert.equal(mentionAt("/unslop now", 11), null, "after the token the menu is closed")
assert.equal(mentionAt("do $uns", 7), null, "a dollar opens nothing now; it still reads in old drafts")
assert.equal(mentionAt("cost$5", 6), null, "a sigil needs a word boundary")
assert.deepEqual(replaceMention("/fro", { sigil: "/", query: "fro", start: 0, end: 4 }, "/frontend-design"), {
  text: "/frontend-design ",
  caret: 17,
})

/* Reach ------------------------------------------------------------------- */

function server(
  name: string,
  origins: Array<[provider: string, scope: McpServerRecord["origins"][number]["scope"]]>,
  extra: Partial<McpServerRecord> = {}
): McpServerRecord {
  return {
    id: name,
    name,
    transport: "stdio",
    command: "npx",
    args: ["-y", name],
    envNames: [],
    headerNames: [],
    portable: true,
    origins: origins.map(([provider, scope]) => ({
      provider,
      account: "default",
      scope,
      provenance: `${provider}:${scope}`,
    })),
    ...extra,
  }
}

const mcpSnapshot: McpRegistrySnapshot = {
  cwd: "/repo",
  generatedAt: 0,
  providers: [],
  servers: [
    server("docs", [["claude", "user"]], { command: "uvx", args: ["notes-server"] }),
    server("everywhere", [["mako", "user"]]),
    server("github", [["codex", "user"]]),
    server("linear", [["claude", "workspace"]]),
    server("secretive", [["codex", "user"]], { portable: false }),
    server("drifted", [["codex", "user"], ["claude", "user"]], { conflict: "drift" }),
    server("gone", [["claude", "user"]], { availability: "unavailable" }),
    server("events", [["cursor", "user"]], { transport: "sse", url: "https://events.example/sse" }),
  ],
}

const projectedForClaude = projectedMcpServers(mcpSnapshot, "claude", ["stdio", "http"]).map((entry) => entry.name)
assert.deepEqual(
  projectedForClaude,
  ["everywhere", "github"],
  "projection adds other providers' portable servers and Mako's own list"
)
const reachableForClaude = reachableMcpServers(mcpSnapshot, "claude", ["stdio", "http"]).map((entry) => entry.name)
assert.deepEqual(
  reachableForClaude,
  ["docs", "everywhere", "github", "linear", "drifted"],
  "reach is the provider's own servers plus the projection"
)
assert.ok(!reachableForClaude.includes("gone"), "an unavailable native server is not reachable")
assert.ok(!reachableForClaude.includes("secretive"), "a non-portable server never crosses providers")
assert.ok(!reachableForClaude.includes("events"), "a transport the provider cannot open is skipped")
assert.ok(
  reachableMcpServers(mcpSnapshot, "cursor", ["stdio", "http", "sse"]).map((entry) => entry.name).includes("events"),
  "the provider's own sse server reaches it"
)
assert.deepEqual(
  projectedMcpServers(mcpSnapshot, "codex", ["stdio", "http"]).map((entry) => entry.name),
  ["docs", "everywhere", "linear"],
  "codex loads github and secretive natively, so neither is projected twice"
)

/* Catalog ----------------------------------------------------------------- */

function skill(name: string, origins: Array<[provider: string, scope: "user" | "workspace"]>, extra: Partial<SkillRecord> = {}): SkillRecord {
  return {
    id: name,
    name,
    description: `${name} description`,
    hash: name,
    bytes: 1,
    files: 1,
    portable: true,
    origins: origins.map(([provider, scope]) => ({ provider, account: "default", scope, provenance: `${provider}:${scope}/${name}`, hash: name })),
    ...extra,
  }
}

const skillsSnapshot: SkillRegistrySnapshot = {
  cwd: "/repo",
  generatedAt: 0,
  providers: [],
  skills: [
    skill("apple-design", [["agents", "user"], ["claude", "user"]]),
    skill("blast-radius", [["claude", "user"], ["codex", "user"]]),
    skill("frontend-design", [["agents", "user"]]),
    skill("hyperframes", [["cursor", "user"]]),
    skill("repo-only", [["claude", "workspace"]]),
    skill("broken", [["claude", "user"]], { portable: false, blockReason: "contains symbolic links" }),
  ],
}

const claudeSkills = skillItems(skillsSnapshot, "claude")
assert.deepEqual(
  claudeSkills.items.map((item) => [item.name, item.delivery?.kind, item.from ?? null, item.badge ?? null, item.blocked ?? null]),
  [
    ["apple-design", "native", null, null, null],
    ["blast-radius", "native", null, null, null],
    ["repo-only", "native", null, "project", null],
    ["broken", "native", null, null, "contains symbolic links"],
    ["frontend-design", "handover", "agents", null, null],
    ["hyperframes", "handover", "cursor", null, null],
  ],
  "own skills lead; universal and foreign copies are handed over, each naming its source"
)
assert.equal(claudeSkills.foreign, 1, "only another provider's skill counts as foreign; the universal root is nobody's")
assert.deepEqual(
  skillItems(skillsSnapshot, "grok").items.map((item) => [item.name, item.delivery?.kind]),
  [
    ["apple-design", "handover"],
    ["blast-radius", "handover"],
    ["frontend-design", "handover"],
    ["hyperframes", "handover"],
    ["repo-only", "handover"],
    ["broken", "handover"],
  ],
  "a provider with no roots is offered everything, all of it handed over"
)
const universalReader: SkillRegistrySnapshot = {
  ...skillsSnapshot,
  providers: [{ id: "grok", label: "Grok", account: "default", available: true, readsUniversalRoot: true, readsWorkspace: true }],
}
assert.deepEqual(
  skillItems(universalReader, "grok").items.filter((item) => item.delivery?.kind === "native").map((item) => item.name),
  ["apple-design", "frontend-design"],
  "a provider verified to read .agents/skills loads those itself"
)
const repoOnlyDelivery = skillItems(skillsSnapshot, "cursor").items.find((item) => item.name === "repo-only")?.delivery
assert.equal(repoOnlyDelivery?.kind, "handover")
assert.equal(repoOnlyDelivery.path, "claude:workspace/repo-only", "a handover prefers the project copy")
assert.equal(
  skillItems(skillsSnapshot, "codex").items.find((item) => item.name === "apple-design")?.from,
  "agents",
  "a handover prefers the universal copy over another provider's"
)
const manual: SkillRegistrySnapshot = { ...skillsSnapshot, skills: [skill("wait-what", [["agents", "user"]], { manual: true })] }
assert.equal(skillItems(manual, "cursor").items[0]?.badge, "manual", "a skill only the user may invoke says so")

assert.deepEqual(mcpTransportsFor("sdk"), ["stdio", "http"])
assert.deepEqual(mcpTransportsFor("app-server"), ["stdio", "http"])
assert.deepEqual(mcpTransportsFor("acp"), ["stdio", "http", "sse"])
assert.deepEqual(mcpTransportsFor(undefined), ["stdio", "http", "sse"], "unknown drivers read permissively")

const claudeServers = mcpItems(mcpSnapshot, "claude", mcpTransportsFor("sdk"))
assert.deepEqual(
  claudeServers.map((item) => [item.name, item.builtIn, item.badge ?? null, item.from ?? null]),
  [
    ["everywhere", true, null, null],
    ["docs", false, null, null],
    ["drifted", false, null, null],
    ["github", false, null, "codex"],
    ["linear", false, "project", null],
  ],
  "Mako's own list first, wearing the fin; then alphabetical, each naming another provider's copy"
)
assert.equal(claudeServers.find((item) => item.name === "docs")?.description, "uvx notes-server")
assert.equal(claudeServers.find((item) => item.name === "github")?.description, "npx -y github")
assert.ok(isMakoServerName("mako-computer") && isMakoServerName("mako"), "a chip naming either per-conversation server reads as built in")
assert.ok(!isMakoServerName("mako-conversations") && !isMakoServerName("mako-control"), "retired Mako server names are nobody's now")
assert.ok(!isMakoServerName("github"))

const CLAUDE = mcpTransportsFor("sdk")
assert.ok(
  mcpItems(mcpSnapshot, "cursor", mcpTransportsFor("acp")).some((item) => item.name === "events" && item.from === "cursor") === false,
  "a provider's own server carries no provenance"
)
assert.ok(mcpItems(mcpSnapshot, "grok", mcpTransportsFor("acp")).some((item) => item.name === "events" && item.from === "cursor"))
const browse = capabilityCatalog(skillsSnapshot, mcpSnapshot, "claude", CLAUDE, "")
assert.deepEqual(browse.groups.map((group) => [group.label, group.matches.length, group.total]), [["Skills", 6, 6], ["MCP servers", 5, 5]])
const many: SkillRegistrySnapshot = { ...skillsSnapshot, skills: Array.from({ length: 9 }, (_, at) => skill(`skill-${at}`, [["agents", "user"]])) }
const capped = capabilityCatalog(many, mcpSnapshot, "claude", CLAUDE, "")
assert.deepEqual([capped.groups[0]?.matches.length, capped.groups[0]?.total], [6, 9], "browsing caps the list but reports the whole")
assert.equal(capabilityCatalog(many, mcpSnapshot, "claude", CLAUDE, "skill-8").groups[0]?.matches[0]?.item.name, "skill-8", "typing reaches past the cap")
assert.equal(browse.foreign, 1)

const search = capabilityCatalog(skillsSnapshot, mcpSnapshot, "claude", CLAUDE, "docs")
assert.deepEqual(search.groups.map((group) => group.label), ["MCP servers"], "an empty group is dropped")
assert.deepEqual(
  search.groups[0]?.matches.map((match) => match.item.name),
  ["docs"]
)
assert.deepEqual(search.groups[0]?.matches[0]?.indices, [0, 1, 2, 3], "name hits carry glyph positions for highlighting")

const byDescription = capabilityCatalog(skillsSnapshot, mcpSnapshot, "claude", CLAUDE, "notes")
assert.deepEqual(byDescription.groups[0]?.matches.map((match) => [match.item.name, match.indices]), [["docs", []]], "a description hit lists without highlighting")

const skillsFirst: SkillRegistrySnapshot = { ...skillsSnapshot, skills: [...skillsSnapshot.skills, skill("browser-tips", [["agents", "user"]], { description: "Notes on the docs servers" })] }
assert.deepEqual(
  capabilityCatalog(skillsFirst, mcpSnapshot, "claude", CLAUDE, "docs").groups.map((group) => group.label),
  ["MCP servers", "Skills"],
  "a name hit leads a description hit across groups"
)
assert.deepEqual(
  capabilityCatalog(skillsFirst, mcpSnapshot, "claude", CLAUDE, "mcp:docs").groups.map((group) => [group.label, group.matches.map((match) => match.item.name)]),
  [["MCP servers", ["docs"]]],
  "an mcp: prefix narrows to servers and matches the remainder"
)
const fuzzyHit = capabilityCatalog(skillsSnapshot, mcpSnapshot, "claude", CLAUDE, "fd")
assert.equal(fuzzyHit.groups[0]?.matches[0]?.item.name, "frontend-design")

assert.deepEqual(capabilityCatalog(null, null, "claude", CLAUDE, "").groups, [], "before discovery nothing is known")
assert.equal(capabilityCatalog(skillsSnapshot, mcpSnapshot, "claude", CLAUDE, "zzzz").groups.length, 0)

console.log("composer capabilities ok")
