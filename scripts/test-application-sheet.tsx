/**
 * Quitting, installing and building an update (`state/application.ts`, `ApplicationSheet`), in Node against a stand-in
 * host: what the quit and install sheets say and what each choice asks the host. Install waits for agents, never stops
 * them, and can be cancelled; Not now asks nothing; Quit keeps agents running and stops none, or with nothing at work
 * quits without asking; an Apex's Fins are one row saying they continue; Threads that can go to the cloud are marked,
 * handed off a step at a time and the window quits once all went; a choice remembered quits without the sheet; one
 * that can't go says why, and one that stayed keeps the sheet open with what's left. Build builds the upstream or the
 * checkout as chosen, Retry measures again, and Check for updates asks once.
 */
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { Dialog as DialogPrimitive } from "radix-ui"
import type { LifecycleCommand, LifecycleState, LifecycleWork, UpdateBuildFrom } from "@mako/host/contracts/app-lifecycle"
import type { HandOffCandidate, HandOffResult } from "@mako/host/contracts/cloud-threads"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ApplicationSheet } from "@/components/settings/application-dialog"
import { application, applicationStore } from "@/state/application"
import { threadMoveStepped } from "@/state/cloud-moves"
import { handOffStore } from "@/state/handoff"
import { prefsStore, setPref } from "@/state/prefs"
import { updates, updatesStore } from "@/state/updates"
import { parseMarkup, queryAll, textOf } from "./lib/static-markup"

const WORK: LifecycleWork[] = [
  { id: "one", token: "one", title: "Refine the update experience", provider: "devin", cwd: "/Projects/mako", status: "running", stoppable: true },
  { id: "two", token: "two", title: "Review the deployment changes", provider: "claude", cwd: "/Projects/backend", status: "waiting", stoppable: true },
  { id: "three", token: "three", title: "Add regression coverage", provider: "codex", cwd: "/Projects/mako", status: "queued", stoppable: true },
]
let lifecycle: LifecycleState = { revision: "review-one", operation: { kind: "idle" }, work: WORK }
let candidates: HandOffCandidate[] = []
/** Conversations whose handoff stays here, the cloud being full. */
let fails: string[] = []
const commands: LifecycleCommand[] = []
const builtFrom: Array<UpdateBuildFrom | "recommended"> = []
const acknowledged: string[] = []
/** Requests whose next answer fails, as a host gone mid-answer would. */
const refuseOnce = new Set<string>()
const calls = { quit: 0, commands, builtFrom, measuredAgain: 0, handedOff: 0, checked: 0, acknowledged }
const bridge = {
  acknowledgeShutdown: async (requestId: string) => {
    if (refuseOnce.delete(requestId)) throw new Error("The host did not take this window's answer.")
    acknowledged.push(requestId)
  },
  lifecycleState: async () => lifecycle,
  installationState: async () => ({ distribution: "local" as const, build: null, source: null, local: { kind: "idle" as const }, checkout: null, reading: false, installed: null }),
  lifecycleCommand: async (command: LifecycleCommand) => {
    calls.commands.push(command)
    lifecycle = command.kind === "wait" ? { ...lifecycle, operation: { kind: "waiting", action: command.action } } : command.kind === "cancel" ? { ...lifecycle, operation: { kind: "idle" } } : { ...lifecycle, operation: { kind: "idle" }, work: [] }
    return lifecycle
  },
  quitClient: async () => {
    calls.quit++
  },
  buildUpdate: async (from?: UpdateBuildFrom) => {
    calls.builtFrom.push(from ?? "recommended")
  },
  measureUpdateAgain: async () => {
    calls.measuredAgain++
  },
  checkUpdates: async () => {
    calls.checked++
    return { status: "current" as const, version: "0.0.1" }
  },
  handOffCandidates: async () => candidates,
  handOff: async (): Promise<HandOffResult[]> => {
    calls.handedOff++
    const results = candidates.filter((candidate) => !candidate.refusal).map((candidate): HandOffResult => fails.includes(candidate.conversationId)
      ? { conversationId: candidate.conversationId, outcome: { kind: "kept-here", reason: "Its cloud machine didn't get ready: Mako Cloud is full right now." } }
      : { conversationId: candidate.conversationId, outcome: { kind: "released", cloudThread: `t-${candidate.thread}` } })
    const released = new Set(results.filter((result) => result.outcome.kind === "released").map((result) => result.conversationId))
    lifecycle = { ...lifecycle, work: lifecycle.work.filter((item) => !released.has(item.id)) }
    return results
  },
}
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { mako: bridge }) })
// The window's storage, where a quit saves the drafts open in it first.
const stored = new Map<string, string>()
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) } })

