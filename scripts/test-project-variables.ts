import "./lib/scratch-git.mjs"
/**
 * A project's environment variables on this side: Settings' view, the host's methods and the agents' tool answer names,
 * scopes and times and never a value; a value goes up once, in the write; a Thread here of a project turned on gets the
 * values in its processes' environment, and every value held is hidden from what a conversation records.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { promisify } from "node:util"
import { Git } from "@mako/git"
import type { VariableListing, VariablePut, VariableScope } from "@mako/protocol/variables"
import { hiddenValue } from "@mako/protocol/variables"
import { heldPrintsWriter, VariableValues, placedVariableNames, redactHeld } from "@mako/host/base/variable-values"
import { ProjectVariables, declareProjectVariablesMethods, registerVariableTools, type VariablesStore } from "@mako/host/workspaces/project-variables"
import { applyThreadEnvironment } from "@mako/host/workspaces/thread-environment"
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

function variablesFor(account: ReturnType<typeof memoryAccount>, now = () => Date.now(), values = new VariableValues()) {
  return new ProjectVariables({ git, values, account: async () => ({ store: account.store, device: DEVICE }), repositoryOf: async () => REPOSITORY, now })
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
  await methods.invoke("mako:project-variables-write", [root, { name: "EXTRA", scope: "project", value: "a-value-of-its-own", extra: VALUES.project }])
  holdsNoValue(JSON.stringify(account.puts.at(-1)), "a write's own fields: anything more is left out before it reaches the account")
  await assert.rejects(methods.invoke("mako:project-variables-write", [root, { name: "A", scope: "project", value: "x".repeat(4_097) }]))
})

test("a Thread here of a project turned on gets the values in its processes' environment; off, none", async () => {
  const account = memoryAccount()
  let clock = 1_000_000
  const values = new VariableValues()
  const variables = variablesFor(account, () => clock, values)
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
  assert.equal(account.takes(), 1, "a burst of starts takes once")
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.replaced })
  clock += 10_000
  assert.equal((await variables.prepare(root, LOCAL_THREAD)).SHOP_KEY, VALUES.replaced, "a replaced value reaches the next process")

  await variables.setHere(root, false)
  assert.deepEqual(await variables.prepare(root, LOCAL_THREAD), {}, "turned off, it holds none")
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
  registerVariableTools(server, { onMachine: false, cwd: () => root, variables }, () => "c-1")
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
})
