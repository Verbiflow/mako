import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { damerau, matchField, parseQuery, prepare, TIER } from "../src/lib/palette-rank"
import { fieldsOf, searchPalette, flatRows, type PaletteCategory, type PaletteItem, type PaletteSection } from "../src/components/palette/palette-search"
import { memoryBoost, rememberPick, resetPaletteMemory } from "../src/state/palette-memory"
import { settingsItems, type SettingsEntry } from "../src/components/palette/settings-items"
import { settingAnchor } from "../src/lib/setting-anchor"
import { nextCategory, paletteKeyStep, paletteShowStep, stopsDefault, withPaletteExtras, type PaletteExtrasContext } from "../src/lib/palette-steps"

/*
 * The palette's ranking, on rows shaped like a real window's: the desk's commands, Settings' sections, a few
 * projects, and Threads with the titles people give them. Each case is a query someone types and what they meant;
 * then 5,000 Threads, timed.
 */

const NOW = Date.parse("2026-11-28T12:00:00Z")
const HOUR = 3_600_000

function command(id: string, title: string, keywords?: string, suggested?: number): PaletteItem {
  return { id: `command:${id}`, group: "actions", title, fields: fieldsOf(title, keywords), primary: 1, icon: { kind: "glyph", name: "action" }, ...(suggested !== undefined && { suggested }), run: () => {} }
}
function setting(id: string, title: string, keywords: string[]): PaletteItem {
  return { id: `settings:${id}`, group: "settings", title, fields: fieldsOf(title, ...keywords), primary: 1, icon: { kind: "glyph", name: "setting" }, queryOnly: true, run: () => {} }
}
function thread(id: string, title: string, project: string, harness: string, ageHours: number, extra: Partial<PaletteItem> = {}): PaletteItem {
  return { id: `thread:${id}`, group: "threads", title, fields: fieldsOf(title, project, harness), primary: 1, meta: `${project} · ${harness}`, at: NOW - ageHours * HOUR, icon: { kind: "thread", harness, state: "idle" }, project: `/Users/you/${project}`, run: () => {}, ...extra }
}
function model(name: string, provider: string): PaletteItem {
  return { id: `model:${provider}/${name}`, group: "models", title: name, fields: fieldsOf(name, provider), primary: 1, icon: { kind: "glyph", name: "model" }, queryOnly: true, run: () => {} }
}
function project(name: string, ageHours: number): PaletteItem {
  return { id: `project:/Users/you/${name}`, group: "projects", title: name, fields: fieldsOf(name, `/Users/you/${name}`), primary: 1, at: NOW - ageHours * HOUR, icon: { kind: "glyph", name: "project" }, project: `/Users/you/${name}`, scope: { kind: "project", path: `/Users/you/${name}`, name }, run: () => {} }
}