const sheet = () => {
  const root = parseMarkup(renderToStaticMarkup(<TooltipProvider><DialogPrimitive.Root open><ApplicationSheet /></DialogPrimitive.Root></TooltipProvider>))
  return { root, text: textOf(root).replace(/\s+/g, " ") }
}
const buttons = () => queryAll(sheet().root, "button").map((button) => textOf(button).trim()).filter(Boolean)
const scene = (work: LifecycleWork[], handOff: { candidates?: HandOffCandidate[]; fails?: string[] } = {}) => {
  lifecycle = { ...lifecycle, work, operation: { kind: "idle" } }
  candidates = handOff.candidates ?? []
  fails = handOff.fails ?? []
  applicationStore.set({ lifecycle, busy: false, dialog: null, error: null })
  handOffStore.set({ running: null, candidates: null })
}
/** Every async step the host's answers set off, settled. */
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

// Install: asked first while agents work, safe choice first; Not now asks the host nothing.
scene(WORK)
await application.request("install")
assert.equal(applicationStore.get().dialog, "install")
assert.match(sheet().text, /Install your update\?/)
assert.deepEqual(buttons().slice(-3), ["Install when agents finish", "Not now", "Stop agents and install"], "waiting for agents is the first choice")
application.dismiss()
assert.equal(applicationStore.get().dialog, null)
assert.equal(calls.commands.length, 0, "Not now asks the host nothing")
// Install when agents finish: it waits for them and stops none; Cancel update takes the wait back.
await application.request("install")
await application.wait("install")
assert.deepEqual(calls.commands, [{ kind: "wait", action: "install" }], "it waits for agents")
assert.equal(applicationStore.get().dialog, null)
await application.cancel()
assert.deepEqual(calls.commands.at(-1), { kind: "cancel" })
assert.ok(!calls.commands.some((command) => command.kind === "stop"), "no agent was stopped")
console.log("PASS: install asks first, Not now asks nothing, Install when agents finish waits and stops none, Cancel takes it back")

// Quit: asked first while agents work, keeping them running first; Cancel quits nothing; Keep running stops none.
scene(WORK)
await application.request("quit")
assert.equal(applicationStore.get().dialog, "quit")
assert.match(sheet().text, /Quit Mako\?/)
assert.equal(buttons().find((label) => label.startsWith("Quit")), "Quit and keep agents running")
application.dismiss()
assert.equal(calls.quit, 0, "Cancel quits nothing")
await application.request("quit")
await application.keepRunning()
assert.equal(calls.quit, 1, `Quit and keep agents running quits: ${applicationStore.get().error ?? "no error"}`)
assert.ok(!calls.commands.some((command) => command.kind === "stop"), "keeping agents running stops none")
assert.equal(applicationStore.get().dialog, null)
console.log("PASS: quit asks first while agents work, Cancel quits nothing, Quit and keep agents running stops none")

// An Apex's Fins at work: one row under the Apex, saying they continue after the update, and not each its own.
{
  const apex = { id: "one", title: WORK[0]!.title }
  const fins = ["Map the update states", "Write the install copy", "Check the quit sheet"].map((title, index): LifecycleWork => ({ id: `child-${index}`, token: `child-${index}`, title, provider: "claude", cwd: "/Projects/mako", status: "running", stoppable: true, lead: apex }))
  scene([...WORK, ...fins])
  applicationStore.set({ dialog: "install" })
  const { root, text } = sheet()
  const row = queryAll(root, "li[data-apex-fins]")
  assert.equal(row.length, 1)
  assert.equal(row[0]!.attrs["data-apex-fins"], "3")
  assert.deepEqual(queryAll(row[0]!, "p").map(textOf), ["Refine the update experience: 3 Fins working", "They continue after the update, from the step they were on"])
  assert.equal(queryAll(root, "li").length, 4, "the Apex's row and the person's three")
  assert.ok(text.includes("except Fins' turns, which continue"))
}

