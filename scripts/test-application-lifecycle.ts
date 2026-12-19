import assert from "node:assert/strict"
import { ApplicationLifecycle } from "@mako/host/application/lifecycle"
import {
  backgroundKeys,
  type LifecycleAction,
  type LifecycleBackground,
  type LifecycleWork,
} from "@mako/host/contracts/app-lifecycle"

const first: LifecycleWork = {
  id: "one",
  token: "turn-one",
  title: "Test agent",
  cwd: "/fixture",
  provider: "fixture",
  status: "running",
  stoppable: true,
}
let work = [first]
const applied: LifecycleAction[] = []
let stops = 0
const lifecycle = new ApplicationLifecycle({
  work: () => work,
  ready: () => {},
  stop: async () => {
    stops++
    work = []
  },
  apply: async (action): Promise<void> => {
    assert.equal(lifecycle.blocked, true)
    applied.push(action)
  },
  changed: () => {},
})
await lifecycle.command({ kind: "wait", action: "install" })
assert.equal(lifecycle.snapshot().operation.kind, "waiting")
assert.deepEqual(applied, [])
assert.equal(lifecycle.blocked, false)
work = [{ ...first, status: "waiting" }]
await lifecycle.tick()
assert.deepEqual(applied, [])
await lifecycle.command({ kind: "cancel" })
work = []
await lifecycle.tick()
assert.deepEqual(applied, [])
work = [first]
const reviewed = lifecycle.snapshot().revision
work = [{ ...first, token: "turn-two" }]
await assert.rejects(
  lifecycle.command({ kind: "stop", action: "quit", revision: reviewed }),
  /changed/
)
assert.equal(stops, 0)
work = [{ ...first, status: "queued" }]
const queuedRevision = lifecycle.snapshot().revision
work = [first]
await assert.rejects(
  lifecycle.command({ kind: "stop", action: "quit", revision: queuedRevision }),
  /changed/
)
assert.equal(stops, 0)
work = [{ ...first, stoppable: false, status: "finishing" }]
await assert.rejects(
  lifecycle.command({
    kind: "stop",
    action: "quit",
    revision: lifecycle.snapshot().revision,
  }),
  /finishing/
)
work = [first]
await lifecycle.command({ kind: "wait", action: "install" })
work = []
await Promise.all([lifecycle.tick(), lifecycle.tick(), lifecycle.tick()])
assert.deepEqual(applied, ["install"])
await assert.rejects(
  lifecycle.command({ kind: "wait", action: "install" }),
  /already/
)
let fail = true
const failing = new ApplicationLifecycle({
  work: () => [],
  ready: () => {},
  stop: async () => {},
  apply: async () => {
    if (fail) throw new Error("Signature verification failed")
  },
  changed: () => {},
})
await failing.command({ kind: "wait", action: "install" })
assert.equal(failing.snapshot().operation.kind, "error")
assert.equal(failing.blocked, false)
fail = false
await failing.command({ kind: "wait", action: "install" })
assert.equal(failing.snapshot().operation.kind, "applying")
const refusing = new ApplicationLifecycle({
  work: () => [first],
  ready: () => {},
  stop: async () => {},
  apply: async () => {
    throw new Error("Must not install")
  },
  changed: () => {},
})
await refusing.command({
  kind: "stop",
  action: "install",
  revision: refusing.snapshot().revision,
})
assert.equal(refusing.snapshot().operation.kind, "error")

// A Thread whose turn ended on a server it left running: a restart lists the server as background work, not a turn.
// Asked without a window to confirm in (`mako:relaunch` from a script), it waits, and says once what for; once the
// person lets it stop the server, it goes ahead; a running turn still holds it, go-ahead or not.
{
  const server: LifecycleBackground = { id: "studio", title: "Review Studio", provider: "fixture", cwd: "/fixture", processes: [{ id: "exec-1", label: "Review Studio on port 20053" }], unnamed: 0 }
  let turns: LifecycleWork[] = []
  let background = [server]
  const done: LifecycleAction[] = []
  const logged: { message: string; for: string }[] = []
  const restart = new ApplicationLifecycle({
    work: () => turns,
    background: () => background,
    ready: () => {},
    stop: async () => {
      turns = []
    },
    apply: async (action) => {
      done.push(action)
    },
    changed: () => {},
    log: (message, fields) => logged.push({ message, for: fields.for }),
  })
  assert.deepEqual(restart.snapshot().work, [], "a server is no running turn")
  assert.deepEqual(restart.snapshot().background, [server])
  await restart.command({ kind: "wait", action: "restart" })
  await restart.tick()
  assert.deepEqual(done, [], "without the person's go-ahead it waits on the server")
  assert.deepEqual(logged, [{ message: "the restart waits", for: "Review Studio on port 20053 (background process of Review Studio)" }])
  await restart.tick()
  assert.equal(logged.length, 1, "it says what it waits for once, as it starts waiting")
  // The person confirms in the desk, but a turn has started meanwhile: the turn holds it.
  turns = [first]
  await restart.command({ kind: "wait", action: "restart", stops: backgroundKeys(background) })
  assert.deepEqual(done, [], "a running turn still holds it")
  assert.equal(logged.at(-1)?.for, "Test agent (running turn)", "it names the turn, and not the server it may stop")
  // A server it wasn't told it may stop holds it again.
  turns = []
  background = [server, { ...server, id: "other", processes: [{ id: "exec-2", label: "vite" }] }]
  await restart.tick()
  assert.deepEqual(done, [])
  background = [server]
  await restart.tick()
  assert.deepEqual(done, ["restart"], "with only the servers the person let it stop left, it goes ahead")
}
{
  // Stop agents and restart stops what the person reviewed, servers included.
  const server: LifecycleBackground = { id: "studio", title: "Review Studio", provider: "fixture", cwd: "/fixture", processes: [], unnamed: 1 }
  let turns = [first]
  const done: LifecycleAction[] = []
  const stopping = new ApplicationLifecycle({
    work: () => turns,
    background: () => [server],
    ready: () => {},
    stop: async () => {
      turns = []
    },
    apply: async (action) => {
      done.push(action)
    },
    changed: () => {},
  })
  await stopping.command({ kind: "stop", action: "restart", revision: stopping.snapshot().revision })
  assert.deepEqual(done, ["restart"])
}
console.log(
  "Application lifecycle: deferred work, waiting input, cancellation, stale confirmation, protected work, idempotence, failure recovery, and background processes passed"
)
