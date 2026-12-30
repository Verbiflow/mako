import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, press, withMotion } from "./lib/test-window.mjs"

/**
 * A Thread moving to the cloud, against the production components and the
 * fixture desk signed in with the cloud: a Thread in its own worktree offers
 * Move to the cloud from its Local chip; the strip above the composer walks
 * through sending ahead, handing over and resuming; once moved the chip says
 * Cloud, and offers Bring back to this Mac, whose strip walks through packing
 * and bringing it here until the chip says Local again. A busy Thread stays
 * here and says why. One press moves it and one brings it back: no harness
 * version adds a step either way. A way back whose project isn't on this Mac
 * stays in the cloud and offers the folder the project moved to; one whose
 * files this computer can't hold has the agent rename them; one left
 * unsettled says whether it waits on the cloud or this Mac, and asks again.
 * Screenshots of each, dark and light, stay in the printed directory.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  await checkMoveState()
  if (process.argv.includes("--state-only")) process.exit(0)
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const args = process.argv.slice(2)
  const portAt = args.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(args[portAt + 1])
  const root = testScratch("mako-thread-move-ui-")
  const evidence = process.env.MAKO_TEST_EVIDENCE ? join(process.env.MAKO_TEST_EVIDENCE, "moves") : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port, strictPort: port !== 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-thread-move-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_EVIDENCE: evidence, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

/** The complete production move/store modules, with deferred bridge replies and observable location effects. */
async function checkMoveState() {
  const { readFile } = await import("node:fs/promises")
  const { createContext, runInContext } = await import("node:vm")
  const { webcrypto } = await import("node:crypto")
  const ts = await import("typescript")
  // The tree's rule and words are the protocol's own, as the window loads them.
  const protocolMoves = await import("@mako/protocol/moves")
  const placeHarnesses = await import("@mako/host/contracts/place-harnesses")
  const code = await readFile(new URL("../src/state/cloud-moves.ts", import.meta.url), "utf8")
  const storeCode = await readFile(new URL("../src/state/store.ts", import.meta.url), "utf8")
  const world = (handler, conversations = {}, returnHandler = () => new Promise(() => {}), deviceCatalog = () => undefined) => {
    const calls = [], returns = [], effects = []
    // A device's harnesses, as `mako:device-harnesses` reads them; an install there lists it installed once it's done.
    const devices = { byDevice: {}, installing: {} }
    const context = createContext({ crypto: webcrypto, console })
    const load = (source, dependencies) => {
      const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
      const exports = {}
      const module = runInContext(`(function(require,exports,module){${compiled}\n})`, context)
      module((id) => {
        assert.ok(id in dependencies, `unexpected dependency: ${id}`)
        return dependencies[id]
      }, exports, { exports })
      return exports
    }
    const store = load(storeCode, { react: {} })
    const bridge = {
      threadMove: async (...args) => { calls.push(args); return handler(...args) },
      threadReturn: async (...args) => { returns.push(args); return returnHandler(...args) },
    }
    const api = load(code, {
      sonner: { toast: { success: (...args) => effects.push(["success", args]), message: (...args) => effects.push(["message", args]), warning: (...args) => effects.push(["warning", args]) } },
      "@/state/providers": { providers: {} },
      "@mako/protocol/computer-words": { localWords: (text) => text },
      "@mako/protocol/moves": protocolMoves,
      // The device's fix, as `device-harness-fix.ts` weighs it (read with the start-elsewhere code), over this world's device reads and installs.
      "@/components/composer/start-elsewhere-code": {
        deviceMoveFix: async (device, name, harnesses) => {
          const read = deviceCatalog(device)
          if (!read) return undefined
          devices.byDevice[device] = read
          const label = (harness) => ({ codex: "Codex", opencode: "OpenCode" })[harness] ?? harness
          const block = harnesses.map((harness) => placeHarnesses.placeHarnessBlock(read, harness, [], label, name)).find((each) => each?.kind === "install")
          return block?.kind === "install" ? { harness: block.harness, action: placeHarnesses.placeHarnessWords(block, label, name).action } : undefined
        },
        installForMove: async (device, name, harness) => {
          effects.push(["install", device, name, harness])
          const read = devices.byDevice[device]
          devices.byDevice[device] = { ...read, harnesses: read.harnesses.map((each) => each.harness === harness ? { ...each, installed: true, ready: true, installing: false } : each) }
          return true
        },
      },
      "@/lib/bridge": { hasBridge: () => true, getMako: () => bridge },
      "@/state/acp-state": { acpStore: { get: () => ({ conversations }) }, updateAcpConversation: (id, apply) => {
        if (conversations[id]) conversations[id] = apply(conversations[id])
        effects.push(["location", id])
      } },
      // Only a notice's button opens anything, and none is pressed here.
      "@/state/inbox-view": { inboxView: {} },
      "@/state/live-door": { receiveLive: (_id, _source, apply) => apply() },
      "@/state/live-recovery": { hydrateLive: async (id) => effects.push(["hydrate", id]) },
      "@/state/store": store,
    })
    return { api, calls, returns, effects, conversations, state: () => api.cloudMovesStore.get() }
  }
  const deferred = () => {
    let resolve, reject
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    return { promise, resolve, reject }
  }
  const pending = () => new Promise(() => {})
  /** Every promise the step started has run to its end: these worlds have no timers, only promises. */
  const drained = () => new Promise((done) => setImmediate(done))
  const results = []
  const check = async (name, run) => {
    let held
    try {
      await run((handler, conversations, returnHandler, deviceCatalog) => (held = world(handler, conversations, returnHandler, deviceCatalog)))
      results.push({ name, passed: true, calls: held.calls, returns: held.returns, effects: held.effects, conversations: held.conversations, state: held.state() })
    } catch (error) {
      results.push({ name, passed: false, error: String(error), calls: held?.calls, returns: held?.returns, effects: held?.effects, conversations: held?.conversations, state: held?.state() })
    }
  }
  await check("late A events cannot replace pending B or permit C", async (make) => {
    let count = 0
    const w = make(() => ++count === 1 ? { kind: "kept-here", reason: "A refused" } : pending())
    await w.api.moveToCloud("c", true)
    const A = w.calls[0][1]
    void w.api.retryFailedMove("c", A)
    const B = w.calls[1][1]
    assert.notEqual(A, B)
    const before = JSON.stringify(w.state())
    const effects = JSON.stringify(w.effects)
    for (const step of [{ kind: "kept-here", reason: "late A" }, { kind: "packing" }, { kind: "pausing" }, { kind: "handing-over" }, { kind: "resuming" }, { kind: "unsettled", reason: "late A" }, { kind: "own-branch", to: "other" }, { kind: "moved", conversations: ["c"] }]) {
      w.api.threadMoveStepped("c", A, step)
      assert.equal(JSON.stringify(w.state()), before, `${step.kind}: B owns the state`)
      assert.equal(JSON.stringify(w.effects), effects, `${step.kind}: no stale effects`)
    }
    await w.api.retryFailedMove("c", A)
    await w.api.moveToCloud("c")
    assert.equal(w.calls.length, 2, "no C while B is unresolved")
    w.api.threadMoveStepped("c", B, { kind: "kept-here", reason: "B refused" })
    void w.api.retryFailedMove("c", B)
    const C = w.calls[2][1]
    assert.notEqual(C, B)
    for (const old of [A, B, A]) w.api.threadMoveStepped("c", old, { kind: "kept-here", reason: "ABA replay" })
    assert.equal(w.state().moving.c.move, C)
    assert.equal(w.calls.length, 3)
  })
  await check("an interrupted check preserves a held move until the owner answers", async (make) => {
    const held = { kind: "unsettled", reason: "Contact Mako support to recover this move." }
    const check = deferred()
    const w = make(() => w.calls.length === 1 ? held : w.calls.length === 2 ? check.promise : { kind: "moved", cloudThread: "fixture-cloud" })
    await w.api.moveToCloud("c")
    const first = w.api.checkMoveAgain("c")
    await w.api.checkMoveAgain("c")
    assert.equal(w.calls.length, 2)
    check.reject(new Error("status unavailable"))
    await first
    assert.equal(w.state().moving.c.step.reason, held.reason)
    assert.equal(w.state().moving.c.checking, false)
    await w.api.checkMoveAgain("c")
    assert.equal(w.state().moving.c, undefined)
    assert.equal(new Set(w.calls.map((call) => call[1])).size, 1)
  })
  await check("known-started status reply settles once without another event", async (make) => {
    let count = 0
    const w = make(() => ++count === 1 ? Promise.reject(new Error("lost reply")) : { kind: "moved", cloudThread: "fixture-cloud" })
    await w.api.moveToCloud("c")
    const move = w.calls[0][1]
    assert.equal(w.state().moving.c.step.kind, "unsettled")
    await w.api.checkMoveAgain("c")
    assert.equal(w.calls[1][1], move)
    assert.equal(w.state().moving.c, undefined)
    assert.deepEqual(w.effects.filter(([kind]) => kind === "location" || kind === "hydrate"), [["location", "c"], ["hydrate", "c"]])
    const effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", move, { kind: "moved", conversations: ["c"] })
    w.api.threadMoveStepped("c", move, { kind: "kept-here", reason: "late" })
    await w.api.checkMoveAgain("c")
    assert.equal(JSON.stringify(w.effects), effects)
    assert.equal(w.state().failedMoves.c, undefined)
    assert.equal(w.calls.length, 2)
  })
  await check("fork loss checks same source operation from the current tab", async (make) => {
    const first = deferred(), second = deferred()
    let count = 0
    const w = make(() => ++count === 1 ? first.promise : second.promise)
    const request = w.api.moveToCloud("source")
    const move = w.calls[0][1]
    w.api.threadMoveStepped("source", move, { kind: "own-branch", to: "fork" })
    first.reject(new Error("lost after fork"))
    await request
    assert.equal(w.state().moving.source, undefined)
    assert.equal(w.state().moving.fork.step.kind, "unsettled")
    await w.api.moveToCloud("source")
    await w.api.moveToCloud("fork")
    const checking = w.api.checkMoveAgain("fork")
    await w.api.checkMoveAgain("fork")
    await w.api.checkMoveAgain("source")
    assert.equal(w.calls.length, 2)
    assert.equal(w.calls[1][0], "source")
    assert.equal(w.calls[1][1], move)
    const before = JSON.stringify(w.state())
    for (const [id, step] of [["source", { kind: "kept-here", reason: "stale origin" }], ["source", { kind: "own-branch", to: "alien" }], ["other-thread", { kind: "packing" }]]) w.api.threadMoveStepped(id, move, step)
    assert.equal(JSON.stringify(w.state()), before, "only the current target may report steps")
    second.resolve({ kind: "moved", cloudThread: "fixture-cloud", conversation: "fork" })
    await checking
    assert.equal(w.state().moving.fork, undefined)
    assert.deepEqual(w.effects.filter(([kind]) => kind === "location" || kind === "hydrate"), [["location", "fork"], ["hydrate", "fork"]])
  })
  await check("fork returned refusal without event stays recoverable at fork", async (make) => {
    const first = deferred()
    const w = make(() => first.promise)
    const request = w.api.moveToCloud("source")
    const move = w.calls[0][1]
    w.api.threadMoveStepped("source", move, { kind: "own-branch", to: "fork" })
    first.resolve({ kind: "kept-here", reason: "fork has not started" })
    await request
    assert.equal(w.state().moving.fork, undefined)
    assert.equal(w.state().failedMoves.fork.move, move)
    assert.equal(w.state().failedMoves.source, undefined)
    w.api.dismissFailedMove("fork", move)
    const before = JSON.stringify(w.state())
    for (const id of ["source", "fork"]) for (const step of [{ kind: "packing" }, { kind: "kept-here", reason: "dismissed" }, { kind: "own-branch", to: "source" }]) w.api.threadMoveStepped(id, move, step)
    assert.equal(JSON.stringify(w.state()), before, "dismissed terminal identity cannot return")
  })
  await check("late RPC refusal or loss cannot replace newer attempt", async (make) => {
    const first = deferred(), second = deferred()
    let count = 0
    const w = make(() => ++count === 1 ? first.promise : second.promise)
    const request = w.api.moveToCloud("c")
    const A = w.calls[0][1]
    w.api.threadMoveStepped("c", A, { kind: "kept-here", reason: "A refused" })
    const retry = w.api.retryFailedMove("c", A)
    const B = w.calls[1][1]
    first.resolve({ kind: "kept-here", reason: "late A RPC" })
    await request
    assert.equal(w.state().moving.c.move, B)
    second.reject(new Error("lost B"))
    await retry
    assert.equal(w.state().moving.c.step.kind, "unsettled")
    assert.equal(w.state().moving.c.move, B)
  })
  for (const kind of ["moved", "unsettled", "lost"]) await check(`late A RPC ${kind} cannot settle pending B`, async (make) => {
    const first = deferred()
    let count = 0
    const w = make(() => ++count === 1 ? first.promise : pending())
    const request = w.api.moveToCloud("c")
    const A = w.calls[0][1]
    w.api.threadMoveStepped("c", A, { kind: "kept-here", reason: "A refused" })
    void w.api.retryFailedMove("c", A)
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    if (kind === "lost") first.reject(new Error("late A transport loss"))
    else first.resolve(kind === "moved" ? { kind, cloudThread: "fixture-cloud" } : { kind, reason: "late A" })
    await request
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
    assert.equal(w.calls.length, 2)
  })
  await check("retarget during a status check retains the check lock and origin", async (make) => {
    const second = deferred()
    let count = 0
    const w = make(() => ++count === 1 ? Promise.reject(new Error("lost first reply")) : second.promise)
    await w.api.moveToCloud("source", true)
    const move = w.calls[0][1]
    const checking = w.api.checkMoveAgain("source")
    w.api.threadMoveStepped("source", move, { kind: "own-branch", to: "fork" })
    w.api.threadMoveStepped("fork", move, { kind: "unsettled", reason: "still checking" })
    assert.equal(w.state().moving.fork.checking, true)
    await w.api.checkMoveAgain("fork")
    assert.equal(w.calls.length, 2)
    assert.equal(w.calls[1][0], "source")
    assert.equal(w.calls[1][1], move)
    assert.equal(w.calls[1][2].why, "asked")
    second.reject(new Error("lost check reply"))
    await checking
    assert.equal(w.state().moving.fork.step.kind, "unsettled")
    assert.equal(w.state().moving.fork.checking, false)
    assert.equal(w.state().moving.fork.handOff, true)
  })
  await check("first host move adoption, target collision and disposed reply", async (make) => {
    const reply = deferred()
    const w = make(() => reply.promise)
    w.api.threadMoveStepped("other", "external", { kind: "pausing" })
    assert.equal(w.state().moving.other.handOff, true, "another window's first event is adopted")
    const request = w.api.moveToCloud("source")
    const move = w.calls[0][1]
    w.api.threadMoveStepped("source", move, { kind: "own-branch", to: "other" })
    assert.equal(w.state().moving.other.move, "external", "retarget cannot seize another operation")
    assert.equal(w.state().moving.source.move, move)
    w.api.threadMoveStepped("other", "external", { kind: "moved", conversations: ["other"] })
    assert.equal(w.effects.filter(([kind]) => kind === "location").length, 1)
    w.api.cloudMovesStore.set({ moving: {}, failedMoves: {} })
    reply.resolve({ kind: "kept-here", reason: "disposed" })
    await request
    const before = JSON.stringify(w.state())
    w.api.threadMoveStepped("source", move, { kind: "packing" })
    assert.equal(JSON.stringify(w.state()), before, "disposed state cannot be resurrected by an old event")
    w.api.threadMoveStepped("fresh", "new-host-move", { kind: "packing" })
    assert.equal(w.state().moving.fresh.move, "new-host-move")
  })
  await check("released is not ready; missed fork event uses authoritative conversation", async (make) => {
    let count = 0
    const w = make(() => ++count === 1 ? Promise.reject(new Error("lost")) : count === 2 ? { kind: "released", cloudThread: "fixture-cloud" } : { kind: "moved", cloudThread: "fixture-cloud", conversation: "fork" })
    await w.api.moveToCloud("source")
    await w.api.checkMoveAgain("source")
    assert.equal(w.state().moving.source.step.kind, "unsettled")
    assert.equal(w.effects.length, 0)
    await w.api.checkMoveAgain("source")
    assert.equal(new Set(w.calls.map((call) => call[1])).size, 1)
    assert.equal(w.state().moving.source, undefined)
    assert.equal(w.state().moving.fork, undefined)
    assert.deepEqual(w.effects.filter(([kind]) => kind === "location" || kind === "hydrate"), [["location", "fork"], ["hydrate", "fork"]])
  })
  const locations = (w) => w.effects.filter(([kind]) => kind === "location" || kind === "hydrate")
  // The real moved event names every plan.sessions conversation; the RPC contract has no membership list.
  for (const order of ["rpc-first", "event-first"]) await check(`${order} full membership converges without repeating effects`, async (make) => {
    const reply = deferred()
    const w = make(() => reply.promise)
    const request = w.api.moveToCloud("c", true)
    const move = w.calls[0][1]
    const full = { kind: "moved", conversations: ["c", "sibling"], continued: true }
    if (order === "event-first") w.api.threadMoveStepped("c", move, full)
    reply.resolve({ kind: "moved", cloudThread: "fixture-cloud" })
    await request
    if (order === "rpc-first") w.api.threadMoveStepped("c", move, full)
    assert.deepEqual(locations(w), [["location", "c"], ["hydrate", "c"], ["location", "sibling"], ["hydrate", "sibling"]])
    assert.equal(new Set(w.effects.filter(([kind]) => kind === "success").map(([, args]) => args[1].id)).size, 1, "richer metadata updates the existing toast ID")
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", move, structuredClone(full))
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects, "identical completion has no repeated effects")
    assert.equal(w.calls.length, 1)
  })
  await check("partial then full completion enriches only its own target and ID", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }))
    await w.api.moveToCloud("c")
    const move = w.calls[0][1]
    w.api.threadMoveStepped("foreign", "refused-foreign", { kind: "kept-here", reason: "not moving" })
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", "refused-foreign", { kind: "moved", conversations: ["c", "wrong-id-member"] })
    w.api.threadMoveStepped("wrong-target", move, { kind: "moved", conversations: ["wrong-target", "wrong-target-member"] })
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
    w.api.threadMoveStepped("c", move, { kind: "moved", conversations: ["c"] })
    const carried = { repositories: 2, outside: 0, left: [] }
    const full = { kind: "moved", conversations: ["c", "sibling", "sibling"], continued: true, carried, whileAway: { behind: true } }
    w.api.threadMoveStepped("c", move, full)
    assert.deepEqual(locations(w), [["location", "c"], ["hydrate", "c"], ["location", "sibling"], ["hydrate", "sibling"]])
    assert.equal(w.state().moves[move].completed.continued, true)
    assert.equal(w.state().moves[move].completed.carried.repositories, 2)
    assert.equal(w.state().moves[move].completed.whileAway.behind, true)
    const enriched = JSON.stringify(w.state()), enrichedEffects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", move, structuredClone(full))
    w.api.threadMoveStepped("c", move, { kind: "moved", conversations: ["c"] })
    assert.equal(JSON.stringify(w.state()), enriched)
    assert.equal(JSON.stringify(w.effects), enrichedEffects)
    assert.equal(w.calls.length, 1)
  })
  await check("the Local chip knows its tree's verdict before any press, from what the window holds", async (make) => {
    const { treeKept } = make(() => pending()).api
    const fins = (...kinds) => kinds.map((kind) => ({ state: { kind } }))
    const known = { kind: "known", image: "mako-machine", ahead: [], behind: [] }
    const leads = (count) => count === 1
      ? "This Thread leads a Fin that hasn't ended, and its reports reach it only on this Mac. It can move once that Fin finishes or is stopped."
      : `This Thread leads ${count} Fins that haven't ended, and their reports reach it only on this Mac. It can move once they finish or are stopped.`
    const led = 'This Thread is one of "Ship the importer"\'s Fins. It reports to the Thread that started it on this Mac, so it stays where that Thread is.'
    // A host can verify that every open Fin can report through the account. A new start invalidates the count.
    assert.equal(treeKept({ fins: fins("idle", "working", "ended") }, { kind: "moves", fins: 2 }), undefined)
    assert.equal(treeKept({ fins: fins("idle", "working", "ended") }, { kind: "moves", fins: 1 }), leads(2))
    assert.equal(treeKept({ fins: fins("idle", "working", "ended") }, undefined), leads(2))
    assert.equal(treeKept({ fins: fins("idle", "ended") }, known), leads(1))
    assert.equal(treeKept({ fins: fins("ended", "ended") }, undefined), undefined, "its last Fin ended: the offer is back with nothing asked")
    assert.equal(treeKept({ fins: fins("ended") }, { kind: "kept", tree: { kind: "open-fins", open: 1 }, refusal: leads(1) }), undefined, "a check from before its Fin ended doesn't outlive the roster")
    assert.equal(treeKept({}, known), undefined, "a Thread in no tree is offered its move")
    // A Fin: by the Apex the window files it under until its host has answered, then by its host's word.
    assert.equal(treeKept({ apex: { title: "Ship the importer" } }, undefined), led)
    assert.equal(treeKept({ apex: {} }, undefined), "This Thread is a Fin. It reports to the Thread that started it on this Mac, so it stays where that Thread is.")
    assert.equal(treeKept({ apex: { title: "Ship the importer" } }, { kind: "kept", tree: { kind: "fin", apex: "Ship the importer" }, refusal: led }), led)
    assert.equal(treeKept({ apex: { title: "Ship the importer" } }, known), undefined, "its host says its Apex was archived: it moves as any Thread")
    const away = "This Thread is a Fin of a Thread on another device. Its reports reach that Thread from this Mac, so it stays here."
    assert.equal(treeKept({}, { kind: "kept", tree: { kind: "fin", away: true }, refusal: away }), away, "a Fin of an Apex on another device, which only its host knows")
  })
  await check("a move to a device that lacks the Thread's harness offers installing it there, which then moves it", async (make) => {
    const studio = { device: "00000000-0000-4000-8000-0000000000d1", name: "Studio" }
    const reason = "It can't move to Studio: Codex isn't installed there. Install it on Studio, then move the Thread again."
    let asked = 0
    const catalog = { harnesses: [{ harness: "opencode", installed: true, ready: true }, { harness: "codex", installed: false, installable: true, ready: false }] }
    const w = make(() => ++asked === 1 ? { kind: "kept-here", reason } : { kind: "moved", cloudThread: "" }, { c: { key: "c", kind: "live", threadId: "thread", sessionId: "main", session: { harness: "codex" } } }, undefined, (device) => device === studio.device ? catalog : undefined)
    await w.api.moveToCloud("c", false, studio)
    await drained()
    const failed = w.state().failedMoves.c
    assert.equal(failed?.reason, reason)
    assert.deepEqual({ ...failed?.fix }, { harness: "codex", action: "Install on Studio" }, "its one fix, from the device's own word, in place of a Retry it would refuse the same way")
    const fixing = w.api.fixFailedMove("c", failed.move)
    assert.equal(w.state().failedMoves.c?.fix?.installing, true, "its action waits while the install runs")
    await fixing
    assert.deepEqual(w.effects.filter(([kind]) => kind === "install"), [["install", studio.device, "Studio", "codex"]])
    assert.equal(w.calls.length, 2, "installed there, the move is asked again")
    assert.equal(w.calls[1][3]?.device, studio.device, "to the same device")
    assert.equal(w.state().failedMoves.c, undefined)
    // A device that has the harness, or can't be asked, leaves the refusal with its Retry.
    const ready = make(() => ({ kind: "kept-here", reason: "Moves happen between turns: Codex is running a turn." }), { c: { key: "c", kind: "live", session: { harness: "codex" } } }, undefined, () => ({ harnesses: [{ harness: "codex", installed: true, ready: true }] }))
    await ready.api.moveToCloud("c", false, studio)
    await drained()
    assert.equal(ready.state().failedMoves.c?.fix, undefined)
    const unreachable = make(() => ({ kind: "kept-here", reason }), { c: { key: "c", kind: "live", session: { harness: "codex" } } })
    await unreachable.api.moveToCloud("c", false, studio)
    await drained()
    assert.equal(unreachable.state().failedMoves.c?.fix, undefined)
  })
  await check("a move its tree refuses leaves no notice with a Retry, only its reason said once", async (make) => {
    const reason = "This Thread leads a Fin that hasn't ended, and its reports reach it only on this Mac. It can move once that Fin finishes or is stopped."
    const w = make(() => ({ kind: "kept-here", reason, tree: "open-fins" }))
    await w.api.moveToCloud("c")
    assert.equal(w.state().failedMoves.c, undefined, "nothing stays above the composer")
    assert.equal(w.state().moving.c, undefined)
    assert.deepEqual(w.effects.filter(([kind]) => kind === "message").map(([, args]) => [args[0], args[1].description]), [["It stayed on this Mac", reason]])
    // Heard as a step from a move begun elsewhere (an agent's, another window's): the same.
    const heard = make(() => pending())
    heard.api.threadMoveStepped("c", "theirs", { kind: "packing" })
    heard.api.threadMoveStepped("c", "theirs", { kind: "kept-here", reason, tree: "fin" })
    assert.equal(heard.state().failedMoves.c, undefined)
    // Any other refusal keeps its notice and its Retry, as before.
    const other = make(() => ({ kind: "kept-here", reason: "Moves happen between turns: Codex is running a turn." }))
    await other.api.moveToCloud("c")
    assert.equal(other.state().failedMoves.c?.reason, "Moves happen between turns: Codex is running a turn.")
  })
  await check("a continue joined with Fins left here says they stayed and offers the way back", async (make) => {
    const w = make(() => pending(), {}, () => ({ kind: "back" }))
    w.api.threadMoveStepped("c", "joined", { kind: "resuming", whileAway: { behind: false, finsLeft: 2 } })
    w.api.threadMoveStepped("c", "joined", { kind: "moved", conversations: ["c"], whileAway: { behind: false, finsLeft: 2 } })
    const said = w.effects.filter(([kind]) => kind === "success").at(-1)[1]
    assert.equal(said[0], "Continued in the cloud")
    assert.match(said[1].description, /Its 2 Fins stayed on this Mac, where their reports can't reach it: bring it back and they report to it again\.$/)
    assert.equal(said[1].duration, Infinity, "it stays until the person acts on it")
    assert.equal(said[1].action.label, "Bring it back")
    said[1].action.onClick()
    await drained()
    assert.deepEqual(w.returns.map(([conversation]) => conversation), ["c"], "its one action brings the Thread back to its Fins")
    assert.match(w.api.whileAwaySentence(true, 1), /The Fin it leads stayed on this Mac, where its reports can't reach it: bring it back and it reports to it again\. The last turns you read/)
    const plain = make(() => pending())
    plain.api.threadMoveStepped("c", "joined", { kind: "resuming", whileAway: { behind: false } })
    plain.api.threadMoveStepped("c", "joined", { kind: "moved", conversations: ["c"], whileAway: { behind: false } })
    const usual = plain.effects.filter(([kind]) => kind === "success").at(-1)[1]
    assert.equal(usual[1].action, undefined, "a Thread that led none says nothing of Fins")
    assert.doesNotMatch(usual[1].description, /Fin/)
  })
  await check("A membership cannot reclaim its target after new B or B dismissal", async (make) => {
    let count = 0
    const w = make(() => ++count === 1 ? { kind: "moved", cloudThread: "fixture-cloud" } : pending())
    await w.api.moveToCloud("c")
    const A = w.calls[0][1]
    void w.api.moveToCloud("c")
    const B = w.calls[1][1]
    const full = { kind: "moved", conversations: ["c", "sibling"] }
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", A, full)
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
    assert.equal(w.state().moving.c.move, B)
    w.api.threadMoveStepped("c", B, { kind: "kept-here", reason: "B refused" })
    w.api.dismissFailedMove("c", B)
    const dismissed = JSON.stringify(w.state()), dismissedEffects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", A, full)
    assert.equal(JSON.stringify(w.state()), dismissed)
    assert.equal(JSON.stringify(w.effects), dismissedEffects)
    assert.equal(w.calls.length, 2)
  })
  await check("late A membership cannot refresh a sibling owned by newer B", async (make) => {
    let count = 0
    const w = make(() => ++count === 1 ? { kind: "moved", cloudThread: "fixture-cloud" } : pending())
    await w.api.moveToCloud("c")
    const A = w.calls[0][1]
    void w.api.moveToCloud("sibling")
    const B = w.calls[1][1]
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.state().moving.sibling.move, B)
    assert.deepEqual(locations(w), [["location", "c"], ["hydrate", "c"]])
    w.api.threadMoveStepped("sibling", B, { kind: "kept-here", reason: "B refused" })
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"] })
    assert.deepEqual(locations(w), [["location", "c"], ["hydrate", "c"]])
  })
  await check("RPC-only completion refreshes all host-derived known Thread members", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), {
      c: { key: "c", kind: "live", threadId: "thread", sessionId: "main" },
      sibling: { key: "sibling", kind: "live", threadId: "thread", sessionId: "side" },
      unrelated: { key: "unrelated", kind: "live", threadId: "other-thread", sessionId: "other" },
    })
    await w.api.moveToCloud("c")
    assert.deepEqual(locations(w), [["location", "c"], ["hydrate", "c"], ["hydrate", "sibling"]], "known Thread membership selects an authoritative readback, not a synthetic location")
    w.api.threadMoveStepped("c", w.calls[0][1], { kind: "moved", conversations: ["c", "sibling"] })
    assert.deepEqual(locations(w), [["location", "c"], ["hydrate", "c"], ["hydrate", "sibling"], ["location", "sibling"]], "full host membership sets location without hydrating twice")
    assert.equal(w.calls.length, 1)
  })
  await check("RPC fork membership uses the current Thread rather than its old source", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud", conversation: "fork" }), {
      source: { key: "source", kind: "live", threadId: "old-thread" },
      oldSibling: { key: "oldSibling", kind: "live", threadId: "old-thread" },
      fork: { key: "fork", kind: "live", threadId: "fork-thread" },
      forkSibling: { key: "forkSibling", kind: "live", threadId: "fork-thread" },
    })
    await w.api.moveToCloud("source")
    assert.deepEqual(locations(w), [["location", "fork"], ["hydrate", "fork"], ["hydrate", "forkSibling"]])
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("source", w.calls[0][1], { kind: "moved", conversations: ["source", "oldSibling"] })
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
  })
  const members = () => ({
    c: { key: "c", kind: "live", threadId: "thread" },
    sibling: { key: "sibling", kind: "live", threadId: "thread", elsewhere: "a cloud machine" },
  })
  await check("confirmed return fences the earlier RPC-first full outbound event", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members())
    await w.api.moveToCloud("c")
    const A = w.calls[0][1]
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(w.conversations.c.elsewhere, undefined)
    assert.equal(w.conversations.sibling.elsewhere, undefined)
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"], continued: true })
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects, "no cloud toast, location or readback after confirmed return")
    assert.equal(w.conversations.sibling.elsewhere, undefined)
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.effects), effects, "duplicate return has no effects")
  })
  await check("new outbound after return supersedes that return's late completion", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members())
    await w.api.moveToCloud("c")
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    await w.api.moveToCloud("c")
    const C = w.calls[1][1]
    assert.notEqual(C, w.calls[0][1])
    w.api.threadMoveStepped("c", C, { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.conversations.c.elsewhere, "a cloud machine")
    assert.equal(w.conversations.sibling.elsewhere, "a cloud machine")
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
  })
  await check("partial confirmed return accepts full participants once without old outbound enrichment", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members())
    await w.api.moveToCloud("c")
    const A = w.calls[0][1]
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c"] })
    assert.equal(w.conversations.c.elsewhere, undefined)
    assert.equal(w.conversations.sibling.elsewhere, "a cloud machine", "partial membership does not declare other sessions local")
    const effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"], continued: true })
    assert.equal(JSON.stringify(w.effects), effects)
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling", "sibling"] })
    assert.equal(w.conversations.sibling.elsewhere, undefined)
    const full = JSON.stringify(w.effects)
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c"] })
    assert.equal(JSON.stringify(w.effects), full)
    assert.equal(w.effects.filter(([kind, id]) => kind === "location" && id === "c").length, 2, "one outbound and one return location")
  })
  await check("confirmed sibling return fences a fork's origin and unresolved RPC", async (make) => {
    const reply = deferred()
    let count = 0
    const w = make(() => ++count === 1 ? reply.promise : { kind: "moved", cloudThread: "fixture-cloud" }, {
      source: { key: "source", kind: "live", threadId: "old-thread" },
      fork: { key: "fork", kind: "live", threadId: "thread", elsewhere: "a cloud machine" },
      sibling: { key: "sibling", kind: "live", threadId: "thread", elsewhere: "a cloud machine" },
    })
    const request = w.api.moveToCloud("source")
    const A = w.calls[0][1]
    w.api.threadMoveStepped("source", A, { kind: "own-branch", to: "fork" })
    w.api.threadReturnStepped("sibling", "return-B", { kind: "back", conversations: ["fork", "sibling"] })
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    reply.resolve({ kind: "moved", cloudThread: "fixture-cloud", conversation: "fork" })
    await request
    w.api.threadMoveStepped("fork", A, { kind: "moved", conversations: ["fork", "sibling"] })
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
    assert.equal(w.state().moving.fork, undefined)
    await w.api.moveToCloud("fork")
    assert.equal(w.calls.length, 2, "a confirmed return does not leave an obsolete outbound lock")
  })
  await check("files this computer can't hold keep it in the cloud until its agent is asked, once, to rename or commit them", async (make) => {
    for (const [fix, words] of [
      [{ kind: "rename", there: ["docs/README", "docs/Readme"] }, /takes `docs\/README` and `docs\/Readme` for one file\. Rename all but one .*, and commit that\./],
      [{ kind: "rename", there: ["src/aux.ts"] }, /can't hold a file named `src\/aux\.ts`\. Rename it, .*, and commit that\./],
      // Its machine has only `B.txt`: it hears which file is the person's, and which is its to rename.
      [{ kind: "rename", there: ["B.txt"], here: ["b.txt"] }, /has a file you don't have, `b\.txt`, and takes `B\.txt` for the same file\. Rename `B\.txt` .*, and commit that\./],
      [{ kind: "commit", there: ["A.txt", "a.txt"] }, /Commit your changes to `A\.txt` and `a\.txt`, so none is lost/],
    ]) {
      const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => ({ kind: "stayed", reason: "This Mac can't hold it.", fix }))
      await w.api.moveToCloud("c")
      const before = w.effects.length
      await w.api.bringBack("c")
      assert.deepEqual(JSON.parse(JSON.stringify(w.state().fixes.c)), { fix, reason: "This Mac can't hold it." })
      assert.equal(w.effects.slice(before).some(([kind]) => kind === "message"), false, "said above the composer alone, not in a toast that goes")
      assert.match(w.api.fixAsk("c"), words)
      assert.equal(w.api.fixAsk("c"), undefined, "asked once")
      assert.equal(w.state().fixes.c.asked, true)
      void w.api.bringBack("c")
      assert.equal(w.state().fixes.c?.asked, undefined, "bringing it back asks the host afresh")
    }
  })
  await check("mismatched return ID or address cannot acquire local ownership", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members())
    await w.api.moveToCloud("c")
    const A = w.calls[0][1]
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadReturnStepped("c", A, { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.state()), before, "an outbound ID cannot become a return")
    assert.equal(JSON.stringify(w.effects), effects)
    w.api.threadReturnStepped("c", "return-B", { kind: "packing" })
    const pendingState = JSON.stringify(w.state().returning), pendingEffects = JSON.stringify(w.effects)
    w.api.threadReturnStepped("wrong-target", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    w.api.threadReturnStepped("c", "wrong-ID", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.state().returning), pendingState)
    assert.equal(w.state().moves["wrong-ID"]?.ignored, true, "an incompatible ID is remembered without granting it authority")
    assert.equal(JSON.stringify(w.effects), pendingEffects)
    w.api.threadReturnStepped("c", "return-B", { kind: "stayed", reason: "refused" })
    const stayed = JSON.stringify(w.effects)
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.effects), stayed, "a refused return cannot later acquire authority")
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.conversations.sibling.elsewhere, "a cloud machine")
    const final = JSON.stringify(w.state()), finalEffects = JSON.stringify(w.effects)
    w.api.threadReturnStepped("c", "wrong-ID", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.state()), final)
    assert.equal(JSON.stringify(w.effects), finalEffects, "a rejected ID cannot gain authority after the current operation ends")
  })
  await check("unsettled return has no local authority; confirmed back then fences outbound", async (make) => {
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members())
    await w.api.moveToCloud("c")
    const A = w.calls[0][1]
    w.api.threadReturnStepped("c", "return-B", { kind: "packing" })
    w.api.threadReturnStepped("c", "return-B", { kind: "unsettled", reason: "unknown", waitsOn: "cloud" })
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.conversations.c.elsewhere, "a cloud machine")
    assert.equal(w.conversations.sibling.elsewhere, "a cloud machine")
    w.api.threadReturnStepped("c", "return-B", { kind: "back", conversations: ["c", "sibling"] })
    const effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", A, { kind: "moved", conversations: ["c", "sibling"], continued: true })
    assert.equal(JSON.stringify(w.effects), effects)
    assert.equal(w.calls.length, 1)
  })
  await check("same-ID return status back uses readbacks then full host membership", async (make) => {
    let count = 0
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => ++count === 1 ? { kind: "unsettled", reason: "unknown", waitsOn: "cloud" } : { kind: "back" })
    await w.api.moveToCloud("c")
    await w.api.bringBack("c")
    assert.equal(w.state().returning.c.step.kind, "unsettled")
    await w.api.askReturnAgain("c")
    const B = w.returns[0][1]
    assert.equal(w.returns.length, 2)
    assert.equal(w.returns[1][1], B)
    assert.equal(w.conversations.c.elsewhere, undefined)
    assert.equal(w.conversations.sibling.elsewhere, "a cloud machine", "RPC readback is not synthetic local membership")
    const effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("c", w.calls[0][1], { kind: "moved", conversations: ["c", "sibling"], continued: true })
    assert.equal(JSON.stringify(w.effects), effects)
    const reads = w.effects.filter(([kind, id]) => kind === "hydrate" && id === "sibling").length
    w.api.threadReturnStepped("c", B, { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(w.conversations.sibling.elsewhere, undefined)
    assert.equal(w.effects.filter(([kind, id]) => kind === "hydrate" && id === "sibling").length, reads)
    assert.equal(w.calls.length, 1)
  })
  for (const outcome of ["back", "lost"]) await check(`late return RPC ${outcome} cannot replace newer outbound`, async (make) => {
    const reply = deferred()
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => reply.promise)
    await w.api.moveToCloud("c")
    const returning = w.api.bringBack("c")
    const B = w.returns[0][1]
    w.api.threadReturnStepped("c", B, { kind: "back", conversations: ["c", "sibling"] })
    await w.api.moveToCloud("c")
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    if (outcome === "back") reply.resolve({ kind: "back" })
    else reply.reject(new Error("late return transport loss"))
    await returning
    w.api.threadReturnStepped("c", B, { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
  })
  await check("return transport loss stays uncertain and checks the same operation", async (make) => {
    let count = 0
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => ++count === 1 ? Promise.reject(new Error("lost return reply")) : { kind: "back" })
    await w.api.moveToCloud("c")
    await w.api.bringBack("c")
    assert.equal(w.state().returning.c.step.kind, "unsettled")
    assert.equal(w.conversations.c.elsewhere, "a cloud machine")
    await w.api.moveToCloud("c")
    assert.equal(w.calls.length, 1, "an unresolved return cannot start another outbound")
    await w.api.askReturnAgain("c")
    assert.equal(w.returns.length, 2)
    assert.equal(w.returns[0][1], w.returns[1][1])
    assert.equal(w.conversations.c.elsewhere, undefined)
  })
  await check("an existing host return ID does not replace the pending request without its reply", async (make) => {
    const reply = deferred()
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => reply.promise)
    await w.api.moveToCloud("c")
    const returning = w.api.bringBack("c")
    const requested = w.returns[0][1]
    w.api.threadReturnStepped("c", "host-open-plan", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(w.state().returning.c.move, requested)
    assert.equal(w.conversations.c.elsewhere, "a cloud machine", "a mismatched ID cannot settle this request")
    reply.resolve({ kind: "back" })
    await returning
    assert.equal(w.conversations.c.elsewhere, undefined, "the actual host RPC back outcome establishes return authority")
    assert.equal(w.state().returning.c, undefined)
    await w.api.moveToCloud("c")
    const effects = JSON.stringify(w.effects)
    w.api.threadReturnStepped("c", "host-open-plan", { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(JSON.stringify(w.effects), effects)
  })
  for (const outcome of ["back", "lost"]) await check(`new member completion retires pending return before its late ${outcome} reply`, async (make) => {
    const reply = deferred()
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => reply.promise)
    await w.api.moveToCloud("c")
    const returning = w.api.bringBack("c")
    const B = w.returns[0][1]
    await w.api.moveToCloud("sibling")
    const C = w.calls[1][1]
    w.api.threadMoveStepped("sibling", C, { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.state().returning.c, undefined, "confirmed newer ownership releases the obsolete spinner immediately")
    assert.equal(w.state().moves[B].superseded, true)
    assert.equal(w.state().moves[B].settled, undefined, "retirement does not invent a local return")
    assert.equal(w.conversations.c.elsewhere, "a cloud machine")
    assert.equal(w.conversations.sibling.elsewhere, "a cloud machine")
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    if (outcome === "back") reply.resolve({ kind: "back" })
    else reply.reject(new Error("obsolete return reply lost"))
    await returning
    for (const step of [{ kind: "packing" }, { kind: "unsettled", reason: "late", waitsOn: "cloud" }, { kind: "stayed", reason: "late" }, { kind: "back", conversations: ["c", "sibling"] }]) w.api.threadReturnStepped("c", B, step)
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects, "retired replies/events have no location, readback or toast effects")
    assert.equal(w.calls.length, 2, "cleanup starts no move")
    await w.api.moveToCloud("c")
    assert.equal(w.calls.length, 3, "an explicit new move is no longer blocked by B")
  })
  await check("obsolete return cleanup cannot remove a newer return at the same address", async (make) => {
    const first = deferred(), newer = deferred()
    let count = 0
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), members(), () => ++count === 1 ? first.promise : newer.promise)
    await w.api.moveToCloud("c")
    const oldReturn = w.api.bringBack("c")
    const B = w.returns[0][1]
    await w.api.moveToCloud("sibling")
    w.api.threadMoveStepped("sibling", w.calls[1][1], { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.state().returning.c, undefined)
    const pending = w.api.bringBack("c")
    const D = w.returns[1][1]
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    first.resolve({ kind: "back" })
    await oldReturn
    w.api.threadReturnStepped("c", B, { kind: "back", conversations: ["c", "sibling"] })
    assert.equal(w.state().returning.c.move, D)
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
    newer.resolve({ kind: "back" })
    await pending
    assert.equal(w.conversations.c.elsewhere, undefined, "the current return still settles normally")
  })
  await check("supersession preserves an unrelated older pending return", async (make) => {
    const old = deferred(), neighbor = deferred()
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), { ...members(), other: { key: "other", kind: "live", threadId: "other-thread", elsewhere: "a cloud machine" } }, (id) => id === "other" ? neighbor.promise : old.promise)
    await w.api.moveToCloud("c")
    const pending = w.api.bringBack("c")
    const unaffected = w.api.bringBack("other")
    const U = w.returns[1][1]
    await w.api.moveToCloud("sibling")
    w.api.threadMoveStepped("sibling", w.calls[1][1], { kind: "moved", conversations: ["c", "sibling"] })
    assert.equal(w.state().returning.c, undefined)
    assert.equal(w.state().returning.other.move, U)
    assert.equal(w.state().moves[U].superseded, undefined)
    old.resolve({ kind: "back" })
    await pending
    assert.equal(w.state().returning.other.move, U)
    neighbor.resolve({ kind: "back" })
    await unaffected
    assert.equal(w.conversations.other.elsewhere, undefined)
  })
  await check("late full membership retires an older return only once its address is confirmed", async (make) => {
    const reply = deferred()
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), { c: { key: "c", kind: "live" }, sibling: { key: "sibling", kind: "live" } }, () => reply.promise)
    await w.api.moveToCloud("c")
    const pending = w.api.bringBack("c")
    const B = w.returns[0][1]
    await w.api.moveToCloud("sibling")
    const C = w.calls[1][1]
    assert.equal(w.state().returning.c.move, B, "singleton completion cannot claim another unknown member")
    w.api.threadMoveStepped("sibling", C, { kind: "moved", conversations: ["sibling", "c"] })
    assert.equal(w.state().returning.c, undefined)
    const before = JSON.stringify(w.state()), effects = JSON.stringify(w.effects)
    w.api.threadMoveStepped("sibling", C, { kind: "moved", conversations: ["sibling", "c"] })
    reply.resolve({ kind: "back" })
    await pending
    assert.equal(JSON.stringify(w.state()), before)
    assert.equal(JSON.stringify(w.effects), effects)
  })
  await check("late full completion cannot retire a return registered after that outbound operation", async (make) => {
    const old = deferred(), newer = deferred()
    const w = make(() => ({ kind: "moved", cloudThread: "fixture-cloud" }), { c: { key: "c", kind: "live" }, sibling: { key: "sibling", kind: "live" }, alias: { key: "alias", kind: "live" } }, (id) => id === "alias" ? newer.promise : old.promise)
    await w.api.moveToCloud("c")
    const pending = w.api.bringBack("c")
    await w.api.moveToCloud("sibling")
    const C = w.calls[1][1]
    const current = w.api.bringBack("alias")
    const D = w.returns[1][1]
    w.api.threadMoveStepped("sibling", C, { kind: "moved", conversations: ["sibling", "c", "alias"] })
    assert.equal(w.state().returning.c, undefined)
    assert.equal(w.state().returning.alias.move, D)
    assert.equal(w.state().moves[D].superseded, undefined)
    old.resolve({ kind: "back" })
    await pending
    assert.equal(w.state().returning.alias.move, D)
    newer.resolve({ kind: "back" })
    await current
    assert.equal(w.conversations.alias.elsewhere, undefined)
  })
  if (process.env.MAKO_TEST_EVIDENCE) {
    await mkdir(process.env.MAKO_TEST_EVIDENCE, { recursive: true })
    await writeFile(join(process.env.MAKO_TEST_EVIDENCE, "move-state-controls.json"), JSON.stringify(results, null, 2))
  }
  for (const result of results) console.log(`Move state: ${result.passed ? "PASS" : "FAIL"} ${result.name}${result.error ? `: ${result.error}` : ""}`)
  assert.ok(results.every((result) => result.passed), "production move state controls must all pass")
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const evidence = process.env.MAKO_UI_TEST_EVIDENCE
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 1240, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 1240)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Thread move UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  /** The page done moving: every animation it started has ended, and a frame has drawn the end. */
  const still = async () => {
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** `toast`: the one toast shown, the one holding that text; otherwise none, the fixture desk's own included. */
  let shownToast
  const settle = async () => {
    // The fixture desk's own toasts, such as its deliberately broken plugin, aren't what's shown here.
    if (shownToast) await evaluate(`(() => { document.getElementById('hide-toasts')?.remove(); for (const node of document.querySelectorAll('[data-sonner-toast]')) node.style.display = node.innerText.includes(${JSON.stringify(shownToast)}) ? '' : 'none'; return true })()`)
    else await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** The whole window, and a crop around `around` when given. */
  const capture = async (name, around) => {
    await settle()
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
    await writeFile(join(evidence, `${name}.json`), JSON.stringify(await evaluate(`({
      trace: window.moveTrace,
      calls: window.moveCalls,
      move: document.querySelector('[data-thread-move]')?.dataset.threadMove,
      returning: document.querySelector('[data-thread-return]')?.dataset.threadReturn,
      place: document.querySelector('[data-run-place]')?.dataset.runPlace
    })`), null, 2))
    if (!around) return
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 24
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    if (rect) await writeFile(join(evidence, `${name}-crop.png`), (await capturedPage(page, rect)).toPNG())
  }
  /**
   * The other theme, at once. Its colours would otherwise ease over a transition on every element, and each capture
   * waits for every animation to end (`settle`): 45 pairs of captures spent most of a run on those. Transitions are off
   * only while the class changes, so the captures are of the same settled colours, and the app's own animations,
   * which `settle` is there for, run as they do.
   */
  const theme = async (next) => {
    await evaluate(`(() => { if (!document.getElementById('theme-at-once')) document.head.insertAdjacentHTML('beforeend', '<style id="theme-at-once">*,*::before,*::after{transition:none!important}</style>'); return true })()`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
    await frames()
    await evaluate(`(() => { document.getElementById('theme-at-once')?.remove(); return true })()`)
  }
  const both = async (name, around) => {
    const phase = await evaluate(`JSON.stringify([document.querySelector('[data-thread-move]')?.dataset.threadMove, document.querySelector('[data-thread-return]')?.dataset.threadReturn])`)
    await capture(name, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
    if (around?.includes('[data-thread-move]') || around?.includes('[data-thread-return]'))
      assert.equal(await evaluate(`JSON.stringify([document.querySelector('[data-thread-move]')?.dataset.threadMove, document.querySelector('[data-thread-return]')?.dataset.threadReturn])`), phase, `${name}: the captured phase stays until the check advances it`)
  }
  /** The toast holding `title`, alone, in both themes. */
  const toastShot = async (name, title) => {
    await until(`[...document.querySelectorAll('[data-sonner-toast]')].some((node) => node.innerText.includes(${JSON.stringify(title)}))`, title)
    shownToast = title
    await both(name, ['[data-sonner-toast]:not([style*="display: none"])'])
    shownToast = undefined
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  /**
   * A person's press on `selector`, once it has stopped moving, failing if it moved between aim and press
   * (`press` in `lib/test-window.mjs`): a popover still opening or a line arriving above it can't move it from under the
   * click (as "Bring back anyway" was, 2026-12-03) without the check saying so.
   */
  const click = (selector, options) => press(page, selector, options)
  /** The button inside `within` whose text includes `text`, pressed. */
  const clickText = (within, text) => click(`${within} button`, { text })
  const type = (text) => page.debugger.sendCommand("Input.insertText", { text })
  const enter = async () => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 })
  }
  const phases = (action) => evaluate(`window.mockMovePhases.${action}(), true`)
  /** A new Thread on its own branch, signed in with the cloud: its first message makes its worktree and starts it there. */
  const startThread = async (query, inWorktree = true) => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&making=fast&move-steps${query}`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark', newThreadsInWorktree: ${inWorktree}}))`)
    await until(`Boolean(document.querySelector('.composer-input')) && !document.querySelector('.composer-input').readOnly`, "the composer")
    await evaluate(`(() => {
      window.moveTrace = []
      window.mako.onEvent(event => {
        if (event.type === 'thread-move-step' || event.type === 'thread-return-step') window.moveTrace.push({ at: performance.now(), type: event.type, kind: event.step.kind })
      })
      return true
    })()`)
    await click(".composer-input")
    await type("Retry the billing webhooks with backoff")
    await enter()
    await until(`document.querySelector('[data-run-place="local"]') !== null`, "the open Thread's Local chip")
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 300 })
  }

  /** Record fixture calls, optionally refusing or losing the first reply without emitting an outcome event. */
  const recordMoves = async (first = "events") => evaluate(`(() => {
    const original = window.mako.threadMove
    window.moveCalls = []
    window.mako.threadMove = async (conversationId, move, options, to) => {
      window.moveCalls.push({ conversationId, move, options, to })
      if (window.moveCalls.length === 1 && ${JSON.stringify(first)} === 'refusal')
        return { kind: 'kept-here', reason: "The cloud couldn't clone example/private-service: GitHub access is missing for this repository." }
      if (${JSON.stringify(first)} === 'held') return window.moveCalls.length === 1
        ? { kind: 'unsettled', reason: 'Contact Mako support to recover this move.' }
        : { kind: 'moved', cloudThread: 'fixture-cloud' }
      if (window.moveCalls.length === 1 && ${JSON.stringify(first)} === 'lost')
        throw new Error('Fixture connection lost before the move reply arrived.')
      return original(conversationId, move, options, to)
    }
    return true
  })()`)
  const pressMove = async () => {
    await click('[data-run-place="local"]')
    await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
    await click('[data-thread-move-offer]')
  }

  // 1. A Thread on this Mac in its own worktree: its Local chip offers the move.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await both("local-chip", ['[data-run-place]', '[data-composer]'])
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').disabled`), false, "a quiet Thread in its own worktree can move")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-offer]').innerText`), /Move to the cloud[\s\S]*every session go to a cloud machine/)
  await both("move-offer", ['[data-thread-move-offer]', '[data-run-place]'])

  // 2. Moving: the strip above the composer says each step, and the chip says Moving.
  await phases("hold")
  await click('[data-thread-move-offer]')
  await until(`document.querySelector('[data-thread-move="packing"]') !== null`, "sending ahead")
  assert.match(await evaluate(`document.querySelector('[data-run-place]').getAttribute('aria-label')`), /Moving/)
  await both("move-packing", ['[data-thread-move]', '[data-run-place]'])
  await phases("next")
  await until(`document.querySelector('[data-thread-move="handing-over"]') !== null`, "handing over")
  await both("move-handing-over", ['[data-thread-move]'])
  await phases("next")
  await until(`document.querySelector('[data-thread-move="resuming"]') !== null`, "resuming")
  await both("move-resuming", ['[data-thread-move]'])
  await phases("run")

  // 3. Moved: the strip goes, the chip says Cloud.
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
  await both("moved", ['[data-run-place]', '[data-composer]'])

  // 3b. The way back: the Cloud chip offers it, two steps above the composer, and Local once it's here.
  await click('[data-run-place="cloud"]')
  await until(`document.querySelector('[data-thread-return-offer]') !== null`, "the return offer")
  assert.equal(await evaluate(`document.querySelector('[data-thread-return-offer]').disabled`), false, "a quiet cloud Thread can come back")
  assert.match(await evaluate(`document.querySelector('[data-thread-return-offer]').innerText`), /Bring back to this Mac[\s\S]*cloud machine ends/)
  await both("return-offer", ['[data-thread-return-offer]', '[data-run-place]'])
  await phases("hold")
  await click('[data-thread-return-offer]')
  await until(`document.querySelector('[data-thread-return="packing"]') !== null`, "packing in the cloud")
  assert.match(await evaluate(`document.querySelector('[data-run-place]').getAttribute('aria-label')`), /Coming back/)
  await both("return-packing", ['[data-thread-return]', '[data-run-place]'])
  await phases("next")
  await until(`document.querySelector('[data-thread-return="bringing"]') !== null`, "bringing it here")
  await both("return-bringing", ['[data-thread-return]'])
  await phases("run")
  await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back")
  await both("back", ['[data-run-place]', '[data-composer]'])
  // `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): moved and brought back.
  if (process.env.MAKO_UI_SMOKE === "1") {
    console.log("Thread move UI, smoke: moved to the cloud from its Local chip in three steps, and brought back in two")
    clearTimeout(watchdog)
    app.exit(0)
    return
  }

  // 4. A confirmed refusal stays above the composer after its toast ends; only an explicit retry starts a new move.
  await startThread("&move=busy")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await recordMoves()
  await pressMove()
  await until(`document.querySelector('[data-run-place="local"]') !== null && document.querySelector('[data-thread-move-failed]') !== null`, "confirmed local refusal")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-failed]').innerText`), /Still on this Mac[\s\S]*Moves happen between turns[\s\S]*Retry move/)
  await until(`![...document.querySelectorAll('[data-sonner-toast]')].some(node => node.innerText.includes('It stayed on this Mac'))`, "transient receipt ended")
  assert.equal(await evaluate(`window.moveCalls.length`), 1, "a refused move is not retried automatically")
  await both("move-kept-here", ['[data-run-place]', '[data-composer]'])
  await evaluate(`(() => { const url = new URL(location.href); url.searchParams.delete('move'); history.replaceState(null, '', url); return true })()`)
  await phases("hold")
  await clickText('[data-thread-move-failed]', "Retry move")
  await until(`document.querySelector('[data-thread-move="packing"]') !== null`, "explicit retry started")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-thread-move-failed]'))`), false)
  assert.equal(await evaluate(`window.moveCalls.length`), 2)
  assert.equal(await evaluate(`window.moveCalls[0].move === window.moveCalls[1].move`), false, "a deliberate retry has a new operation ID")
  await phases("run")
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "retry confirmed by moved event")

  // 4b. An early refusal returned without an event retains the actual reason, and can be dismissed without another call.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await recordMoves("refusal")
  await pressMove()
  await until(`document.querySelector('[data-thread-move-failed]') !== null`, "early returned refusal")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-failed]').innerText`), /example\/private-service[\s\S]*GitHub access/)
  assert.equal(await evaluate(`document.querySelector('[data-run-place="cloud"]')`), null)
  await both("move-private-repository-refused", ['[data-thread-move-failed]', '[data-composer]'])
  await click('[data-thread-move-failed] button[aria-label="More about this"]')
  await until(`document.body.innerText.includes('Keep this Mac awake while its agents are running.')`, "full reason and local readiness guidance")
  await both("move-refusal-details", ['[role="dialog"]', '[data-thread-move-failed]'])
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await click('[data-thread-move-failed] button[aria-label="Dismiss move failure"]')
  await until(`!document.querySelector('[data-thread-move-failed]')`, "refusal dismissed")
  assert.equal(await evaluate(`window.moveCalls.length`), 1, "dismiss never starts or cancels a cloud operation")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-run-place="local"]'))`), true)

  // 4b'. A move to another device that lacks the Thread's harness: the refusal offers installing it there, from that
  // device's own word, in place of a Retry it would refuse the same way; installed, the move is asked again.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore }) => {
    const key = acpStore.get().activeKey
    const harness = acpStore.get().conversations[key].session.harness
    const studio = '00000000-0000-4000-8000-0000000000d1'
    let installed = false
    window.deviceMove = { key, studio, installs: [] }
    window.moveCalls = []
    window.mako.threadMove = async (conversationId, move, options, to) => {
      window.moveCalls.push({ conversationId, move, options, to })
      return window.moveCalls.length === 1
        ? { kind: 'kept-here', reason: "It can't move to Studio: " + ({ claude: 'Claude Code', codex: 'Codex' }[harness] ?? harness) + " isn't installed there. Install it on Studio, then move the Thread again." }
        : { kind: 'kept-here', reason: 'Fixture: the second ask reached the host.' }
    }
    window.mako.deviceHarnesses = async () => ({ harnesses: [{ harness, installed, installable: true, ready: installed }] })
    window.mako.deviceHarnessInstall = async (device, which) => { window.deviceMove.installs.push([device, which]); installed = true; return { kind: 'installing' } }
    return import('/src/state/cloud-moves.ts').then(({ moveToCloud }) => { void moveToCloud(key, false, { device: studio, name: 'Studio' }); return true })
  })`)
  await until(`document.querySelector('[data-thread-move-fix="install"]') !== null`, "the device's fix on the refusal")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-failed]').innerText`), /It can't move to Studio[\s\S]*Install on Studio/)
  assert.doesNotMatch(await evaluate(`document.querySelector('[data-thread-move-failed]').innerText`), /Retry move/)
  await both("move-device-harness-fix", ['[data-thread-move-failed]', '[data-composer]'])
  await clickText('[data-thread-move-failed]', 'Install on Studio')
  await until(`window.moveCalls.length === 2`, "the move asked again once it's installed")
  assert.deepEqual(JSON.parse(await evaluate(`JSON.stringify([window.deviceMove.installs.map(([device]) => device === window.deviceMove.studio), window.moveCalls[1].to?.device === window.deviceMove.studio])`)), [[true], true])

  // 4c. A lost reply cannot establish that the Thread stayed local. Check status rejoins the same operation.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await recordMoves("lost")
  await pressMove()
  await until(`document.querySelector('[data-thread-move="unsettled"]') !== null`, "lost answer is unconfirmed")
  assert.match(await evaluate(`document.querySelector('[data-thread-move="unsettled"]').innerText`), /Move not confirmed[\s\S]*Check status/)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-thread-move-failed]'))`), false, "transport loss is not a confirmed refusal")
  assert.equal(await evaluate(`document.querySelector('[data-run-place="cloud"]')`), null)
  assert.match(await evaluate(`document.querySelector('[data-run-place]').getAttribute('aria-label')`), /Move not confirmed/)
  assert.equal(await evaluate(`document.querySelector('[data-run-place]').disabled`), true, "an unconfirmed move cannot start another move from its location chip")
  await both("move-unconfirmed", ['[data-thread-move]', '[data-composer]'])
  await phases("hold")
  await clickText('[data-thread-move="unsettled"]', "Check status")
  await until(`document.querySelector('[data-thread-move="packing"]') !== null`, "owner's phase after status check")
  assert.equal(await evaluate(`window.moveCalls.length`), 2)
  assert.equal(await evaluate(`window.moveCalls[0].move === window.moveCalls[1].move`), true, "status check keeps the original operation ID")
  await phases("run")
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "owner confirms the move after lost reply")

  // A held move gives its recovery instruction in the Thread and checks only the original move.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await recordMoves("held")
  await pressMove()
  await until(`document.querySelector('[data-thread-move="unsettled"]')?.innerText.includes('Contact Mako support')`, "held move offers recovery")
  await both("move-recovery", ['[data-thread-move]', '[data-composer]'])
  assert.equal(await evaluate("window.moveCalls.length"), 1)
  await clickText('[data-thread-move="unsettled"]', "Check status")
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "the same move was confirmed")
  assert.equal(await evaluate("window.moveCalls.length === 2 && window.moveCalls[0].move === window.moveCalls[1].move"), true)

  // 4d. A private repository Mako's GitHub App can't read is said before anything boots, with the App's page as the one
  // action; once the cloud can clone it, the move goes on by itself, with no Retry pressed.
  await startThread("&move=access")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await recordMoves()
  await phases("run")
  await pressMove()
  await until(`document.querySelector('[data-thread-move-access]') !== null`, "kept for its repository's access")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-access]').innerText`), /Still on this Mac[\s\S]*acme\/shop-private[\s\S]*Give Mako access/)
  assert.doesNotMatch(await evaluate(`document.querySelector('[data-thread-move-access]').innerText`), /Retry move/, "one action: the one that fixes it")
  await both("move-access-needed", ['[data-thread-move-failed]', '[data-composer]'])
  await clickText('[data-thread-move-access]', "Give Mako access")
  await until(`document.querySelector('[data-thread-move="packing"]') !== null || document.querySelector('[data-run-place="cloud"]') !== null`, "moved by itself once access landed")
  assert.equal(await evaluate(`window.moveCalls.length`), 2, "asked again once, by itself")
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved after access")
  await both("move-access-moved", ['[data-run-place]', '[data-composer]'])

  // 5. A Thread at work is handed off: its chip offers it, the strip says its turn pauses, and it goes on in the cloud.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await click(".composer-input")
  await type("Keep working through the failing retries")
  await enter()
  await until(`document.querySelector('[data-run-place="local"]') !== null && document.querySelector('.composer-input') !== null`, "the turn running")
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer][data-thread-handoff]') !== null`, "the handoff offer")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-offer]').innerText`), /Hand off to the cloud[\s\S]*turn pauses[\s\S]*goes on there/)
  await both("handoff-offer", ['[data-thread-move-offer]', '[data-run-place]'])
  await recordMoves("refusal")
  await phases("hold")
  await click('[data-thread-move-offer]')
  await until(`document.querySelector('[data-thread-move-failed]') !== null`, "handoff refused before pausing")
  await evaluate(`import('/src/state/cloud-moves.ts').then(({threadMoveStepped}) => {
    const call = window.moveCalls[0]
    threadMoveStepped(call.conversationId, call.move, {kind: 'kept-here', reason: 'Fixture repeated refusal before pausing.'})
  })`)
  await both("handoff-refused", ['[data-thread-move-failed]', '[data-composer]'])
  await clickText('[data-thread-move-failed]', "Retry move")
  await until(`window.moveCalls.length === 2`, "handoff retry requested")
  await until(`document.querySelector('[data-thread-move="packing"]') !== null`, "packing its turn")
  assert.equal(await evaluate(`window.moveCalls[0].options.why`), "asked")
  assert.equal(await evaluate(`window.moveCalls[1].options.why`), "asked", "manual retry preserves handoff intent")
  await phases("next")
  await until(`document.querySelector('[data-thread-move="pausing"][data-thread-handoff]') !== null`, "pausing its turn")
  assert.match(await evaluate(`document.querySelector('[data-thread-move]').innerText`), /Handing off to the cloud/)
  assert.match(await evaluate(`document.querySelector('[data-thread-move]').innerText`), /Saving changes · Resumes automatically/)
  assert.equal(await evaluate(`document.body.innerText.includes("Continue turn")`), false)
  await both("handoff-pausing", ['[data-thread-move]', '[data-run-place]'])
  await phases("next")
  await until(`document.querySelector('[data-thread-move="handing-over"]') !== null`, "handing its turn over")
  await phases("next")
  await until(`document.querySelector('[data-thread-move="resuming"][data-thread-handoff]') !== null`, "continuing in the cloud")
  await both("handoff-resuming", ['[data-thread-move]'])
  await phases("run")
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "handed off")

  // 5b. A Thread whose turn ended but left work running in the background is handed off too: that work stops, and it's told so there.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await click(".composer-input")
  await type("Start the dev server in the background")
  await enter()
  await until(`document.body.innerText.includes('Finished: Start the dev server')`, "the turn ended, its work in the background")
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer][data-thread-handoff]') !== null`, "the handoff offer for background work")
  assert.match(await evaluate(`document.querySelector('[data-thread-move-offer]').innerText`), /Hand off to the cloud[\s\S]*left running in the background stops[\s\S]*told what stopped/)
  await both("handoff-background-offer", ['[data-thread-move-offer]', '[data-run-place]'])
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })

  // 6. One press moves it and one brings it back, whatever this Mac's harness builds are beside the cloud's: no
  // versions, no update and no second choice in either popover, and the device list beside the cloud isn't held.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').tagName`), "BUTTON", "the offer is the move itself")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').disabled`), false)
  assert.doesNotMatch(await evaluate(`document.querySelector('[data-slot="popover-content"]').innerText`), /older than|newer than|Move anyway|Hand off anyway|harnesses first/, "nothing about versions")
  await click('[data-thread-move-offer]')
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
  await click('[data-run-place="cloud"]')
  await until(`document.querySelector('[data-thread-return-offer]') !== null`, "the return offer")
  assert.equal(await evaluate(`document.querySelector('[data-thread-return-offer]').tagName`), "BUTTON", "the offer is the way back itself")
  assert.doesNotMatch(await evaluate(`document.querySelector('[data-slot="popover-content"]').innerText`), /older than|newer than|Bring back anyway|then bring it back/, "nothing about versions on the way back")
  await click('[data-thread-return-offer]')
  await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back")

  const escape = async () => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
  }
  const popover = '[data-slot="popover-content"]'
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`)

  // 11b. An Apex with a Fin that hasn't ended: the popover says why it stays in place of the offer, which can't be
  // pressed, from the roster the window holds; as its last Fin ends the offer is back, with the popover still open.
  await startThread()
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  const leads = (state, child) => evaluate(`Promise.all([import('/src/state/acp-state.ts'), import('/src/state/live-door.ts')]).then(([{ acpStore, updateAcpConversation }, { receiveLive }]) => {
    const key = acpStore.get().activeKey
    const agents = [{ nativeId: 'mako-child:fin', title: 'Check the importer', bindingId: 'mako:children', provider: 'claude', observedAt: 1, startedAt: 1, state: ${JSON.stringify(state)}, child: { thread: '0a0a0a0a-0000-4000-8000-00000000f1f1', name: 'checker', origin: 'started', state: ${JSON.stringify(child)} } }]
    receiveLive(key, { from: 'said' }, () => updateAcpConversation(key, (conversation) => (conversation.kind === 'live' ? { ...conversation, nativeAgents: { limited: false, agents } } : conversation)))
    return true
  })`)
  await leads({ kind: "waiting", reason: "Idle: a message gives it its next turn" }, { kind: "idle" })
  await recordMoves()
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer][data-thread-move-kept]') !== null`, "the tree's verdict in the popover")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').disabled`), true, "an Apex with an open Fin isn't offered a move to press")
  assert.match(await text('[data-thread-move-offer]'), /Move to the cloud[\s\S]*This Thread leads a Fin that hasn't ended, and its reports reach it only on this Mac\. It can move once that Fin finishes or is stopped\./)
  await both("tree-keeps-apex", [popover])
  await escape()
  await evaluate(`window.mako.threadHarnessCheck = async () => ({kind: "moves", fins: 1, local: [{child: "0a0a0a0a-0000-4000-8000-00000000f1f1", name: "checker"}]}), true`)
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-fin-move]') !== null`, "a portable Fin")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').disabled`), false)
  assert.match(await text('[data-fin-move]'), /Fin keeps running where it is/)
  await both("tree-portable", [popover])
  assert.equal(await evaluate(`document.querySelector('[data-move-fin]').checked`), false)
  await click('[data-move-fin]')
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').disabled`), true)
  await both("tree-selected", [popover])
  await escape()
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-move-fin]')?.checked === false`, "a fresh selection every time")
  await leads({ kind: "completed" }, { kind: "ended", outcome: "done" })
  await until(`document.querySelector('[data-thread-move-offer]') !== null && !document.querySelector('[data-thread-move-kept]') && document.querySelector('[data-thread-move-offer]').disabled === false`, "the offer back as its last Fin ended")
  assert.equal(await evaluate(`window.moveCalls.length`), 0, "nothing was asked of the host meanwhile")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-failed]')`), null, "and no notice was raised")
  await escape()

  await leads({ kind: "working" }, { kind: "working" })
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-move-fin]') && !document.querySelector('[data-places-settling]')`, "a device and a Fin")
  await click('[data-move-fin]')
  await click('[data-thread-move-places] [data-place-option="b0a1d2c3-4e5f-4a6b-8c7d-0e1f2a3b4c5d"]')
  await until(`window.moveCalls.length === 1`, "the explicit selection reached the host")
  assert.deepEqual(await evaluate("window.moveCalls[0].to.withFins"), ["0a0a0a0a-0000-4000-8000-00000000f1f1"])

  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await leads({ kind: "working" }, { kind: "working" })
  await recordMoves()
  await evaluate(`window.mako.threadHarnessCheck = async () => ({kind: "moves", fins: 1, local: [{child: "0a0a0a0a-0000-4000-8000-00000000f1f1", name: "checker"}], cloudFins: { centsPerHour: 4, available: 2 }}), true`)
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-move-fin]') !== null`, "the cloud selection")
  await click('[data-move-fin]')
  assert.match(await text('[data-thread-move-offer]'), /2 cloud machines.*0\.08 per hour/)
  await click('[data-thread-move-offer]')
  await until(`window.moveCalls.length === 1`, "the selected Fin goes with its parent")
  assert.deepEqual(await evaluate("window.moveCalls[0].to"), { cloud: true, withFins: ["0a0a0a0a-0000-4000-8000-00000000f1f1"], centsPerHour: 4 })

  // 13. The project the Thread's worktree was made from isn't on this Mac: the way back is refused before the cloud is
  // asked, the strip says so and offers the folder it moved to; chosen, the Thread comes back.
  await startThread("&return=project-gone")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
  await click('[data-thread-move-offer]')
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
  await click('[data-run-place="cloud"]')
  await until(`document.querySelector('[data-thread-return-offer]') !== null`, "the return offer")
  await click('[data-thread-return-offer]')
  await until(`document.querySelector('[data-thread-return="missing-project"]') !== null`, "the missing project notice")
  assert.match(await text('[data-thread-return="missing-project"]'), /Its project isn't on this Mac[\s\S]*Still in the cloud[\s\S]*Locate project…/)
  assert.equal(await evaluate(`document.querySelector('[data-thread-return="missing-project"] button[aria-label="Keep in the cloud"]') !== null`), true, "putting it away keeps it in the cloud")
  assert.ok(await evaluate(`document.querySelector('[data-run-place="cloud"]') !== null`), "the Thread stays in the cloud meanwhile")
  await both("return-project-missing", ['[data-thread-return]', '[data-run-place]'])
  // What it says in full: the project the host named, and the worktree it comes back into.
  await click('[data-thread-return="missing-project"] button[aria-label="More about this"]')
  await until(`document.querySelector(${JSON.stringify(popover)})?.innerText.includes('/Users/you/Projects/billing-api')`, "the missing project's detail")
  assert.match(await text(popover), /Its project, \/Users\/you\/Projects\/billing-api, isn't on this Mac anymore[\s\S]*locate it where it is now[\s\S]*retry-billing-webhooks/)
  await both("return-project-missing-detail", [popover, '[data-thread-return]'])
  await escape()
  await clickText('[data-thread-return="missing-project"]', "Locate project")
  await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back into the chosen project")

  // 13b. The cloud's files have names this computer can't hold, or are one file here with changes in no commit: the
  // strip says which and asks the agent there to rename or commit them, then offers the way back, which comes.
  for (const [scene, kind, title, ask, prompt] of [
    ["names", "rename", "A file name keeps it in the cloud", "Ask the agent to rename one", "for one file. Rename all but one of them"],
    ["uncommitted", "commit", "Changes in no commit keep it in the cloud", "Ask the agent to commit", "Commit your changes to"],
  ]) {
    const strip = `[data-thread-return="${kind}"]`
    await startThread(`&return=${scene}`)
    await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
    await click('[data-run-place="local"]')
    await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
    await click('[data-thread-move-offer]')
    await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
    await click('[data-run-place="cloud"]')
    await until(`document.querySelector('[data-thread-return-offer]') !== null`, "the return offer")
    await click('[data-thread-return-offer]')
    await until(`document.querySelector(${JSON.stringify(strip)}) !== null`, `the ${kind} notice`)
    assert.match(await text(strip), new RegExp(`${title}[\\s\\S]*Still in the cloud[\\s\\S]*${ask}`))
    await both(`return-${kind}`, ['[data-thread-return]', '[data-run-place]'])
    await click(`${strip} button[aria-label="More about this"]`)
    await until(`document.querySelector(${JSON.stringify(popover)})?.innerText.includes('docs/README.md and docs/Readme.md')`, "which names")
    await both(`return-${kind}-detail`, [popover, '[data-thread-return]'])
    await escape()
    await clickText(strip, ask)
    await until(`document.body.innerText.includes(${JSON.stringify(prompt)})`, "the agent is asked")
    await until(`document.querySelector('[data-thread-return="fixing"]') !== null`, "the way back offered once it's done")
    await both(`return-${kind}-asked`, ['[data-thread-return]', '[data-run-place]'])
    await clickText('[data-thread-return="fixing"]', "Bring back")
    await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back once it's done")
  }

  // 14. A way back left unsettled says who it waits on, the cloud or this Mac, and asking again settles it.
  for (const waitsOn of ["cloud", "here"]) {
    await startThread(`&return=unsettled-${waitsOn}`)
    await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
    await click('[data-run-place="local"]')
    await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
    await click('[data-thread-move-offer]')
    await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
    await click('[data-run-place="cloud"]')
    await until(`document.querySelector('[data-thread-return-offer]') !== null`, "the return offer")
    await click('[data-thread-return-offer]')
    await until(`document.querySelector('[data-thread-return="unsettled"][data-waits-on="${waitsOn}"]') !== null`, `unsettled, waiting on ${waitsOn}`)
    assert.match(await text('[data-thread-return="unsettled"]'), waitsOn === "cloud" ? /Waiting for the cloud's answer[\s\S]*Nothing runs it yet[\s\S]*Ask again/ : /Couldn't finish coming back[\s\S]*Nothing runs it yet[\s\S]*Ask again/)
    await both(`return-unsettled-${waitsOn}`, ['[data-thread-return]', '[data-run-place]'])
    await click('[data-thread-return="unsettled"] button[aria-label="More about this"]')
    await until(`document.querySelector(${JSON.stringify(popover)})?.innerText.includes('Ask again, or Mako asks when it next starts')`, "the unsettled detail")
    await both(`return-unsettled-${waitsOn}-detail`, [popover, '[data-thread-return]'])
    await escape()
    await clickText('[data-thread-return="unsettled"]', "Ask again")
    await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back once asked again")
  }

  // Back, with something for the person to know: Mako had to guess what the cloud began from, which the toast's one
  // action opens Changes for; or its work is in a worktree this conversation can't go on in.
  for (const [scene, words] of [["guessed", /couldn't tell what the cloud began from, so something you or it deleted may be back\. Your files as they were are on mako\/fix-webhooks-mac\.[\s\S]*Review changes/], ["apart", /can't move to fix-webhooks, the worktree its work from the cloud is in, so it still works in the project folder\. The agent knows\./]]) {
    await startThread(`&return=${scene}`)
    await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
    await click('[data-run-place="local"]')
    await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
    await click('[data-thread-move-offer]')
    await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
    await click('[data-run-place="cloud"]')
    await until(`document.querySelector('[data-thread-return-offer]') !== null`, "the return offer")
    await click('[data-thread-return-offer]')
    await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back")
    await toastShot(`return-${scene}`, "Back on this Mac")
    assert.match(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].map((node) => node.innerText).join('\\n')`), words)
    if (scene !== "guessed") continue
    await clickText('[data-sonner-toast]', "Review changes")
    await until(`document.querySelector('[data-surface-id="changes"][aria-selected="true"]') !== null`, "Changes opened")
  }

  // 15. A Thread in the project folder moves in one step: its chip offers it, saying it goes onto its own branch first;
  // the strip's first step says so; moved, it says what came along (two repositories, files from outside its folder)
  // and what stayed (a secret). The person changes its worktree here: following stops, and the strip offers to bring
  // it back to edit here; back, merged, one file in conflict and one outside the worktree the person changed, whose
  // cloud copy is kept, the toast opening it.
  await startThread("&move=main&follow=stopped&return=merged", false)
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-thread-move-offer]') !== null`, "the move offer")
  assert.equal(await evaluate(`document.querySelector('[data-thread-move-offer]').disabled`), false, "a quiet Thread in the project folder can move")
  assert.match(await text('[data-thread-move-offer]'), /Move to the cloud[\s\S]*own branch first[\s\S]*project folder keeps yours/)
  await both("main-checkout-offer", ['[data-thread-move-offer]', '[data-run-place]'])
  await phases("hold")
  await click('[data-thread-move-offer]')
  await until(`document.querySelector('[data-thread-move="own-branch"]') !== null`, "onto its own branch")
  assert.match(await text('[data-thread-move]'), /Moving to the cloud[\s\S]*Onto its own branch/)
  await both("main-checkout-own-branch", ['[data-thread-move]', '[data-run-place]'])
  await phases("run")
  await until(`document.querySelector('[data-run-place="cloud"]') !== null && !document.querySelector('[data-thread-move]')`, "moved")
  await toastShot("main-checkout-moved", "Moved to the cloud")
  assert.match(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].map((node) => node.innerText).join('\\n')`), /both its repositories and 3 files from outside its folder[\s\S]*One file stayed here: credentials, a secret/)
  await until(`document.querySelector('[data-thread-follow="stopped"]') !== null`, "following stopped")
  assert.match(await text('[data-thread-follow]'), /You changed its worktree here[\s\S]*Bring back to edit here/)
  await both("follow-stopped", ['[data-thread-follow]', '[data-run-place]'])
  await clickText('[data-thread-follow]', "Bring back to edit here")
  await until(`document.querySelector('[data-run-place="local"]') !== null && !document.querySelector('[data-thread-return]')`, "back, merged")
  await toastShot("return-merged", "Back on this Mac")
  assert.match(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].map((node) => node.innerText).join('\\n')`), /Your edits to todo\.md stayed\. retry\.ts has conflict markers: you both changed it\. The agent knows\. You changed state\.json meanwhile, so yours stayed\. billing-sync couldn't be written back: permission denied\.[\s\S]*Open the cloud's copy/)

  // Back from going away: the Thread on screen held for the account's word, run here by the person; then one Mako
  // Cloud went on with, whose own files stayed in the project folder and which took commits not yet pushed.
  const awayKey = await evaluate(`import('/src/state/acp-state.ts').then(async ({ acpStore }) => {
    const key = acpStore.get().activeKey
    ;(await import('/src/state/cloud-moves.ts')).awayHeld([key])
    return key
  })`)
  await until(`document.querySelector('[data-thread-away="held"]') !== null`, "the Thread held for the account")
  assert.match(await text('[data-thread-away]'), /Waiting to hear from Mako Cloud[\s\S]*Paused while this Mac was away[\s\S]*Run it here/)
  await both("away-held", ['[data-thread-away]', '[data-run-place]'])
  await clickText('[data-thread-away]', "Run it here")
  await until(`document.querySelector('[data-thread-away]') === null`, "run here: nothing waits")
  await evaluate(`import('/src/state/cloud-moves.ts').then((moves) => moves.checkoutStayed({ conversation: ${JSON.stringify(awayKey)}, paths: ["src/billing.ts", "retry.ts", "todo.md"], unpushed: 2 }))`)
  await until(`document.querySelector('[data-thread-away="stayed"]') !== null`, "what stayed in the project folder")
  assert.match(await text('[data-thread-away]'), /3 of its files stayed in your project folder[\s\S]*2 unpushed commits went to Mako Cloud/)
  await both("checkout-stayed", ['[data-thread-away]', '[data-run-place]'])

  // 16. Every other device of the account is a place to move an open Thread, each weighed by this Mac before anything
  // moves (`mako:thread-move-check`): build-box online and ready; gpu-rig and Studio quiet, nas behind on Mako, each
  // saying so. One whose harness isn't signed in offers the nearest ready there; one without it, its install there.
  const box = "b0a1d2c3-4e5f-4a6b-8c7d-0e1f2a3b4c5d"
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await evaluate(`(() => {
    window.moveChecks = []
    window.moveCheckAnswer = { kind: "ready" }
    window.mako.threadMoveCheck = async (conversationId, to) => (window.moveChecks.push({ conversationId, to }), window.moveCheckAnswer)
    return true
  })()`)
  const placeRow = (key) => `[data-thread-move-places] [data-place-option="${key}"]`
  const weighed = (key, label) => until(`document.querySelector(${JSON.stringify(placeRow(key))}) !== null && !document.querySelector('[data-thread-move-places]').innerText.includes('Checking')`, label)
  await click('[data-run-place="local"]')
  await weighed(box, "build-box weighed")
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(placeRow(box))}).getAttribute('aria-disabled')`), null, "build-box can take it")
  assert.match(await text(placeRow(box)), /build-box[\s\S]*every session go to build-box/)
  assert.match(await text(placeRow(box)), /Variable access unverified/, "the destination and its variable access are both named")
  const listed = await evaluate(`[...document.querySelectorAll('[data-thread-move-places] [data-place-option]')].map((node) => [node.innerText.split('\\n')[0], node.getAttribute('aria-disabled') === 'true'])`)
  assert.deepEqual(listed.find(([name]) => name === "nas"), ["nas", true], "a device behind on Mako is listed and can't be chosen")
  assert.deepEqual(listed.find(([name]) => name === "gpu-rig"), ["gpu-rig", true], "nor can a quiet one")
  assert.equal(listed.some(([name]) => name === "Ada's MacBook Pro" || name === "This Mac"), false, "this Mac, where it runs, isn't a place to move it")
  assert.deepEqual(await evaluate("window.moveChecks.map((check) => check.to)"), [{ device: box, name: "build-box" }], "only the devices that can take it are asked")
  await both("move-places", ['[data-thread-move-places]', '[data-thread-move-offer]', '[data-run-place]'])
  await escape()
  await evaluate(`(window.moveCheckAnswer = { kind: "harness", reason: "Claude Code isn't signed in on build-box.", block: { kind: "switch", harness: "claude", line: "Claude Code isn't signed in on build-box", instead: "codex" } }, true)`)
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-place-action="${box}"]')?.innerText === 'Use Codex'`, "the nearest harness ready there")
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(placeRow(box))}).getAttribute('aria-disabled')`), "true")
  assert.match(await text(placeRow(box)), /Claude Code isn't signed in on build-box\. Codex is ready there\./)
  await both("move-places-switch", ['[data-thread-move-places]', '[data-run-place]'])
  await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => (window.harnessBefore = prefsStore.get().composerHarness ?? null, true))`)
  await click(`[data-place-action="${box}"]`)
  assert.equal(await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.get().composerHarness)`), "codex", "its next message goes on on Codex")
  await evaluate(`import('/src/state/thread-tuning.ts').then(({ setComposerHarness }) => (window.harnessBefore && setComposerHarness(window.harnessBefore), true))`)
  await escape()
  await evaluate(`(window.moveCheckAnswer = { kind: "harness", reason: "Codex isn't installed on build-box. Install it there, then move the Thread.", block: { kind: "install", harness: "codex", line: "Codex isn't installed on build-box" } }, true)`)
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-place-action="${box}"]')?.innerText === 'Install Codex'`, "the install there")
  await both("move-places-install", ['[data-thread-move-places]', '[data-run-place]'])
  await escape()
  // Installed and not signed in, where its sign-in can run there: signed in there from here, its page on this Mac.
  await evaluate(`(window.moveCheckAnswer = { kind: "harness", reason: "Codex isn't signed in on build-box.", block: { kind: "sign-in", harness: "codex", line: "Codex isn't signed in on build-box" } }, true)`)
  await click('[data-run-place="local"]')
  await until(`document.querySelector('[data-place-action="${box}"]')?.innerText === 'Sign in there'`, "the sign-in there")
  await both("move-places-sign-in", ['[data-thread-move-places]', '[data-run-place]'])
  await escape()
  // Ready, chosen: the move names build-box, by its device and its name.
  await evaluate(`(window.moveCheckAnswer = { kind: "ready" }, true)`)
  await recordMoves("refusal")
  await click('[data-run-place="local"]')
  await weighed(box, "build-box weighed again")
  await evaluate(`(() => {
    const move = window.mako.threadMove
    window.mako.threadMove = (...args) => {
      const reply = move(...args)
      return new Promise(resolve => { window.finishDeviceMove = () => resolve(reply) })
    }
    return true
  })()`)
  await click(placeRow(box))
  await until(`window.moveCalls.length === 1`, "the move asked")
  assert.deepEqual(await evaluate("window.moveCalls[0].to"), { device: box, name: "build-box" }, "to build-box, by its device and its name")
  assert.equal(await evaluate("window.moveCalls[0].options ?? null"), null, "a quiet Thread isn't handed off")

  await until(`document.querySelector('[data-run-place="local"]')?.disabled === true`, "the move in progress")
  assert.deepEqual(await evaluate(`(() => {
    const button = document.querySelector('[data-run-place="local"]')
    return [button.title, button.getAttribute('aria-label')]
  })()`), ["Moving to build-box", "Moving to build-box"], "the chip and its accessible name agree with the destination")
  await evaluate("window.finishDeviceMove(), true")

  // 16b. Nothing in the popover moves once it's drawn. It opens with the account's devices listed, and each device's
  // words, "Checking…" and then its answer however long, sit in a slot of their own: the cloud's row stays where it was
  // first painted, so a press on its way there lands on it. A row that grew as its check answered moved it for a frame,
  // and moves-ui's press went to build-box (main, 2026-12-08). The position is read as layout places it (the popover's
  // own place and the row's offset in it, not its opening animation), on each frame and after each change to the page.
  await startThread("")
  await until(`document.body.innerText.includes('Finished:')`, "the first turn ended")
  await escape()
  await evaluate(`(() => {
    window.heldChecks = []
    window.mako.threadMoveCheck = () => new Promise((resolve) => window.heldChecks.push(resolve))
    window.offerAt = []
    const look = () => {
      const offer = document.querySelector('[data-thread-move-offer]')
      const wrap = offer?.closest('[data-radix-popper-content-wrapper]')
      if (!offer || !wrap || wrap.style.transform.includes('-200%')) return
      let top = wrap.getBoundingClientRect().top
      for (let node = offer; node && node !== wrap; node = node.offsetParent) top += node.offsetTop
      if (window.offerAt.at(-1) !== Math.round(top)) window.offerAt.push(Math.round(top))
    }
    window.offerWatch = new MutationObserver(look)
    window.offerWatch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true })
    const frame = () => { look(); if (window.offerWatch) requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    return import('/src/state/cloud-account.ts').then(({ cloudAccountStore }) => (cloudAccountStore.set({ devices: undefined }), true))
  })()`)
  await click('[data-run-place="local"]')
  await until("window.heldChecks.length > 0 && window.offerAt.length > 0", "the popover drawn, its devices' checks asked")
  await still()
  const drawnRows = await evaluate("document.querySelectorAll('[data-thread-move-places] [data-place-option]').length")
  await evaluate(`(window.heldChecks.splice(0).forEach((answer) => answer({ kind: "harness", reason: "Claude Code isn't installed on build-box, and the Codex there is older than the one that wrote this Thread here, so it can't go on there yet.", block: { kind: "install", harness: "claude", line: "Claude Code isn't installed on build-box, and the Codex there is older than the one that wrote this Thread here" } })), true)`)
  await until(`!document.querySelector('[data-thread-move-places]').innerText.includes('Checking') && !document.querySelector('[data-places-settling]')`, "every device's check answered")
  await still()
  const offerAt = await evaluate("(window.offerWatch.disconnect(), window.offerWatch = undefined, window.offerAt)")
  assert.equal(await evaluate("document.querySelectorAll('[data-thread-move-places] [data-place-option]').length"), drawnRows, "every device's row was there as it opened")
  assert.deepEqual(offerAt, offerAt.slice(0, 1), `the cloud's row stays where it was first drawn as the checks answer: ${JSON.stringify(offerAt)}`)
  await escape()
  console.log("Move places: the popover opens with its devices, and the cloud's row holds its place while every check answers")

  // 17. A Thread build-box runs: its chip names build-box and offers every place it can go from there, this Mac among
  // them, each weighed by build-box; the move is asked of build-box, which takes it straight there.
  // One build-box runs, listed here from the account as Settings' devices test lists it.
  await navigate(window, `${base}?mock&cloud=signed-in&invited&events&app=rail`)
  await until(`Boolean(document.querySelector('[data-thread-row]')) && Boolean(globalThis.makoMockHost)`, "the rail and the fixture's host")
  // build-box answers the read of its history as it opens: until a peer's Thread has, the composer only drafts (#2544).
  await evaluate(`(() => {
    const listed = {
      session: { id: "7a1c3e5f-2b4d-4f6a-8c0e-1a3b5c7d9e01", harness: "codex", cwd: "/Users/you/api", title: "Rebuild the search index", status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      revision: 0, createdAt: Date.now() - 20 * 60000, movedAt: Date.now() - 4 * 60000, elsewhere: "build-box", elsewhereKind: "runtime",
    }
    const read = window.mako.liveSnapshot
    window.mako.liveSnapshot = async (id) => id === listed.session.id ? { ...listed, base: null, blocks: [], permissions: [], requests: [] } : read(id)
    globalThis.makoMockHost.emit({ type: "live-listed", summaries: [listed] })
    return true
  })()`)
  await until(`[...document.querySelectorAll('[data-thread-row]')].some((each) => each.innerText.includes('Rebuild the search index'))`, "the Thread listed")
  await click("[data-thread-row]", { text: "Rebuild the search index" })
  await until(`document.querySelector('button[data-run-place="device"]')?.title === 'Runs on build-box'`, "the Thread open on build-box")
  await evaluate(`(() => {
    window.moveChecks = []
    window.moveCheckAnswer = { kind: "ready" }
    window.mako.threadMoveCheck = async (conversationId, to) => (window.moveChecks.push({ conversationId, to }), window.moveCheckAnswer)
    return true
  })()`)
  await recordMoves("refusal")
  await click('button[data-run-place="device"]')
  await weighed("here", "this Mac weighed")
  assert.match(await text(placeRow("here")), /This Mac[\s\S]*every session go to This Mac/)
  assert.equal(await evaluate(`Boolean(document.querySelector(${JSON.stringify(placeRow(box))}))`), false, "build-box, where it runs, isn't listed")
  assert.match(await text(placeRow("cloud")), /Cloud[\s\S]*from build-box straight to a cloud machine/)
  assert.deepEqual(await evaluate("window.moveChecks.map((check) => check.to)"), [{ device: "d1", name: "Ada's MacBook Pro" }], "this Mac, named by its name on the account")
  await both("device-thread-places", ['[data-place-picker]', '[data-run-place]'])
  await click(placeRow("here"))
  await until(`window.moveCalls.length === 1`, "the move asked")
  assert.deepEqual(await evaluate("window.moveCalls[0].to"), { device: "d1", name: "Ada's MacBook Pro" }, "asked of build-box, to this Mac")
  assert.equal(await evaluate("window.moveCalls[0].options"), undefined, "a move between turns asks for no pause")

  // The device weighs the move as a handoff. While a turn is running it needs that same request to carry it out.
  await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore, updateAcpConversation }) => {
    updateAcpConversation(acpStore.get().activeKey, (conversation) => ({ ...conversation, session: { ...conversation.session, status: "running", connection: "connected" } }))
    return true
  })`)
  await recordMoves("refusal")
  await click('button[data-run-place="device"]')
  await weighed("here", "this Mac weighed during a turn")
  assert.match(await text("[data-place-picker]"), /pauses this turn and resumes it there/)
  await both("device-thread-handoff", ['[data-place-picker]', '[data-run-place]'])
  await click(placeRow("here"))
  await until(`window.moveCalls.length === 1`, "the handoff asked")
  assert.deepEqual(await evaluate("window.moveCalls[0].options"), { why: "asked" })
  assert.deepEqual(await evaluate("window.moveCalls[0].to"), { device: "d1", name: "Ada's MacBook Pro" })

  // 7. Settings: handing off as this Mac sleeps, and what quitting does while agents work.
  await evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: "account" })), true`)
  // Sleeping and quitting are one choice: Hand off hands off on both, Keep here keeps the work, Ask asks as Mako quits.
  const choice = '[data-handoff-settings] [data-setting-row="when-this-mac-sleeps-or-quits"]'
  await until(`document.querySelector(${JSON.stringify(`${choice} [aria-pressed="true"]`)}) !== null`, "the handoff settings, one choice for sleeping and quitting")
  await evaluate(`document.querySelector('[data-handoff-settings]').scrollIntoView({ block: 'center' }), true`)
  await both("handoff-settings", ['[data-handoff-settings]'])
  await clickText(choice, "Keep here")
  await until(`document.querySelector(${JSON.stringify(`${choice} [aria-pressed="true"]`)})?.innerText.includes('Keep here')`, "the work kept on this Mac")
  await clickText(choice, "Hand off")
  await until(`document.querySelector(${JSON.stringify(`${choice} [aria-pressed="true"]`)})?.innerText.includes('Hand off')`, "sleeping or quitting hands off")
  await both("handoff-settings-changed", ['[data-handoff-settings]'])
  console.log("Thread move UI: offered from a worktree Thread's Local chip, three steps above the composer, Cloud once moved; brought back from its Cloud chip in two steps, Local once back; a confirmed refusal retained after its toast, explicitly retried under a new operation; an early returned private-repository refusal retained and dismissed; a lost reply kept unconfirmed and checked under the same operation; a failed handoff retried with its intent intact; a Thread at work handed off with its turn paused, and one with only background work; one press to move and one to bring back, whatever this Mac's harness builds; a way back whose project isn't here refused before the cloud is asked and brought into the folder the project moved to; an unsettled way back saying who it waits on and settled by asking again; a Thread in the project folder moved in one step onto its own branch first, saying what came and what stayed, its worktree changed here stopping the follow, and its way back merged, saying what conflicts, what couldn't be written back, and opening the cloud's copy of what the person changed outside it; and the handoff settings")
  clearTimeout(watchdog)
  app.exit(0)
}
