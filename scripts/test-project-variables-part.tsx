/**
 * A project's environment variables in Settings › Projects & Git (`VariablesPart`, `state/project-variables.ts`), in Node
 * against a stand-in host: the table lists each by name, scope and when it was written, the person's own that the
 * project's overrides marked, never a value; Add writes a name as a shell names it; a write sends its value once and
 * nothing keeps it, and the quiet word says when the running Threads have it; Delete asks once, saying who loses it,
 * then the row goes; the project can be turned on for this Mac; none yet, and signed out, each say what to do.
 */
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { ProjectVariableRemove, ProjectVariableRow, ProjectVariablesView, ProjectVariableWrite } from "@mako/host/contracts/project-variables"
import { localWords } from "@mako/protocol/computer-words"
import { acpStore, type LiveAcpConversation } from "@/state/acp-state"
import { cloudAccountStore } from "@/state/cloud-account"
import { TooltipProvider } from "@/components/ui/tooltip"
import { VariablesPart } from "@/components/settings/project-variables"
import {
  deleteQuestion,
  projectVariablesStore,
  projectThreads,
  readProjectVariables,
  removeProjectVariable,
  setProjectVariablesHere,
  typedVariableName,
  writeProjectVariable,
} from "@/state/project-variables"
import { parseMarkup, query, queryAll, textOf } from "./lib/static-markup"

const ROOT = "/Users/you/mako"
const NOW = Date.now()
const mac = { kind: "device" as const, name: "MacBook Pro" }
const ago = (minutes: number) => NOW - minutes * 60_000
const ROWS: ProjectVariableRow[] = [
  { name: "DATABASE_URL", scope: "project", updatedAt: ago(60 * 50), updatedBy: mac, reach: { threads: 2, current: 2 } },
  { name: "STRIPE_SECRET_KEY", scope: "project", updatedAt: ago(12), updatedBy: { kind: "web" } },
  { name: "OPENAI_API_KEY", scope: "personal", updatedAt: ago(60 * 24 * 9), updatedBy: mac },
  { name: "STRIPE_SECRET_KEY", scope: "personal", updatedAt: ago(60 * 24 * 30), updatedBy: mac, overridden: "project" },
  { name: "FEATURE_FLAGS", scope: "thread", thread: "mock-thread", updatedAt: ago(3), updatedBy: mac, reach: { threads: 1, current: 1 } },
]

/** The host as Settings calls it: answers at once, keeps names and never a value, and records what each call sent. */
let held: ProjectVariablesView
const sent: Array<{ call: string; args: unknown[] }> = []
const same = (row: ProjectVariableRow, given: { name: string; scope: string; thread?: string }) => row.name === given.name && row.scope === given.scope && row.thread === given.thread
const bridge = {
  projectVariables: async (folder: string) => {
    sent.push({ call: "projectVariables", args: [folder] })
    return held
  },
  projectVariablesWrite: async (folder: string, write: ProjectVariableWrite) => {
    sent.push({ call: "projectVariablesWrite", args: [folder, write] })
    const before = held.variables.find((row) => same(row, write))
    const row: ProjectVariableRow = { name: write.name, scope: write.scope, updatedAt: Date.now(), updatedBy: mac, ...(write.thread && { thread: write.thread }), ...(before?.reach && { reach: before.reach }) }
    held = { ...held, variables: [...held.variables.filter((each) => !same(each, write)), row].sort((left, right) => left.name.localeCompare(right.name)) }
    return held
  },
  projectVariablesRemove: async (folder: string, remove: ProjectVariableRemove) => {
    sent.push({ call: "projectVariablesRemove", args: [folder, remove] })
    held = { ...held, variables: held.variables.filter((row) => !same(row, remove)) }
    return held
  },
  projectVariablesHere: async (folder: string, on: boolean) => {
    sent.push({ call: "projectVariablesHere", args: [folder, on] })
    held = { ...held, here: on }
    return held
  },
}
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { mako: bridge }) })

const part = () => {
  const root = parseMarkup(renderToStaticMarkup(<TooltipProvider><VariablesPart root={ROOT} /></TooltipProvider>))
  return { root, text: textOf(root).replace(/\s+/g, " ") }
}
const reset = (view: Partial<ProjectVariablesView>) => {
  held = { project: ROOT, repository: "https://github.com/acme/mako", state: "ready", variables: ROWS, here: false, ...view }
  projectVariablesStore.set({ byFolder: {}, busy: {}, failed: {}, said: {} })
  sent.length = 0
}

// A checkout path means something only on its own machine. Its last folder name is not an identity.
const conversation = (key: string, cwd: string, elsewhere?: string): LiveAcpConversation => ({
  kind: "live", key, draftKey: key, threadId: key, title: key, cwd, harness: "fixture",
  session: { id: key, harness: "fixture", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [] },
  permission: null, sending: false, canceling: false, blocks: [], queued: [], hiddenUserPrompt: null, createdAt: 0, updatedAt: 0,
  ...(elsewhere && { elsewhere }),
})
acpStore.set({ conversations: {
  local: conversation("mock-thread", ROOT),
  foreign: conversation("another", "/Users/you/other"),
  remote: conversation("remote", ROOT, "another server"),
} })