const COMMANDS = [
  command("session.new", "New thread", "start create", 0),
  command("apex.new", "New Apex", "lead orchestrate team owner area", 1),
  command("workspace.open", "Open project…", "project folder open clone github repository", 2),
  command("model.pick", "Switch model…", undefined, 3),
  command("view.search", "Search everything…", undefined, 4),
  command("attention.next", "Open the Inbox", "inbox needs you approvals questions next attention", 5),
  command("view.automations", "Automations", "automation schedule cron trigger recurring run proposal", 6),
  command("view.toggle-rail", "Toggle the session list"),
  command("view.toggle-companion", "Toggle the right sidebar"),
  command("view.toggle-theme", "Toggle light and dark"),
  command("view.terminal", "Toggle terminal dock"),
  command("tab.close", "Close active tab"),
  command("app.restart", "Restart Mako", "relaunch reload engine rebuild host"),
  command("view.reset-zoom", "Reset zoom"),
  command("session.compact", "Compact the conversation"),
]
const SETTINGS = [
  setting("appearance", "Appearance", ["theme", "dark", "light", "auto", "system", "color"]),
  setting("agents", "Agents", ["harness", "sign in", "claude", "codex", "cursor"]),
  setting("keyboard", "Keyboard shortcuts", ["keys", "bindings", "chord"]),
  setting("git", "Git", ["commit", "messages", "branch", "pull requests"]),
  setting("notifications", "Notifications", ["sound", "badge", "quiet"]),
]
const MODELS = [model("Claude Opus 5.5", "anthropic"), model("GPT-6 Sol", "openai"), model("Grok 5", "xai"), model("Composer 2", "cursor")]
const PROJECTS = [project("mako", 1), project("api", 30), project("site", 200)]
const THREADS = [
  thread("disk", "Where the disk space went", "makomono", "claude", 3, { urgency: 1, icon: { kind: "thread", harness: "claude", state: "working" } }),
  thread("oneleet", "I investigated Oneleet's SOC 2 findings", "flage", "codex", 26),
  thread("inbox", "Inbox redesign: rows, density, keyboard", "mako", "claude", 0.2),
  thread("apikeys", "API keys rotation for the gateway", "site", "codex", 50),
  thread("api-misc", "Fix flaky test in auth middleware", "api", "cursor", 1),
  thread("settings-crash", "Settings crashes when ⌘K pressed", "mako", "claude", 0.5, { urgency: 0, icon: { kind: "thread", harness: "claude", state: "needs" } }),
  thread("newthread", "New thread ideas for onboarding", "mako", "grok", 400),
  thread("cafe", "Café menu scraper", "site", "opencode", 72),
  thread("palette-old", "Command palette ranking notes", "mako", "claude", 900),
  thread("palette-new", "Command palette ranking", "mako", "codex", 2),
]
const ITEMS: PaletteItem[] = [...THREADS, ...PROJECTS, ...COMMANDS, ...SETTINGS, ...MODELS]

function search(query: string, category: PaletteCategory = "all", items: readonly PaletteItem[] = ITEMS): PaletteSection[] {
  return searchPalette({ items, query, category, now: NOW, boost: memoryBoost })
}
function ids(query: string, category: PaletteCategory = "all"): string[] {
  return flatRows(search(query, category)).map((row) => row.item.id)
}
function first(query: string, category: PaletteCategory = "all"): string | undefined {
  return ids(query, category)[0]
}
function groups(query: string): string[] {
  return search(query).map((section) => section.group)
}

// Tiers: exact over prefix over a word over a substring over scattered letters over a typo.
{
  const field = prepare("Toggle light and dark")
  assert.equal(matchField(parseQuery("toggle light and dark"), field, true)?.tier, TIER.exact)
  assert.equal(matchField(parseQuery("togg"), field, true)?.tier, TIER.prefix)
  assert.equal(matchField(parseQuery("light"), field, true)?.tier, TIER.word)
  assert.equal(matchField(parseQuery("ight"), field, true)?.tier, TIER.substring)
  assert.equal(matchField(parseQuery("tld"), field, true)?.tier, TIER.fuzzy)
  assert.equal(matchField(parseQuery("toglle"), field, true)?.tier, TIER.typo)
  assert.equal(matchField(parseQuery("ight"), field, false), null, "a secondary field never matches inside a word")
  assert.deepEqual(matchField(parseQuery("light toggle"), field, true)?.indices, [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11], "words in any order light where each starts")
  assert.deepEqual(matchField(parseQuery("nt"), prepare("New thread"), true)?.indices, [0, 4], "scattered letters prefer word starts")
  assert.equal(matchField(parseQuery("cafe"), prepare("Café menu scraper"), true)?.tier, TIER.prefix, "accents fold")
  assert.equal(matchField(parseQuery("zzz"), field, true), null)
  assert.equal(damerau("setings", "settings", 1), 1)
  assert.equal(damerau("abcdef", "badcfe", 1), 2, "beyond the limit stops early")
  console.log("PASS: tiers, word order, word-start letters, accents, typos")
}

