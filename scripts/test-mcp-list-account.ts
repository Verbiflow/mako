import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { McpListServer } from "@mako/host/contracts/mcp-skills-integrations"
import { readyForMove } from "@mako/host/conversations/move-arrival"
import { PreferenceStore } from "@mako/host/harnesses/preferences"
import type { Preferences } from "@mako/protocol/preferences"
import { memorySecrets } from "@mako/host/base/secrets"
import { PREFERENCE_SCHEMAS, type AccountMcpList } from "@mako/host/contracts/preferences"
import { McpList } from "@mako/host/tools/mcp-list"
import { McpListAccount } from "@mako/host/tools/mcp-list-account"
import { SyncAreas } from "@mako/host/base/sync-areas"

/**
 * Mako's own MCP list follows the account (`mcp.list`, `tools/mcp-list-account.ts`): a server added, changed or removed
 * on one device reaches another at its next look, the account's standing where both changed; definitions only, a
 * server's values staying on the device that was given them; a local folder's project server staying on its device; a
 * removal kept for a month, then forgotten. Two devices' lists in scratch files, one account preference between them.
 */
const root = await mkdtemp(join(tmpdir(), "mako-mcp-list-account-"))
const areas = new SyncAreas()
const keeping = areas.follow()
try {
  let account: AccountMcpList = {}
  let now = 1_000_000
  const device = (name: string) => {
    const secrets = memorySecrets()
    const list = new McpList(join(root, name, "mcp-servers.json"), secrets)
    const follow = new McpListAccount({
      list,
      read: () => account,
      write: async (next) => {
        account = PREFERENCE_SCHEMAS["mcp.list"].parse(next)
      },
      file: join(root, name, "mcp-list-account.json"),
      now: () => now,
    })
    return { list, follow, secrets }
  }
  const laptop = device("laptop")
  const studio = device("studio")
  const linear = { name: "linear", enabled: true, secrets: ["Authorization"], transport: "http" as const, url: "https://mcp.linear.app/mcp" }

  // Added on the laptop with its value: the account gets the definition, the studio the server, and no value moves.
  await laptop.list.change({ action: "put", server: linear })
  await laptop.list.change({ action: "secret", name: "linear", secret: "Authorization", value: "Bearer laptop-only-value" })
  assert.deepEqual(await laptop.follow.follow(), { here: [], account: ["linear"] })
  assert.deepEqual(account.linear?.server, linear)
  assert.ok(!JSON.stringify(account).includes("laptop-only-value"), "no value goes to the account")
  assert.deepEqual(await studio.follow.follow(), { here: ["linear"], account: [] })
  assert.deepEqual(await studio.list.server("linear"), linear)
  assert.deepEqual((await studio.list.missing()).get("linear"), ["Authorization"], "the studio waits on its own value")
  assert.equal(await studio.secrets.read("mcp-secret", "linear/authorization"), null)
  assert.deepEqual(await laptop.follow.follow(), { here: [], account: [] }, "a look with nothing new changes nothing")
  console.log("ok  a server added on one device reaches another by its definition; its value stays where it was given")

  // Changed on the studio: the laptop takes it. Removed on the laptop: the studio removes it, and the removal stays.
  now += 60_000
  await studio.list.change({ action: "enable", name: "linear", enabled: false })
  assert.deepEqual((await studio.follow.follow()).account, ["linear"])
  assert.deepEqual((await laptop.follow.follow()).here, ["linear"])
  assert.equal((await laptop.list.server("linear"))?.enabled, false)
  now += 60_000
  await laptop.list.change({ action: "remove", name: "linear" })
  assert.deepEqual((await laptop.follow.follow()).account, ["linear"])
  assert.equal(account.linear?.server, null, "a removal is kept as one")
  assert.deepEqual((await studio.follow.follow()).here, ["linear"])
  assert.equal(await studio.list.server("linear"), undefined)
  console.log("ok  an edit and a removal on either device reach the other")

  // Both changed since they last agreed: the account's stands.
  const sentry = { name: "sentry", enabled: true, secrets: [], transport: "http" as const, url: "https://mcp.sentry.dev/mcp" }
  await laptop.list.change({ action: "put", server: sentry })
  await laptop.follow.follow()
  await studio.follow.follow()
  now += 60_000
  await laptop.list.change({ action: "put", server: { ...sentry, url: "https://mcp.sentry.dev/v2" } })
  await studio.list.change({ action: "put", server: { ...sentry, url: "https://mcp.sentry.dev/v3" } })
  await studio.follow.follow()
  assert.deepEqual((await laptop.follow.follow()).here, ["sentry"])
  const kept = await laptop.list.server("sentry")
  assert.equal(kept?.transport === "http" && kept.url, "https://mcp.sentry.dev/v3", "the edit the account took first stands")
  console.log("ok  where both changed, the account's stands")

  // A project's server follows by its repository; one of a folder without a GitHub remote stays on its device.
  await laptop.list.change({ action: "put", server: { name: "docs", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["docs-mcp"], project: "github.com/acme/app" } })
  await laptop.list.change({ action: "put", server: { name: "scratch", enabled: true, secrets: [], transport: "stdio", command: "npx", args: ["scratch-mcp"], project: "/Users/you/scratch/.git" } })
  await laptop.follow.follow()
  assert.ok(account.docs && !account.scratch, "a GitHub project's server follows, a local folder's doesn't")
  console.log("ok  a project's server follows by its repository; a local folder's stays")

  // A removal is forgotten a month on; a look asked for while one runs joins it.
  now += 31 * 24 * 60 * 60_000
  await laptop.list.change({ action: "put", server: { ...linear, name: "notes" } })
  const [first, second] = await Promise.all([laptop.follow.follow(), laptop.follow.follow()])
  assert.equal(first, second, "one look at a time")
  assert.equal(account.linear, undefined, "a month-old removal is forgotten")
  assert.ok(JSON.parse(await readFile(join(root, "laptop", "mcp-list-account.json"), "utf8")).servers.notes, "what they agreed on is kept")
  console.log("ok  removals are forgotten after a month, and looks don't overlap")
  const mcp = areas.readings().areas.find((area) => area.area === "mcp-sync")
  assert.equal(mcp?.label, "Your MCP servers")
  assert.ok(mcp?.lastOkAt, "each look says where the list stands in Settings › Diagnostics")
  console.log("ok  each MCP list look reports to the sync areas")
  await checkOwnership(root)
  await checkMove(root)
} finally {
  keeping()
  await rm(root, { recursive: true, force: true })
}

