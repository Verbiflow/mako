import "./lib/scratch-git.mjs"
/**
 * A project's environment variables on this side: Settings' view, the host's methods and the agents' tool answer names,
 * scopes and times and never a value; a value goes up once, in the write; a Thread here of a project turned on gets the
 * values in its processes' environment, and every value held is hidden from what a conversation records.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { promisify } from "node:util"
import { Git } from "@mako/git"
import type { VariableListing, VariablePut, VariableScope } from "@mako/protocol/variables"
import { hiddenValue } from "@mako/protocol/variables"
import { holdThreadVariables, heldValues, placedVariableNames, readPlacedVariables, redactHeld, threadVariables } from "@mako/host/base/variable-values"
import { ProjectVariables, declareProjectVariablesMethods, registerVariableTools, type VariablesStore } from "@mako/host/workspaces/project-variables"
import { applyThreadEnvironment } from "@mako/host/workspaces/thread-environment"

const run = promisify(execFile)
const scratch = await mkdtemp(join(tmpdir(), "mako-project-variables-"))
after(() => rm(scratch, { recursive: true, force: true }))
const git = new Git()
after(() => git.close())
const REPOSITORY = "https://github.com/acme/shop"
const DEVICE = "device-mac"
/** Values that must never come back out of anything here but `threadVariables` and a process's environment. */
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
      const variables = [...kept.values()].map((each) => each.listing).filter((listing) => listing.scope !== "thread" || thread === "*" || listing.thread === thread)
      return { variables: structuredClone(variables), ...(repository ? { local: { devices: [...here] } } : {}) }
    },
    put: async (put) => {
      puts.push(structuredClone(put))
      const listing: VariableListing = { name: put.name, scope: put.scope, ...(put.thread ? { thread: put.thread } : {}), updatedAt: Date.now(), updatedBy: { kind: "device", name: "Test Mac" } }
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

function variablesFor(account: ReturnType<typeof memoryAccount>, now = () => Date.now()) {
  return new ProjectVariables({ git, account: async () => ({ store: account.store, device: DEVICE }), repositoryOf: async () => REPOSITORY, now })
}

/** Nothing in `value`, however deep, holds any of the test's values. */
function holdsNoValue(value: unknown, what: string) {
  const text = JSON.stringify(value)
  for (const secret of Object.values(VALUES)) assert.ok(!text.includes(secret), `${what} holds a value`)
}

test("Settings' view lists names, scopes and writers, marks what a project's own overrides, and never holds a value", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  await variables.write(root, { name: "API_TOKEN", scope: "personal", value: VALUES.personal })
  let view = await variables.write(root, { name: "API_TOKEN", scope: "project", value: VALUES.project })
  view = await variables.write(root, { name: "API_TOKEN", scope: "thread", thread: "t-1", value: VALUES.thread })
  holdsNoValue(view, "the view")
  assert.deepEqual(view.variables.map((row) => [row.scope, row.overridden]), [["thread", undefined], ["project", undefined], ["personal", "project"]])
  assert.equal(view.repository, REPOSITORY)
  assert.equal(view.here, false)
  assert.deepEqual(account.puts.map((put) => [put.scope, put.repository, put.thread]), [["personal", undefined, undefined], ["project", REPOSITORY, undefined], ["thread", undefined, "t-1"]], "a value goes up once, in its write, with its project or Thread")
  await assert.rejects(variables.write(root, { name: "PATH", scope: "project", value: "x" }), /shell's own/)
  await assert.rejects(variables.write(root, { name: "A", scope: "project", value: "two\nlines" }), /one line/)
  view = await variables.remove(root, { name: "API_TOKEN", scope: "thread", thread: "t-1" })
  assert.deepEqual(view.variables.map((row) => row.scope), ["project", "personal"])
})

test("the window's methods answer views, and none of them a value", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  declareProjectVariablesMethods({ handle: (channel: string, listener: (...args: unknown[]) => unknown) => void handlers.set(channel, listener) } as never, variables)
  assert.deepEqual([...handlers.keys()].sort(), ["mako:project-variables", "mako:project-variables-here", "mako:project-variables-remove", "mako:project-variables-write"])
  const answers = [
    await handlers.get("mako:project-variables-write")!(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project }),
    await handlers.get("mako:project-variables-write")!(root, { name: "SHOP_KEY", scope: "project", value: VALUES.replaced }),
    await handlers.get("mako:project-variables")!(root),
    await handlers.get("mako:project-variables-here")!(root, true),
    await handlers.get("mako:project-variables-remove")!(root, { name: "SHOP_KEY", scope: "project" }),
  ]
  for (const [index, answer] of answers.entries()) holdsNoValue(answer, `answer ${index}`)
  assert.throws(() => handlers.get("mako:project-variables-write")!(root, { name: "A", scope: "project", value: "v", extra: VALUES.project }), "a write takes only its own fields")
})