// What people type, and what they meant.
assert.equal(first("new thread"), "command:session.new", "New thread, the command, before a Thread titled New thread ideas")
assert.ok(ids("new thread").includes("thread:newthread"), "and that Thread is still found")
assert.equal(first("disk"), "thread:disk", "disk finds the Thread about the disk")
assert.equal(first("inbox"), "thread:inbox", "inbox: the Thread titled Inbox… starts with it, the command has it as a word")
assert.ok(ids("inbox").indexOf("command:attention.next") < 4, "Open the Inbox is near the top")
assert.equal(first("theme"), "settings:appearance", "theme finds Appearance by what it's known by")
assert.equal(first("setings", "actions"), undefined, "no section is called setings")
assert.equal(first("keyboard"), "settings:keyboard")
assert.equal(first("light toggle"), "command:view.toggle-theme", "words in either order")
assert.equal(first("opus"), "model:anthropic/Claude Opus 5.5", "a model by a word of its name")
assert.ok(!ids("model").some((id) => id.startsWith("model:")), "the section's label is never searched: model doesn't list every model")
assert.ok(ids("model").includes("command:model.pick"), "but Switch model… matches it")
assert.equal(first("cafe"), "thread:cafe", "accents fold")
assert.equal(first("restrat"), "command:app.restart", "a slip of the fingers (one transposition) still finds Restart")
console.log("PASS: commands, Threads, settings and models by what people type")

// A setting by its own name or a word for it, opening its section at its row; its section still found by the section's words.
{
  const sections: SettingsEntry[] = [
    { id: "appearance", title: "Appearance", group: "App", keywords: ["theme", "dark", "light"], rows: [{ title: "Theme", keywords: ["dark", "light", "system"] }] },
    { id: "transcript", title: "Conversation", group: "App", keywords: ["transcript", "steer"], rows: [
      { title: "Enter steers a running turn", keywords: ["queue"] },
      { title: "Keep this Mac awake while agents work", anchor: "keep-awake", keywords: ["sleep", "caffeinate"] },
      { title: "Try to stay awake with the lid closed", keywords: ["lid", "clamshell"] },
      { title: "Show reasoning", keywords: ["thinking"] },
    ] },
  ]
  const items = settingsItems(sections)
  const top = (query: string) => flatRows(search(query, "all", items))[0]?.item
  assert.equal(top("show reasoning")?.id, "settings:transcript#show-reasoning", "a setting by its own name")
  assert.equal(top("thinking")?.id, "settings:transcript#show-reasoning", "and by a word people use for it")
  assert.equal(top("caffeinate")?.id, "settings:transcript#keep-awake", "a row whose name changes lands on its own anchor")
  assert.equal(top("clamshell")?.id, "settings:transcript#try-to-stay-awake-with-the-lid-closed", "the anchor is its name's")
  assert.equal(top("conversation")?.id, "settings:transcript", "the section by its own name")
  assert.equal(top("show reasoning")?.meta, "Settings › Conversation", "the row says where it is")
  assert.ok(items.every((item) => item.queryOnly), "settings wait for a query")
  assert.equal(settingAnchor("Fins' data"), "fins-data")
  assert.equal(settingAnchor("Remove a worktree when its Thread is archived, once its work has landed"), "remove-a-worktree-when-its-thread-is-archived-once-its-work-has-landed")
  console.log("PASS: a setting by its name or its words, at its own anchor")
}

// A project's name is a Thread's secondary field: it never outranks a Thread titled with the word.
{
  const order = ids("api")
  assert.ok(order.indexOf("thread:apikeys") < order.indexOf("thread:api-misc"), `API keys… (title) before a Thread only filed under api: ${order.join(", ")}`)
  assert.equal(search("api").find((section) => section.group === "projects")?.rows[0]?.item.id, "project:/Users/you/api", "the project itself is listed")
}
// Recency orders rows within a tier, never across one.
{
  const order = ids("command palette ranking")
  assert.equal(order[0], "thread:palette-new", "the exact title, recent, first")
  const both = ids("palette ranking")
  assert.ok(both.indexOf("thread:palette-new") < both.indexOf("thread:palette-old"), "the newer of two equal matches first")
  const old = thread("old-exact", "Gateway", "site", "codex", 5000)
  const fresh = thread("fresh-sub", "The new gateway service", "site", "codex", 0.1)
  const ranked = flatRows(search("gateway", "threads", [old, fresh])).map((row) => row.item.id)
  assert.deepEqual(ranked, ["thread:old-exact", "thread:fresh-sub"], "an exact title from months ago beats a word in a title from minutes ago")
}
console.log("PASS: secondary fields count half, recency orders within a tier only")

