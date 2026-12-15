import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { McpAccount, portableUserServers } from "@mako/host/tools/mcp-account"
import type { McpRegistrySnapshot, McpServerRecord, McpSyncTarget } from "@mako/host/contracts/mcp-skills-integrations"
import type { AccountMcpServer } from "@mako/host/contracts/preferences"

/**
 * The MCP servers that follow the account: a server without a secret goes up from the Mac that has it and is installed
 * on one that lacks it, in each harness that takes MCP writes; one with a secret stays on its Mac; one removed on a Mac
 * leaves the account's list. A stand-in for the sync's writes; no harness's files are touched.
 */
const root = await mkdtemp(join(tmpdir(), "mako-mcp-account-"))
try {
  const server = (name: string, extra: Partial<McpServerRecord> = {}): McpServerRecord => ({
    id: `claude:${name}`, name, transport: "stdio", command: "npx", args: ["-y", `${name}-mcp`], envNames: ["DOCS_ROOT"], headerNames: [], portable: true,
    origins: [{ provider: "claude", account: "default", scope: "user", provenance: "~/.claude.json" }], ...extra,
  })
  const snapshot = (servers: McpServerRecord[]): McpRegistrySnapshot => ({
    cwd: root, generatedAt: 0, servers,
    providers: [
      { id: "claude", label: "Claude Code", account: "default", available: true, source: "test" },
      { id: "codex", label: "Codex", account: "default", available: true, source: "test" },
      { id: "cursor", label: "Cursor", account: "default", available: false, source: "test" },
    ],
  })
  let account: AccountMcpServer[] = []
  const applied: string[] = []
  const follow = (file: string) =>
    new McpAccount({
      sync: {
        preview: async (_snapshot, serverId, target: McpSyncTarget) => ({ serverId, target, action: "add" as const, summary: "" }),
        apply: async (withAccount, serverId, target: McpSyncTarget) => {
          assert.ok(withAccount.servers.some((each) => each.id === serverId), "the account's server is in what the write reads")
          applied.push(`${target.provider}:${serverId}`)
        },
      },
      editable: (provider) => provider !== "grok",
      read: () => account,
      write: async (servers) => void (account = servers),
      file,
    })

  // The first Mac: a server without a secret goes up; one with an inline secret stays here.
  const first = follow(join(root, "first.json"))
  const secret = server("billing", { portable: false, blockReason: "contains inline environment values" })
  assert.deepEqual(await first.follow(snapshot([server("docs"), secret])), [])
  assert.deepEqual(account.map((each) => each.name), ["docs"])
  assert.ok(!JSON.stringify(account).includes("billing"), "a server with a secret never leaves its Mac")
  assert.deepEqual(account[0]!.envNames, ["DOCS_ROOT"], "the names it reads, never a value")
  console.log("ok  a server without a secret goes up; one with a secret stays on its Mac")

  // A second Mac with none: it's installed in each harness here that takes MCP writes, and not in one that isn't there.
  const second = follow(join(root, "second.json"))
  assert.deepEqual(await second.follow(snapshot([])), ["docs"])
  assert.deepEqual(applied, ["claude:account:docs", "codex:account:docs"])
  console.log("ok  a second Mac installs the account's server in each harness that takes MCP writes")

  // Removed on the second Mac, after it had it: it leaves the account's list, and the first Mac doesn't put it back.
  assert.deepEqual(await second.follow(snapshot([server("docs")])), [])
  assert.deepEqual(await second.follow(snapshot([])), [])
  assert.deepEqual(account, [], "removed here, removed from the account")
  assert.deepEqual(await first.follow(snapshot([server("docs"), secret])), [])
  assert.deepEqual(account, [], "and the first Mac, which still has it, doesn't put it back")
  console.log("ok  a server removed on a Mac leaves the account's list")
  assert.deepEqual(portableUserServers(snapshot([server("ws", { origins: [{ provider: "claude", account: "default", scope: "workspace", provenance: ".mcp.json" }] })])), [], "a project's own servers stay with the project")
} finally {
  await rm(root, { recursive: true, force: true })
}
