import "./lib/scratch-git.mjs"
/**
 * A project's environment variables on this side: Settings' view, the host's methods and the agents' tool answer names,
 * scopes and times and never a value; a value goes up once, in the write; a Thread here of a project turned on gets the
 * values in its processes' environment, and every value held is hidden from what a conversation records.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { promisify } from "node:util"
import { Git } from "@mako/git"
import type { VariableListing, VariablePut, VariableScope } from "@mako/protocol/variables"
import { hiddenValue } from "@mako/protocol/variables"
import { heldPrintsWriter, VariableValues, placedVariableNames, redactHeld } from "@mako/host/base/variable-values"
import { MachineVariableAsks, ProjectVariables, VariableAsks, declareProjectVariablesMethods, registerVariableTools, type VariablesStore } from "@mako/host/workspaces/project-variables"
import { HostStopping } from "@mako/host/base/host-stopping"
import { maskWritten } from "@mako/host/base/written-mask"
import { hostLog, keepHostLog } from "@mako/host/base/host-log"
import { nativeStream } from "@mako/host/harnesses/native-stream"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { personOnlyAsk, type AgentAsk } from "@mako/host/contracts/agent-asks"
import { agentAskWords } from "@mako/host/contracts/agent-ask-words"
import { folderRepository } from "@mako/host/conversations/cloud-conversations"
import { ThreadStore } from "@mako/host/threads/store"
import { PROJECT_CHECKOUT_FILE } from "@mako/host/contracts/thread-worktrees"
import { commandEnvironment, environmentTools } from "@mako/host/workspaces/environment-tools"
import { RecipeApprovals } from "@mako/host/workspaces/recipe-approvals"
import { TraceRefresh } from "@mako/host/workspaces/app-probe"
import { ThreadProcesses } from "@mako/host/workspaces/thread-processes"
import { RECIPE_PATH, RecipeSchema, recipeFingerprint } from "@mako/host/workspaces/thread-recipe"
import { reapApps } from "./lib/reap-apps.ts"
import { applyThreadEnvironment, ThreadEnvironments } from "@mako/host/workspaces/thread-environment"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"

/** A tool's answer, as the agent's client reads it: its text parts. */
const CallSchema = z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })) })
/** A local Thread's ID, as the Thread store makes them. */
const LOCAL_THREAD = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"

const run = promisify(execFile)
const scratch = await mkdtemp(join(tmpdir(), "mako-project-variables-"))
after(() => rm(scratch, { recursive: true, force: true }))
const git = new Git()
after(() => git.close())
const REPOSITORY = "https://github.com/acme/shop"
const DEVICE = "device-mac"
const OWNER = { account: "owner", device: DEVICE }
/** Values that must never come back out of anything here but a Thread's held values and its processes' environment. */
const VALUES = { project: "project-secret-41c9a7", personal: "personal-secret-8d2f10", thread: "thread-secret-c03e55", replaced: "replaced-secret-77ab21" }

/** The account in memory, as the gateway keeps it: listings without values, values only to a device turned on. */
function memoryAccount() {
  const kept = new Map<string, { listing: VariableListing; value: string }>()
  const here = new Set<string>()
  const puts: VariablePut[] = []
  let takes = 0
  const key = (name: string, scope: VariableScope, thread?: string) => `${scope}:${thread ?? ""}:${name}`
  const store: VariablesStore = {
    list: async (repository, thread) => {
      assert.ok(repository === undefined || repository === REPOSITORY)
      const variables = structuredClone([...kept.values()].map((each) => each.listing).filter((listing) => listing.scope !== "thread" || thread === "*" || listing.thread === thread))
      return repository ? { variables, local: { devices: [...here] } } : { variables }
    },
    put: async (put) => {
      puts.push(structuredClone(put))
      const listing: VariableListing = { name: put.name, scope: put.scope, updatedAt: Date.now(), updatedBy: { kind: "device", name: "Test Mac" } }
      if (put.thread) listing.thread = put.thread
      kept.set(key(put.name, put.scope, put.thread), { listing, value: put.value })
      return structuredClone(listing)
    },
    remove: async (name, scope, where) => kept.delete(key(name, scope, where.thread)),
    here: async (_repository, on) => {
      if (on) here.add(DEVICE)
      else here.delete(DEVICE)
      return [...here]
    },
    take: async (_repository, thread) => {
      takes += 1
      if (!here.has(DEVICE)) throw new Error("not turned on")
      const variables: Record<string, string> = {}
      for (const scope of ["personal", "project", "thread"] as const)
        for (const each of kept.values()) if (each.listing.scope === scope && (scope !== "thread" || each.listing.thread === thread)) variables[each.listing.name] = each.value
      return { variables, versions: Object.fromEntries(Object.keys(variables).map((name) => [name, "v"])) }
    },
  }
  return { store, kept, puts, takes: () => takes }
}

async function checkout(): Promise<string> {
  const root = join(scratch, `shop-${crypto.randomUUID().slice(0, 8)}`)
  await mkdir(root, { recursive: true })
  await run("git", ["-C", root, "init", "-q"])
  return root
}

function variablesFor(account: ReturnType<typeof memoryAccount>, values = new VariableValues()) {
  return new ProjectVariables({ git, values, account: async () => ({ store: account.store, ...OWNER }), repositoryOf: async () => REPOSITORY })
}

/** Nothing in `text` (a view, an answer, an update as JSON) holds any of the test's values. */
function holdsNoValue(text: string, what: string) {
  for (const secret of Object.values(VALUES)) assert.ok(!text.includes(secret), `${what} holds a value`)
}

test("Settings' view lists names, scopes and writers, marks what a project's own overrides, and never holds a value", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  await variables.write(root, { name: "API_TOKEN", scope: "personal", value: VALUES.personal })
  let view = await variables.write(root, { name: "API_TOKEN", scope: "project", value: VALUES.project })
  view = await variables.write(root, { name: "API_TOKEN", scope: "thread", thread: "t-1", value: VALUES.thread })
  holdsNoValue(JSON.stringify(view), "the view")
  assert.deepEqual(view.variables.map((row) => [row.scope, row.overridden]), [["thread", undefined], ["project", undefined], ["personal", "project"]])
  assert.equal(view.repository, REPOSITORY)
  assert.equal(view.here, false)
  assert.deepEqual(account.puts.map((put) => [put.scope, put.repository, put.thread]), [["personal", undefined, undefined], ["project", REPOSITORY, undefined], ["thread", undefined, "t-1"]], "a value goes up once, in its write, with its project or Thread")
  await assert.rejects(variables.write(root, { name: "PATH", scope: "project", value: "x" }), /shell's own/)
  await assert.rejects(variables.write(root, { name: "A", scope: "project", value: "two\nlines" }), /one line/)
  view = await variables.remove(root, { name: "API_TOKEN", scope: "thread", thread: "t-1" })
  assert.deepEqual(view.variables.map((row) => row.scope), ["project", "personal"])
})