function moving(folder: string, servers: McpListServer[]) {
  const local = new McpList(join(folder, "servers.json"), memorySecrets())
  const counts = { reads: 0, writes: 0, warm: 0 }
  const applied: string[] = []
  const logs: string[] = []
  const remote = (entries: McpListServer[]): Preferences => ({
    "mcp.list": { at: 1, op: "fixture", value: Object.fromEntries(entries.map((server) => [server.name, { server, at: 1 }])) },
  })
  let held = remote(servers)
  let revision = 1
  const answer = () => ({ account: "fixture", preferences: held, revision })
  const account = {
    account: "fixture", origin: "https://example.com",
    read: async () => { counts.reads++; return answer() },
    write: async (edits: Preferences) => {
      counts.writes++
      held = { ...held, ...edits }
      revision++
      return answer()
    },
  }
  const preferences = new PreferenceStore({
    file: join(folder, "preferences.json"), account, announce: () => {},
    log: (message, fields) => logs.push(message + JSON.stringify(fields)),
  })
  const list = {
    servers: () => local.servers(),
    change: async (change: Parameters<McpList["change"]>[0]) => {
      applied.push(change.action === "put" ? change.server.name : change.name)
      await local.change(change)
    },
  }
  const mirror = new McpListAccount({
    list,
    file: join(folder, "agreed.json"),
    read: () => preferences.value("mcp.list") ?? {},
    write: (value) => preferences.setAndConfirm("mcp.list", value),
  })
  const arrive = () => readyForMove({
    workspaceSettled: async () => ({ path: folder }),
    refreshMcp: () => mirror.followForMove(() => preferences.syncForMove()),
    warm: async () => { counts.warm++ },
  }, { folder, harnesses: ["fixture"] })
  const depart = () => mirror.followForMove(() => preferences.syncForMove())
  return {
    local, list, mirror, arrive, depart, counts, applied, preferences, account, logs,
    replace: (next: McpListServer[]) => { held = remote(next); revision++ },
  }
}