// What was picked for a query comes first for it, and for three letters or more of it, next time.
{
  resetPaletteMemory()
  const before = ids("pal ran")
  assert.equal(before[0], "thread:palette-new")
  rememberPick("thread:palette-old", "pal ran", NOW - HOUR)
  assert.equal(memoryBoost("thread:palette-old", "pal ran", NOW), Math.min(1, 0.5 + 0.2), "a pick an hour ago: .5 for the query, .2 for the open")
  const after = searchPalette({ items: ITEMS, query: "pal ran", category: "all", now: NOW, boost: (id, query) => memoryBoost(id, query, NOW) })
  assert.equal(flatRows(after)[0]?.item.id, "thread:palette-old", "picked for this query, it leads")
  assert.equal(memoryBoost("thread:palette-old", "pal", NOW) >= 0.5, true, "three letters of the query count")
  assert.ok(memoryBoost("thread:palette-old", "pa", NOW) < 0.5, "two letters don't")
  resetPaletteMemory()
}
console.log("PASS: picks lift a row for its query, opens lift it a little")

// Nothing typed: what needs you, then the Recent Threads by state then time, then the suggested actions in order.
{
  const empty = search("")
  assert.deepEqual(empty.map((section) => section.group).slice(0, 3), ["threads", "actions", "projects"])
  const recent = empty.find((section) => section.group === "threads")?.rows.map((row) => row.item.id) ?? []
  assert.deepEqual(recent.slice(0, 3), ["thread:settings-crash", "thread:disk", "thread:inbox"], "needs you, then working, then the newest")
  assert.equal(recent.length, 6, "six recent Threads")
  const actions = empty.find((section) => section.group === "actions")?.rows.map((row) => row.item.id) ?? []
  assert.deepEqual(actions.slice(0, 4), ["command:session.new", "command:apex.new", "command:workspace.open", "command:model.pick"])
  assert.ok(!empty.some((section) => section.group === "settings" || section.group === "models"), "settings and models wait for a query")
  assert.deepEqual(groups("").includes("threads"), true)
}
console.log("PASS: with nothing typed, needs you and working Threads lead, then suggested actions")

// Prefixes and tabs narrow; under All each group shows a few, its tab the rest.
{
  assert.ok(ids(">toggle").every((id) => id.startsWith("command:") || id.startsWith("settings:") || id.startsWith("model:")), "> is actions")
  assert.ok(ids("@mako").every((id) => id.startsWith("thread:")), "@ is Threads")
  assert.ok(ids("toggle", "threads").every((id) => id.startsWith("thread:")))
  const many = Array.from({ length: 30 }, (_, index) => thread(`bulk-${index}`, `Gateway retries part ${index}`, "site", "codex", index))
  const crowd = [...many, command("gateway.open", "Open the gateway logs"), setting("gateway", "Gateway", ["gateway"]), project("gateway", 5)]
  const all = searchPalette({ items: crowd, query: "gateway", category: "all", now: NOW })
  const listed = all.find((section) => section.group === "threads")
  assert.equal(listed?.rows.length, 8, "eight Threads under All beside other groups")
  assert.equal(listed?.more, 22, "and how many more")
  assert.equal(searchPalette({ items: many, query: "gateway", category: "all", now: NOW })[0]?.rows.length, 12, "twelve when Threads are all that matched")
  assert.equal(searchPalette({ items: many, query: "gateway", category: "threads", now: NOW })[0]?.rows.length, 30, "all of them in Threads")
  const large = Array.from({ length: 127 }, (_, i) => thread(`review-${i}`, "Review", "site", "codex", i))
  for (const [pages, count] of [[0, 60], [1, 120], [2, 127]] as const) {
    const [page] = searchPalette({ items: large, query: "review", category: "threads", now: NOW, pages: { threads: pages } })
    assert.equal(page?.rows.length, count)
    assert.equal(page?.more, 127 - count)
  }
  const scoped = searchPalette({ items: ITEMS, query: "", category: "all", scope: { kind: "project", path: "/Users/you/mako", name: "mako" }, now: NOW })
  assert.ok(flatRows(scoped).every((row) => row.item.project === "/Users/you/mako"), "a project's scope lists only its rows")
}
console.log("PASS: > and @ narrow, tabs show every match, a project scope holds its rows")