test("the window's methods, through the host's method table and its argument schemas, answer views, and none of them a value", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb() {}, declaring: async () => {}, work: unwatchedWork })
  declareProjectVariablesMethods(methods, variables)
  const answers = [
    await methods.invoke("mako:project-variables-write", [root, { name: "SHOP_KEY", scope: "project", value: VALUES.project }]),
    await methods.invoke("mako:project-variables-write", [root, { name: "SHOP_KEY", scope: "project", value: VALUES.replaced }]),
    await methods.invoke("mako:project-variables", [root]),
    await methods.invoke("mako:project-variables-here", [root, true]),
    await methods.invoke("mako:project-variables-remove", [root, { name: "SHOP_KEY", scope: "project" }]),
  ]
  for (const [index, answer] of answers.entries()) holdsNoValue(answer ?? "", `answer ${index}`)
  assert.equal(account.puts.length, 2)
  await assert.rejects(methods.invoke("mako:project-variables-here", [root, true, { account: "other", device: DEVICE, repository: REPOSITORY }]), /changed/)
  await methods.invoke("mako:project-variables-write", [root, { name: "EXTRA", scope: "project", value: "a-value-of-its-own", extra: VALUES.project }])
  holdsNoValue(JSON.stringify(account.puts.at(-1)), "a write's own fields: anything more is left out before it reaches the account")
  await assert.rejects(methods.invoke("mako:project-variables-write", [root, { name: "A", scope: "project", value: "x".repeat(4_097) }]))
  // A card's value, by the repository or Thread its ask named (a cloud Thread's folder isn't this Mac's): answered with nothing.
  const card = { name: "CARD_KEY", scope: "project", repository: REPOSITORY, value: VALUES.thread }
  await assert.rejects(methods.invoke("mako:variables-put", [card]))
  await assert.rejects(methods.invoke("mako:variables-put", [card, { ...OWNER, device: "previous" }]), /changed/)
  await assert.rejects(methods.invoke("mako:variables-put", [card, { ...OWNER, account: "previous" }]), /changed/)
  assert.equal(account.puts.length, 3, "a stale desk sends nothing to the store")
  assert.equal(await methods.invoke("mako:variables-put", [card, OWNER]), undefined)
  assert.deepEqual(account.puts.at(-1), card, "the owner stays out of the value")
  await methods.invoke("mako:variables-put", [{ name: "CARD_KEY", scope: "thread", thread: LOCAL_THREAD, value: VALUES.thread }, OWNER])
  assert.equal(account.puts.at(-1)?.thread, LOCAL_THREAD)
  await assert.rejects(methods.invoke("mako:variables-put", [{ name: "CARD_KEY", scope: "project", value: VALUES.thread }, OWNER]), /names its repository/)
  await assert.rejects(methods.invoke("mako:variables-put", [{ name: "MAKO_KEY", scope: "project", repository: REPOSITORY, value: VALUES.thread }, OWNER]), /Mako's own/)
})

test("a switch during the final response leaves the card unanswered without replaying the write", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const save = account.store.put
  account.store.put = async (put, expected) => {
    assert.deepEqual(expected, OWNER)
    const listing = await save(put)
    account.store.accountId = () => "other"
    return listing
  }
  await assert.rejects(variables.put({ name: "CARD_KEY", scope: "project", repository: REPOSITORY, value: VALUES.thread }, OWNER), /changed/)
  assert.equal(account.puts.length, 1)
})

test("a Thread here of a project turned on gets the values in its processes' environment; off, none", async () => {
  const account = memoryAccount()
  const values = new VariableValues()
  const variables = variablesFor(account, values)
  const root = await checkout()
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  await variables.write(root, { name: "MY_KEY", scope: "personal", value: VALUES.personal })
  assert.deepEqual(await variables.prepare(root, LOCAL_THREAD), {}, "off for this Mac: nothing is taken")
  assert.equal(account.takes(), 0)
  assert.deepEqual(values.held(), [])

  await variables.setHere(root, true)
  const taken = await variables.prepare(root, LOCAL_THREAD)
  assert.deepEqual(taken, { MY_KEY: VALUES.personal, SHOP_KEY: VALUES.project })
  assert.deepEqual(values.of(LOCAL_THREAD), taken, "held in this host's memory, to hide them too")
  const env: NodeJS.ProcessEnv = {}
  applyThreadEnvironment(env, { thread: ThreadIdSchema.parse(LOCAL_THREAD), app: AppKeySchema.parse("folder-0000000000000000"), host: "shop.thread.localhost", port: 20_000, ports: 10, dataDir: join(scratch, "data"), values: { PORT: "20000", SHOP_KEY: "the recipe's own" }, variables: taken })
  assert.equal(env.MY_KEY, VALUES.personal)
  assert.equal(env.SHOP_KEY, "the recipe's own", "the recipe's values win a name they share")
  assert.equal(env.MAKO_THREAD_VARIABLES, "MY_KEY,SHOP_KEY")
  // A Mako started inside that Thread clears what Mako set before setting its own.
  const nested = { ...env }
  applyThreadEnvironment(nested, undefined)
  assert.equal(nested.MY_KEY, undefined)

  await variables.prepare(root, LOCAL_THREAD)
  assert.equal(account.takes(), 2, "a later launch renews its lease")
  await variables.put({ name: "SHOP_KEY", scope: "project", repository: "https://github.com/Acme/Shop.git", value: VALUES.replaced }, OWNER)
  assert.equal(Object.keys(values.of(LOCAL_THREAD)).length, 0, "a replacement through another GitHub spelling clears the old launch values")
  assert.equal((await variables.prepare(root, LOCAL_THREAD)).SHOP_KEY, VALUES.replaced, "a replaced value reaches the next process")

  await variables.setHere(root, false)
  assert.deepEqual(await variables.prepare(root, LOCAL_THREAD), {}, "turned off, it holds none")
  assert.deepEqual(values.held(), [])
})

test("a signed-in device needs project approval even when it can manage variables without cloud compute", async () => {
  const { store, takes } = memoryAccount()
  const root = await checkout()
  let account: string | undefined = "owner"
  let device = DEVICE
  store.accountId = () => account
  const source = {
    variables: store, id: async () => account, deviceId: async () => device,
    cloudBlocked: async () => "no-cloud" as const,
  }
  const variables = new ProjectVariables({
    git, values: new VariableValues(), account: () => ProjectVariables.deviceAccount(source), repositoryOf: async () => REPOSITORY,
  })
  const launch = async () => Object.keys(await variables.prepare(root, LOCAL_THREAD))
  const written = await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  assert.equal(written.state, "ready")
  assert.equal(written.here, false)
  assert.deepEqual(await launch(), [])
  assert.equal(takes(), 0)
  await variables.setHere(root, true, written.target)
  assert.deepEqual(await launch(), ["SHOP_KEY"])
  device = "other"
  assert.deepEqual(await launch(), [])
  device = DEVICE
  await variables.setHere(root, false)
  assert.deepEqual(await launch(), [])
  account = undefined
  assert.equal((await variables.view(root)).state, "signed-out")
  await assert.rejects(variables.setHere(root, true), /Sign in/)
  account = "owner"
  source.deviceId = async () => { account = "changed"; return DEVICE }
  await assert.rejects(variables.setHere(root, true), /Sign in/)
  assert.equal(takes(), 1)
})

test("an unsupported gateway costs one lookup across launches and a fresh listing discovers support", async () => {
  const { store, takes } = memoryAccount()
  const root = await checkout()
  let account = "owner"
  store.accountId = () => account
  let enabled = false
  const list = store.list
  let listings = 0
  store.list = async (...args) => {
    listings++
    return enabled ? list(...args) : undefined
  }
  let projects = 0
  const variables = new ProjectVariables({
    git, values: new VariableValues(), account: async () => ({ store, device: DEVICE }),
    repositoryOf: async () => { projects++; return REPOSITORY },
  })
  const burst = (same: boolean) => Promise.all(Array.from({ length: 40 }, (_, i) => variables.prepare(root, same ? LOCAL_THREAD : `t-${i}`)))
  await burst(false)
  for (let i = 0; i < 40; i++) assert.deepEqual(await variables.prepare(root, `t-${i}`), {})
  assert.equal(listings, 1)
  assert.equal(projects, 1)
  assert.equal(takes(), 0)

  account = "another"
  await burst(true)
  assert.equal(projects, 2, "parallel launches of one Thread share the Git lookup")
  assert.equal(listings, 2, "an account switch must check its own gateway")
  assert.equal((await variables.view(root)).state, "unavailable")
  enabled = true
  assert.equal((await variables.view(root)).state, "ready")
  assert.deepEqual(await variables.prepare(root, LOCAL_THREAD), {})
  assert.equal(takes(), 0, "support does not grant permission")
  const entered = Promise.withResolvers<void>()
  const missing = Promise.withResolvers<undefined>()
  store.list = async () => { entered.resolve(); return missing.promise }
  const old = variables.view(root)
  await entered.promise
  store.list = list
  await variables.setHere(root, true)
  missing.resolve(undefined)
  await old
  await variables.prepare(root, LOCAL_THREAD)
  assert.equal(takes(), 1, "a delayed missing response cannot hide a later approval")
})