async function checkMove(root: string) {
  const server = { name: "fixture", transport: "http" as const, url: "https://example.com/mcp", enabled: true, secrets: [] }
  const second = { ...server, name: "another" }
  const source = moving(join(root, "source"), [server])
  await source.depart()
  source.replace([server, second])
  await source.depart()
  assert.deepEqual(await source.local.servers(), [second, server])
  assert.deepEqual(source.counts, { reads: 2, writes: 0, warm: 0 })
  console.log("ok  departure applies a new remote definition before claiming agreement")

  const device = moving(join(root, "partial"), [server, second])
  const apply = device.list.change
  device.list.change = async (change) => {
    if (change.action === "put" && change.server.name === second.name) throw new Error("private fixture detail")
    await apply(change)
  }
  await assert.rejects(device.arrive(), /couldn’t read the account’s MCP servers, so this Thread stays where it was/)
  assert.equal(device.counts.warm, 0)
  assert.deepEqual(device.applied, [server.name])
  assert.deepEqual(await device.mirror.follow(), { here: [], account: [] }, "background repair tolerates the same failure")
  await assert.rejects(device.depart(), /^Error: Couldn’t refresh MCP definitions\.$/)
  device.list.change = apply
  await device.arrive()
  assert.deepEqual(device.applied, [server.name, second.name], "only the missing change is retried")
  assert.equal(device.counts.warm, 1)
  const reads = device.counts.reads
  await device.arrive()
  assert.deepEqual(device.counts, { reads: reads + 1, writes: 0, warm: 2 })
  assert.equal(device.applied.length, 2)
  console.log("ok  a partial apply prevents warmup and a successful retry keeps the unchanged path to one read")

  const overlap = moving(join(root, "overlap"), [server])
  await overlap.preferences.syncForMove()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const working = overlap.list.change
  overlap.list.change = async () => {
    entered.resolve()
    await release.promise
    throw new Error("private fixture detail")
  }
  const background = overlap.mirror.follow()
  await entered.promise
  const refused = assert.rejects(overlap.depart(), /^Error: Couldn’t refresh MCP definitions\.$/)
  release.resolve()
  await Promise.all([refused, background])
  overlap.list.change = working
  await overlap.arrive()
  assert.equal(overlap.counts.warm, 1)

  const stale = moving(join(root, "changed"), [server])
  const first = stale.list.change
  stale.list.change = async (change) => {
    await first(change)
    stale.replace([second])
    await stale.preferences.syncForMove()
  }
  await assert.rejects(stale.arrive(), /MCP/)
  assert.equal(stale.counts.warm, 0)
  stale.list.change = first
  await stale.arrive()
  assert.deepEqual(await stale.local.servers(), [second])
  console.log("ok  joining background repair shares failures, and a newer account list invalidates an earlier apply")

  const silent = moving(join(root, "unapplied"), [server])
  const change = silent.list.change
  silent.list.change = async () => {}
  await assert.rejects(silent.arrive(), /MCP/)
  silent.list.change = change
  await silent.arrive()
  assert.deepEqual(await silent.local.servers(), [server], "the missed put cannot become an outgoing removal")
  assert.equal(silent.counts.writes, 0)

  const offline = moving(join(root, "offline-write"), [])
  await offline.local.change({ action: "put", server })
  const write = offline.account.write
  let attempts = 0
  offline.account.write = async () => { attempts++; throw new Error("private fixture detail") }
  await assert.rejects(offline.arrive(), /MCP/)
  assert.equal(offline.counts.warm, 0)
  assert.equal(attempts, 1)
  assert.ok(!offline.logs.join("").includes("private fixture detail"))
  assert.ok(offline.logs.some((line) => line.includes('"outcome":"failed"') && line.includes('"errorClass":"Error"') && line.includes('"keys":"mcp.list"')), "the failure stays diagnosable: its class and the keys left unsent, never its message")
  offline.account.write = write
  await offline.arrive()
  assert.equal(offline.counts.warm, 1)
  assert.equal(offline.counts.writes, 1)
  console.log("ok  a queued preference edit needs a receipt before warmup")

  const full = moving(join(root, "full"), [])
  const entries = Array.from({ length: 65 }, (_, i) => ({ ...server, name: "part-" + i }))
  full.list.servers = async () => entries
  await assert.rejects(full.depart(), /MCP/)
  await assert.rejects(full.arrive(), /MCP/)
  assert.equal(full.counts.writes, 0)
  assert.equal(full.counts.warm, 0)
  entries.pop()
  await full.depart()
  assert.equal(full.counts.writes, 1)
  assert.equal(full.counts.reads, 3, "one fresh answer for each attempt, including the two that refused")
  assert.equal(Object.keys(full.preferences.value("mcp.list") ?? {}).length, 64)

  const large = moving(join(root, "large"), [])
  for (let i = 0; i < 12; i++) await large.local.change({ action: "put", server: { ...server, name: "part-" + i, url: server.url + "/" + "a".repeat(1500) } })
  await assert.rejects(large.depart(), /MCP/)
  await assert.rejects(large.arrive(), /MCP/)
  assert.equal(large.counts.writes, 0)
  assert.equal(large.counts.warm, 0)
  assert.deepEqual(await large.mirror.follow(), { here: [], account: [] })
  for (let i = 1; i < 12; i++) await large.local.change({ action: "remove", name: "part-" + i })
  await large.depart()
  assert.equal(large.counts.writes, 1)
  console.log("ok  an oversized list cannot claim readiness or lose edits before the person reduces it")
}

