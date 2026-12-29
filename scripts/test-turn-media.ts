import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import type { JsonValue } from "@mako/host/contracts/json"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { Entry } from "@mako/sessions/entries"
import { ToolDetailSchema } from "@mako/sessions/content"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import { identifyTool } from "@mako/sessions/tool-identity"
import { callMedia, MEDIA_META, mediaDetails, mediaFacts, mediaKind, SHOW_MEDIA_LINE, turnMedia } from "@mako/sessions/turn-media"
import { ClaudeProjection } from "../packages/sessions/src/claude-projection.ts"
import { ClaudeProvider } from "../packages/sessions/src/providers/claude.ts"
import { CodexRecords } from "../packages/sessions/src/providers/codex-records.ts"
import { acpToolFields } from "../packages/sessions/src/acp-tool-details.ts"
import { MEDIA_META as COMPUTER_MEDIA_META, controlAgent } from "../packages/control-runtime/src/control-agent.ts"
import { producedMedia } from "../packages/control/src/program/runtime.ts"
import { registerShowTool, TurnMedia } from "../packages/host/src/media/index.ts"
import { embeddedCheck, keptEmbed, markdownMedia } from "../src/lib/transcript-media.ts"
import { entriesToMessages } from "../src/lib/entry-messages.ts"
import { exchangeMedia, responseSections, toExchanges } from "../src/lib/exchanges.ts"
import { changedMedia, placeMadeMedia, proseMediaSpellings, shelfMedia } from "../src/lib/media-shelf.ts"
import { TURN_CHANGES_VERSION, type TurnChanges } from "@mako/host/contracts/turn-changes"
import { createHash } from "node:crypto"
import { turnFolds } from "./lib/turn-folds.ts"
import { foldTools } from "../src/lib/tools.ts"

/**
 * What a turn produced, read from its records the same way live and saved
 * (`turn-media.ts`), confirmed and kept by the host (`TurnMedia`), shown by
 * `show`, and drawn by the transcript: the shelf under the answer and
 * `show`'s media where it was called. The decode pairs hold every recorded
 * harness's live and saved media lines to each other (`decode-compare.ts`);
 * this holds each source to what it means.
 */

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEklEQVR4nGP8z8DAwMDAxMDAAAAPjAEHZgCeVQAAAABJRU5ErkJggg==", "base64")
const root = await mkdtemp(join(tmpdir(), "mako-turn-media-"))
const shots = join(root, "shots")
await mkdir(shots)

// Kinds: media only, never text.
assert.equal(mediaKind("/a/b/Home.PNG"), "image")
assert.equal(mediaKind("/a/flow.mp4"), "video")
assert.equal(mediaKind("/a/report.html"), "html")
assert.equal(mediaKind("/a/notes.pdf"), "pdf")
assert.equal(mediaKind("/a/.png"), undefined, "a dotfile is no image")
assert.equal(mediaKind("/home/me/.ssh/id_rsa"), undefined)
assert.equal(mediaKind("/a/notes.md"), undefined)

// `_meta` reads only Mako's key, only absolute media paths.
assert.deepEqual(mediaDetails({ other: 1 }), [])
assert.deepEqual(mediaDetails({ [MEDIA_META]: { via: "show", files: [{ path: "/a/notes.txt" }] } }), [])
assert.deepEqual(mediaDetails({ [MEDIA_META]: { via: "show", title: "Sign-in", files: [{ path: "/a/home.png", caption: "Home" }, { path: "relative.png" }] } }), [])
assert.deepEqual(mediaDetails({ [MEDIA_META]: { via: "show", title: "Sign-in", files: [{ path: "/a/home.png", caption: "Home" }, { path: "/a/notes.txt" }] } }),
  [{ type: "media", via: "show", title: "Sign-in", files: [{ path: "/a/home.png", caption: "Home" }] }])
assert.equal(COMPUTER_MEDIA_META, MEDIA_META, "mako-computer states its files under the key the transcript reads")

// Each source, strongest first.
const command: Extract<Entry, { type: "tool" }> = {
  type: "tool", id: "cmd", name: "Bash", status: "completed", at: 1_000, endedAt: 2_000,
  input: JSON.stringify({ command: "screencapture -x /tmp/shots/home.png && cat README.md" }),
  effects: [{ kind: "command", command: "screencapture -x /tmp/shots/home.png", named: ["/tmp/shots/home.png", "/repo/README.md"] }],
}
assert.deepEqual(callMedia(command).map(({ evidence, path, startedAt, endedAt }) => ({ evidence, path, startedAt, endedAt })),
  [{ evidence: "named", path: "/tmp/shots/home.png", startedAt: 1_000, endedAt: 2_000 }], "a command names evidence; its README is no media")
