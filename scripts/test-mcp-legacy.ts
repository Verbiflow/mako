import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AuthoringApplied, AuthoringCatalog, AuthoringChange, AuthoringEntry, AuthoringPlan, AuthoringTarget } from "@mako/host/contracts/native-authoring"
import type { NativeAuthoring } from "@mako/host/tools/native-authoring"
import type { AccountMcpList, AccountMcpServer } from "@mako/host/contracts/preferences"
import { McpListAccount, followedServers } from "@mako/host/tools/mcp-list-account"
import { deviceLocal } from "@mako/host/tools/mcp-local"
import { retireLegacyMcpServers } from "@mako/host/tools/mcp-legacy"

/**
 * The account's older MCP list (`mcp.servers`) is retired: nothing serves it any more, each device clears it once,
 * and the copies an older build installed from it into a harness that can't run them there (a command in another
 * device's home, that device's own address) are removed through the harness's authoring path, while a copy that may be
 * this device's own stays. A server only one device can reach never follows the account. Scratch folders, stand-ins
 * for the account's preference and the harnesses' files.
 */
const root = await mkdtemp(join(tmpdir(), "mako-mcp-legacy-"))
try {
  const elsewhere = "/Users/someone-else/.local/bin/notes"
  const list: AccountMcpServer[] = [
    { name: "notes", transport: "stdio", command: elsewhere, args: [], envNames: [], headerNames: [] },
    { name: "docs", transport: "http", url: "https://mcp.example.com/mcp", envNames: [], headerNames: [] },
    { name: "canvas", transport: "http", url: "http://127.0.0.1:29979/mcp", envNames: [], headerNames: [] },
  ]
  // A harness's user file on a device that received the list: the three copies, and its own loopback server.
  const harness = (home: string, locked: { now: boolean } = { now: false }) => {
    const entries: AuthoringEntry[] = [
      { id: "e-notes", sourceId: "user", name: "notes", enabled: true, mcp: { transport: "stdio", command: elsewhere, args: [], envNames: [], headerNames: [] } },
      { id: "e-docs", sourceId: "user", name: "docs", enabled: true, mcp: { transport: "http", url: "https://mcp.example.com/mcp", envNames: [], headerNames: [] } },
      { id: "e-canvas", sourceId: "user", name: "canvas", enabled: true, mcp: { transport: "http", url: "http://127.0.0.1:29979/mcp", envNames: [], headerNames: [] } },
      { id: "e-own", sourceId: "user", name: "own", enabled: true, mcp: { transport: "http", url: "http://localhost:4000/mcp", envNames: [], headerNames: [] } },
    ]
    const removed: string[] = []
    const catalog = async (): Promise<AuthoringCatalog> => ({
      cwd: home,
      views: [{
        provider: "codex", family: "mcp", label: "Codex", form: "mcp", precedence: "", reload: "",
        operations: { create: { supported: true }, edit: { supported: true }, disable: { supported: true }, remove: { supported: true }, trust: { supported: false, reason: "" } },
        sources: [{ id: "user", scope: "user", path: join(home, ".codex", "config.toml"), label: "config.toml", rank: 0, exists: true, writable: { supported: true } }],
        entries: entries.filter((entry) => !removed.includes(entry.id)),
      }],
    })
    const preview = async (_cwd: string, target: AuthoringTarget, change: AuthoringChange): Promise<AuthoringPlan> =>
      ({ target, change, path: "config.toml", scope: "user", summary: "", revision: String(removed.length), effect: "edit-file", lines: [], backup: true })
    const apply = async (cwd: string, target: AuthoringTarget, change: AuthoringChange, revision: string | null): Promise<AuthoringApplied> => {
      if (locked.now) throw new Error("the file is locked")
      assert.equal(revision, String(removed.length), "applied only to the file as the preview read it")
      const plan = await preview(cwd, target, change)
      if (change.kind === "remove") removed.push(change.entryId)
      return { plan, backup: null, view: (await catalog()).views[0]! }
    }
    const authoring: Pick<NativeAuthoring, "catalog" | "preview" | "apply"> = { catalog, preview, apply }
    return { removed, authoring }
  }

  // A device that received the list: it clears it, and removes the copies it can't run, its own server staying.
  const home = join(root, "pc")
  await mkdir(home, { recursive: true })
  const oldFile = join(home, "mcp-account.json")
  await writeFile(oldFile, JSON.stringify({ version: 1, names: ["notes", "docs", "canvas"] }))
  let held: AccountMcpServer[] | undefined = list
  const pc = harness(home)
  const outcome = await retireLegacyMcpServers({
    read: () => held, clear: async () => ((held = undefined), true), authoring: pc.authoring, home,
    file: join(home, "retired.json"), oldFile,
  })
  assert.equal(held, undefined, "the account's older list is cleared")
  assert.ok(outcome.cleared)
  assert.deepEqual(pc.removed, ["e-notes", "e-canvas"], "another device's command and address go; a server any device reaches, and this one's own, stay")
  assert.ok(!existsSync(oldFile) && !existsSync(join(home, "retired.json")), "the older builds' record goes once nothing is left to remove")
  console.log("ok  a device that received the older list clears it and removes the copies it can't run")

  // The device that wrote it: its command is in its own home, so nothing proves the list came from elsewhere.
  const ownHome = "/Users/someone-else"
  const mac = harness(ownHome)
  held = list
  const kept = await retireLegacyMcpServers({ read: () => held, clear: async () => ((held = undefined), true), authoring: mac.authoring, home: ownHome, file: join(root, "mac-retired.json"), oldFile: join(root, "mac-old.json") })
  assert.deepEqual(mac.removed, [], "the device the list came from keeps its servers")
  assert.ok(kept.kept.some((each) => each.startsWith("canvas")), "and says a copy at its own address may be its own")
  console.log("ok  the device the list came from keeps its own servers")

  // A removal that fails keeps the copy of the list, so the next run tries again after the account's is gone.
  const locked = { now: true }
  const failing = harness(home, locked)
  held = list
  const first = await retireLegacyMcpServers({ read: () => held, clear: async () => ((held = undefined), true), authoring: failing.authoring, home, file: join(home, "late.json"), oldFile })
  assert.ok(first.kept.some((each) => each.includes("the file is locked")) && existsSync(join(home, "late.json")))
  locked.now = false
  const second = await retireLegacyMcpServers({ read: () => held, clear: async () => true, authoring: failing.authoring, home, file: join(home, "late.json"), oldFile })
  assert.deepEqual(second.removed, ["notes@codex", "canvas@codex"], "the next run removes them from the copy it kept")
  assert.ok(!existsSync(join(home, "late.json")))
  console.log("ok  a removal that fails is tried again from the copy kept here, after the account's list is gone")

  // A server only this device reaches never follows the account; one in the home travels, and is left where it isn't.
  assert.equal(deviceLocal({ transport: "http", url: "http://127.0.0.1:29979/mcp" }, "/Users/someone"), "it's at this device's own address")
  assert.equal(deviceLocal({ transport: "http", url: "http://[::1]:9/mcp" }, "/Users/someone"), "it's at this device's own address")
  assert.equal(deviceLocal({ transport: "http", url: "https://mcp.example.com/mcp" }, "/Users/someone"), undefined)
  assert.equal(deviceLocal({ transport: "stdio", command: "/Users/someone/.bun/bin/tool" }, "/Users/someone"), undefined)
  assert.ok(deviceLocal({ transport: "stdio", command: "/Users/someone/.bun/bin/tool" }, "C:\\Users\\someone"))
  assert.ok(deviceLocal({ transport: "stdio", command: "/opt/tools/bin/tool" }, "/Users/someone"))
  assert.equal(deviceLocal({ transport: "stdio", command: "C:\\Users\\Someone\\bin\\tool.exe" }, "\\\\?\\c:\\users\\someone"), undefined)
  assert.equal(deviceLocal({ transport: "stdio", command: "npx" }, "/Users/someone"), undefined)
  const account: AccountMcpList = {
    tool: { server: { name: "tool", enabled: true, secrets: [], transport: "stdio", command: "/Users/someone/.bun/bin/tool", args: [] }, at: 1 },
    canvas: { server: { name: "canvas", enabled: true, secrets: [], transport: "http", url: "http://127.0.0.1:29979/mcp" }, at: 1 },
    docs: { server: { name: "docs", enabled: true, secrets: [], transport: "http", url: "https://mcp.example.com/mcp" }, at: 1 },
  }
  assert.deepEqual(followedServers(account, "/Users/someone").map((server) => server.name), ["tool", "docs"])
  assert.deepEqual(followedServers(account, "C:\\Users\\someone").map((server) => server.name), ["docs"], "another device's command isn't served on a device whose home is elsewhere")
  // Sending: a device's own address and a command outside its home stay on it; another device's stays in the account.
  let written: AccountMcpList | undefined
  const local = [account.canvas!.server!, { name: "system", enabled: true, secrets: [], transport: "stdio" as const, command: "/opt/tools/bin/system", args: [] }, account.docs!.server!]
  const changed: string[] = []
  const follower = new McpListAccount({
    list: { servers: async () => local, change: async (change) => void changed.push(change.action === "put" ? change.server.name : change.action) },
    read: () => written ?? { tool: account.tool! },
    write: async (list) => void (written = list),
    file: join(root, "mcp-list-account.json"),
    home: "C:\\Users\\someone",
  })
  await follower.follow()
  assert.deepEqual(Object.keys(written ?? {}).sort(), ["docs", "tool"], "only the server any device reaches goes up, and another device's stays")
  assert.deepEqual(changed, [], "and another device's isn't put here")
  console.log("ok  a server only one device can reach is never shared or served elsewhere")
} finally {
  await rm(root, { recursive: true, force: true })
}