async function checkOwnership(root: string) {
  const folder = join(root, "owners")
  const secrets = memorySecrets()
  const open = () => new McpList(join(folder, "mcp-servers.json"), secrets)
  const server = (name: string) => ({ name, enabled: true, secrets: [], transport: "http" as const, url: "https://example.com/mcp" })
  const writes: string[] = []
  const held = new Map<string, AccountMcpList>()
  const bind = (list: McpList, owner: string) => McpListAccount.bind(list, {
    owner,
    read: () => held.get(owner) ?? {},
    write: async (next) => {
      writes.push(owner)
      held.set(owner, next)
    },
  })!
  const original = open()
  await original.change({ action: "put", server: server("local") })
  const a = bind(original, "a")
  await a.follow()
  assert.deepEqual(await original.servers(), [])
  const shared = server("shared")
  await original.change({ action: "put", server: shared })
  const key = original.signInKey(shared.name)
  await a.follow()
  const b = bind(original, "b")
  assert.notEqual(original.signInKey(shared.name), key)
  await b.follow()
  assert.deepEqual(await original.listed(), [])
  assert.deepEqual(writes, ["a"])
  const pending = bind(original, "a")
  assert.deepEqual(await original.listed(), [shared], "an empty second account cannot remove the first list")
  await original.change({ action: "enable", name: shared.name, enabled: false })
  McpListAccount.bind(original)
  assert.deepEqual(await original.listed(), [server("local")])
  await pending.follow()
  await assert.rejects(pending.followForMove(async () => {}), /MCP/)
  const restarted = open()
  await bind(restarted, "b").follow()
  assert.deepEqual(writes, ["a"])
  await bind(restarted, "a").follow()
  assert.deepEqual(writes, ["a", "a"])
  assert.equal(held.get("a")?.shared?.server?.enabled, false, "only A resumes its pending edit")
  assert.equal(restarted.signInKey(shared.name), key)
  console.log("ok  signed-out list, server keys, pending edits and agreements stay with their owner across restart")

  held.set("repair", { one: { server: server("one"), at: 1 }, two: { server: server("two"), at: 1 } })
  const repair = bind(restarted, "repair")
  const seen = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const servers = restarted.servers.bind(restarted)
  restarted.servers = async () => {
    const result = await servers()
    seen.resolve()
    await resume.promise
    return result
  }
  const following = repair.follow()
  await seen.promise
  McpListAccount.bind(restarted)
  resume.resolve()
  assert.deepEqual(await following, { here: [], account: [] })
  restarted.servers = servers
  assert.deepEqual(await restarted.servers(), [server("local")])
  const returned = bind(restarted, "repair")
  assert.deepEqual(await restarted.servers(), [])
  await returned.follow()
  assert.equal((await restarted.servers()).length, 2)
  const queued = restarted.change({ action: "remove", name: "one" })
  const replacement = bind(restarted, "b")
  await assert.rejects(queued, /account changed/)
  await replacement.follow()
  assert.deepEqual(await restarted.servers(), [])
  assert.deepEqual(writes, ["a", "a"])
  console.log("ok  sign-out during a stalled read retires the repair and a queued edit cannot reach another account")

  const signOut = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  restarted.signOut = () => {
    started.resolve()
    return signOut.promise
  }
  const authorized = { ...server("oauth"), auth: "oauth" as const }
  held.set("oauth", { oauth: { server: authorized, at: 1 } })
  const removing = bind(restarted, "oauth")
  await removing.follow()
  held.set("oauth", { oauth: { server: null, at: 2 } })
  const removal = removing.follow()
  await started.promise
  bind(restarted, "b")
  await restarted.change({ action: "put", server: server("other") })
  signOut.resolve()
  await removal
  assert.deepEqual(await restarted.servers(), [server("other")])
  bind(restarted, "oauth")
  assert.deepEqual(await restarted.servers(), [authorized], "a sign-out during local removal retires the write before publication")

  const local = { ...server("one"), project: folder }
  const collision = bind(restarted, "collision")
  await restarted.change({ action: "put", server: local })
  held.set("collision", { one: { server: server("one"), at: 1 } })
  await assert.rejects(collision.followForMove(async () => {}), /MCP/)
  assert.deepEqual(await restarted.servers(), [local])
}