// 1. The table: names, scopes and when, the person's own that the project's overrides faded, no value anywhere.
reset({ variables: [...ROWS, ...["another", "remote", "unknown"].map((thread) => ({ ...ROWS[4]!, thread, name: "OTHER_NAME" }))] })
const scoped = await readProjectVariables(ROOT)
assert.equal(scoped?.variables.length, ROWS.length)
assert.ok(!part().text.includes("OTHER_NAME"))
const beforeForeign = sent.length
assert.equal(await writeProjectVariable(ROOT, { scope: "thread", thread: "another", name: "OTHER_NAME", value: "fixture" }), false)
assert.equal(await removeProjectVariable(ROOT, { scope: "thread", thread: "remote", name: "OTHER_NAME" }), false)
assert.equal(sent.length, beforeForeign)
{
  const { root, text } = part()
  for (const expected of ["DATABASE_URL", "STRIPE_SECRET_KEY", "OPENAI_API_KEY", "FEATURE_FLAGS", "Project", "Personal", "Thread", "The project’s wins here", "on the web", "on MacBook Pro", localWords("Use on this Mac"), "Replace", "Delete", "Add"])
    assert.ok(text.includes(expected), `the part says ${expected}: ${text}`)
  assert.deepEqual(queryAll(root, "[data-variable]").map((row) => `${row.attrs["data-variable"]}:${row.attrs["data-variable-scope"]}`), ["DATABASE_URL:project", "STRIPE_SECRET_KEY:project", "OPENAI_API_KEY:personal", "STRIPE_SECRET_KEY:personal", "FEATURE_FLAGS:thread"], "each by name and scope, in the account's order")
  assert.match(queryAll(root, `[data-variable="STRIPE_SECRET_KEY"]`)[1]?.attrs.class ?? "", /opacity-60/, "the person's own the project's overrides is faded")
  assert.match(text, /STRIPE_SECRET_KEYProject12 min ago · on the web/, "when it was written, and where")
  assert.equal(query(root, `[role="switch"]`)?.attrs["aria-checked"], "false", "not on for this Mac yet")
}

// 2. Add: a name as a shell names it, written once with its value, which nothing keeps.
assert.equal(typedVariableName("sentry dsn"), "SENTRY_DSN", "a name is written as a shell names it")
assert.equal(typedVariableName("api-key.v2"), "API_KEY_V2")
assert.equal(await writeProjectVariable(ROOT, { name: "SENTRY_DSN", scope: "project", value: "https-sentry-secret-91f0" }), true)
assert.deepEqual(sent.find((entry) => entry.call === "projectVariablesWrite")?.args, [ROOT, { name: "SENTRY_DSN", scope: "project", value: "https-sentry-secret-91f0" }], "the value goes up once, in the write")
assert.ok(query(part().root, `[data-variable="SENTRY_DSN"]`), "saved, it's a row")
assert.ok(!JSON.stringify(projectVariablesStore.get()).includes("https-sentry-secret-91f0"), "nothing keeps the value")
assert.ok(!renderToStaticMarkup(<TooltipProvider><VariablesPart root={ROOT} /></TooltipProvider>).includes("https-sentry-secret-91f0"), "no value is anywhere on the page")
assert.equal(projectVariablesStore.get().said[ROOT]?.words, "Saved. Each Thread gets it as it starts.", "a variable no running Thread holds yet: each gets it as it starts")

// 3. Replace: a new value, never the old; the quiet word says when the running Threads have it.
assert.equal(await writeProjectVariable(ROOT, { name: "DATABASE_URL", scope: "project", value: "postgres-replaced-secret-1c2d" }), true)
assert.match(projectVariablesStore.get().said[ROOT]?.words ?? "", /^In both running Threads within \d+ s\.$/, "the quiet word says the running Threads have it")
assert.ok(part().text.includes("running Threads within"), "and the part shows it")
assert.ok(!JSON.stringify(projectVariablesStore.get()).includes("postgres-replaced-secret-1c2d"))
assert.ok(!part().text.includes("postgres-replaced-secret-1c2d"))

// 4. Delete asks once, saying who loses it, then the row goes.
assert.equal(deleteQuestion({ name: "OPENAI_API_KEY", scope: "personal" }), "Delete OPENAI_API_KEY? Every Thread of yours lose it from the next command.")
assert.equal(deleteQuestion({ name: "DATABASE_URL", scope: "project" }), "Delete DATABASE_URL? This project’s Threads lose it from the next command.")
assert.equal(deleteQuestion({ name: "FEATURE_FLAGS", scope: "thread" }), "Delete FEATURE_FLAGS? Its Thread loses it from the next command.")
assert.equal(await removeProjectVariable(ROOT, { name: "OPENAI_API_KEY", scope: "personal" }), true)
assert.deepEqual(sent.at(-1), { call: "projectVariablesRemove", args: [ROOT, { name: "OPENAI_API_KEY", scope: "personal" }] })
assert.equal(query(part().root, `[data-variable="OPENAI_API_KEY"]`), undefined, "the row gone")
assert.equal(projectVariablesStore.get().said[ROOT]?.words, "OPENAI_API_KEY deleted. Threads lose it from their next command.")