// Handing agents to the cloud at quit: each Thread at work that can go is marked; Hand off moves each a step at a
// time and quits once every one went.
const all = (refused?: number): HandOffCandidate[] => WORK.map((item, index) => ({ conversationId: item.id, thread: `thread-${item.id}`, harness: item.provider, title: item.title, ...(index === refused && { refusal: "It works in the project folder. Move it to its own branch first." }) }))
scene(WORK, { candidates: all() })
await application.request("quit")
await settled()
assert.equal(queryAll(sheet().root, 'li[data-handoff="can"]').length, 3, "every Thread at work can go")
assert.ok(buttons().includes("Hand off to the cloud and quit"))
handOffStore.set({ running: { id: "h-1" } })
threadMoveStepped("one", "h-1:thread-one", { kind: "pausing" })
assert.match(sheet().text, /Pausing its turn/, "each step is shown as it goes")
handOffStore.set({ running: null })
{
  const quits = calls.quit
  await application.handOffAndQuit()
  assert.equal(calls.handedOff, 1)
  assert.equal(calls.quit, quits + 1, "once every one went, it quits")
  assert.equal(applicationStore.get().dialog, null)
}
// Remembered: Keep running, chosen with the toggle, quits without asking next time.
scene(WORK, { candidates: all() })
await application.request("quit")
await application.keepRunning(true)
assert.equal(prefsStore.get().quitWithAgents, "keep")
{
  const quits = calls.quit
  scene(WORK, { candidates: all() })
  await application.request("quit")
  assert.equal(calls.quit, quits + 1, "remembered: it quits")
  assert.equal(applicationStore.get().dialog, null, "with no sheet")
}
setPref("quitWithAgents", "ask")
// Mixed: one can't go and says why, one stays (the cloud is full); the sheet stays, naming what's left.
scene(WORK, { candidates: all(2), fails: ["two"] })
await application.request("quit")
await settled()
assert.match(sheet().text, /Stays here: It works in the project folder\./, "one that can't go says why")
{
  const quits = calls.quit
  await application.handOffAndQuit()
  assert.equal(calls.quit, quits, "with something still at work here, it doesn't quit on its own")
  const { text } = sheet()
  assert.ok(buttons().includes("Quit and keep it running here"), `the one that stayed: ${buttons()}`)
  assert.match(text, /Mako Cloud is full right now/, "and why it stayed")
}
// Nothing at work: Quit quits without asking.
scene([])
{
  const quits = calls.quit
  await application.request("quit")
  assert.equal(calls.quit, quits + 1)
  assert.equal(applicationStore.get().dialog, null, "no sheet")
}
console.log("PASS: an Apex's Fins one row, handing off marked and stepped and quitting once all went, remembered, mixed, and an idle quit")

// When I quit (a Mac, Settings › General): Mako stays in the menu bar by default, the client closing its windows; chosen
// to quit completely, an idle quit asks the host to quit, and work the person keeps running still closes to the menu bar.
{
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform: "MacIntel" } })
  scene([])
  const quits = calls.quit
  await application.request("quit")
  assert.equal(calls.quit, quits + 1, "in the menu bar: the windows close, the host stays")
  setPref("whenQuit", "quit")
  scene([])
  const before = calls.commands.length
  await application.request("quit")
  assert.equal(calls.quit, quits + 1, "quitting completely closes no window by itself")
  assert.deepEqual(calls.commands.slice(before), [{ kind: "wait", action: "quit" }], "it asks the host to quit, which closes every window")
  scene(WORK)
  await application.request("quit")
  await application.keepRunning()
  assert.equal(calls.quit, quits + 2, "keeping agents running closes to the menu bar even so")
  setPref("whenQuit", "menu-bar")
  if (navigator) Object.defineProperty(globalThis, "navigator", navigator)
  else Reflect.deleteProperty(globalThis, "navigator")
}
console.log("PASS: When I quit keeps Mako in the menu bar, or quits completely through the host with nothing at work, and keeping agents running closes to the menu bar either way")