const write: Extract<Entry, { type: "tool" }> = { type: "tool", id: "w", name: "Write", status: "completed", effects: [{ kind: "create", path: "/repo/report.html" }, { kind: "create", path: "/repo/notes.md" }] }
assert.deepEqual(callMedia(write).map((media) => [media.evidence, media.kind, media.path]), [["wrote", "html", "/repo/report.html"]])
assert.deepEqual(callMedia({ ...write, status: "failed" }), [], "a failed call made nothing")
const image = { type: "attachment" as const, name: "image", mimeType: "image/png", source: { kind: "inline" as const, data: PNG.toString("base64") } }
const read: Extract<Entry, { type: "tool" }> = { type: "tool", id: "r", name: "Read", status: "completed", attachments: [image], effects: [{ kind: "read", path: "/tmp/shots/home.png" }] }
const readIdentity = identifyTool({ harness: "claude", name: "Read" })
assert.deepEqual(callMedia(read, readIdentity).map((media) => [media.evidence, media.path, media.viewed]), [["attached", "/tmp/shots/home.png", true]])
assert.deepEqual(turnMedia([read], "claude"), [], "an image the agent only looked at is not the turn's")
const merged = turnMedia([command, read], "claude")
assert.equal(merged.length, 1, "the screenshot it took and then read is one file")
assert.equal(merged[0]!.evidence, "attached", "with the bytes the read returned")
assert.equal(merged[0]!.attachment, image)
const screenshotTool: Extract<Entry, { type: "tool" }> = { type: "tool", id: "pw", name: "mcp__playwright__browser_take_screenshot", status: "completed", attachments: [image] }
assert.deepEqual(callMedia(screenshotTool, identifyTool({ harness: "claude", name: screenshotTool.name })).map((media) => [media.evidence, media.key]), [["attached", "pw#0"]])

// A call too large to send whole is previewed with what `callMedia` reads: the same files, without its bulk.
const script = "cat > report.html <<'EOF'\n" + "<p>row</p>\n".repeat(400) + "EOF\npython3 draw.py && chrome --screenshot=/repo/shot.png file:///repo/report.html"
const big: Extract<Entry, { type: "tool" }> = {
  type: "tool", id: "big", name: "Bash", status: "completed", at: 1_000, endedAt: 2_000, input: JSON.stringify({ command: script }),
  effects: [{ kind: "command", command: script, cwd: "/repo", named: ["/repo/report.html", "/repo/shot.png"] }, { kind: "create", path: "/repo/report.html", content: "<p>row</p>\n".repeat(400) }],
  details: [{ type: "media", via: "produced", files: [{ path: "/repo/clip.mp4" }] }],
  attachments: [{ ...image, source: { kind: "inline" as const, data: "A".repeat(10_000) } }, { type: "attachment" as const, name: "home.png", mimeType: "image/png", source: { kind: "file" as const, path: "/repo/home.png" } }],
}
const facts = mediaFacts(big, 2048)
assert.ok(JSON.stringify(facts).length < 2_048 * 2, "the facts are small")
assert.equal(facts.attachmentsOmitted, 1, "the inline bytes past the preview are left for opening the call")
assert.deepEqual(callMedia({ ...big, ...facts }).map((media) => [media.evidence, media.path ?? media.key]), callMedia(big).filter((media) => media.attachment?.source.kind !== "inline").map((media) => [media.evidence, media.path ?? media.key]),
  "the preview finds what the whole call made but the bytes it leaves out")

// `show` without `_meta`, named and wrapped as each harness does.
const showInput = { files: [{ path: "/tmp/shots/home.png", caption: "Home after sign-in" }, { path: "/tmp/flow.mp4" }], title: "Sign-in flow" }
const wrapped: [string, { name: string; input: string }][] = [
  ["claude", { name: "mcp__mako__show", input: JSON.stringify(showInput) }],
  ["codex", { name: "mako.show", input: JSON.stringify(showInput) }],
  ["opencode", { name: "execute", input: JSON.stringify({ code: `await tools.mako.show(${JSON.stringify(showInput)})` }) }],
  ["cursor", { name: "mcp", input: JSON.stringify({ providerIdentifier: "mako", toolName: "show", args: showInput }) }],
  ["grok", { name: "use_tool", input: JSON.stringify({ tool_name: "mcp__mako__show", tool_input: showInput }) }],
]
for (const [harness, call] of wrapped) {
  const entry: Extract<Entry, { type: "tool" }> = { type: "tool", id: "s", status: "completed", ...call }
  const media = turnMedia([entry], harness)
  // A code-mode script is read for its paths; its captions stay in the script.
  const script = harness === "opencode"
  assert.deepEqual(media.map((candidate) => [candidate.evidence, candidate.path, candidate.caption, candidate.title]), [
    ["shown", "/tmp/shots/home.png", script ? undefined : "Home after sign-in", script ? undefined : "Sign-in flow"],
    ["shown", "/tmp/flow.mp4", undefined, script ? undefined : "Sign-in flow"],
  ], `${harness} ${call.name}: show is found by what it is, not its name`)
}