// 5. This Mac turned on.
await setProjectVariablesHere(ROOT, true)
assert.deepEqual(sent.at(-1), { call: "projectVariablesHere", args: [ROOT, true] })
assert.equal(query(part().root, `[role="switch"]`)?.attrs["aria-checked"], "true", "on for this Mac")

// 6. None yet, and signed out: what to do, never a dead end.
reset({ variables: [] })
await readProjectVariables(ROOT)
{
  const { text } = part()
  assert.ok(text.includes("None yet. Add an API key or a setting, and every Thread of mako gets it in its environment"), text)
  assert.ok(text.includes("Add"), text)
}
reset({ problem: "The account changed." })
await readProjectVariables(ROOT)
assert.ok(part().text.includes("Check again") && !part().text.includes("Replace"), "a failed check offers a fresh listing without stale editing controls")
reset({ state: "no-repository", repository: null })
await readProjectVariables(ROOT)
assert.ok(part().text.includes("GitHub repository"))
assert.ok(!part().text.includes("OPENAI_API_KEY") && !part().text.includes("Add"))
reset({ state: "signed-out", variables: [] })
await readProjectVariables(ROOT)
assert.ok(part().text.includes("Sign in"), "signed out, it offers the sign-in")
reset({ state: "no-cloud", variables: [] })
await readProjectVariables(ROOT)
assert.equal(renderToStaticMarkup(<TooltipProvider><VariablesPart root={ROOT} /></TooltipProvider>), "", "without the cloud the part stays away")

console.log("PASS: a project's variables list names, scopes and times and never a value; Add, Replace with its quiet word, Delete asked once, on for this Mac, none yet and signed out")

acpStore.set({ conversations: {
  mac: conversation("mac", "/private/tmp/team/shop"),
  linux: conversation("linux", "/srv/team/shop"),
  other: conversation("other", "/srv/other/shop"),
  windows: conversation("windows", "D:\\TEAM\\Shop\\client"),
  remote: conversation("remote", "/srv/team/shop", "another server"),
} })
assert.deepEqual(projectThreads("/tmp/team/shop").map(({ id }) => id), ["mac"])
assert.deepEqual(projectThreads("/srv/team/shop").map(({ id }) => id), ["linux"])
assert.deepEqual(projectThreads("d:\\team\\shop").map(({ id }) => id), ["windows"])

// A stale listing arriving after a revocation cannot put the old switch back on.
reset({ here: true })
const old = Promise.withResolvers<ProjectVariablesView>()
const previous = await bridge.projectVariables(ROOT)
const list = bridge.projectVariables
bridge.projectVariables = () => old.promise
const reading = readProjectVariables(ROOT)
await setProjectVariablesHere(ROOT, false)
old.resolve(previous)
await reading
assert.equal(projectVariablesStore.get().byFolder[ROOT]?.here, false)
bridge.projectVariables = async () => { throw new Error("offline") }
await readProjectVariables(ROOT)
assert.equal(projectVariablesStore.get().byFolder[ROOT], undefined)
bridge.projectVariables = list

// A folder can stay open while a different account or device signs in.
function signedIn(id: string, device = "device") {
  cloudAccountStore.set({ account: { cloud: "example.com", state: {
    status: "signed-in", kept: "fixture", connection: "connected",
    account: { id, name: "Example", email: "test@example.com", image: null, entitlements: ["devices"] },
    device: { id: device, name: "Computer", kind: "desktop", platform: "linux", appVersion: null, enrolledBy: "browser", createdAt: "", lastSeenAt: "" },
  } } })
}
signedIn("first")
reset({ here: true })
const firstView = await readProjectVariables(ROOT)
assert.ok(firstView)
const late = Promise.withResolvers<ProjectVariablesView>()
bridge.projectVariables = () => late.promise
const pending = readProjectVariables(ROOT)
signedIn("second")
const sentBefore = sent.length
await setProjectVariablesHere(ROOT, true, { account: "first", device: "device", repository: firstView.repository })
assert.equal(sent.length, sentBefore, "an old form cannot act as the new account")
assert.equal(projectVariablesStore.get().byFolder[ROOT], undefined, "the previous account's rows and switch disappear immediately")
late.resolve(firstView)
await pending
assert.equal(projectVariablesStore.get().byFolder[ROOT], undefined, "late rows stay gone")
bridge.projectVariables = list
const beforeSwitch = Promise.withResolvers<ProjectVariablesView>()
bridge.projectVariablesHere = () => beforeSwitch.promise
const setting = setProjectVariablesHere(ROOT, true)
signedIn("second", "next-device")
assert.equal(projectVariablesStore.get().busy[ROOT], undefined)
beforeSwitch.resolve(firstView)
await setting
assert.equal(projectVariablesStore.get().byFolder[ROOT], undefined)