// Typing a word letter by letter: once a group shows, it doesn't trade places with another, and rows shown keep their order.
{
  const steps = ["c", "co", "com", "comm", "comma", "comman", "command"]
  let previous: string[] | undefined
  let previousGroups: string[] | undefined
  for (const step of steps) {
    const order = ids(step).filter((id) => id.startsWith("thread:palette"))
    if (previous && previous.length === order.length) assert.deepEqual(order, previous, `the palette Threads keep their order at "${step}"`)
    const shown = groups(step)
    if (previousGroups && step.length >= 4) assert.deepEqual(shown.filter((group) => previousGroups?.includes(group)), previousGroups.filter((group) => shown.includes(group)), `groups keep their order at "${step}"`)
    previous = order
    previousGroups = shown
  }
}
console.log("PASS: rows and groups hold their places as a word is typed")

// The palette's keys (`palette-steps.ts`): ⌘K toggles it, ⌘P switches to Files keeping what's typed, closed it opens
// empty; while open every key is its own, Escape backs out of a scope and then closes it alone.
{
  const closed = { open: false, category: "all" as const }
  assert.deepEqual(paletteShowStep(closed, {}, "all"), { kind: "show", category: "all", scope: undefined, fresh: true, clearQuery: false }, "⌘K opens it, empty")
  assert.deepEqual(paletteShowStep({ open: true, category: "all" }, {}, "all"), { kind: "close" }, "⌘K while it's open closes it")
  assert.deepEqual(paletteShowStep({ open: true, category: "all" }, {}, "files"), { kind: "show", category: "files", scope: undefined, fresh: false, clearQuery: false }, "⌘P switches to Files, keeping what's typed")
  assert.deepEqual(paletteShowStep({ open: true, category: "files" }, {}, "all"), { kind: "show", category: "all", scope: undefined, fresh: false, clearQuery: false }, "⌘K switches back")
  assert.deepEqual(paletteShowStep({ open: true, category: "all" }, { scope: { kind: "models" } }, "all"), { kind: "show", category: "all", scope: { kind: "models" }, fresh: false, clearQuery: true }, "⌘⇧M goes straight into the models, from an empty field")
  assert.deepEqual(paletteShowStep(closed, { category: "threads" }, "all"), { kind: "show", category: "threads", scope: undefined, fresh: true, clearQuery: false }, "a tab asked for")

  const plain = { key: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }
  const at = { empty: false, caretAtEnd: true, scoped: false, rowScopes: false, active: true }
  const step = (key: string, state: Partial<typeof at> = {}, modifiers: Partial<typeof plain> = {}, command?: string) => paletteKeyStep({ ...plain, ...modifiers, key }, { ...at, ...state }, command)
  // Every key that isn't a desk command's chord is the palette's: none reaches the page underneath.
  for (const key of ["z", "q", "x", "ArrowDown", "ArrowUp", "Tab", "Escape", "Enter", "Backspace", "@"]) assert.ok(step(key) !== "chord" && step(key) !== "close-for-chord", `${key} is the palette's alone`)
  assert.deepEqual(step("z"), { kind: "typed" }, "letters go to its field")
  assert.deepEqual(step("Escape"), { kind: "close" }, "Escape closes it, and nothing under it")
  assert.deepEqual(step("Escape", { scoped: true }), { kind: "leave-scope" }, "in a project, Escape backs out first")
  assert.deepEqual(step("ArrowDown"), { kind: "move", by: 1 })
  assert.deepEqual(step("n", {}, { ctrlKey: true }), { kind: "move", by: 1 })
  assert.deepEqual(step("ArrowUp"), { kind: "move", by: -1 })
  assert.deepEqual(step("Enter"), { kind: "run", alternate: false })
  assert.deepEqual(step("Enter", {}, { metaKey: true }), { kind: "run", alternate: true }, "⌘↩ runs a row's alternate")
  assert.deepEqual(step("Enter", { active: false }), { kind: "nothing" })
  assert.deepEqual(step("Tab", { rowScopes: true }), { kind: "enter-scope" }, "Tab looks inside a project")
  assert.deepEqual(step("Tab"), { kind: "nothing" }, "and on any other row keeps the caret in the field")
  assert.deepEqual(step("ArrowRight", { rowScopes: true }), { kind: "enter-scope" })
  assert.deepEqual(step("ArrowRight", { empty: true, caretAtEnd: true }), { kind: "tab", by: 1 }, "→ with nothing typed moves along the tabs")
  assert.deepEqual(step("ArrowLeft", { empty: true }), { kind: "tab", by: -1 })
  assert.deepEqual(step("ArrowLeft", { empty: true, scoped: true }), { kind: "leave-scope" })
  assert.deepEqual(step("ArrowRight", { empty: false, caretAtEnd: false }), { kind: "typed" }, "with words typed, ← and → move the caret")
  assert.deepEqual(step("Backspace", { empty: true, scoped: true }), { kind: "leave-scope" })
  assert.equal(stopsDefault({ kind: "typed" }), false)
  assert.equal(stopsDefault({ kind: "nothing" }), true)
  assert.equal(step("k", {}, { metaKey: true }, "view.command-palette"), "chord", "⌘K goes to its command, which closes it")
  assert.equal(step("p", {}, { metaKey: true }, "view.quick-open"), "chord", "⌘P to its, which switches to Files")
  assert.equal(step("m", {}, { metaKey: true, shiftKey: true }, "model.pick"), "chord")
  assert.equal(step("b", {}, { metaKey: true }, "view.toggle-rail"), "close-for-chord", "any other command's chord closes it and runs")
  assert.equal(nextCategory("all", 1), "threads")
  assert.equal(nextCategory("all", -1), "files", "the tabs wrap round")

  // The palette's own rows: an address is Open project's, first; the words search every conversation, last; nothing
  // found makes them a new Thread.
  const made = (id: string) => (raw: string): PaletteItem => ({ ...command(id, raw), id: `${id}:typed` })
  const rows = { openProject: made("open-project"), searchConversations: made("search"), newThread: made("new-thread") }
  const context: Omit<PaletteExtrasContext, "raw"> = { prefix: undefined, category: "all", scope: undefined, canChooseFolder: true, canSearchConversations: true }
  const extras = (query: string, more: Partial<typeof context> = {}) => flatRows(withPaletteExtras(search(query), { ...context, raw: query.trim(), ...more }, rows)).map((row) => row.item.id)
  assert.equal(extras("toggle").at(-1), "search:typed", "the last row searches every conversation for the words")
  assert.equal(extras("~/code")[0], "open-project:typed", "a path is a project to open")
  assert.ok(!extras("~/code", { canChooseFolder: false }).includes("open-project:typed"), "where the window can't open a folder, no")
  assert.deepEqual(extras("qqzzxx unfindable"), ["search:typed", "new-thread:typed"], "nothing found offers a new Thread with the words")
  assert.deepEqual(extras("qqzzxx unfindable", { category: "files" }), [], "Files makes nothing of the words")
  assert.ok(!extras("t").includes("search:typed"), "one letter searches no conversation")

  // While open, the palette hears every key first: its listener is on the window's capture phase, added as the desk
  // starts, before any of the page's, and handed over only while it's open.
  const listeners: Array<(event: KeyboardEvent) => void> = []
  // The window reduced to the listener the palette's keys add.
  Object.assign(globalThis, { addEventListener: (type: string, listener: (event: KeyboardEvent) => void, capture?: boolean) => {
    if (type === "keydown" && capture === true) listeners.push(listener)
  } })
  const { holdPaletteKeys } = await import("../src/components/palette/palette-keys")
  Reflect.deleteProperty(globalThis, "addEventListener")
  assert.equal(listeners.length, 1, "one keydown listener, on the capture phase")
  const heard: string[] = []
  // SAFETY: a key event reduced to its key.
  const press = (key: string) => listeners[0]!({ key } as KeyboardEvent)
  press("a")
  const release = holdPaletteKeys((event) => heard.push(event.key))
  press("b")
  release()
  press("c")
  assert.deepEqual(heard, ["b"], "only while it's open")
}
console.log("PASS: ⌘K toggles, ⌘P switches keeping the query, every key is the palette's while open, Escape backs out then closes")