test("concurrent discovery retries errors and leaves every Thread its own take and checkout recheck", async () => {
  const root = await checkout()
  let lookups = 0
  let listings = 0
  let offline = true
  const threads = new Set<string>()
  const { store } = memoryAccount()
  store.list = async () => {
    listings++
    if (offline) throw new Error("offline")
    return { variables: [], local: { devices: [DEVICE] } }
  }
  store.take = async (_repository, thread) => {
    if (!thread || threads.has(thread)) throw new Error("unexpected take")
    threads.add(thread)
    return { variables: { THREAD: thread }, versions: {} }
  }
  const variables = new ProjectVariables({
    git, values: new VariableValues(), account: async () => ({ store, device: DEVICE }),
    repositoryOf: async () => { lookups++; return REPOSITORY },
  })
  const burst = () => Promise.all(Array.from({ length: 40 }, (_, i) => variables.prepare(root, `launch-${i}`)))
  assert.ok((await burst()).every((result) => !Object.keys(result).length))
  assert.deepEqual([lookups, listings, threads.size], [1, 1, 0])
  offline = false
  assert.ok((await burst()).every((result, i) => result.THREAD === `launch-${i}`))
  assert.deepEqual([lookups, listings, threads.size], [42, 2, 40])
})

test("Environment edits cannot move to a different account, device or repository during a switch", async () => {
  const root = await checkout()
  const { store, puts } = memoryAccount()
  let account = "first"
  let device = DEVICE
  let repository = REPOSITORY
  store.accountId = () => account
  let switchDuringGit = false
  const variables = new ProjectVariables({
    git, values: new VariableValues(), account: async () => ({ store, device }),
    repositoryOf: async () => {
      if (switchDuringGit) account = "second"
      return repository
    },
  })
  const { target } = await variables.view(root)
  assert.ok(target)
  account = "second"
  await assert.rejects(variables.write(root, { name: "NAME", scope: "project", value: VALUES.project }, target), /changed/)
  assert.equal(puts.length, 0)
  account = "first"
  device = "other"
  await assert.rejects(variables.remove(root, { name: "NAME", scope: "project" }, target), /changed/)
  device = DEVICE
  repository = "https://github.com/other/shop"
  await assert.rejects(variables.setHere(root, true, target), /changed/)
  repository = REPOSITORY
  switchDuringGit = true
  await assert.rejects(variables.setHere(root, true, target), /changed/)
  assert.deepEqual((await store.list(REPOSITORY))?.local?.devices, [])
})

test("a project listing cannot follow a changed account through Git or imply access without a repository", async () => {
  const root = await checkout()
  const { store } = memoryAccount()
  let account = "first"
  let listings = 0
  store.list = async () => {
    listings++
    return { variables: [{ scope: "personal", name: "PERSONAL", updatedBy: { kind: "web" }, updatedAt: 1 }] }
  }
  const variables = new ProjectVariables({
    git, values: new VariableValues(), account: async () => ({ store, account, device: DEVICE }),
    repositoryOf: async () => {
      if (account === "first") { account = "second"; return REPOSITORY }
      throw new Error("No repository")
    },
  })
  const changed = await variables.view(root)
  assert.ok(changed.problem)
  assert.deepEqual(changed.variables, [])
  assert.equal((await variables.view(root)).state, "no-repository")
  assert.deepEqual(await variables.names(root), [])
  assert.equal(listings, 0)
})

test("a variable read belongs to one project and device, even across concurrent launches and revocation", async () => {
  const account = memoryAccount()
  const root = await checkout()
  const values = new VariableValues()
  let device = DEVICE
  const variables = new ProjectVariables({ git, values, account: async () => ({ store: account.store, device }), repositoryOf: async () => REPOSITORY })
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  await variables.setHere(root, true)
  const original = account.store.take
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  account.store.take = async (...args) => {
    const reply = await original(...args)
    entered.resolve()
    await release.promise
    return reply
  }
  const starting = variables.prepare(root, LOCAL_THREAD)
  await entered.promise
  await variables.setHere(root, false)
  release.resolve()
  assert.deepEqual(await starting, {}, "an old reply cannot restore access")
  assert.deepEqual(values.held(), [])
  account.store.take = original
  await account.store.here(REPOSITORY, true)
  const results = await Promise.all(Array.from({ length: 5 }, () => variables.prepare(root, LOCAL_THREAD)))
  assert.ok(results.every((result) => result.SHOP_KEY === VALUES.project))
  assert.equal(account.takes(), 2, "the burst takes once after the first invalidated take")
  device = "another-device"
  assert.deepEqual(await variables.prepare(root, LOCAL_THREAD), {}, "the cache cannot cross devices")
  assert.deepEqual(values.held(), [])
})

test("every held value is hidden in a conversation's updates, however deep, and an update without one is the same object", async () => {
  const values = new VariableValues()
  values.hold(LOCAL_THREAD, { DB_PASSWORD: VALUES.thread, SHORT: "abc", QUOTED: 'say "hi"\\there' })
  await values.settled()
  const update = { kind: "tool", id: "1", input: { command: `psql --password ${VALUES.thread}` }, output: [{ text: `ok ${VALUES.thread} abc` }, { text: 'and say "hi"\\there' }], at: 1 }
  const hidden = redactHeld(update, values.redaction())
  assert.equal(hidden.input.command, `psql --password ${hiddenValue("DB_PASSWORD")}`)
  assert.equal(hidden.output[0]!.text, `ok ${hiddenValue("DB_PASSWORD")} abc`, "a value too short to hide stays")
  assert.equal(hidden.output[1]!.text, `and ${hiddenValue("QUOTED")}`, "a value JSON escapes is found as written")
  holdsNoValue(JSON.stringify(hidden), "the hidden update")
  const plain = { kind: "text", text: "nothing secret here" }
  assert.equal(redactHeld(plain, values.redaction()), plain)
  values.hold(LOCAL_THREAD, {})
  await values.settled()
  assert.equal(redactHeld(update, values.redaction()), update, "nothing held, nothing changes")
})

test("a host keeps prints of what it holds, never a value, and what it held stays hidden once it's changed or gone", async () => {
  const records = join(scratch, "records")
  const values = new VariableValues(heldPrintsWriter(records, join(scratch, "data-root")))
  values.hold(LOCAL_THREAD, { DB_PASSWORD: VALUES.thread })
  await values.settled()
  const folder = join(records, "held")
  for (const name of await readdir(folder)) holdsNoValue(await readFile(join(folder, name), "utf8"), `the held folder's ${name}`)
  values.hold(LOCAL_THREAD, { DB_PASSWORD: VALUES.replaced })
  await values.settled()
  assert.equal(redactHeld(`old ${VALUES.thread} new ${VALUES.replaced}`, values.redaction()), `old ${hiddenValue("DB_PASSWORD")} new ${hiddenValue("DB_PASSWORD")}`, "a changed value's old one stays hidden")
  values.hold(LOCAL_THREAD, {})
  await values.settled()
  assert.equal(redactHeld(VALUES.replaced, values.redaction()), hiddenValue("DB_PASSWORD"), "and a value no longer held")
  // A host started again hides what it held before it.
  const again = new VariableValues(heldPrintsWriter(records, join(scratch, "data-root")))
  await again.settled()
  assert.equal(redactHeld(VALUES.thread, again.redaction()), hiddenValue("DB_PASSWORD"))
  // A value the person writes in Settings is hidden before any Thread holds it.
  await again.saw("NEW_KEY", VALUES.personal)
  assert.equal(redactHeld(VALUES.personal, again.redaction()), hiddenValue("NEW_KEY"))
  assert.deepEqual(again.held(), [], "and isn't held")
})

