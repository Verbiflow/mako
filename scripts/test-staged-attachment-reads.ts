import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ruleFolder, stagedAttachmentsFolder } from "@mako/host/base/host-environment"
import { stagedReadOption } from "@mako/host/harnesses/acp-prompt"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { claudeSdkOptions } from "@mako/host/harnesses/claude/sdk-options"
import { createGrokAcpSource } from "@mako/host/harnesses/grok/acp"
import { configureOpenCodeAttachments } from "@mako/host/harnesses/opencode/permissions"
import { ProviderLaunchTrace } from "@mako/host/harnesses/provider-launch"

/**
 * A file the person attaches is staged outside the project (`stagedAttachmentsFolder`), and each harness lets its agent
 * read it there without asking the person, granting that folder alone, its own way. What each harness did at Ask
 * before, and does now, is its `attached-read` decode pair (`npm run harness:decode-pairs -- <harness> attached-read`,
 * which fails on a permission request that reached the person):
 *
 * - Grok asked before the read of every linked file it makes itself, which no rule of its own allows (an
 *   `--allow Read(<folder>/**)` at launch didn't): Mako answers a read each of whose locations is a staged file
 *   (`stagedReadOption`). Its model's own read of one asked nothing.
 * - Claude Code asked before its model's `Read`: `Read(//<folder>/**)` in the query's `allowedTools`.
 * - OpenCode asked `external_directory` for `<folder>/*`: an allow rule for it, last, in each agent Mako runs.
 * - Antigravity asked before its model's `read_file`, and its grants live only in the person's settings files: Mako
 *   answers it the same way. `scripts/prove-staged-reads-live.mjs` runs both through Mako's driver.
 * - Codex reads anywhere in its sandbox, Devin's Code mode reads unasked, and Cursor's SDK run asks nothing.
 *
 *   tsx --tsconfig tsconfig.app.json scripts/test-staged-attachment-reads.ts
 */
const root = mkdtempSync(join(tmpdir(), "mako-staged-reads-"))
try {
  const folder = stagedAttachmentsFolder(join(root, "user"))
  assert.equal(folder, join(root, "user", "attachments"), "the window stages in the user root's attachments")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "abc-notes.txt"), "Bring the green tent.\n")
  writeFileSync(join(root, "secret.txt"), "not attached\n")
  symlinkSync(join(root, "secret.txt"), join(folder, "link.txt"))

  // A folder whose name a rule would read as a pattern is never granted.
  for (const odd of ["/Users/a*b/.mako/attachments", "/Users/a(b)/.mako/attachments", "C:\\Users\\a\\.mako\\attachments", "/x/[y]/attachments"])
    assert.equal(ruleFolder(odd), undefined, `${odd} is no literal folder for a rule`)
  assert.equal(ruleFolder(folder), folder)
  assert.equal(ruleFolder(undefined), undefined)

  // Claude Code: a read rule for the folder alone, absolute (`//`), and no edit.
  const claude = async (attachments?: string) => (await claudeSdkOptions(root, {
    conversationId: "staged-reads", mcpSnapshot: async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] }),
    accountLaunch: { env: { HOME: root }, account: { name: "default" }, selection: { kind: "unavailable" } },
  }, new ProviderLaunchTrace({ provider: "claude", conversation: "staged-reads" }), attachments)).options
  assert.deepEqual((await claude(folder)).allowedTools, [`Read(/${folder}/**)`], "Claude Code reads the staged folder unasked")
  assert.equal((await claude()).allowedTools, undefined, "no folder, no rule")
  assert.equal((await claude("/Users/a*b/attachments")).allowedTools, undefined, "a folder a rule can't name literally gets none")
  // Mako's automation tool asks the person on its own card before any change, so Claude doesn't ask first: an
  // unattended run at plan access would wait on a card nobody answers.
  const withMako = (await claudeSdkOptions(root, {
    conversationId: "staged-reads", mcpSnapshot: async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] }),
    accountLaunch: { env: { HOME: root }, account: { name: "default" }, selection: { kind: "unavailable" } },
    conversationTools: { token: "t", computerUrl: "http://127.0.0.1:9/computer", makoUrl: "http://127.0.0.1:9/mako", makoServer: async () => new McpServer({ name: "mako", version: "0" }) },
  }, new ProviderLaunchTrace({ provider: "claude", conversation: "staged-reads" }), folder)).options
  assert.deepEqual(withMako.allowedTools, ["mcp__mako__automation", `Read(/${folder}/**)`], "with Mako's server, its automation tool is allowed beside the staged folder")

  // OpenCode: the folder's external_directory allowed last in each agent Mako runs, the person's config kept.
  const env: NodeJS.ProcessEnv = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ agents: { build: { permissions: [{ action: "bash", resource: "*", effect: "deny" }] } }, theme: "x" }) }
  configureOpenCodeAttachments(env, folder)
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? "{}")
  assert.equal(config.theme, "x")
  for (const agent of ["build", "plan"]) {
    const rules = config.agents[agent].permissions
    assert.deepEqual(rules.at(-1), { action: "external_directory", resource: `${folder}/*`, effect: "allow" }, `OpenCode's ${agent} reads the staged folder unasked`)
  }
  assert.equal(config.agents.build.permissions[0].action, "bash", "the person's own rules stay")
  const untouched: NodeJS.ProcessEnv = {}
  configureOpenCodeAttachments(untouched, undefined)
  assert.equal(untouched.OPENCODE_CONFIG_CONTENT, undefined, "no folder, no config")

  // Grok and Antigravity: Mako answers a read each of whose locations is a staged file, and nothing else.
  assert.ok(createGrokAcpSource().stagedReads, "Grok's reads of linked staged files are Mako's to answer")
  assert.ok(antigravityAcp.stagedReads, "Antigravity's reads of staged files are Mako's to answer")
  const asked = [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }]
  const read = (...paths: string[]) => ({ kind: "read", locations: paths.map((path) => ({ path })) })
  assert.equal(stagedReadOption(folder, read(join(folder, "abc-notes.txt")), asked), "allow", "a staged file is read unasked")
  assert.equal(stagedReadOption(folder, read(join(folder, "abc-notes.txt"), join(root, "secret.txt")), asked), undefined, "one location outside is the person's")
  assert.equal(stagedReadOption(folder, read(join(folder, "..", "secret.txt")), asked), undefined, "`..` leaves the folder")
  assert.equal(stagedReadOption(folder, read(join(folder, "link.txt")), asked), undefined, "a link out of the folder is followed")
  assert.equal(stagedReadOption(folder, read(folder), asked), undefined, "the folder itself, which lists every attachment, isn't a staged file")
  assert.equal(stagedReadOption(folder, read("abc-notes.txt"), asked), undefined, "a relative path names nothing for sure")
  assert.equal(stagedReadOption(folder, read(), asked), undefined, "a call that names no file")
  assert.equal(stagedReadOption(folder, { kind: "edit", locations: [{ path: join(folder, "abc-notes.txt") }] }, asked), undefined, "an edit is never answered")
  assert.equal(stagedReadOption(folder, read(join(folder, "abc-notes.txt")), [...asked, { optionId: "always", kind: "allow_always" }]), undefined, "a lasting grant is the person's")
  assert.equal(stagedReadOption(undefined, read(join(folder, "abc-notes.txt")), asked), undefined, "no folder, no answer")
  console.log("PASS: each harness reads a staged attachment unasked, and is granted that folder alone")
} finally {
  rmSync(root, { recursive: true, force: true })
}
