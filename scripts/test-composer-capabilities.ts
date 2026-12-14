import assert from "node:assert/strict"
import { mentionScorer } from "../src/lib/fuzzy.ts"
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
for (const text of ["@thread:example:id now", "@ctx:123 now", "@title\nmore", "test@example.com now"]) {
  assert.equal(mentionAt(text, text.length), null, "a name never consumes prose after a token, path, newline or address")
}
assert.deepEqual(mentionAt("/", 1), { sigil: "/", query: "", start: 0, end: 1 })
assert.deepEqual(mentionAt("/fro", 4), { sigil: "/", query: "fro", start: 0, end: 4 })
assert.equal(mentionAt("/fro", 2)?.query, "f", "the query ends at the caret")
assert.deepEqual(mentionAt("fix /this", 9), { sigil: "/", query: "this", start: 4, end: 9 }, "a slash mid-sentence opens skills and MCP")
assert.equal(mentionAt("open /tmp/lo", 12), null, "a path opens nothing")
assert.deepEqual(mentionAt("see #12", 7), { sigil: "#", query: "12", start: 4, end: 7 }, "a hash names a numbered thing")
assert.equal(mentionAt("issue#12", 8), null)
// Spaces require ordered word starts in a real local candidate. A parser
// match without any matching rows leaves the composer in charge of Enter.
for (const [text, key] of [
  ["See @ ", "payment retry policy"],
  ["/ ", "review"],
  ["@ src/rail", "src/rail.ts"],
  ["@reports/Q4 ", "reports/q4 plan.md"],
  ["@ reports/Q4 plan", "reports/q4 plan.md"],
  ["@ Payment retry", "payment retry policy"],
  ["@pay ", "payment retry policy"],
  ["@thread row", "src/components/thread-row.tsx"],
  ["@App set", "app setup"],
  ["@Inbox tri", "inbox triage"],
  ["/ fix checks", "fix-checks"],
  ["use /front des", "frontend-design"],
  ["/ update from", "update from main"],
] as const) {
  const active = mentionAt(text, text.length)
  assert.ok(active, text)
  assert.notEqual(mentionScorer(active.query)(key), null, text)
}
for (const text of ["yes / no", "meet @ 5:30", "me@example.com", "https://example.com/team", "hello @Sam, thanks", "a /tmp/repo", "read @ctx:key more", "see @foo  then", "see @foo. done"]) {
  assert.equal(mentionAt(text, text.length), null, text)
}
assert.equal(mentionScorer("src/file.ts now")("src/file.ts"), null)
assert.equal(mentionScorer("unslop now")("unslop"), null)
assert.equal(mentionScorer("name hi")("filename history"), null)
assert.equal(mentionScorer("retry payment")("payment retry"), null)
assert.equal(mentionAt("@one /two", 9)?.sigil, "/")
assert.equal(mentionAt("/one @two", 9)?.sigil, "@")
const middle = "See @ Payment retry, then continue"
const at = mentionAt(middle, middle.indexOf("try,"))
assert.ok(at)
assert.equal(replaceMention(middle, at, "@thread:mock:id").text, "See @thread:mock:id, then continue")
const beforeSpace = mentionAt("@ Build now", 7)
assert.ok(beforeSpace)
assert.equal(replaceMention("@ Build now", beforeSpace, "@thread:mock:id").text, "@thread:mock:id now")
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
const catalog = capabilityCatalog(skillsSnapshot, mcpSnapshot, "claude", CLAUDE)
const browse = catalog.search("")
assert.deepEqual(browse.map((group) => [group.label, group.matches.length, group.total]), [["Skills", 6, 6], ["MCP servers", 5, 5]])
const many: SkillRegistrySnapshot = { ...skillsSnapshot, skills: Array.from({ length: 9 }, (_, at) => skill(`skill-${at}`, [["agents", "user"]])) }
const larger = capabilityCatalog(many, mcpSnapshot, "claude", CLAUDE)
const capped = larger.search("")
assert.deepEqual([capped[0]?.matches.length, capped[0]?.total], [6, 9], "browsing caps the list but reports the whole")
assert.equal(larger.search("skill-8")[0]?.matches[0]?.item.name, "skill-8", "typing reaches past the cap")
assert.equal(catalog.foreign, 1)

const search = catalog.search("docs")
assert.deepEqual(search.map((group) => group.label), ["MCP servers"], "an empty group is dropped")
assert.deepEqual(
  search[0]?.matches.map((match) => match.item.name),
  ["docs"]
)
assert.deepEqual(search[0]?.matches[0]?.indices, [0, 1, 2, 3], "name hits carry glyph positions for highlighting")

const byDescription = catalog.search("notes")
assert.deepEqual(byDescription[0]?.matches.map((match) => [match.item.name, match.indices]), [["docs", []]], "a description hit lists without highlighting")

const skillsFirst: SkillRegistrySnapshot = { ...skillsSnapshot, skills: [...skillsSnapshot.skills, skill("browser-tips", [["agents", "user"]], { description: "Notes on the docs servers" })] }
assert.deepEqual(
  capabilityCatalog(skillsFirst, mcpSnapshot, "claude", CLAUDE).search("docs").map((group) => group.label),
  ["MCP servers", "Skills"],
  "a name hit leads a description hit across groups"
)
assert.deepEqual(
  capabilityCatalog(skillsFirst, mcpSnapshot, "claude", CLAUDE).search("mcp:docs").map((group) => [group.label, group.matches.map((match) => match.item.name)]),
  [["MCP servers", ["docs"]]],
  "an mcp: prefix narrows to servers and matches the remainder"
)
assert.equal(catalog.search(" front design")[0]?.matches[0]?.item.name, "frontend-design")
assert.equal(catalog.search(" mcp:docs")[0]?.matches[0]?.item.name, "docs")
const fuzzyHit = catalog.search("fd")
assert.equal(fuzzyHit[0]?.matches[0]?.item.name, "frontend-design")

assert.deepEqual(capabilityCatalog(null, null, "claude", CLAUDE).search(""), [], "before discovery nothing is known")
assert.equal(catalog.search("zzzz").length, 0)

console.log("composer capabilities ok")