// Building: the upstream clean or the checkout as it is, as chosen; Retry measures again; Check for updates asks once.
scene([])
await application.build("upstream")
await application.build("checkout")
await application.build()
assert.deepEqual(calls.builtFrom, ["upstream", "checkout", "recommended"])
await application.measureAgain()
assert.equal(calls.measuredAgain, 1, "Retry measures again")
assert.deepEqual(calls.builtFrom.length, 3, "and builds nothing")
updatesStore.set({ version: "0.0.1", status: "idle" })
await updates.check()
assert.equal(calls.checked, 1)
assert.equal(updatesStore.get().status, "current", "You're up to date")
console.log("PASS: Build builds the upstream or the checkout as chosen, Retry measures again, Check for updates asks once")

// A dev server an agent left running, with no agent at work (2026-12-18): Restart asks first, names the server apart
// from turns as what it stops, and Restart now goes ahead with the person's go-ahead for that server; with a turn too,
// waiting for it stops the server after. Quit keeps it running with Mako in the menu bar, and asks nothing.
{
  const server = { id: "studio", title: "Review Studio", provider: "codex", cwd: "/Projects/review", processes: [{ id: "exec-1", label: "Review Studio on port 20053" }], unnamed: 0 }
  scene([])
  lifecycle = { ...lifecycle, background: [server] }
  applicationStore.set({ lifecycle })
  const before = calls.commands.length
  await application.request("restart")
  assert.equal(applicationStore.get().dialog, "restart", "a restart that would stop a server asks first")
  const { root, text } = sheet()
  assert.match(text, /No agents are working\. Review Studio on port 20053 will stop\./)
  const rows = queryAll(root, "li[data-background-process]")
  assert.equal(rows.length, 1, "the server is listed apart")
  assert.equal(queryAll(root, "li").length, 1, "and not as a running turn")
  assert.match(textOf(rows[0]!), /Review Studio on port 20053.*Review Studio · review.*Will stop/)
  assert.deepEqual(buttons().slice(-2), ["Restart now", "Not now"], "no agents to stop, so no Stop agents")
  assert.equal(calls.commands.length, before, "nothing asked before the person chooses")
  await application.wait("restart")
  assert.deepEqual(calls.commands.at(-1), { kind: "wait", action: "restart", stops: ["studio\0exec-1"] }, "Restart now lets it stop the server it named")
  // With a turn at work too: the sheet says both, and waiting for the turn names the server it stops after.
  scene([WORK[0]!])
  lifecycle = { ...lifecycle, background: [server] }
  applicationStore.set({ lifecycle, dialog: "restart" })
  assert.match(sheet().text, /1 operation is still active\. Your update can wait\. No need to interrupt its work\. Review Studio on port 20053 will stop\./)
  assert.deepEqual(buttons().slice(-3), ["Restart when agents finish", "Not now", "Stop agents and restart"])
  // Quit keeps Mako, and the server, in the menu bar: no sheet for a server alone.
  setPref("whenQuit", "menu-bar")
  scene([])
  lifecycle = { ...lifecycle, background: [server] }
  const quits = calls.quit
  await application.request("quit")
  assert.equal(calls.quit, quits + 1, "Quit closes the window and leaves the host, and its server, running")
  lifecycle = { ...lifecycle, background: undefined }
  console.log("PASS: a server left running is listed apart as what a restart stops, Restart now goes ahead for it, and Quit keeps it running")
}
{
  // A stopping host asks a window again when it boots or reopens its stream: the window saves and answers once.
  const quits = calls.quit
  await Promise.all([application.shutdown("request-one"), application.shutdown("request-one")])
  await application.shutdown("request-one")
  assert.deepEqual(acknowledged, ["request-one"], "a request heard again is answered once")
  assert.equal(calls.quit, quits + 1, "and closes the window once")
  await application.shutdown("request-two")
  assert.deepEqual(acknowledged, ["request-one", "request-two"], "a new request is answered")
  refuseOnce.add("request-three")
  await application.shutdown("request-three")
  assert.equal(applicationStore.get().error, "The host did not take this window's answer.", "a failed answer says why")
  await application.shutdown("request-three")
  await application.shutdown("request-three")
  assert.deepEqual(acknowledged, ["request-one", "request-two", "request-three"], "a request whose answer failed is answered when heard again, once")
  console.log("PASS: a window answers each stopping host's request once, however often it hears it, and again after its answer failed")
}