test("on a cloud machine, the values its agent placed are hidden too, and named, never shown", async () => {
  const dir = join(scratch, "machine-vars")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "STRIPE_KEY"), VALUES.project)
  await writeFile(join(dir, "not a name"), "ignored")
  const values = new VariableValues()
  await values.readPlaced(dir)
  assert.equal(redactHeld(`key=${VALUES.project}`, values.redaction()), `key=${hiddenValue("STRIPE_KEY")}`)
  await writeFile(join(dir, "EMPTY"), "")
  await mkdir(join(dir, "FOLDER"))
  await assert.rejects(placedVariableNames(join(dir, "absent")))
  assert.deepEqual(await placedVariableNames(dir), ["STRIPE_KEY"])
  await values.readPlaced(join(scratch, "none"))
  assert.equal(redactHeld(`key=${VALUES.project}`, values.redaction()), `key=${VALUES.project}`)
})

test("the agents' environment_variables tool answers names and scopes, never a value", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  await variables.write(root, { name: "MY_KEY", scope: "personal", value: VALUES.personal })
  await variables.write(root, { name: "SHOP_KEY", scope: "personal", value: VALUES.replaced })
  const server = new McpServer({ name: "mako-test", version: "1" })
  registerVariableTools(server, { onMachine: false, cwd: () => root, thread: () => undefined, variables, asks: undefined }, () => "c-1")
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  after(() => client.close())
  const answer = CallSchema.parse(await client.callTool({ name: "environment_variables", arguments: {} }))
  const text = answer.content.map((part) => part.text).join("\n")
  holdsNoValue(JSON.stringify(answer), "the tool's answer")
  assert.match(text, /SHOP_KEY \(this project's\)/)
  assert.match(text, /MY_KEY \(the person's own\)/)
  assert.ok(!/SHOP_KEY \(the person's own\)/.test(text), "a name the project overrides is listed once, as the project's")
  // The person's caveat: most secrets an agent needs are already in reach, so its words send it to look first.
  const listed = (await client.listTools()).tools.find((tool) => tool.name === "environment_variables")
  assert.ok(listed?.description)
  for (const words of ["Look for it yourself first", ".env files", "gh auth token", "the keychain", "Request only when none has it, never in chat"]) assert.ok(listed.description.includes(words), `the tool says ${words}`)
})

/** An agent's tool on a Mac, with the person's asks kept as a conversation keeps them, and Mako's notes to the agent. */
async function requestingAgent(variables: ProjectVariables, root: string, thread = LOCAL_THREAD, refresh?: (conversation: string) => "next-message" | "next-start") {
  const kept: AgentAsk[] = []
  const gate = new AgentAskGate({
    open: () => kept,
    raise: (_id, ask) => void kept.push(ask),
    settle: (_id, ask) => {
      const at = kept.findIndex((each) => each.id === ask)
      return at < 0 ? undefined : kept.splice(at, 1)[0]
    },
  })
  const told: Array<{ key: string; text: string }> = []
  const asks = new VariableAsks({ variables, ask: (id, want, same) => gate.ask(id, want, same), tell: async (_id, key, text) => void told.push({ key, text }), ...(refresh && { refresh }) })
  gate.runs = { variables: (id, want, ask) => asks.provided(id, want, ask) }
  gate.declined = async (id, want, ask) => { if (want.kind === "variables") await asks.declined(id, want, ask) }
  const server = new McpServer({ name: "mako-test", version: "1" })
  registerVariableTools(server, { onMachine: false, cwd: () => root, thread: () => thread, variables, asks }, () => "c-1")
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  after(() => client.close())
  const call = async (args: { action?: "list" | "request"; names?: string[]; why?: string; scope?: "thread" | "project" }) => CallSchema.parse(await client.callTool({ name: "environment_variables", arguments: args })).content.map((part) => part.text).join("\n")
  return { kept, gate, told, call }
}

test("an agent's request is one ask only the person answers; the card's values are hidden, and the agent hears only the names", async () => {
  const account = memoryAccount()
  const records = join(scratch, "records-request")
  const values = new VariableValues(heldPrintsWriter(records, join(scratch, "data-root-request")))
  const variables = variablesFor(account, values)
  const root = await checkout()
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  const agent = await requestingAgent(variables, root)

  assert.match(await agent.call({ action: "request", names: ["MAKO_TOKEN"], why: "x" }), /MAKO_TOKEN: .*Mako/)
  assert.match(await agent.call({ action: "request", names: ["STRIPE_KEY"] }), /`why`/)
  assert.equal(agent.kept.length, 0, "nothing is asked for a refused request")

  const asked = await agent.call({ action: "request", names: ["STRIPE_KEY", "SHOP_KEY"], why: "Charges in the checkout tests" })
  assert.match(asked, /SHOP_KEY is already set/)
  assert.match(asked, /Asked the person for STRIPE_KEY\./)
  await agent.call({ action: "request", names: ["STRIPE_KEY"], why: "Again" })
  assert.equal(agent.kept.length, 1, "the same names again join the open ask")
  const ask = agent.kept[0]!
  assert.deepEqual(ask.want, { kind: "variables", names: ["STRIPE_KEY"], why: "Charges in the checkout tests", scope: "project", cwd: await realpath(root), repository: REPOSITORY }, "it names the repository, so a card on any surface writes to the account")
  assert.ok(personOnlyAsk(ask.want), "an Apex never answers it")
  assert.equal(agentAskWords(ask.want, "Codex").allow, "Provide")

  // An allow before the card wrote the value applies nothing and keeps the ask.
  await assert.rejects(agent.gate.answer("c-1", ask.id, true), /STRIPE_KEY has no value yet/)
  assert.equal(agent.kept.length, 1)

  // A phone answers the card. Device approval is a separate choice.
  await variables.put({ name: "STRIPE_KEY", scope: "project", repository: REPOSITORY, value: VALUES.thread }, OWNER)
  assert.equal((await variables.view(root)).here, false)
  const answer = await agent.gate.answer("c-1", ask.id, true)
  assert.equal(answer.outcome, "answered")
  assert.equal((await variables.view(root)).here, false, "a card on another device grants no access here")
  assert.equal(agent.kept.length, 0)
  assert.equal(agent.told.length, 1)
  holdsNoValue(JSON.stringify([answer, agent.told, ask]), "the ask, its answer and the note")
  assert.match(agent.told[0]!.text, /^Provided STRIPE_KEY\. Access .* is off\.$/)
  // Hidden from the write on and available to the agent only after device approval.
  await values.settled()
  assert.equal(redactHeld(`token ${VALUES.thread}`, values.redaction()), `token ${hiddenValue("STRIPE_KEY")}`)
  const thread = ThreadIdSchema.parse(LOCAL_THREAD)
  assert.deepEqual(await variables.prepare(root, thread), {})
  await variables.setHere(root, true)
  assert.equal((await variables.prepare(root, thread)).STRIPE_KEY, VALUES.thread)

  // Not now: the agent hears so, and nothing is written.
  await agent.call({ action: "request", names: ["SENTRY_DSN"], why: "Error reports", scope: "thread" })
  const second = agent.kept[0]!
  assert.equal(second.want.kind === "variables" && second.want.thread, LOCAL_THREAD, "a Thread's variable names its Thread")
  await agent.gate.answer("c-1", second.id, false)
  assert.match(agent.told[1]!.text, /declined to provide SENTRY_DSN\. Don't ask for it again, in chat or any other way: go on without it/)
  assert.ok(!account.puts.some((put) => put.name === "SENTRY_DSN"))
})

test("a provided value is in the agent's shell from its next message when its harness reopens", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  await variables.setHere(root, true)
  const refreshed: string[] = []
  const agent = await requestingAgent(variables, root, LOCAL_THREAD, (conversation) => {
    refreshed.push(conversation)
    return "next-message"
  })
  await agent.call({ action: "request", names: ["OPENAI_API_KEY"], why: "The summary test calls the model." })
  await variables.put({ name: "OPENAI_API_KEY", scope: "project", repository: REPOSITORY, value: VALUES.project }, OWNER)
  await agent.gate.answer("c-1", agent.kept[0]!.id, true)
  assert.deepEqual(refreshed, ["c-1"], "the conversation's harness starts again on its values before the note")
  const message = agent.told.at(-1)!.text
  holdsNoValue(message, "the refresh note")
  assert.match(message, /^Provided OPENAI_API_KEY\. Your shell has it from this message on\./)
  assert.match(message, /Read it as \$NAME and never print it\./)
})

test("a delayed harness refresh distinguishes Thread-only values from project grants for shared apps", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  await variables.setHere(root, true)
  const agent = await requestingAgent(variables, root, LOCAL_THREAD, () => "next-start")
  for (const scope of ["thread", "project"] as const) {
    const name = scope === "thread" ? "PRIVATE_SETTING" : "SHOP_SETTING"
    await agent.call({ action: "request", names: [name], why: "Check the setup", scope })
    await variables.put({ name, scope, value: VALUES[scope], ...(scope === "thread" ? { thread: LOCAL_THREAD } : { repository: REPOSITORY }) }, OWNER)
    await agent.gate.answer("c-1", agent.kept[0]!.id, true)
    const message = agent.told.at(-1)!.text
    holdsNoValue(message, "the provision note")
    assert.match(message, /harness next starts/)
    assert.match(message, scope === "thread" ? /Shared apps never receive Thread-only values/ : /Approved apps .*project/)
  }
  const listing = await agent.call({ action: "list" })
  holdsNoValue(listing, "the scope guidance")
  assert.match(listing, /Shared apps never receive Thread-only values/)
  await variables.setHere(root, false)
  const disabled = await agent.call({ action: "list" })
  holdsNoValue(disabled, "the disabled project's listing")
  assert.match(disabled, /Access .* is off/)
  assert.doesNotMatch(disabled, /this project's cloud Threads/)
})

test("a cloud machine's agent asks the same way: the card writes to the account by repository, and the allow waits until the machine has it", async () => {
  const kept: AgentAsk[] = []
  const gate = new AgentAskGate({
    open: () => kept,
    raise: (_id, ask) => void kept.push(ask),
    settle: (_id, ask) => {
      const at = kept.findIndex((each) => each.id === ask)
      return at < 0 ? undefined : kept.splice(at, 1)[0]
    },
  })
  const told: string[] = []
  let checked = false
  let placed = ["DATABASE_URL"]
  const asks = new MachineVariableAsks({ ask: (id, want, same) => gate.ask(id, want, same), tell: async (_id, _key, text) => void told.push(text), repositoryOf: async () => REPOSITORY, placed: async () => {
    if (!checked) throw new Error("not mounted")
    return placed
  }, waitMs: 300 })
  gate.runs = { variables: (id, want, ask) => asks.provided(id, want, ask) }
  gate.declined = async (id, want, ask) => { if (want.kind === "variables") await asks.declined(id, want, ask) }
  const server = new McpServer({ name: "mako-test", version: "1" })
  registerVariableTools(server, { onMachine: true, cwd: () => "/home/node/shop", thread: () => LOCAL_THREAD, variables: undefined, asks }, () => "c-1")
  const [serverEnd, clientEnd] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1" })
  await Promise.all([server.connect(serverEnd), client.connect(clientEnd)])
  after(() => client.close())
  const call = async (args: { action?: "list" | "request"; names?: string[]; why?: string; scope?: "thread" | "project" }) => CallSchema.parse(await client.callTool({ name: "environment_variables", arguments: args })).content.map((part) => part.text).join("\n")

  const listed = (await client.listTools()).tools.find((tool) => tool.name === "environment_variables")
  assert.match(JSON.stringify(listed?.inputSchema), /Cloud requests apply to the project/)
  assert.match(await call({ action: "request", names: ["STRIPE_KEY"], why: "Charges" }), /verify the machine/)
  assert.equal(kept.length, 0)
  checked = true
  const asked = await call({ action: "request", names: ["STRIPE_KEY", "DATABASE_URL"], why: "Charges in the checkout tests", scope: "thread" })
  assert.match(asked, /DATABASE_URL is already set/)
  assert.match(asked, /Asked the person for STRIPE_KEY\..*kept as the project's\./)
  assert.equal(kept.length, 1)
  assert.deepEqual(kept[0]!.want, { kind: "variables", names: ["STRIPE_KEY"], why: "Charges in the checkout tests", scope: "project", cwd: "/home/node/shop", repository: REPOSITORY, machine: true })
  assert.ok(personOnlyAsk(kept[0]!.want), "an Apex never answers it")

  // An allow before the account placed the value waits, then keeps the ask: the agent hears nothing it can't use.
  await assert.rejects(gate.answer("c-1", kept[0]!.id, true), /STRIPE_KEY hasn't reached this machine yet/)
  assert.equal(kept.length, 1)
  setTimeout(() => { placed = [...placed, "STRIPE_KEY"] }, 100)
  assert.equal((await gate.answer("c-1", kept[0]!.id, true)).outcome, "answered")
  assert.equal(told.at(-1), "Provided STRIPE_KEY. Every new shell on this machine has it: read it as $NAME, and never print it.")

  await call({ action: "request", names: ["SENTRY_DSN"], why: "Error reports" })
  await gate.answer("c-1", kept[0]!.id, false)
  assert.match(told.at(-1)!, /^The person declined to provide SENTRY_DSN\./)
})

test("what the host writes beside its records masks a held value, each as long as it was", async () => {
  const values = new VariableValues()
  values.hold(LOCAL_THREAD, { STRIPE_KEY: VALUES.thread })
  await values.settled()
  const host = new HostStopping()
  host.masked = (text) => values.redaction()?.maskText(text) ?? text
  await host.run(async () => {
  const streams = join(scratch, "streams")
  const stream = nativeStream<{ text: string }>("claude", "c-1", () => ({}), streams, () => "native-1")!
  const line = stream.record({ text: `The agent echoed ${VALUES.thread} in its shell` })
  await stream.flush()
  const [file] = await readdir(join(streams, "claude"))
  const written = await readFile(join(streams, "claude", file!), "utf8")
  holdsNoValue(written, "the stream file")
  assert.ok(written.includes("[STRIPE_KEY hidden"), "the value reads as its mask")
  const range = line?.frame?.ranges?.[0]
  assert.ok(range)
  assert.equal(Buffer.byteLength(written), range[1], "every place the stream handed out still points at its line")
  assert.ok(written.slice(range[0], range[1]).includes('"message"'))

  // The host log keeps a line an agent's words reached masked too.
  const logged: string[] = []
  const stop = keepHostLog({ path: "", write: (_level, _scope, message, fields) => void logged.push(message, JSON.stringify(fields)), flush: async () => {} })
  hostLog("live", `a command ${VALUES.thread} failed`, { command: `curl -H ${VALUES.thread}` })
  stop()
  holdsNoValue(logged.join("\n"), "the host log")
  assert.equal(maskWritten("nothing held here"), "nothing held here")
  })
  // Another host's work, or none, never masks with this host's values.
  assert.equal(maskWritten(VALUES.thread), VALUES.thread)
})

test("a new launch fails closed on remote revocation or offline, even immediately after success", async () => {
  const account = memoryAccount()
  const root = await checkout()
  const values = new VariableValues()
  const variables = variablesFor(account, values)
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  await variables.setHere(root, true)
  const read = () => variables.prepare(root, LOCAL_THREAD).then(Object.keys)
  assert.deepEqual(await read(), ["SHOP_KEY"])
  await account.store.here(REPOSITORY, false)
  assert.deepEqual(await read(), [])
  assert.equal(values.held().length, 0)
  await account.store.here(REPOSITORY, true)
  assert.deepEqual(await read(), ["SHOP_KEY"])
  account.store.take = async () => { throw new Error("offline") }
  assert.deepEqual(await read(), [])
  assert.equal(values.held().length, 0)
})

test("an outstanding read cannot follow an account, device or repository change", async () => {
  const root = await checkout()
  for (const changed of ["account", "device", "repository"] as const) {
    const { store } = memoryAccount()
    const values = new VariableValues()
    const scope = { account: "one", device: DEVICE, repository: REPOSITORY }
    store.accountId = () => scope.account
    const variables = new ProjectVariables({ git, values, account: async () => ({ store, device: scope.device }), repositoryOf: async () => scope.repository })
    await store.put({ name: "SHOP_KEY", scope: "project", repository: REPOSITORY, value: VALUES.project })
    await store.here(REPOSITORY, true)
    const take = store.take
    store.take = async (...args) => {
      const taken = await take(...args)
      scope[changed] = "another"
      return taken
    }
    assert.equal(Object.keys(await variables.prepare(root, LOCAL_THREAD)).length, 0, changed)
    assert.equal(values.held().length, 0)
  }
})

test("changing repository during a delayed launch cannot evict the newer project", async () => {
  const [first, next] = await Promise.all([checkout(), checkout()])
  const { store } = memoryAccount()
  await store.put({ name: "SHOP_KEY", scope: "project", repository: REPOSITORY, value: VALUES.project })
  await store.here(REPOSITORY, true)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const values = new VariableValues()
  const variables = new ProjectVariables({
    git, values, account: async () => ({ store, device: DEVICE }),
    repositoryOf: async (project) => {
      if (project === await realpath(first)) {
        entered.resolve()
        await release.promise
        return "https://github.com/other/shop"
      }
      return REPOSITORY
    },
  })
  const old = variables.prepare(first, LOCAL_THREAD)
  await entered.promise
  assert.deepEqual(Object.keys(await variables.prepare(next, LOCAL_THREAD)), ["SHOP_KEY"])
  release.resolve()
  assert.equal(Object.keys(await old).length, 0)
  assert.deepEqual(Object.keys(values.of(LOCAL_THREAD)), ["SHOP_KEY"])
})

test("a launch after authorization checks again even while the first launch is persisting prints", async () => {
  const root = await checkout()
  const account = memoryAccount()
  await account.store.put({ scope: "project", repository: REPOSITORY, name: "SHOP_KEY", value: VALUES.project })
  await account.store.here(REPOSITORY, true)
  const records = join(scratch, "delayed-prints")
  const prints = heldPrintsWriter(records, root)
  const values = new VariableValues(prints)
  const variables = variablesFor(account, values)
  const writing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const hold = prints.hold.bind(prints)
  prints.hold = async (held) => {
    if (held.length) {
      writing.resolve()
      await release.promise
    }
    await hold(held)
  }
  const first = variables.prepare(root, LOCAL_THREAD)
  await writing.promise
  await account.store.here(REPOSITORY, false)
  const next = variables.prepare(root, LOCAL_THREAD)
  release.resolve()
  await first
  assert.equal(Object.keys(await next).length, 0)
  assert.equal(values.held().length, 0)
  await values.settled()
  const restarted = new VariableValues(heldPrintsWriter(records, root))
  await restarted.settled()
  assert.ok(redactHeld(VALUES.project, restarted.redaction()) === hiddenValue("SHOP_KEY"))
})

test("a newer authorization supersedes an earlier reply still checking its repository", async () => {
  const root = await checkout()
  const { store, takes } = memoryAccount()
  const values = new VariableValues()
  const checking = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let listings = 0
  let lookups = 0
  const list = store.list
  store.list = (...args) => { listings += 1; return list(...args) }
  const variables = new ProjectVariables({
    git, values, account: async () => ({ store, device: DEVICE }),
    repositoryOf: async () => {
      if (++lookups === 2) {
        checking.resolve()
        await release.promise
      }
      return REPOSITORY
    },
  })
  const put = (value: string) => store.put({ scope: "project", repository: REPOSITORY, name: "SHOP_KEY", value })
  await put(VALUES.project)
  await store.here(REPOSITORY, true)
  const first = variables.prepare(root, LOCAL_THREAD)
  await checking.promise
  await put(VALUES.replaced)
  const next = await variables.prepare(root, LOCAL_THREAD)
  release.resolve()
  assert.equal(Object.keys(await first).length, 0)
  assert.ok(next.SHOP_KEY === VALUES.replaced && values.of(LOCAL_THREAD).SHOP_KEY === VALUES.replaced)
  assert.equal(takes(), 2)
  assert.equal(listings, 1)
})

test("a launch cannot follow a different account on the same store while Git is resolving the project", async () => {
  const root = await checkout()
  const { store, takes } = memoryAccount()
  await store.here(REPOSITORY, true)
  let account = "first"
  store.accountId = () => account
  const variables = new ProjectVariables({
    git, values: new VariableValues(), account: async () => ({ store, device: DEVICE }),
    repositoryOf: async () => { account = "second"; return REPOSITORY },
  })
  await variables.prepare(root, LOCAL_THREAD)
  assert.equal(takes(), 0)
  await variables.prepare(root, LOCAL_THREAD)
  assert.equal(takes(), 1, "the new account can start its own process")
})

test("a warm start renews all variables together and avoids rebuilding unchanged redaction", async () => {
  const { store } = memoryAccount()
  const root = await checkout()
  const values = new VariableValues()
  const variables = new ProjectVariables({ git, values, account: async () => ({ store, device: DEVICE }), repositoryOf: async () => REPOSITORY })
  let listings = 0
  let takes = 0
  const list = store.list
  store.list = (...args) => { listings += 1; return list(...args) }
  const take = store.take
  store.take = (...args) => { takes += 1; return take(...args) }
  await store.here(REPOSITORY, true)
  for (let index = 0; index < 128; index++)
    await store.put({ name: `OPTION_${index}`, scope: "project", repository: REPOSITORY, value: crypto.randomUUID() })
  await variables.prepare(root, LOCAL_THREAD)
  const before = values.redaction()
  const times: number[] = []
  for (let index = 0; index < 20; index++) {
    const at = performance.now()
    assert.equal(Object.keys(await variables.prepare(root, LOCAL_THREAD)).length, 128)
    times.push(performance.now() - at)
  }
  assert.equal(listings, 1)
  assert.equal(takes, 21)
  assert.ok(values.redaction() === before)
  times.sort((a, b) => a - b)
  console.log(`128 variables, 20 warm starts, memory store and local Git, median ${times[10]!.toFixed(2)} ms, p95 ${times[18]!.toFixed(2)} ms`)
})

const repositoryOf = async (folder: string) => (await folderRepository(git, folder)).url

test("apps and agents share a missing endpoint until Settings recovers or the account changes", async () => {
  const root = await realpath(await checkout())
  await run("git", ["-C", root, "remote", "add", "origin", REPOSITORY])
  const { store, takes } = memoryAccount()
  let account = OWNER.account
  let supported = false
  let listings = 0
  const list = store.list
  store.list = (...args) => {
    listings++
    return supported ? list(...args) : Promise.resolve(undefined)
  }
  store.accountId = () => account
  const source = { variables: store, id: async () => account, deviceId: async () => DEVICE }
  const variables = new ProjectVariables({ git, values: new VariableValues(), account: () => ProjectVariables.deviceAccount(source), repositoryOf })
  const app = async () => Object.keys(await variables.prepareApp(root, root, async () => true))
  const agent = async () => Object.keys(await variables.prepare(root, LOCAL_THREAD))
  assert.deepEqual(await app(), [])
  assert.deepEqual(await agent(), [])
  assert.deepEqual(await app(), [])
  assert.equal(listings, 1)
  account = "replacement"
  assert.deepEqual(await agent(), [])
  assert.deepEqual(await app(), [])
  assert.equal(listings, 2)
  supported = true
  assert.equal((await variables.view(root)).state, "ready")
  assert.deepEqual(await app(), [])
  assert.equal(takes(), 0, "discovery alone does not approve a device")
  await store.put({ name: "SHOP_KEY", scope: "project", repository: REPOSITORY, value: VALUES.project })
  await variables.setHere(root, true)
  assert.deepEqual(await app(), ["SHOP_KEY"])
  assert.deepEqual(await agent(), ["SHOP_KEY"])
  assert.equal(takes(), 2)
})

test("only an approved app command gets this device's personal and project values, including in a shared worktree", async () => {
  const root = await realpath(await checkout())
  const mirror = join(scratch, "mirror")
  const records = join(scratch, "app-records")
  const account = memoryAccount()
  const values = new VariableValues(heldPrintsWriter(records, root))
  const { store } = account
  const requests: (string | undefined)[] = []
  store.accountId = () => "account"
  const take = store.take
  store.take = (repository, thread) => {
    requests.push(thread)
    return take(repository, thread)
  }
  const source = {
    variables: store, id: async () => "account", deviceId: async () => DEVICE,
    cloudBlocked: async () => "no-cloud" as const,
  }
  const variables = new ProjectVariables({ git, values, account: () => ProjectVariables.deviceAccount(source), repositoryOf })
  const threads = new ThreadStore(join(scratch, "apps.sqlite"))
  const conversationId = crypto.randomUUID()
  const { thread } = threads.registerJournal({ conversationId, harness: "codex", createdAt: Date.now(), bindings: [] }, { kind: "service", name: "migration" })
  const approvals = new RecipeApprovals(git, { read: () => undefined })
  const processes = new ThreadProcesses({ root: join(scratch, "runs"), listening: async () => false })
  const reap = reapApps(processes)
  const environments = new ThreadEnvironments({
    git, store: threads, dataRoot: join(scratch, "app-data"), approvals, listening: async () => false,
    variables: (checkout, id) => variables.prepare(checkout, id),
  })
  const tools = environmentTools({
    git, variables, approvals, where: { place: "local", platform: "mac" }, processes, traces: new TraceRefresh(),
    pressure: async () => "normal", cwd: () => root, launchedWith: (id) => environments.launchedWith(id),
    folder: (cwd, claim) => environments.forFolder(cwd, claim),
    environment: (id, cwd) => environments.forConversation(id, undefined, cwd),
  })
  const { desk } = tools
  try {
    const recipe = RecipeSchema.parse({
      setup: [{ command: "node clean.mjs", inputs: ["clean.mjs"] }],
      processes: { web: { command: "node app.mjs", ready: "node clean.mjs ready", values: { OWN_CHOICE: "recipe" } } },
      checks: { quick: "node clean.mjs" },
    })
    await mkdir(join(root, ".mako"))
    await writeFile(join(root, RECIPE_PATH), JSON.stringify(recipe))
    await writeFile(join(root, "clean.mjs"), `
      import { existsSync } from "node:fs"
      if (process.env.SHOP_KEY || process.env.OWN_KEY || process.env.PRIVATE_KEY || process.env.MAKO_THREAD_VARIABLES) process.exit(1)
      if (process.argv[2] && !existsSync("started")) process.exit(1)
      console.log("clean")
    `)
    await writeFile(join(root, "app.mjs"), `
      import { writeFileSync } from "node:fs"
      const { SHOP_KEY, OWN_KEY, PRIVATE_KEY, OWN_CHOICE } = process.env
      if (PRIVATE_KEY || OWN_CHOICE !== "recipe") process.exit(1)
      console.log(SHOP_KEY && OWN_KEY ? "granted" : "empty")
      if (SHOP_KEY) {
        process.stdout.write(SHOP_KEY.slice(0, 5))
        await new Promise(resolve => setImmediate(resolve))
        console.log(SHOP_KEY.slice(5))
        console.error(OWN_KEY)
      }
      writeFileSync("started", "")
      setInterval(() => {}, 1000)
    `)
    const command = (...args: string[]) => run("git", ["-C", root, ...args])
    await command("remote", "add", "origin", "git@github.com:acme/shop.git")
    await command("add", ".")
    await command("-c", "user.name=Someone", "-c", "user.email=someone@example.com", "commit", "-qm", "fixture")
    await command("worktree", "add", "-q", "--detach", mirror)
    const linked = await realpath(mirror)
    threads.attachWorktree({ path: linked, thread, repoRoot: root, project: root, branch: "feature", base: "main" })
    await store.put({ name: "SHOP_KEY", scope: "project", value: VALUES.project, repository: REPOSITORY })
    await store.put({ name: "OWN_KEY", scope: "personal", value: VALUES.personal })
    await store.put({ name: "PRIVATE_KEY", scope: "thread", thread, value: VALUES.thread })
    await store.put({ name: "OWN_CHOICE", scope: "personal", value: VALUES.replaced })
    await variables.setHere(root, true)
    await assert.rejects(desk.start(root), /approv/)
    await desk.view(root)
    await tools.status(conversationId)
    assert.deepEqual(requests, [])
    await approvals.vouch("github.com/acme/shop", recipeFingerprint(recipe))
    for (const cwd of [root, linked]) {
      const found = await environments.forFolder(cwd, true)
      assert.equal(found.environment?.variables, undefined)
      const result = await desk.start(cwd)
      holdsNoValue(JSON.stringify(result), "start outcome")
      assert.equal(result.problems.length, 0)
      const log = (await desk.output(cwd, "process:web")).text
      holdsNoValue(log, "app output")
      assert.match(log, /granted/)
      assert.match(log, /\*{8}/)
      holdsNoValue(JSON.stringify(await desk.view(cwd)), "desk")
      await desk.start(cwd)
      await desk.check(cwd, "quick")
      assert.match((await desk.output(cwd, "check:quick")).text, /clean/)
      assert.match((await desk.output(cwd, "prepare")).text, /clean/)
      await desk.stop(cwd)
    }
    assert.deepEqual(requests, [undefined, undefined])
    assert.equal(values.held().length, 0)
    holdsNoValue(JSON.stringify(redactHeld([VALUES.personal, VALUES.project], values.redaction())), "recorded output")
    const agent = await environments.forLaunch(conversationId, undefined, root)
    assert.ok(agent?.variables?.PRIVATE_KEY === VALUES.thread)
    assert.equal(commandEnvironment(agent).MAKO_THREAD_VARIABLES, undefined)
    assert.ok(!commandEnvironment(agent).PRIVATE_KEY)
    holdsNoValue(await tools.start(conversationId), "agent start")
    assert.deepEqual(requests, [undefined, undefined, thread, undefined])
    assert.equal((await environments.forConversation(conversationId, undefined, root))?.variables, undefined)
    await variables.setHere(root, false)
    await desk.restart(root)
    assert.match((await desk.output(root, "process:web")).text, /empty/)
    assert.equal(requests.length, 4)
    await variables.setHere(root, true)
    await desk.restart(root)
    const restarted = (await desk.output(root, "process:web")).text
    holdsNoValue(restarted, "re-enabled app output")
    assert.match(restarted, /granted/)
    assert.deepEqual(requests.slice(4), [undefined])
    for (const file of await readdir(join(scratch, "runs"), { recursive: true, withFileTypes: true })) {
      if (file.isFile()) holdsNoValue(await readFile(join(file.parentPath, file.name), "utf8"), "run metadata or raw log")
    }
  } finally {
    await reap()
    threads.close()
  }
})

test("a disabled sibling leaves a pending app grant intact but withdrawal under another casing cancels it", async () => {
  const root = await realpath(await checkout())
  const sibling = await realpath(await checkout())
  const alias = await realpath(await checkout())
  const mixed = "https://github.com/Acme/Shop"
  const other = "https://github.com/acme/other"
  await run("git", ["-C", root, "remote", "add", "origin", REPOSITORY])
  await run("git", ["-C", sibling, "remote", "add", "origin", other])
  await run("git", ["-C", alias, "remote", "add", "origin", mixed])
  assert.equal(await repositoryOf(alias), mixed)
  const { store } = memoryAccount()
  const list = store.list
  store.list = (repository, thread) => repository === other ? Promise.resolve({ variables: [], local: { devices: [] } }) : list(repository?.toLowerCase(), thread)
  store.accountId = () => OWNER.account
  const variables = new ProjectVariables({ git, values: new VariableValues(), account: async () => ({ store, device: DEVICE }), repositoryOf })
  await store.put({ name: "SHOP_KEY", scope: "project", value: VALUES.project, repository: REPOSITORY })
  await variables.setHere(root, true)
  const launch = async () => Object.keys(await variables.prepareApp(root, root, async () => true))
  const take = store.take
  const duringTake = async (action: () => Promise<void>) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    store.take = async (...args) => {
      const answer = await take(...args)
      entered.resolve()
      await release.promise
      return answer
    }
    const pending = launch()
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("the launch ended before the take"))])
      store.take = take
      await action()
    } finally {
      release.resolve()
    }
    return pending
  }
  assert.deepEqual(await duringTake(async () => {
    assert.equal((await variables.view(root)).here, true)
    assert.equal((await variables.view(sibling)).here, false)
  }), ["SHOP_KEY"])
  assert.deepEqual(await duringTake(async () => {
    await store.here(REPOSITORY, false)
    assert.equal((await variables.view(root)).here, false)
  }), [], "a view that discovers this project's withdrawal cancels its pending grant")
  await variables.setHere(root, true)
  assert.deepEqual(await duringTake(async () => {
    await variables.setHere(alias, false)
    assert.deepEqual(await launch(), [])
    await variables.setHere(alias, true)
    assert.deepEqual(await launch(), ["SHOP_KEY"])
  }), [], "re-enabling the project cannot revive a withdrawn grant")
  assert.deepEqual(await duringTake(async () => {
    await variables.put({ name: "SHOP_KEY", scope: "project", repository: mixed, value: VALUES.replaced }, OWNER)
  }), [], "a project edit discards a pending response with the old value")
  assert.deepEqual(await duringTake(async () => {
    await variables.put({ name: "PERSONAL_SETTING", scope: "personal", value: VALUES.personal }, OWNER)
  }), [], "a personal edit invalidates app grants across projects")
  assert.deepEqual(await duringTake(async () => {
    await variables.put({ name: "PRIVATE_SETTING", scope: "thread", thread: LOCAL_THREAD, value: VALUES.thread }, OWNER)
  }), ["PERSONAL_SETTING", "SHOP_KEY"], "a Thread-only edit leaves the app's grant alone")
})

test("app grants stay with one canonical checkout, account, device and approved recipe through the read", async () => {
  const root = await realpath(await checkout())
  const other = join(root, "other")
  const child = join(root, "child")
  const parent = await realpath(await mkdtemp(join(scratch, "project-")))
  await mkdir(child)
  await writeFile(join(parent, PROJECT_CHECKOUT_FILE), JSON.stringify({ project: root }))
  await run("git", ["-C", root, "remote", "add", "origin", REPOSITORY + ".git"])
  await run("git", ["init", "-q", other])
  await run("git", ["-C", other, "remote", "add", "origin", "git@github.com:acme/other.git"])
  const { store, takes } = memoryAccount()
  const scope = { account: "one", device: DEVICE }
  store.accountId = () => scope.account || undefined
  const variables = new ProjectVariables({ git, values: new VariableValues(), account: async () => ({ store, device: scope.device }), repositoryOf })
  await store.put({ name: "SHOP_KEY", scope: "project", value: VALUES.project, repository: REPOSITORY })
  await store.here(REPOSITORY, true)
  const names = async (checkout: string, cwd: string, approved = true) => Object.keys(await variables.prepareApp(checkout, cwd, async () => approved))
  assert.deepEqual(await names(root, other), [])
  assert.deepEqual(await names(parent, parent), [])
  assert.deepEqual(await names(parent, root), [])
  assert.equal(takes(), 0)
  assert.deepEqual(await names(root, child), ["SHOP_KEY"])
  assert.deepEqual(await names(root, child, false), [])
  const take = store.take
  for (const change of ["account", "device", "signed out", "revoked", "repository"]) {
    scope.account = "one"
    scope.device = DEVICE
    await store.here(REPOSITORY, true)
    store.take = async (...args) => {
      const result = await take(...args)
      if (change === "account") scope.account = "another"
      if (change === "device") scope.device = "another"
      if (change === "signed out") scope.account = ""
      if (change === "revoked") await variables.setHere(root, false)
      if (change === "repository") await run("git", ["-C", root, "remote", "set-url", "origin", "https://github.com/acme/other"])
      return result
    }
    const before = takes()
    assert.deepEqual(await names(root, child), [], change)
    assert.equal(takes(), before + 1)
  }
})

test("a project folder and its mirror cannot combine sibling grants or inherit a marker's grant", async () => {
  const { store, takes } = memoryAccount()
  store.accountId = () => "one"
  await store.here(REPOSITORY, true)
  await store.put({ name: "SHOP_KEY", scope: "project", repository: REPOSITORY, value: VALUES.project })
  const list = store.list
  store.list = (repository, thread) => repository === REPOSITORY ? list(repository, thread) : Promise.resolve({ variables: [], local: { devices: [] } })
  const variables = new ProjectVariables({ git, values: new VariableValues(), account: async () => ({ store, device: DEVICE }), repositoryOf })
  const names = async (root: string, cwd = root) => Object.keys(await variables.prepareApp(root, cwd, async () => true))
  const world = await realpath(await mkdtemp(join(scratch, "projects-")))
  const main = join(world, "Users", "someone", "project")
  const mirror = join(world, "home", "someone", "mirror")
  for (const folder of [main, mirror]) await mkdir(folder, { recursive: true })
  await writeFile(join(mirror, PROJECT_CHECKOUT_FILE), JSON.stringify({ project: main }))
  for (const [child, origin] of [["web", "git@github.com:acme/other.git"], ["api", REPOSITORY + ".git"]] as const) {
    const root = join(main, child)
    await run("git", ["init", "-q", root])
    await run("git", ["-C", root, "remote", "add", "origin", origin])
    await run("git", ["-C", root, "-c", "user.name=Someone", "-c", "user.email=someone@example.com", "commit", "--allow-empty", "-qm", "fixture"])
    await run("git", ["-C", root, "worktree", "add", "-q", "--detach", join(mirror, child)])
  }
  for (const folder of [main, mirror]) {
    assert.deepEqual(await names(folder), [])
    assert.deepEqual(await names(folder, join(folder, "api")), [])
    assert.deepEqual(await names(join(folder, "web")), [])
    assert.deepEqual(await names(join(folder, "api")), ["SHOP_KEY"])
  }
  for (const project of [join(main, "api"), "C:\\Users\\someone\\project\\api"]) {
    await writeFile(join(mirror, PROJECT_CHECKOUT_FILE), JSON.stringify({ project }))
    assert.deepEqual(await names(mirror), [])
  }
  assert.equal(takes(), 2)
})
