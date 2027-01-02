import assert from "node:assert/strict"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { getMako } from "../src/lib/bridge"

/*
 * The page's listeners share one subscription to the bridge's events: only one event crosses into the page,
 * even when eleven listeners need a large status push.
 * Each listener still hears every event in the order it subscribed, as Electron's own listeners did.
 */
const subscribed: Array<(event: HostEvent) => void> = []
let releases = 0
const bridge = {
  onEvent: (listener: (event: HostEvent) => void) => {
    subscribed.push(listener)
    return () => {
      releases += 1
      subscribed.splice(subscribed.indexOf(listener), 1)
    }
  },
  gitDiff: async () => "first",
}
Object.assign(globalThis, { window: { mako: bridge } })
const emit = (event: HostEvent) => { for (const listener of subscribed.slice()) listener(event) }
const event = (message: string): HostEvent => ({ type: "notice", level: "info", message })
const said = (each: HostEvent) => (each.type === "notice" ? each.message : each.type)

const heard: string[] = []
const first = getMako().onEvent((each) => heard.push(`a:${said(each)}`))
const second = getMako().onEvent((each) => heard.push(`b:${said(each)}`))
assert.equal(subscribed.length, 1, "two listeners in the page are one subscription to the bridge")
assert.equal(getMako(), getMako(), "the page keeps one bridge")
emit(event("one"))
assert.deepEqual(heard, ["a:one", "b:one"], "each listener hears an event, in the order it subscribed")

// One that subscribes while an event is handed out hears from the next; one that leaves meanwhile still hears this one.
heard.length = 0
let late: (() => void) | undefined
const third = getMako().onEvent((each) => {
  heard.push(`c:${said(each)}`)
  late ??= getMako().onEvent((next) => heard.push(`d:${said(next)}`))
})
let leaving: (() => void) | undefined
const remover = getMako().onEvent(() => leaving?.())
leaving = getMako().onEvent((each) => heard.push(`e:${said(each)}`))
emit(event("two"))
emit(event("three"))
assert.deepEqual(heard, ["a:two", "b:two", "c:two", "e:two", "a:three", "b:three", "c:three", "d:three"])
remover()

// A listener that throws is reported as an uncaught failure and the rest still hear the event.
heard.length = 0
const reported: Error[] = []
const uncaught = (error: Error) => reported.push(error)
process.on("uncaughtException", uncaught)
const throwing = getMako().onEvent(() => { throw new Error("listener failed") })
const after = getMako().onEvent((each) => heard.push(`f:${said(each)}`))
emit(event("four"))
assert.deepEqual(heard, ["a:four", "b:four", "c:four", "d:four", "f:four"], "a throwing listener keeps nothing from the others")
await new Promise((settle) => setImmediate(settle))
process.off("uncaughtException", uncaught)
assert.deepEqual(reported.map((error) => error.message), ["listener failed"], "and its failure is reported")

// A disposer works once; the bridge's subscription ends with the last listener and starts again with the next.
first()
first()
for (const release of [second, third, late!, throwing, after]) release()
assert.equal(releases, 1, "the last listener's leaving ends the one subscription")
assert.equal(subscribed.length, 0)
const again = getMako().onEvent((each) => heard.push(`g:${said(each)}`))
assert.equal(subscribed.length, 1, "a new listener subscribes again")
again()

// Other calls go to the bridge as it is now: a check that swaps one in place is heard.
Object.assign(bridge, { gitDiff: async () => "swapped" })
assert.equal(await getMako().gitDiff("a.ts"), "swapped", "a call swapped on the bridge is the one made")
const swapped = getMako().gitDiff
const own: MakoBridge["gitDiff"] = (path) => swapped(path)
getMako().gitDiff = own
assert.equal(getMako().gitDiff, own, "and one set on the page's bridge stays on it")
const spread = { ...getMako() }
assert.equal(spread.gitDiff, own, "a check that spreads the page's bridge into a new one keeps its calls")
assert.equal(spread.onEvent, getMako().onEvent, "and its shared events")

// The preload's bridge is frozen; its events are shared all the same.
const frozen = Object.freeze({ ...bridge, onEvent: bridge.onEvent })
Object.assign(globalThis, { window: { mako: frozen } })
const one = getMako().onEvent(() => {})
const two = getMako().onEvent(() => {})
assert.equal(subscribed.length, 1, "a frozen bridge's listeners share one subscription too")
one()
two()

// A newer preload can pass the producer's text across the sandbox. Never also request the decoded copy.
const encoded = new Set<(payload: string) => void>()
const desktop = Object.freeze({
  ...bridge,
  onEncodedEvent(listener: (payload: string) => void) {
    encoded.add(listener)
    return () => { encoded.delete(listener) }
  },
})
Object.assign(globalThis, { window: { mako: desktop } })
const received: HostEvent[] = []
const stop = Array.from({ length: 11 }, () => getMako().onEvent((each) => received.push(each)))
assert.equal(encoded.size, 1, "only one encoded subscription")
assert.equal(subscribed.length, 0, "no decoded subscription")
const push = (payload: string) => { for (const listener of encoded) listener(payload) }
assert.throws(() => push("{"), SyntaxError)
assert.equal(received.length, 0)
const status: HostEvent = {
  type: "git", tabId: "fixture", cause: "workspace",
  git: {
    cwd: "/fixture", root: "/fixture", branch: "main", head: "a".repeat(40), upstream: "origin/main", ahead: 2, behind: 0,
    files: Array.from({ length: 13_000 }, (_, index) => ({
      path: `file-${String(index).padStart(5, "0")}.ts`, status: "modified", staged: false, insertions: null, deletions: null, binary: false,
    })),
  },
}
push(JSON.stringify(status))
assert.equal(received.length, 11)
assert.deepEqual(received[0], status)
assert.ok(received.every((each) => each === received[0]), "everyone sees the same decoded event")
for (const dispose of stop) dispose()
assert.equal(encoded.size, 0)
getMako().onEvent(() => {})()
assert.equal(encoded.size, 0)

console.log("bridge events: one subscription for the page, every listener in order")

const failure = { interruption: "held", unconfirmed: true }
const files = [{ path: "café/🧵", changed: true }]
let attempts = 0
const listing = Object.freeze({
  ...desktop,
  boot: async () => ({ live: [] }),
  encodedReads: {
    boot: async () => {
      if (++attempts === 1) throw failure
      return JSON.stringify({ live: [{ title: "新" }] })
    },
    gitStatus: async () => JSON.stringify(status.git),
    listFiles: async () => JSON.stringify(files),
  },
})
Object.assign(globalThis, { window: { mako: listing } })
await assert.rejects(getMako().boot(), (error) => error === failure)
assert.equal(attempts, 1, "a rejection never repeats the host call")
assert.deepEqual(await getMako().boot(), { live: [{ title: "新" }] })
assert.deepEqual(await getMako().listFiles(), files)
assert.deepEqual(await getMako().gitStatus(), status.git)
assert.deepEqual(await listing.boot(), { live: [] }, "direct callers keep their existing method")
Object.assign(globalThis, { window: { mako: Object.freeze({ ...desktop, boot: listing.boot }) } })
assert.deepEqual(await getMako().boot(), { live: [] }, "older preloads still answer")