// 5,000 Threads: index once, then each keystroke.
{
  const words = ["gateway", "retry", "billing", "auth", "palette", "inbox", "migrate", "postgres", "flaky", "onboarding", "deploy", "cache", "render", "worker", "webhook", "export", "sidebar", "phone", "ipad", "release"]
  const projects = ["mako", "api", "site", "web", "infra", "mobile", "billing", "docs"]
  const harnesses = ["claude", "codex", "cursor", "grok", "opencode", "devin"]
  const titles = Array.from({ length: 5000 }, (_, index) => {
    const a = words[index % words.length]!
    const b = words[(index * 7 + 3) % words.length]!
    const c = words[(index * 13 + 5) % words.length]!
    return `${a[0]!.toUpperCase()}${a.slice(1)} ${b} when ${c} fails (#${index})`
  })
  const built = performance.now()
  const big: PaletteItem[] = titles.map((title, index) => thread(`big-${index}`, title, projects[index % projects.length]!, harnesses[index % harnesses.length]!, index / 10))
  const buildMs = performance.now() - built
  const all = [...big, ...PROJECTS, ...COMMANDS, ...SETTINGS, ...MODELS]
  const queries = ["g", "ga", "gat", "gate", "gatew", "gateway", "gateway auth", "auth gateway", "fla", "flaky postgres", "zzzz", "setings", "#42", "ipad sidebar", ""]
  // Each keystroke's cost is the fastest of several runs of it, after a round that compiles the search. Anything else
  // a run's clock holds (another process on the runner's core, a collection of an earlier test's garbage, the first
  // round's compiling) only ever adds time, so the fastest run is the search's own work. A tail over single runs
  // measured the runner instead: the same search read 5.5 ms at the median and 17.6 at p95 on a 2-vCPU runner.
  for (const query of queries) search(query, "all", all)
  const RUNS = 7
  const costs = queries.map((query) => {
    let fastest = Infinity
    for (let run = 0; run < RUNS; run += 1) {
      const start = performance.now()
      const sections = search(query, "all", all)
      fastest = Math.min(fastest, performance.now() - start)
      if (query === "gateway auth") assert.ok((sections[0]?.rows.length ?? 0) > 0)
    }
    return { query, ms: fastest }
  })
  const slowest = costs.reduce((worst, cost) => (cost.ms > worst.ms ? cost : worst))
  console.log(`TIMING: 5,000 Threads indexed in ${buildMs.toFixed(1)} ms; a keystroke's search, fastest of ${RUNS}: ${costs.map((cost) => `${JSON.stringify(cost.query)} ${cost.ms.toFixed(2)}`).join(", ")} ms`)
  assert.ok(slowest.ms < 16, `a keystroke over 5,000 Threads stays inside a frame (${JSON.stringify(slowest.query)} took ${slowest.ms.toFixed(2)} ms at its fastest)`)
}
console.log("PASS: 5,000 Threads search inside a frame")