// Claude: `_meta` live (the SDK's `mcp_meta`) and saved (the transcript's `mcpMeta`) read the same.
const report = { via: "show", title: "Sign-in flow", files: [{ path: "/tmp/shots/home.png", caption: "Home after sign-in", digest: "a".repeat(64) }] }
const projection = new ClaudeProjection()
// SAFETY: each literal below is an SDK message as Claude Code streams it; the projection reads only the fields it sets.
const sdk = (message: Record<string, JsonValue>) => message as SDKMessage
const liveUpdates: LiveUpdate[] = [
  { kind: "user", text: "Show me the sign-in page" },
  ...projection.project(sdk({ type: "assistant", uuid: "a1", session_id: "s", parent_tool_use_id: null, message: { id: "m1", model: "claude", content: [
    { type: "tool_use", id: "toolu_show", name: "mcp__mako__show", input: { files: [{ path: "/elsewhere.png" }] } },
    { type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/tmp/shots/home.png" } },
  ] } })),
  ...projection.project(sdk({ type: "user", uuid: "u1", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_show", content: [{ type: "text", text: "Shown" }] }] }, mcp_meta: { _meta: { [MEDIA_META]: report } } })),
  ...projection.project(sdk({ type: "user", uuid: "u2", session_id: "s", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_read", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } }] }] } })),
]
const liveEntries = reduceLiveUpdates([], liveUpdates)
const liveRead = liveEntries.find((entry) => entry.type === "tool" && entry.id === "toolu_read")
assert.equal(liveRead?.type === "tool" && liveRead.attachments?.[0]?.name, "home.png", "Claude's Read image is named for the file it read")
const claudeHome = join(root, "claude-home")
const project = join(claudeHome, ".claude", "projects", "-tmp-project")
await mkdir(project, { recursive: true })
const line = (record: Record<string, JsonValue>) => JSON.stringify({ isSidechain: false, sessionId: "f2d1c9a0-0000-4000-8000-000000000001", cwd: "/tmp/project", version: "2.1.310", timestamp: "2026-10-25T10:00:00.000Z", ...record })
await writeFile(join(project, "f2d1c9a0-0000-4000-8000-000000000001.jsonl"), [
  line({ type: "user", uuid: "p", parentUuid: null, message: { role: "user", content: [{ type: "text", text: "Show me the sign-in page" }] } }),
  line({ type: "assistant", uuid: "a1", parentUuid: "p", message: { id: "m1", type: "message", role: "assistant", model: "claude", content: [{ type: "tool_use", id: "toolu_show", name: "mcp__mako__show", input: { files: [{ path: "/elsewhere.png" }] } }] } }),
  line({ type: "user", uuid: "u1", parentUuid: "a1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_show", content: [{ type: "text", text: "Shown" }] }] }, toolUseResult: [{ type: "text", text: "Shown" }], mcpMeta: { _meta: { [MEDIA_META]: report } } }),
  line({ type: "assistant", uuid: "a2", parentUuid: "u1", message: { id: "m2", type: "message", role: "assistant", model: "claude", content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: { file_path: "/tmp/shots/home.png" } }] } }),
  line({ type: "user", uuid: "u2", parentUuid: "a2", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_read", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG.toString("base64") } }] }] } }),
].join("\n") + "\n")
const saved = await new ClaudeProvider(claudeHome).read(join(project, "f2d1c9a0-0000-4000-8000-000000000001.jsonl"))
assert.ok(saved)
const shownOf = (entries: readonly Entry[]) => turnMedia(entries, "claude").map(({ evidence, path, caption, digest, title }) => ({ evidence, path, caption, digest, title }))
assert.deepEqual(shownOf(saved.entries), shownOf(liveEntries), "Claude: live and saved find the same media")
assert.deepEqual(shownOf(liveEntries), [{ evidence: "shown", path: "/tmp/shots/home.png", caption: "Home after sign-in", digest: "a".repeat(64), title: "Sign-in flow" }],
  "the result's `_meta` outranks the call's arguments")

// Codex: a code cell's `show` keeps its `_meta` and its image, not `[image]`.
const codex = new CodexRecords()
const rollout = [
  { type: "session_meta", payload: { id: "01a1727a-9e2b-75d0-bffe-0d195009101c", timestamp: "2026-10-25T09:53:20.941Z", cwd: "/tmp/project", cli_version: "0.164.0" } },
  { type: "event_msg", payload: { type: "task_started", turn_id: "t1" } },
  { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Show me the sign-in page" }] } },
  { type: "response_item", payload: { type: "custom_tool_call", status: "completed", call_id: "call_1", name: "exec", input: "await tools.mako.show({ files: [{ path: \"/tmp/shots/home.png\" }] })" } },
  { type: "event_msg", payload: { type: "item_completed", turn_id: "t1", item: { type: "McpToolCall", id: "exec-1", server: "mako", tool: "show", arguments: { files: [{ path: "/tmp/shots/home.png" }] }, status: "completed",
    result: { content: [{ type: "text", text: "Shown" }, { type: "image", data: PNG.toString("base64"), mimeType: "image/png" }], _meta: { [MEDIA_META]: report } } } } },
  { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "call_1", output: [{ type: "input_text", text: "Script completed\nOutput:\n" }] } },
].map((record, index) => JSON.stringify({ timestamp: `2026-10-25T09:53:2${index}.000Z`, ...record }))
const codexEntries = reduceLiveUpdates([], rollout.flatMap((text) => codex.line(text)).flatMap((read) => (read.kind === "update" ? [read.update] : [])))
const nested = codexEntries.find((entry) => entry.type === "tool" && entry.id === "exec-1")
assert.ok(nested?.type === "tool")
assert.equal(nested.output, "Shown", "an image part is no `[image]` text")
assert.equal(nested.attachments?.[0]?.mimeType, "image/png", "Codex keeps a nested call's image")
assert.deepEqual(turnMedia(codexEntries, "codex").map(({ evidence, caption }) => [evidence, caption]), [["shown", "Home after sign-in"]])

// ACP: an agent that hands on the whole MCP result keeps its `_meta`.
assert.deepEqual(acpToolFields({ status: "completed", rawOutput: { content: [], _meta: { [MEDIA_META]: report } } }).details?.[0]?.type, "media")
// Nearly every result states no media, as no `_meta`, another kind of output or a malformed report, and reads as none.
const statesNone: (JsonValue | undefined)[] = [undefined, "printed", ["a"], { output: "x" }, { _meta: { other: 1 } }, { _meta: { [MEDIA_META]: { via: "show" } } }]
for (const rawOutput of statesNone)
  assert.equal(acpToolFields({ status: "completed", rawOutput }).details, undefined)
for (const meta of [undefined, null, "text", 1, [report], { [MEDIA_META]: null }]) assert.deepEqual(mediaDetails(meta), [])

// mako-computer states the files a cell made.
assert.deepEqual(producedMedia({ action: "screenshot", screenshot_out_file: "/tmp/shots/a.png" }, { width: 10 }), ["/tmp/shots/a.png"])
assert.deepEqual(producedMedia({ action: "recording" }, { receipt: { status: "finished", video: "/tmp/rec/flow.mp4", timeline: "/tmp/rec/timeline.json" } }), ["/tmp/rec/flow.mp4"])
assert.deepEqual(producedMedia({ action: "download" }, { path: "relative.png", note: "/tmp/x.png" }), [], "only absolute paths under a file's key")
const js = controlAgent({
  execute: async (_input, _signal, execution) => {
    execution?.report?.({ effects: [], files: ["/tmp/rec/flow.mp4"] })
    return [{ type: "text", text: "done" }]
  },
  resetProgram: async () => {},
})
const jsResult = await js({ method: "js", code: "return 1" }, new AbortController().signal)
assert.deepEqual(mediaDetails(z.object({ _meta: z.json() }).parse(jsResult)._meta), [{ type: "media", via: "produced", files: [{ path: "/tmp/rec/flow.mp4" }] }])

// The host: confirmed against the disk, kept by content, answered by call.
const media = new TurnMedia(join(root, "store"))
const home = join(shots, "home.png")
await writeFile(home, PNG)
const made = (await import("node:fs/promises")).stat
const mtime = (await made(home)).mtimeMs
const [kept, old, txt, missing, running] = await media.confirm([
  { callId: "c1", path: home, evidence: "named", startedAt: Math.round(mtime) - 500, endedAt: Math.round(mtime) + 500 },
  { callId: "c2", path: home, evidence: "named", startedAt: Math.round(mtime) + 60_000, endedAt: Math.round(mtime) + 61_000 },
  { callId: "c3", path: join(shots, "notes.txt"), evidence: "wrote", endedAt: 1 },
  { callId: "c4", path: join(shots, "gone.png"), evidence: "wrote", startedAt: 1, endedAt: 2 },
  { callId: "c5", path: join(shots, "later.png"), evidence: "wrote", startedAt: Date.now() },
])
assert.equal(kept?.kind, "kept")
assert.ok(kept?.kind === "kept" && kept.media.file !== home && kept.media.digest, "a kept file is Mako's copy")
assert.ok(kept?.kind === "kept" && kept.media.width === 2 && kept.media.height === 3, "with its size in pixels")
assert.equal(old?.kind, "dropped", "a file the command only named, unchanged while it ran, isn't the turn's")
assert.equal(txt?.kind, "dropped", "text is never media")
assert.equal(missing?.kind, "dropped")
assert.equal(running?.kind, "pending", "a running call's file may yet come")
// The turn keeps what it made after the agent overwrites it, or /tmp loses it.
await writeFile(home, Buffer.concat([PNG, Buffer.from("later")]))
await utimes(home, new Date(), new Date(Date.now() + 120_000))
const [again] = await media.confirm([{ callId: "c1", path: home, evidence: "named", startedAt: Math.round(mtime) - 500, endedAt: Math.round(mtime) + 500 }])
assert.deepEqual(again, kept, "answered from the store, not the disk")
assert.ok(again?.kind === "kept" && (await readFile(again.media.file)).equals(PNG), "the copy holds the turn's bytes")
const [changed] = await media.confirm([{ callId: "c6", path: home, evidence: "wrote", startedAt: 1, endedAt: Math.round(mtime) + 500 }])
assert.equal(changed?.kind, "dropped", "a file changed since its call ended was not kept in time")
await rm(home)
// `show` keeps a copy now; a harness that kept no `_meta` finds it by path and time.
const page = join(shots, "report.html")
await writeFile(page, "<!doctype html><h1>Report</h1>")
const shownAt = Date.now()
const shown = await media.show(page)
await writeFile(page, "<!doctype html><h1>Changed</h1>")
const [byTime, byDigest] = await media.confirm([
  { callId: "s1", path: page, evidence: "shown", startedAt: shownAt - 100, endedAt: Date.now() },
  { callId: "s2", path: page, evidence: "shown", digest: shown.digest!, endedAt: 1 },
])
assert.ok(byTime?.kind === "kept" && byTime.media.digest === shown.digest)
assert.ok(byDigest?.kind === "kept" && (await readFile(byDigest.media.file, "utf8")).includes("Report"), "the page as it was shown")
await assert.rejects(media.show(join(shots, "notes.txt")), /isn't an image/)
const legacyPath = join(shots, "older.html")
const legacyDigest = createHash("sha256").update("older").digest("hex")
const legacyFolder = join(root, "store", "pages", legacyDigest + "-" + createHash("sha256").update(legacyPath).digest("hex").slice(0, 12))
await mkdir(legacyFolder)
await writeFile(join(legacyFolder, "older.html"), "older")
const [legacyPage] = await media.confirm([{ callId: "older", path: legacyPath, evidence: "shown", digest: legacyDigest, endedAt: 1 }])
assert.ok(legacyPage?.kind === "kept" && legacyPage.media.file === join(legacyFolder, "older.html"))
// A file the turn's record of changes names comes with the content the turn left: kept while the file holds it, from the copy after.
const chart = join(shots, "chart.png")
await writeFile(chart, PNG)
const left = createHash("sha256").update(PNG).digest("hex")
const [recorded, since] = await media.confirm([
  { callId: "turn:r1", path: chart, evidence: "wrote", digest: left, endedAt: Date.now() },
  { callId: "turn:r2", path: chart, evidence: "wrote", digest: "0".repeat(64), endedAt: Date.now() },
])
assert.ok(recorded?.kind === "kept" && recorded.media.digest === left, "the bytes the turn left")
assert.equal(since?.kind, "dropped", "a file holding other bytes isn't what that turn made")
await writeFile(chart, "overwritten")
const [stillKept] = await media.confirm([{ callId: "turn:r3", path: chart, evidence: "wrote", digest: left, endedAt: Date.now() }])
assert.ok(stillKept?.kind === "kept" && (await readFile(stillKept.media.file)).equals(PNG), "found by its content after the file changed")
// A page is kept in a folder of its own with the files beside it that it links, so it draws with its own styles and pictures.
const site = join(root, "site")
await mkdir(join(site, "img"), { recursive: true })
await writeFile(join(site, "page.css"), "body { background: url('img/wave.png') } @import 'theme.css';")
await writeFile(join(site, "theme.css"), "h1 { color: navy }")
await writeFile(join(site, "img", "wave.png"), PNG)
await writeFile(join(site, "chart.png"), PNG)
await writeFile(join(site, ".secret.png"), PNG)
await writeFile(join(root, "outside.css"), "body {}")
await writeFile(join(site, "notes.txt"), "private")
// What its scripts load counts too: data it fetches, modules each imports from its own folder, a model's buffers and textures.
await mkdir(join(site, "lib"), { recursive: true })
await mkdir(join(site, "data"), { recursive: true })
await mkdir(join(site, "models"), { recursive: true })
await writeFile(join(site, "app.js"), 'import { draw } from "./lib/draw.mjs"\nfetch("data/points.json").then((r) => r.json()).then(draw)\nfetch("../outside.json"); fetch(".env.json"); fetch("data/missing.json")')
await writeFile(join(site, "lib", "draw.mjs"), 'import { scale } from "./scale.mjs"\nexport const draw = (points) => scale(points)')
await writeFile(join(site, "lib", "scale.mjs"), "export const scale = (points) => points")
await writeFile(join(site, "data", "points.json"), "[1, 2, 3]")
await writeFile(join(site, "models", "chair.gltf"), JSON.stringify({ buffers: [{ uri: "chair.bin" }], images: [{ uri: "wood.png" }] }))
await writeFile(join(site, "models", "chair.bin"), "bytes")
await writeFile(join(site, "models", "wood.png"), PNG)
await writeFile(join(site, "small.png"), PNG)
await writeFile(join(site, ".env.json"), "{}")
await writeFile(join(root, "outside.json"), "{}")
await writeFile(join(site, "unused.json"), "{}")
const pageHtml = '<link rel="stylesheet" href="page.css"><link rel="stylesheet" href="../outside.css"><img src="chart.png?v=2" srcset="small.png 1x, chart.png 2x"><img src=".secret.png"><a href="notes.txt">notes</a><img src="https://example.com/a.png">'
  + '<script type="module" src="app.js"></script><script>new GLTFLoader().load("models/chair.gltf")</script>'
await writeFile(join(site, "index.html"), pageHtml)
const [sitePage] = await media.confirm([{ callId: "turn:r4", path: join(site, "index.html"), evidence: "wrote", digest: createHash("sha256").update(pageHtml).digest("hex"), endedAt: Date.now() }])
assert.ok(sitePage?.kind === "kept")
const keptFolder = join(sitePage.media.file, "..")
const { readdir } = await import("node:fs/promises")
assert.deepEqual((await readdir(keptFolder, { recursive: true })).sort(), [
  "app.js", "chart.png", "data", "data/points.json", "img", "img/wave.png", "index.html", "lib", "lib/draw.mjs", "lib/scale.mjs",
  "models", "models/chair.bin", "models/chair.gltf", "models/wood.png", "page.css", "small.png", "theme.css",
].map((name) => name.split("/").join(sep)), "the page with what it loads, and nothing else beside it")

/** A result's `_meta` and its texts, as the show calls below read them. */
const JsonMeta = z.json()
const Texts = z.array(z.object({ text: z.string() }))

// `show` over MCP: validates, keeps, and states what it showed.
await writeFile(join(shots, "home.png"), PNG)
const server = new McpServer({ name: "mako", version: "1.0.0" })
registerShowTool(server, { media, cwd: () => shots, thread: () => "T-shown" }, () => "conversation")
const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair()
await server.connect(serverEnd)
const client = new Client({ name: "test", version: "1.0.0" })
await client.connect(clientEnd)
const showSite = async () => {
  const response = await client.callTool({ name: "show", arguments: { name: "Site", files: [{ path: join(site, "index.html") }] } })
  const [detail] = mediaDetails(JsonMeta.parse(response._meta ?? null))
  assert.ok(detail?.type === "media")
  return detail
}
const firstSite = await showSite()
assert.equal(firstSite.version, 1)
await writeFile(join(site, "theme.css"), "h1 { color: blue }")
const changedSite = await showSite()
assert.equal(changedSite.version, 2, "an imported CSS edit alone advances the page")
assert.equal((await showSite()).version, 2)
assert.equal(await readFile(join(keptFolder, "theme.css"), "utf8"), "h1 { color: navy }")
const savedCheck = (detail: typeof firstSite, callId: string) => {
  const [candidate] = callMedia({ id: callId, status: "completed", details: [detail] })
  assert.ok(candidate?.digest && candidate.pageDigest && candidate.path)
  return { callId, path: candidate.path, digest: candidate.digest, pageDigest: candidate.pageDigest, evidence: "shown" as const, endedAt: Date.now() }
}
const original = savedCheck(firstSite, "site-one")
const edited = savedCheck(changedSite, "site-two")
assert.equal(original.digest, edited.digest)
assert.notEqual(original.pageDigest, edited.pageDigest)
assert.deepEqual(ToolDetailSchema.parse(firstSite), firstSite, "the daemon preserves the page identity")
const oldShow = { type: "media", via: "show", files: [{ path: original.path, digest: original.digest }] }
assert.deepEqual(ToolDetailSchema.parse(oldShow), oldShow, "a recorded show from before page hashes still reads")
assert.equal(media.shownFile("conversation", original.path), null, "a bare path cannot choose a page version")
await rm(join(site, "theme.css"))
assert.equal((await showSite()).version, 3, "a missing import no longer rides along")
const [ambiguous] = await media.confirm([{ callId: "ambiguous", evidence: "shown", path: original.path, digest: original.digest, endedAt: Date.now() }])
assert.equal(ambiguous?.kind, "dropped", "an old entry hash cannot decide between published trees")
const [two, one] = await media.confirm([edited, original])
assert.ok(two?.kind === "kept" && one?.kind === "kept")
assert.equal(one.media.file, sitePage.media.file)
assert.equal(await readFile(join(two.media.file, "..", "theme.css"), "utf8"), "h1 { color: blue }")
await writeFile(join(two.media.file, "..", "theme.css"), "h1 { color: pink }")
assert.equal(await media.hasCopy([edited], two.media.file), false)
assert.equal((await media.confirm([edited]))[0]?.kind, "dropped", "a changed asset cannot be restored from another version")
assert.equal(await media.hasCopy([original], one.media.file), true)

const portable = join(root, "portable")
await mkdir(portable)
const entry = join(portable, ".report.html")
const markup = '<link href="a.css"><img src="linked.png"><script>fetch("credentials.json")</script>'
await writeFile(entry, markup)
await writeFile(join(portable, "a.css"), "")
await writeFile(join(portable, "credentials.json"), "{}")
if (process.platform !== "win32") await symlink(join(site, "chart.png"), join(portable, "linked.png"))
const copies = await Promise.all(Array.from({ length: 4 }, () => media.show(entry)))
const portableCopy = copies[0]!
assert.equal(new Set(copies.map((copy) => copy.file)).size, 1)
assert.deepEqual((await readdir(join(portableCopy.file, ".."))).sort(), ["a.css", "index.html"])
const relocated = join(portable, "index.html")
await writeFile(relocated, markup)
assert.equal((await media.show(relocated)).file, portableCopy.file, "only portable names and contents enter the identity")
assert.ok((await readdir(join(root, "store", "pages"))).every((file) => !file.endsWith(".tmp")))

// A harness without metadata can record two calls inside the clock-skew allowance.
let clock = Date.now()
const timed = new TurnMedia(join(root, "timed"), () => clock)
const early = await timed.show(relocated)
clock += 500
await writeFile(join(portable, "a.css"), "body {}")
await timed.show(relocated)
const [asShown] = await timed.confirm([{ callId: "early", path: relocated, evidence: "shown", startedAt: clock - 550, endedAt: clock - 450 }])
assert.ok(asShown?.kind === "kept" && asShown.media.file === early.file, "a later show inside clock tolerance cannot replace this call")
timed.close()

const many = Array.from({ length: 201 }, (_, i) => i + ".css")
for (const name of many) await writeFile(join(portable, name), "")
await writeFile(join(portable, "huge.bin"), "")
await truncate(join(portable, "huge.bin"), 50 * 1024 * 1024 + 1)
await writeFile(relocated, '<img src="huge.bin">' + many.map((path) => `<link href="${path}">`).join(""))
const bounded = await media.show(relocated)
const members = await readdir(join(bounded.file, ".."))
assert.equal(members.length, 201)
assert.ok(!members.includes("huge.bin") && !members.includes("200.css"))
const result = await client.callTool({ name: "show", arguments: { files: [{ path: "home.png", caption: "Home" }], title: "Sign-in" } })
assert.equal(result.isError, undefined)
const stated = mediaDetails(z.json().parse(result._meta ?? null))
assert.deepEqual(stated.map((detail) => detail.type === "media" && detail.files.map((file) => [file.path, file.caption, Boolean(file.digest)])), [[[join(shots, "home.png"), "Home", true]]])
// A name versions what's shown: the same files again (a retried call) are the same version, changed ones the next,
// counted by the Thread, and another name starts its own.
const named = async (name: string) => {
  const answer = await client.callTool({ name: "show", arguments: { files: [{ path: "home.png" }], name } })
  const [detail] = mediaDetails(JsonMeta.parse(answer._meta ?? null))
  return { version: detail?.type === "media" ? [detail.name, detail.version] : undefined, text: Texts.parse(answer.content)[0]!.text }
}
assert.deepEqual((await named("Report")).version, ["Report", 1])
assert.deepEqual((await named("Report")).version, ["Report", 1], "the same files again are the same version")
await writeFile(join(shots, "home.png"), Buffer.concat([PNG, Buffer.from("v2")]))
const second = await named("Report")
assert.deepEqual(second.version, ["Report", 2], "changed files are the next version")
assert.match(second.text, /^Shown to the person in your reply as Report v2: home\.png\./)
assert.deepEqual((await named("Plan")).version, ["Plan", 1], "another name counts on its own")
assert.equal(media.version("T-other", "Report", ["x"]), 1, "another Thread's versions are its own")
// A harness that keeps no `_meta` still names it from the call's arguments; its version is the transcript's to count.
const [fromInput] = callMedia({ id: "c", status: "completed", input: JSON.stringify({ files: [{ path: "/tmp/a.png" }], name: "Report" }) }, identifyTool({ harness: "claude", name: "mcp__mako__show" }))
assert.deepEqual([fromInput?.name, fromInput?.version], ["Report", undefined])
const refused = await client.callTool({ name: "show", arguments: { files: [{ path: "/etc/hosts" }] } })
assert.equal(refused.isError, true, "show refuses anything but media")
await client.close()
media.close()

// The transcript: `show` stands where it was called, the shelf holds the rest.
const turn: Entry[] = [
  { type: "user", text: "Take screenshots of the sign-in flow", id: "p1", requestId: "p1", at: 1 },
  { ...command, id: "cmd1" },
  { type: "tool", id: "show1", name: "mcp__mako__show", status: "completed", input: JSON.stringify(showInput), at: 3, endedAt: 4 },
  { ...write, id: "w1", effects: [{ kind: "create", path: "/repo/report.html" }, { kind: "create", path: "/repo/out/chart.png" }] },
  { type: "text", text: "Done. The chart is at `/repo/out/chart.png`; the screenshots are saved.", id: "t1" },
]
const [exchange] = toExchanges(foldTools(entriesToMessages(turn, { kind: "saved", provider: "claude" }).messages))
assert.ok(exchange)
const sections = responseSections(exchange.response)
assert.deepEqual(sections.map((section) => section.kind), ["work", "shown", "work", "prose"])
const folds = turnFolds(sections, 1)
assert.deepEqual(folds.map((fold) => fold.kept), [[1]], "a settled turn keeps what it showed in view")
assert.deepEqual(exchangeMedia(exchange).map((candidate) => [candidate.evidence, candidate.path]), [
  ["shown", "/tmp/shots/home.png"], ["shown", "/tmp/flow.mp4"], ["wrote", "/repo/report.html"], ["wrote", "/repo/out/chart.png"],
], "each file once, under the strongest evidence, in the order the turn made them")
assert.deepEqual(proseMediaSpellings("See ![home](/tmp/a.png), `./out/b.mp4`, `c.png` and [d](notes.md)."), ["/tmp/a.png", "out/b.mp4"])
assert.deepEqual(shelfMedia(exchange).map((candidate) => candidate.path), ["/repo/report.html"], "shown and cited files aren't on the shelf twice")
// The turn's record of changes names what its calls can't: a PNG a script drew, a screenshot a command wrote through `$PWD`.
const record: TurnChanges = {
  version: TURN_CHANGES_VERSION, state: "settled", thread: "T", turn: "p1",
  own: { files: 1, added: 3, removed: 0 }, maybe: { files: 0, added: 0, removed: 0 }, others: { files: 0, added: 0, removed: 0 },
  files: [
    { path: "/repo/report.html", root: "r", relative: "report.html", kind: "create", own: { added: 3, removed: 0 }, before: null, after: `sha256:${"a".repeat(64)}`, entries: { first: 1, last: 1 } },
    { path: "/repo/tide.png", root: "r", relative: "tide.png", kind: "create", own: null, before: null, after: `sha256:${"b".repeat(64)}`, entries: { first: 2, last: 2 } },
    { path: "/repo/old.png", root: "r", relative: "old.png", kind: "delete", before: `sha256:${"c".repeat(64)}`, after: null, entries: { first: 3, last: 3 } },
    { path: "/repo/notes.md", root: "r", relative: "notes.md", kind: "modify", own: { added: 1, removed: 0 }, before: `sha256:${"d".repeat(64)}`, after: `sha256:${"e".repeat(64)}`, entries: { first: 4, last: 4 } },
    // What a pull or another process wrote while the turn ran: only timing names it.
    { path: "/repo/scripts/check.html", root: "r", relative: "scripts/check.html", kind: "create", maybe: { added: 12, removed: 0 }, before: null, after: `sha256:${"f".repeat(64)}`, entries: { first: 5, last: 5 } },
    { path: "/repo/docs/shot.png", root: "r", relative: "docs/shot.png", kind: "create", maybe: null, before: null, after: `sha256:${"1".repeat(64)}`, entries: { first: 6, last: 6 } },
    // A source page the turn edited: the app's entry, not a page of its own.
    { path: "/repo/index.html", root: "r", relative: "index.html", kind: "modify", own: { added: 1, removed: 1 }, before: `sha256:${"2".repeat(64)}`, after: `sha256:${"3".repeat(64)}`, entries: { first: 7, last: 7 } },
  ],
  more: 0, journal: "j", through: 7, at: 5_000,
}
assert.deepEqual(changedMedia(record, "p1").map((candidate) => [candidate.path, candidate.digest, candidate.callId]), [
  ["/repo/report.html", "a".repeat(64), "turn:p1"], ["/repo/tide.png", "b".repeat(64), "turn:p1"],
], "media it left for sure, not what it removed, never text, nothing only timing names and no source page it edited")
assert.deepEqual(changedMedia({ version: TURN_CHANGES_VERSION, state: "pending" }, "p1"), [], "nothing while the count is on its way")
assert.deepEqual(shelfMedia(exchange, record).map((candidate) => [candidate.path, candidate.digest]), [["/repo/report.html", "a".repeat(64)], ["/repo/tide.png", "b".repeat(64)]],
  "the shelf adds what the record names, with the bytes it names, once each")
// The same turn live: the same media.
const liveTurn = toExchanges(foldTools(entriesToMessages(turn, { kind: "live", running: false, provider: "claude" }).messages))[0]!
assert.deepEqual(exchangeMedia(liveTurn), exchangeMedia(exchange))

// Where it draws: what a call made stands after the stretch of work holding that call, in the answer's flow;
// what only the record of changes names ends the answer. No shelf stapled under it.
const placedOf = (turnExchange: typeof exchange, changes?: TurnChanges) =>
  placeMadeMedia(responseSections(turnExchange.response), shelfMedia(turnExchange, changes)).map((section) =>
    section.kind === "made" || section.kind === "shown" ? [section.kind, section.media.map((candidate) => candidate.path)] : [section.kind])
const placed = placedOf(exchange, record)
assert.deepEqual(placed.map(([kind]) => kind), ["work", "shown", "work", "made", "prose", "made"], "made media stands where its call did, the record's own at the end")
assert.deepEqual(placed[3]![1], ["/repo/report.html"], "the page the Write made follows that Write's work")
assert.deepEqual(placed[5]![1], ["/repo/tide.png"], "a file only the record names ends the answer")
assert.deepEqual(placedOf(exchange).map(([kind]) => kind), ["work", "shown", "work", "made", "prose"], "before the record arrives, the calls' media is already in place")
assert.deepEqual(placedOf(liveTurn, record), placed, "live and saved place every file at the same section")
// While it runs, what a finished call made is already in place under that call's work, before any answer.
const runningTurn = toExchanges(foldTools(entriesToMessages(turn.slice(0, 4), { kind: "live", running: true, provider: "claude" }).messages))[0]!
assert.deepEqual(placedOf(runningTurn), [["work"], ["shown", ["/tmp/shots/home.png", "/tmp/flow.mp4"]], ["work"], ["made", ["/repo/report.html", "/repo/out/chart.png"]]], "a running turn draws what it made as each call finishes")
const placedSections = placeMadeMedia(responseSections(exchange.response), shelfMedia(exchange, record))
const [placedFold] = turnFolds(placedSections, 1)
assert.deepEqual([placedFold?.start, placedFold?.end, placedFold?.kept], [0, 3, [1]], "a settled turn folds its work, and what it made stays in view with its answer")
const plain = responseSections(exchange.response)
assert.equal(placeMadeMedia(plain, []), plain, "a turn that made nothing keeps its sections as they are")

// An answer's own embed (`![](/tmp/shot.png)`) is kept as the answer saw it, and still draws once /tmp loses it.
{
  const media = new TurnMedia(join(root, "answer-store"))
  const shot = join(shots, "embedded.png")
  await writeFile(shot, PNG)
  const landed = Math.round((await made(shot)).mtimeMs) + 1_000
  const [embedded] = await media.confirm([{ callId: "answer:m1", path: shot, evidence: "embedded", endedAt: landed }])
  assert.ok(embedded?.kind === "kept" && embedded.media.file !== shot && embedded.media.digest, "kept as Mako's copy, by its content")
  await rm(shot)
  const [again] = await media.confirm([{ callId: "answer:m1", path: shot, evidence: "embedded", endedAt: landed }])
  assert.ok(again?.kind === "kept" && again.media.file === (embedded?.kind === "kept" ? embedded.media.file : ""), "the file gone, the answer still has its copy")
  const drawn = keptEmbed(markdownMedia(shot), again)
  assert.ok(drawn.source?.kind === "file" && drawn.source.path !== shot && drawn.source.originalPath === shot, "the embed draws the copy, naming where it was")
  // One the answer never saw as it is now (changed since it landed) isn't kept: the embed reads the path as before.
  const edited = join(shots, "edited.png")
  await writeFile(edited, PNG)
  await utimes(edited, new Date(), new Date(Date.now() + 120_000))
  const [changed] = await media.confirm([{ callId: "answer:m2", path: edited, evidence: "embedded", endedAt: Date.now() - 60_000 }])
  assert.equal(changed?.kind, "dropped")
  const unchanged = keptEmbed(markdownMedia(edited), changed).source
  assert.equal(unchanged?.kind === "file" ? unchanged.path : undefined, edited)
  // Only a landed answer's absolute media is asked about.
  assert.equal(embeddedCheck(markdownMedia(shot), undefined), undefined, "a streaming answer keeps nothing yet")
  assert.equal(embeddedCheck(markdownMedia("./out/shot.png"), { callId: "answer:m3", at: 1 }), undefined, "a relative path isn't the host's to place")
  assert.equal(embeddedCheck(markdownMedia("/tmp/notes.txt"), { callId: "answer:m3", at: 1 }), undefined, "text isn't media")
  assert.deepEqual(embeddedCheck(markdownMedia(shot), { callId: "answer:m3", at: 5.4 }), { callId: "answer:m3", path: shot, evidence: "embedded", endedAt: 5 })
  // A Windows device's answer embeds its own path style, and the window asks that device about it in its own spelling.
  for (const windows of ["C:/Users/someone/shots/shot.jpg", String.raw`C:\Users\someone\shots\shot.jpg`])
    assert.deepEqual(embeddedCheck(markdownMedia(windows), { callId: "answer:m4", at: 2 }), { callId: "answer:m4", path: String.raw`C:\Users\someone\shots\shot.jpg`, evidence: "embedded", endedAt: 2 })
  media.close()
}

// Every harness hears one line, and it reads plainly.
assert.ok(SHOW_MEDIA_LINE.length < 260 && !SHOW_MEDIA_LINE.includes("\n"))

await rm(root, { recursive: true, force: true })
console.log("PASS: turn media reads the same live and saved for every source and harness shape, the host keeps what each turn made, show states what it showed, and the transcript draws each once, where its call stands")