test("a Thread here of a project turned on gets the values in its processes' environment; off, none", async () => {
  const account = memoryAccount()
  let clock = 1_000_000
  const variables = variablesFor(account, () => clock)
  const root = await checkout()
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  await variables.write(root, { name: "MY_KEY", scope: "personal", value: VALUES.personal })
  await variables.prepare(root, "t-local")
  assert.deepEqual(threadVariables("t-local"), {}, "off for this Mac: nothing is taken")
  assert.equal(account.takes(), 0)

  await variables.setHere(root, true)
  await variables.prepare(root, "t-local")
  assert.deepEqual(threadVariables("t-local"), { MY_KEY: VALUES.personal, SHOP_KEY: VALUES.project })
  const env: NodeJS.ProcessEnv = {}
  applyThreadEnvironment(env, { thread: "t-local" as never, app: "folder-0000000000000000" as never, host: "shop.thread.localhost", port: 20_000, ports: 10, dataDir: join(scratch, "data"), values: { PORT: "20000", SHOP_KEY: "the recipe's own" } })
  assert.equal(env.MY_KEY, VALUES.personal)
  assert.equal(env.SHOP_KEY, "the recipe's own", "the recipe's values win a name they share")
  assert.equal(env.MAKO_THREAD_VARIABLES, "MY_KEY,SHOP_KEY")
  // A Mako started inside that Thread clears what Mako set before setting its own.
  const nested = { ...env }
  applyThreadEnvironment(nested, undefined)
  assert.equal(nested.MY_KEY, undefined)

  await variables.prepare(root, "t-local")
  assert.equal(account.takes(), 1, "a burst of starts takes once")
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.replaced })
  clock += 10_000
  await variables.prepare(root, "t-local")
  assert.equal(threadVariables("t-local").SHOP_KEY, VALUES.replaced, "a replaced value reaches the next process")

  await variables.setHere(root, false)
  await variables.prepare(root, "t-local")
  assert.deepEqual(threadVariables("t-local"), {}, "turned off, it holds none")
})

test("every held value is hidden in a conversation's updates, however deep, and an update without one is the same object", () => {
  holdThreadVariables("t-redact", { DB_PASSWORD: VALUES.thread, SHORT: "abc" })
  const update = { kind: "tool", id: "1", input: { command: `psql --password ${VALUES.thread}` }, output: [{ text: `ok ${VALUES.thread} abc` }], at: 1 }
  const hidden = redactHeld(update)
  assert.equal(hidden.input.command, `psql --password ${hiddenValue("DB_PASSWORD")}`)
  assert.equal(hidden.output[0]!.text, `ok ${hiddenValue("DB_PASSWORD")} abc`, "a value too short to hide stays")
  holdsNoValue(hidden, "the hidden update")
  const plain = { kind: "text", text: "nothing secret here" }
  assert.equal(redactHeld(plain), plain)
  assert.ok(heldValues().some((each) => each.name === "DB_PASSWORD"))
  holdThreadVariables("t-redact", {})
  assert.equal(redactHeld(update), update, "nothing held, nothing changes")
})

test("on a cloud machine, the values its agent placed are hidden too, and its agents' tool names them, never a value", async () => {
  const dir = join(scratch, "machine-vars")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "STRIPE_KEY"), VALUES.project)
  await writeFile(join(dir, "not a name"), "ignored")
  await readPlacedVariables(dir)
  assert.equal(redactHeld(`key=${VALUES.project}`), `key=${hiddenValue("STRIPE_KEY")}`)
  assert.deepEqual(await placedVariableNames(dir), ["STRIPE_KEY"])
  await readPlacedVariables(join(scratch, "none"))
  assert.equal(redactHeld(`key=${VALUES.project}`), `key=${VALUES.project}`)
})

test("the agents' environment_variables tool answers names and scopes, never a value", async () => {
  const account = memoryAccount()
  const variables = variablesFor(account)
  const root = await checkout()
  await variables.write(root, { name: "SHOP_KEY", scope: "project", value: VALUES.project })
  await variables.write(root, { name: "MY_KEY", scope: "personal", value: VALUES.personal })
  await variables.write(root, { name: "SHOP_KEY", scope: "personal", value: VALUES.replaced })
  const tools = new Map<string, (input: unknown) => Promise<{ content: Array<{ text: string }> }>>()
  const server = { registerTool: (name: string, _spec: unknown, handler: (input: unknown) => Promise<{ content: Array<{ text: string }> }>) => void tools.set(name, handler) }
  registerVariableTools(server as never, { onMachine: false, cwd: () => root, variables }, () => "c-1")
  const answer = await tools.get("environment_variables")!({})
  const text = answer.content.map((part) => part.text).join("\n")
  holdsNoValue(answer, "the tool's answer")
  assert.match(text, /SHOP_KEY \(this project's\)/)
  assert.match(text, /MY_KEY \(the person's own\)/)
  assert.ok(!/SHOP_KEY \(the person's own\)/.test(text), "a name the project overrides is listed once, as the project's")
})
