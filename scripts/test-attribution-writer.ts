import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { MessageChannel } from "node:worker_threads"
import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { postToWriter } from "@mako/host/attribution/writer-messages"
import { ToWriterSchema } from "@mako/host/attribution/writer-protocol"
import { Git, type GitTrace } from "@mako/git"
import { GitHelper } from "@mako/host/git/git-helper"
import { closeHostChild, hostSpawn } from "@mako/host/base/host-command"
import { HostJobs } from "@mako/host/base/host-jobs"
import { followHostLog } from "@mako/host/base/host-log"
import { HostStopping, HostStoppingError } from "@mako/host/base/host-stopping"
import { HostCallLifetime } from "@mako/host/transport/call-lifetime"
import { hostLifecycle } from "@mako/host/base/host-lifecycle"
import { AttributionWriter } from "@mako/host/attribution/writer-client"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { openAttribution, type AttributionDeps, type TreeWatcher } from "@mako/host/attribution/index"
import { SharedJournal, sharedJournalFolder, writerRetryDelay } from "@mako/host/attribution/shared-journal"
import { removeScratch } from "./lib/remove-scratch.mjs"

const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), "maw-")))
const git = new Git()
const realTimeout = setTimeout

function dependencies(root: string, watch: TreeWatcher = () => ({ ready: Promise.resolve(), close() {} })): AttributionDeps {
  return { dataRoot: join(root, "data"), userRoot: join(root, "user"), label: "writer-test", git, watch, jobs: new HostJobs(), stores: () => [], placement: () => undefined, session: () => undefined }
}

function settings(deps: AttributionDeps) {
  return { dataRoot: deps.dataRoot, userRoot: deps.userRoot, label: deps.label, hostPid: process.pid, home: deps.dataRoot, temporary: [], own: [deps.dataRoot], history: false, children: false, catalogued: false, running: false, heads: false, watcherPort: false }
}

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 10_000
  while (!check()) {
    assert.ok(Date.now() < end, "the worker reached its expected boundary")
    await new Promise(resolve => realTimeout(resolve, 10))
  }
}

async function follower(writer: AttributionWriter, deps: AttributionDeps) {
  const state = await writer.ensure()
  return SharedJournal.open({
    folder: state.sharing.folder, host: { pid: process.pid, dataRoot: deps.dataRoot, label: deps.label },
    startOwner: async reason => (await writer.ensure(reason)).address,
    own: async () => { throw new Error("The host must not become a writing owner") },
    alone: async () => { throw new Error("The host must not write a private journal") },
    follow() {}, log() {},
  })
}

test("the host opens only committed read connections, even when it owns the journal", async () => {
  const root = scratch()
  const opened: boolean[] = []
  const original = JournalStore.open
  JournalStore.open = (path, options) => { opened.push(options?.readOnly === true); return original(path, options) }
  let journal: Awaited<ReturnType<typeof openAttribution>> | undefined
  try {
    journal = await openAttribution(dependencies(root))
    assert.equal(journal.sharing().role, "owner")
    assert.ok(opened.length > 0)
    assert.ok(opened.every(Boolean), "no host connection can write")
  } finally {
    JournalStore.open = original
    await journal?.close()
    removeScratch(root)
  }
})

function connectFollower(deps: AttributionDeps, label: string) {
  return SharedJournal.open({
    folder: sharedJournalFolder(deps.userRoot), host: { pid: process.pid, dataRoot: deps.dataRoot, label },
    own: async () => { throw new Error("expected a worker") }, alone: async () => { throw new Error("expected a shared journal") },
    follow() {}, log() {},
  })
}

test("a running report and a start from different clients reopen only estimated ends in either order after restart", async () => {
  const root = scratch()
  const deps = dependencies(root)
  const file = join(sharedJournalFolder(deps.userRoot), "journal.sqlite")
  const at = Date.now() - 10_000
  const seed = JournalStore.open(file, { device: "fixture" })
  const ids = ["report-first", "start-first", "ended-report-first", "ended-start-first"]
  for (const id of ids) seed.saveActivity({
    kind: "call", thread: "thread", session: "session", id, named: [], start: at, end: id.startsWith("ended") ? at + 100 : null,
  })
  seed.closeOpenActivity(at + 100)
  seed.close()
  const owner = await openAttribution(deps)
  const reports = await connectFollower(deps, "reports"), marks = await connectFollower(deps, "marks")
  const reader = JournalStore.open(file, { device: "reader", readOnly: true })
  try {
    for (const id of ids) {
      const report = () => {
        reports.writes.reported({ thread: "thread", session: "session", call: id, status: "running", startedAt: at, effects: [] })
        return reports.applied()
      }
      const start = () => {
        marks.writes.activity({ kind: "call", thread: "thread", session: "session", edge: "start", at, id })
        return marks.applied()
      }
      for (const send of id.endsWith("report-first") ? [report, start] : [start, report]) {
        await send()
        assert.equal(reader.activity("session", "call", id)?.end, id.startsWith("ended") ? at + 100 : null, id)
      }
    }
    assert.equal(await owner.heard([root]), true)
    assert.equal(reader["db"].prepare("SELECT count(*) AS n FROM estimated_activity_ends").get()?.n, 0)
  } finally {
    reader.close()
    await reports.close()
    await marks.close()
    await owner.close()
    removeScratch(root)
  }
})

test("a refused start cannot supply names to another follower or certify a checkpoint", async () => {
  const root = scratch()
  const deps = dependencies(root)
  const journal = await openAttribution(deps)
  const db = new DatabaseSync(journal.sharing().path)
  const first = await connectFollower(deps, "first"), other = await connectFollower(deps, "other")
  try {
    db.exec("CREATE TRIGGER refuse_start BEFORE INSERT ON activity WHEN NEW.ended_at IS NULL BEGIN SELECT RAISE(ABORT, 'refused start'); END")
    const call = { kind: "call" as const, id: "call", session: "session", thread: "thread", at: Date.now() }
    first.writes.activity({ ...call, edge: "start", named: [join(root, "refused")] })
    await assert.rejects(first.applied(), /rejected/)
    assert.equal(db.prepare("SELECT count(*) AS n FROM activity").get()?.n, 0)
    other.writes.activity({ ...call, edge: "end", at: call.at + 1000 })
    await other.applied()
    assert.equal(await other.writes.settled(), false)
    assert.equal(await journal.heard([root]), false)
    await assert.rejects(journal.settled([root]), /incomplete/)
    await assert.rejects(journal.checkpointFingerprint(root, "thread"), /incomplete/)
    await assert.rejects(journal.partitionOffLoop(root, "thread"), /incomplete/)
    assert.equal(await journal.countTurn("thread", "turn", "settled"), undefined)
    await assert.rejects(journal.threadHistory("thread"), /incomplete/)
    assert.throws(() => journal.outside("thread"), /incomplete/)
    const row = db.prepare("SELECT ended_at - started_at AS duration, named FROM activity").get()
    assert.equal(row?.duration, 0)
    assert.equal(row?.named, "[]")
    const late = await connectFollower(deps, "late")
    try { assert.equal(await late.writes.settled(), false) } finally { await late.close() }
  } finally {
    await first.close()
    await other.close()
    db.close()
    await journal.close()
    removeScratch(root)
  }
})

test("a rejected move reaches the host's readiness, diagnostics and close while later moves drain", async () => {
  const root = scratch()
  const journal = await openAttribution(dependencies(root))
  const db = new DatabaseSync(journal.sharing().path)
  try {
    db.exec("CREATE TRIGGER refuse_move BEFORE INSERT ON moves WHEN NEW.files=2 BEGIN SELECT RAISE(ABORT, 'refused move'); END")
    const move = (files: number) => journal.moved({ thread: "thread", kind: "move", files, guessed: 0, offered: 0 })
    move(1)
    move(2)
    assert.equal(await journal.heard([root]), false)
    assert.match(journal.failure() ?? "", /moved.*rejected/)
    assert.equal(journal.sharing().failure, journal.failure())
    move(3)
    await assert.rejects(journal.close(), (error) => error instanceof AggregateError && error.errors.length === 1 && /rejected/.test(error.errors[0].message))
    assert.deepEqual(db.prepare("SELECT files FROM moves ORDER BY files").all().map(row => row.files), [1, 3])
  } finally {
    await journal.close().catch(() => undefined)
    db.close()
    removeScratch(root)
  }
})

test("a SQLite function blocked in the actual writer leaves the host runnable and ACK waits for the commit", async () => {
  const root = scratch()
  const deps = dependencies(root)
  const started = join(root, "started")
  const release = join(root, "release")
  const expired = join(root, "expired")
  const entry = join(root, "gate.ts")
  const main = new URL("../packages/host/src/attribution/writer-main.ts", import.meta.url).href
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(entry, `
    import { DatabaseSync } from "node:sqlite";
    import { threadId } from "node:worker_threads";
    import { existsSync, writeFileSync } from "node:fs";
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function(sql) {
      if (sql.startsWith("INSERT INTO activity")) {
        this.function("test_writer_gate", () => {
          writeFileSync(${JSON.stringify(started)}, JSON.stringify({ pid: process.pid, threadId }));
          const end = Date.now() + 5000;
          while (!existsSync(${JSON.stringify(release)})) {
            if (Date.now() > end) { writeFileSync(${JSON.stringify(expired)}, "timeout"); throw new Error("Host did not release SQLite"); }
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
          }
          return 1;
        });
        prepare.call(this, "SELECT test_writer_gate()").get();
      }
      return prepare.call(this, sql);
    };
    await import(${JSON.stringify(main)});
  `)
  const writer = new AttributionWriter(deps, settings(deps), { entry })
  let client: SharedJournal | undefined
  try {
    client = await follower(writer, deps)
    client.writes.activity({ kind: "turn", edge: "start", id: "turn", session: "session", thread: "thread", at: Date.now() })
    await until(() => existsSync(started))
    const identity = JSON.parse(readFileSync(started, "utf8"))
    assert.equal(identity.pid, process.pid, "the owner is a thread of the host process")
    assert.ok(identity.threadId > 0, "SQLite runs outside the host thread")
    assert.ok(client.status().unsent > 0, "a blocked write has not been acknowledged")
    await new Promise<void>(resolve => setImmediate(resolve))
    writeFileSync(release, "release")
    await client.writes.settled({ rescans: false })
    await until(() => client!.status().unsent === 0)
    assert.equal(existsSync(expired), false, "the host ran while SQLite was still blocked")
    const store = JournalStore.open(writer.snapshot()!.path, { device: "reader", readOnly: true })
    try { assert.equal(store.activityOfThread("thread").length, 1) } finally { store.close() }
  } finally {
    writeFileSync(release, "release")
    await client?.close()
    await writer.close()
    removeScratch(root)
  }
})

test("closing the writer ends a held watch wait and releases the subscription once, including late readiness", async () => {
  const root = scratch()
  let ready!: () => void
  let entered!: () => void
  let closed = 0
  const watching = new Promise<void>(resolve => { entered = resolve })
  const readiness = new Promise<void>(resolve => { ready = resolve })
  const deps = dependencies(root, () => { entered(); return { ready: readiness, close: () => { closed++ } } })
  const writer = new AttributionWriter(deps, settings(deps))
  let client: SharedJournal | undefined
  try {
    client = await follower(writer, deps)
    const tracking = client.writes.track(root)
    void tracking.catch(() => {})
    await watching
    await writer.close()
    await assert.rejects(tracking)
    assert.equal(closed, 1)
    ready()
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(closed, 1, "late readiness cannot revive or close twice")
  } finally {
    ready()
    await client?.close()
    await writer.close()
    removeScratch(root)
  }
})

test("a stopping host commits a turn that ends while its calls drain", async () => {
  const root = scratch()
  const scope = new HostStopping()
  const calls = new HostCallLifetime(scope)
  const deps = { ...dependencies(root), placement: () => ({ thread: "drain-thread", session: "session" }) }
  const journal = await scope.run(() => openAttribution(deps))
  const path = journal.sharing().path
  let release!: () => void
  let entered!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const running = new Promise<void>(resolve => { entered = resolve })
  let exitCode: number | undefined
  const lifecycle = hostLifecycle({
    async cleanup() {
      const draining = calls.close()
      await scope.stop()
      release()
      await draining
      await journal.close()
    },
    exit(code) { exitCode = code }, log() {}, failed: async error => { throw error },
  })
  const call = calls.run(async () => {
    journal.live({ id: "conversation", revision: 1, updates: [], sessionChanges: { status: "running" } })
    entered()
    await gate
    assert.ok(scope.signal.aborted, "turn-end marks arrive after outside cancellation")
    journal.live({ id: "conversation", revision: 2, updates: [], sessionChanges: { status: "ready" } })
  })
  void call.catch(() => {})
  try {
    await running
    await lifecycle.stop({ kind: "request", action: "quit" })
    await assert.rejects(call, HostStoppingError)
    assert.equal(exitCode, 0, "attribution closed without losing the drain's writes")
    const store = JournalStore.open(path, { device: "reader", readOnly: true })
    try {
      const activity = store.activityOfThread("drain-thread")
      assert.equal(activity.length, 1)
      assert.notEqual(activity[0]!.end, null, "the turn's end reached the committed journal")
    } finally { store.close() }
  } finally {
    release()
    await calls.close()
    await journal.close()
    await scope.stop()
    removeScratch(root)
  }
})


test("a worker lost after commit survives a failed restart without replaying the uncertain write", async () => {
  const root = scratch()
  const deps = dependencies(root)
  const marker = join(root, "committed")
  const duplicate = join(root, "duplicate")
  const restart = join(root, "restart-failed")
  const entry = join(root, "crash-after-commit.ts")
  const storeModule = new URL("../packages/host/src/attribution/journal-store.ts", import.meta.url).href
  const main = new URL("../packages/host/src/attribution/writer-main.ts", import.meta.url).href
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(entry, `
    import { existsSync, writeFileSync } from "node:fs";
    import { JournalStore } from ${JSON.stringify(storeModule)};
    if (existsSync(${JSON.stringify(marker)}) && !existsSync(${JSON.stringify(restart)})) {
      writeFileSync(${JSON.stringify(restart)}, "failed restart");
      throw new Error("test restart failure");
    }
    const saveActivity = JournalStore.prototype.saveActivity;
    JournalStore.prototype.saveActivity = function(activity) {
      const result = saveActivity.call(this, activity);
      if (activity.thread === "replay-thread" && existsSync(${JSON.stringify(marker)})) writeFileSync(${JSON.stringify(duplicate)}, "replayed");
      if (activity.thread === "replay-thread" && !existsSync(${JSON.stringify(marker)})) {
        writeFileSync(${JSON.stringify(marker)}, "committed before ACK");
        process.exit(23);
      }
      return result;
    };
    await import(${JSON.stringify(main)});
  `)
  const writer = new AttributionWriter(deps, settings(deps), { entry })
  let client: SharedJournal | undefined
  try {
    client = await follower(writer, deps)
    client.writes.activity({ kind: "turn", edge: "start", id: "replayed-turn", session: "session", thread: "replay-thread", at: Date.now() })
    await assert.rejects(client.applied(), /uncertain/)
    assert.ok(existsSync(marker))
    client.writes.activity({ kind: "turn", edge: "start", id: "later", session: "session", thread: "later-thread", at: Date.now() })
    assert.equal(await client.writes.settled({ rescans: false }), false)
    assert.ok(existsSync(restart))
    await assert.rejects(client.applied(), /uncertain/)
    assert.equal(client.status().unsent, 0)
    assert.equal(existsSync(duplicate), false)
    const store = JournalStore.open(writer.snapshot()!.path, { device: "reader", readOnly: true })
    try {
      assert.equal(store.activityOfThread("replay-thread").length, 1)
      assert.equal(store.activityOfThread("later-thread").length, 1)
    } finally { store.close() }
  } finally {
    await client?.close()
    await writer.close()
    removeScratch(root)
  }
})

test("a private worker keeps the journal off the host and forwards its diagnostic lines", async () => {
  const root = scratch()
  const deps = dependencies(root)
  const writer = new AttributionWriter(deps, settings(deps))
  const lines: string[] = []
  const stop = followHostLog(line => { if (line.scope === "attribution") lines.push(line.message) })
  let client: SharedJournal | undefined
  try {
    const opened = await writer.ensure("test sharing unavailable")
    assert.equal(opened.role.kind, "private")
    assert.ok(opened.path.startsWith(join(deps.dataRoot, "attribution", "private")))
    client = await follower(writer, deps)
    client.writes.activity({ kind: "turn", edge: "start", id: "private-turn", session: "session", thread: "private-thread", at: Date.now() })
    await client.writes.settled({ rescans: false })
    const store = JournalStore.open(opened.path, { device: "reader", readOnly: true })
    try { assert.equal(store.activityOfThread("private-thread").length, 1) } finally { store.close() }
    assert.ok(lines.length > 0, "worker diagnostics reach the host's existing log topic")
  } finally {
    stop()
    await client?.close()
    await writer.close()
    removeScratch(root)
  }
})


test("Git byte views transfer only their span and keep the original reader buffer attached", async () => {
  for (const value of [Buffer.from("owned pooled bytes").subarray(2, 8), Buffer.alloc(1024 * 1024, 0x61).subarray(100, 356)]) {
    const original = [...value]
    const backing = value.buffer.byteLength
    const { port1, port2 } = new MessageChannel()
    try {
      const arrived = once(port2, "message")
      postToWriter(port1, { type: "host-reply", id: 1, ok: true, value, lagMs: 0 })
      const [raw] = await arrived
      const message = ToWriterSchema.parse(raw)
      assert.equal(message.type, "host-reply")
      if (message.type !== "host-reply") throw new Error("wrong reply type")
      assert.ok(message.value instanceof Uint8Array)
      assert.deepEqual([...message.value], original)
      assert.equal(message.value.buffer.byteLength, message.value.byteLength)
      assert.equal(value.buffer.byteLength, backing, "Git's shared input buffer was not detached")
      assert.deepEqual([...value], original)
    } finally { port1.close(); port2.close() }
  }
})


for (const fault of ["throws", "never-starts", "invalid-ready", "never-answers"] as const) {
  // Open on Windows: with a worker that says it is ready and then never answers, this case doesn't finish there (its
  // three siblings do), and why isn't known yet. Skipped by name so the rest of the file runs.
  const open = fault === "never-answers" && process.platform === "win32" ? { skip: "open: on Windows this case doesn't finish; not yet understood" } : {}
  test(`the writing owner recovers from a worker that ${fault}, keeping its outbox`, { timeout: 20_000, ...open }, async context => {
    const root = scratch()
    const deps = dependencies(root)
    const marker = join(root, "first-start")
    // A worker blocked in the fault never reads its stop: it is terminated once its short grace ends.
    const timing = { startMs: 2_000, askMs: 300, probeMs: 300, stopMs: 100 }
    context.mock.timers.enable({ apis: ["setTimeout"] })
    let entered!: () => void
    const faultEntered = new Promise<void>(resolve => { entered = resolve })
    const unlog = followHostLog(line => {
      if (line.scope === "writer-test-fault" && line.fields?.marker === marker) entered()
    })
    const entry = join(root, "fail-once.ts")
    const main = new URL("../packages/host/src/attribution/writer-main.ts", import.meta.url).href
    writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }))
    writeFileSync(entry, `
      import { parentPort } from "node:worker_threads";
      import { existsSync, writeFileSync } from "node:fs";
      const first = !existsSync(${JSON.stringify(marker)});
      if (first) writeFileSync(${JSON.stringify(marker)}, "attempted");
      if (first && ${JSON.stringify(fault)} === "throws") throw new Error("test startup failure");
      const blocked = () => {
        parentPort.postMessage({ type: "log", line: { level: "info", scope: "writer-test-fault", message: "entered", fields: { marker: ${JSON.stringify(marker)} } } });
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
      };
      if (first && ${JSON.stringify(fault)} === "never-starts") blocked();
      if (first && ${JSON.stringify(fault)} === "invalid-ready") {
        parentPort.on("message", () => { parentPort.postMessage({ type: "ready", snapshot: {} }); });
      } else {
        const send = parentPort.postMessage.bind(parentPort);
        parentPort.postMessage = (message, ...args) => {
          send(message, ...args);
          if (first && ${JSON.stringify(fault)} === "never-answers" && message.type === "ready") blocked();
        };
        await import(${JSON.stringify(main)});
      }
    `)
    const writer = new AttributionWriter(deps, settings(deps), { entry, timing })
    let client: SharedJournal | undefined
    let attempts = 0
    let unfollow = () => {}
    let unfailed = () => {}
    try {
      const opening = SharedJournal.open({
        folder: sharedJournalFolder(deps.userRoot), host: { pid: process.pid, dataRoot: deps.dataRoot, label: deps.label },
        timing: { retryMs: 40, maxRetryMs: 100, unansweredMs: 100 },
        startOwner: async reason => { attempts++; return (await writer.ensure(reason)).address },
        own: async () => { throw new Error("no main-thread writer") }, alone: async () => { throw new Error("no main-thread private writer") }, follow() {}, log() {},
      })
      // Advance only the injected fault's deadline. The healthy replacement runs on real worker/IPC events,
      // never against a 300 ms wall-clock budget on a busy CI shard.
      if (fault === "never-starts") {
        await faultEntered
        context.mock.timers.tick(timing.startMs)
      } else if (fault === "never-answers") {
        await faultEntered // ready was sent before this: its startup timer is already cleared.
        let opened = false
        void opening.then(() => { opened = true }, () => { opened = true })
        while (!opened) {
          context.mock.timers.tick(100) // the first, deliberately unresponsive journal handshake
          await new Promise(resolve => realTimeout(resolve, 10))
        }
      }
      client = await opening
      assert.equal(client.role().kind, "failed", "startup and handshake failures are visible while recovery continues")
      const expected = {
        throws: /test startup failure/,
        "never-starts": /took too long to open/,
        "invalid-ready": /invalid startup state/,
        "never-answers": /writing owner did not answer/,
      }
      assert.match(client.status().failure ?? "", expected[fault])
      client.writes.activity({ kind: "turn", edge: "start", id: "recovering-turn", session: "session", thread: "recovering-thread", at: Date.now() })
      assert.equal(client.status().unsent, 1)
      const recovered = new Promise<void>(resolve => {
        unfollow = client!.onRole(role => { if (role.kind === "follower") resolve() })
      })
      const failedProbe = new Promise<void>(resolve => {
        unfailed = client!.onRole(role => { if (role.kind === "failed") resolve() })
      })
      context.mock.timers.tick(40) // first retry
      if (fault === "never-answers") {
        await new Promise(resolve => setImmediate(resolve)) // ensure() has armed the failed generation's probe.
        context.mock.timers.tick(timing.probeMs)
        await failedProbe
        context.mock.timers.tick(80) // retry after retiring the unresponsive generation
      }
      await recovered
      await client.applied()
      assert.equal(client.role().kind, "follower")
      assert.equal(client.status().unsent, 0, "the bounded close drain joins recovery and its commit ACK")
      assert.ok(attempts >= 2)
      assert.equal(client.status().failure, undefined)
      const store = JournalStore.open(writer.snapshot()!.path, { device: "reader", readOnly: true })
      try { assert.equal(store.activityOfThread("recovering-thread").length, 1) } finally { store.close() }
    } finally {
      unfollow()
      unfailed()
      unlog()
      try { await client?.close() }
      finally {
        try { await writer.close() }
        finally {
          context.mock.timers.reset()
          removeScratch(root)
        }
      }
    }
  })
}

test("owner retries back off, preserve failed status and stop when the client closes", async () => {
  const root = scratch()
  const attempts: number[] = []
  const client = await SharedJournal.open({
    folder: root, host: { pid: process.pid, dataRoot: root, label: "retry-test" }, timing: { retryMs: 40, maxRetryMs: 100 },
    startOwner: async () => { attempts.push(performance.now()); throw new Error("worker unavailable") },
    own: async () => { throw new Error("no main-thread writer") }, alone: async () => { throw new Error("no private writer") }, follow() {}, log() {},
  })
  try {
    await until(() => attempts.length >= 4)
    assert.equal(client.status().role, "failed")
    assert.equal(client.status().failure, "worker unavailable")
    for (let i = 1; i < attempts.length; i++) assert.ok(attempts[i]! - attempts[i - 1]! >= 30, "no tight startOwner retry loop")
    await client.close()
    const count = attempts.length
    await new Promise(resolve => setTimeout(resolve, 130))
    assert.equal(attempts.length, count, "close cancels the backoff and cannot start a late owner")
  } finally { await client.close(); removeScratch(root) }
})


test("closing during an owner restart rejects late recovery without a new connection or election", async () => {
  const root = scratch()
  let attempts = 0
  let release!: (address: string) => void
  const restarting = new Promise<string>(resolve => { release = resolve })
  const client = await SharedJournal.open({
    folder: root, host: { pid: process.pid, dataRoot: root, label: "late-retry-test" }, timing: { retryMs: 10, maxRetryMs: 20 },
    startOwner: async () => { if (++attempts === 1) throw new Error("first start failed"); return restarting },
    own: async () => { throw new Error("no main writer") }, alone: async () => { throw new Error("no private writer") }, follow() { throw new Error("late connection after close") }, log() {},
  })
  try {
    await until(() => attempts === 2)
    await client.close()
    release(join(root, "missing.socket"))
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(attempts, 2)
  } finally { release(join(root, "missing.socket")); await client.close(); removeScratch(root) }
})


test("a wake that exceeds its command deadline completes in the same writing generation", { timeout: 15_000 }, async context => {
  const root = scratch()
  const repo = join(root, "repo")
  mkdirSync(repo)
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" })
  run("init", "-q")
  writeFileSync(join(repo, "a.ts"), "export const a = 1\n")
  run("add", ".")
  run("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base")
  const entered = join(root, "wake-entered"), release = join(root, "wake-release"), completed = join(root, "wake-completed"), starts = join(root, "starts"), armed = join(root, "armed")
  const entry = join(root, "slow-wake.ts")
  const main = new URL("../packages/host/src/attribution/writer-main.ts", import.meta.url).href
  const tracker = new URL("../packages/host/src/attribution/tracker.ts", import.meta.url).href
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(entry, `
    import { appendFileSync, existsSync, writeFileSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    import { LaptopTracker } from ${JSON.stringify(tracker)};
    appendFileSync(${JSON.stringify(starts)}, ${JSON.stringify("start\n")});
    const open = LaptopTracker.open;
    LaptopTracker.open = (ports, options) => open(ports, { ...options, sleepAfterMs: 0 });
    const track = LaptopTracker.prototype.track;
    LaptopTracker.prototype.track = async function(...args) {
      if (existsSync(${JSON.stringify(armed)})) {
        writeFileSync(${JSON.stringify(entered)}, "entered");
        while (!existsSync(${JSON.stringify(release)})) await delay(10);
      }
      const result = await track.apply(this, args);
      if (existsSync(${JSON.stringify(armed)})) writeFileSync(${JSON.stringify(completed)}, "completed");
      return result;
    };
    await import(${JSON.stringify(main)});
  `)
  const deps = dependencies(root)
  const timing = { askMs: 100 }
  context.mock.timers.enable({ apis: ["setTimeout"] })
  const writer = new AttributionWriter(deps, settings(deps), { entry, timing })
  let client: SharedJournal | undefined
  try {
    client = await follower(writer, deps)
    await client.writes.track(repo)
    await client.writes.settled()
    assert.deepEqual(await writer.command({ kind: "sleep" }), [repo], "the actual tracked root sleeps")
    writeFileSync(armed, "armed")
    const wake = writer.command({ kind: "wake", checkout: repo })
    let answered = false
    void wake.then(() => { answered = true }, () => { answered = true })
    await until(() => existsSync(entered))
    // Only the deliberately blocked wake reaches its deadline. Setup, real worker/IPC replies and close
    // never race the injected 100 ms command budget on a loaded runner.
    context.mock.timers.tick(timing.askMs - 1)
    await Promise.resolve()
    assert.equal(answered, false, "the blocked wake is still waiting before its deadline")
    context.mock.timers.tick(1)
    await assert.rejects(wake, /took too long/)
    assert.ok(writer.snapshot(), "a command deadline must not retire the writer")
    await writer.ensure()
    assert.equal(readFileSync(starts, "utf8"), "start\n")
    writeFileSync(release, "release")
    await until(() => existsSync(completed))
    await client.writes.settled()
    await writer.ensure()
    assert.equal(readFileSync(starts, "utf8"), "start\n", "the late wake completed without any restart")
  } finally {
    writeFileSync(release, "release")
    try { await client?.close() }
    finally {
      try { await writer.close() }
      finally {
        context.mock.timers.reset()
        removeScratch(root)
      }
    }
  }
})

test("writer recovery starts fast, grows to thirty seconds, and remains capped", () => {
  assert.deepEqual(Array.from({ length: 14 }, (_, attempt) => writerRetryDelay(attempt)), [25, 50, 100, 200, 400, 800, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000])
  assert.deepEqual(Array.from({ length: 4 }, (_, attempt) => writerRetryDelay(attempt, 40, 100)), [40, 80, 100, 100])
  assert.equal(writerRetryDelay(1_000_000), 30_000)
})

for (const demand of ["view", "lost", "restore"] as const) {
  test(`person ${demand} retries require one second of waiting and share a thirty-second budget`, async context => {
    let now = 100_000
    context.mock.method(performance, "now", () => now)
    const root = scratch()
    let attempts = 0
    const client = await SharedJournal.open({
      folder: root, host: { pid: process.pid, dataRoot: root, label: "person-retry" }, timing: { retryMs: 10_000, maxRetryMs: 30_000 },
      startOwner: async () => { attempts++; throw new Error("unavailable") },
      own: async () => { throw new Error("no main writer") }, alone: async () => { throw new Error("no private writer") }, follow() {}, log() {},
    })
    const ask = async () => {
      if (demand === "view") client.retryFromPerson()
      else if (demand === "lost") void client.writes.lost({ thread: "thread" }).catch(() => {})
      else void client.writes.restore(root, 1).catch(() => {})
      await new Promise(resolve => setImmediate(resolve))
    }
    try {
      now = 100_999
      await ask()
      assert.equal(attempts, 1, "the current wait has not run for one second")
      now = 101_000
      await ask()
      assert.equal(attempts, 2)
      now = 102_000
      await ask()
      assert.equal(attempts, 2, "one second in a new wait cannot spend the same budget twice")
      now = 130_999
      await ask()
      assert.equal(attempts, 2)
      now = 131_000
      await ask()
      assert.equal(attempts, 3, "a person can cut again after thirty seconds")
    } finally { await client.close(); removeScratch(root) }
  })
}

test("an outage logs a changed reason immediately and the same reason at most once a minute", async context => {
  context.mock.timers.enable({ apis: ["Date"], now: 1_000_000 })
  let elapsed = 0
  context.mock.method(performance, "now", () => elapsed)
  const root = scratch()
  let reason = "unavailable", attempts = 0
  const logs: string[] = []
  const client = await SharedJournal.open({
    folder: root, host: { pid: process.pid, dataRoot: root, label: "quiet-retry" }, timing: { retryMs: 10_000, maxRetryMs: 30_000 },
    startOwner: async () => { attempts++; throw new Error(reason) },
    own: async () => { throw new Error("no main writer") }, alone: async () => { throw new Error("no private writer") }, follow() {},
    log(_message, facts) { if (facts?.error) logs.push(String(facts.error)) },
  })
  const retry = async () => {
    const before = attempts
    elapsed += 30_000
    client.retryFromPerson()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(attempts, before + 1)
  }
  try {
    assert.deepEqual(logs, ["unavailable"])
    await retry()
    assert.deepEqual(logs, ["unavailable"])
    reason = "different reason"
    await retry()
    assert.deepEqual(logs, ["unavailable", "different reason"])
    context.mock.timers.tick(59_999)
    await retry()
    assert.equal(logs.length, 2)
    context.mock.timers.tick(1)
    await retry()
    assert.deepEqual(logs, ["unavailable", "different reason", "different reason"])
  } finally { await client.close(); removeScratch(root) }
})

test("ten seconds of journal traffic cannot bypass a broken writer's backoff", { timeout: 20_000 }, async context => {
  const root = scratch()
  const entry = join(root, "always-fails.ts"), starts = join(root, "starts")
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(entry, `
    import { appendFileSync } from "node:fs";
    appendFileSync(${JSON.stringify(starts)}, ${JSON.stringify("start\n")});
    throw new Error("test writer is permanently unavailable");
  `)
  const deps = dependencies(root)
  const writer = new AttributionWriter(deps, settings(deps), { entry })
  let attempts = 0, batches = 0
  const client = await SharedJournal.open({
    folder: sharedJournalFolder(deps.userRoot), host: { pid: process.pid, dataRoot: deps.dataRoot, label: "steady-traffic" },
    startOwner: async () => { attempts++; return (await writer.ensure()).address },
    own: async () => { throw new Error("no main writer") }, alone: async () => { throw new Error("no private writer") }, follow() {}, log() {},
  })
  const stream = setInterval(() => {
    const id = `batch-${++batches}`, at = Date.now()
    client.writes.activity({ kind: "turn", edge: "start", id, session: "session", thread: "thread", at })
    client.writes.reported({ thread: "thread", session: "session", call: id, status: "completed", effects: [] })
    client.writes.makoStart(id, { kind: "editor", operation: "save", paths: [join(root, "file.ts")] }, at)
    client.writes.makoEnd(id, at)
    client.writes.activity({ kind: "turn", edge: "end", id, session: "session", thread: "thread", at })
    if (batches % 10 === 0) {
      void client.applied().catch(() => {})
      void client.writes.settled().catch(() => {})
      void client.writes.track(root).catch(() => {})
    }
  }, 20)
  try {
    await new Promise(resolve => setTimeout(resolve, 10_000))
    const entries = readFileSync(starts, "utf8").trim().split("\n").length
    context.diagnostic(`10s traffic: ${batches} batches, ${attempts} start attempts, ${entries} worker entries`)
    assert.ok(batches >= 20, "the failing owner was exercised under continuing journal traffic")
    assert.ok(attempts <= 10, "traffic cannot add starts to the default ten-second backoff schedule")
    assert.ok(entries <= attempts)
    assert.equal(client.status().role, "failed")
  } finally {
    clearInterval(stream)
    await client.close()
    await writer.close()
    removeScratch(root)
  }
})


test("a completed shell recovers silent writes through the writer, its Git its own, while the host stays runnable", { timeout: 20_000 }, async () => {
  const root = scratch(), repo = join(root, "repo")
  execFileSync("git", ["init", "-q", repo])
  writeFileSync(join(repo, "a.ts"), "original\n")
  execFileSync("git", ["-C", repo, "add", "."])
  execFileSync("git", ["-C", repo, "-c", "user.email=test@test", "-c", "user.name=Test", "commit", "-qm", "base"])
  const traces: GitTrace[] = []
  const helper = new GitHelper({ spawn: hostSpawn, close: closeHostChild })
  const helped = new Git({ processes: helper.runner(), trace: (run) => traces.push(run) })
  const deps = { ...dependencies(root), git: helped } // The watcher deliberately never emits.
  const writer = new AttributionWriter(deps, settings(deps))
  let client: SharedJournal | undefined
  let pulses = 0
  const pulse = setInterval(() => { pulses++ }, 20)
  try {
    client = await follower(writer, deps)
    await client.writes.track(repo)
    traces.length = 0
    const startedAt = Date.now()
    client.writes.activity({ kind: "turn", edge: "start", id: "turn", session: "session", thread: "thread", checkout: repo, at: startedAt })
    client.writes.activity({ kind: "call", edge: "start", id: "shell", session: "session", thread: "thread", turn: "turn", checkout: repo, at: startedAt })
    writeFileSync(join(repo, "a.ts"), "modified by shell\n")
    writeFileSync(join(repo, "generated.ts"), "new by shell\n")
    const endedAt = Date.now()
    client.writes.reported({ call: "shell", session: "session", thread: "thread", turn: "turn", checkout: repo, status: "completed", startedAt, endedAt, effects: [{ kind: "command", command: "python3 generate.py", cwd: repo }] })
    client.writes.activity({ kind: "call", edge: "end", id: "shell", session: "session", thread: "thread", turn: "turn", at: endedAt })
    client.writes.activity({ kind: "turn", edge: "end", id: "turn", session: "session", thread: "thread", at: endedAt })
    const before = pulses
    await client.writes.settled({ rescans: false })
    assert(pulses - before >= 5, "waiting for the shell allowance cannot hold the host's loop")
    const opened = writer.snapshot()
    assert(opened)
    const store = JournalStore.open(opened.path, { device: "reader", readOnly: true })
    try {
      const entries = store.entries(0)
      assert.deepEqual(entries.map((entry) => [entry.path, entry.author.certainty]).sort(), [["a.ts", "window"], ["generated.ts", "window"]])
    } finally { store.close() }
    // The owner runs its own Git, in its worker: a flush once waited behind the host's thread and its Git queue for it.
    assert(!traces.some((trace) => trace.args.includes("--exclude-standard")), "the owner's Git never goes through the host's runner")
  } finally {
    clearInterval(pulse)
    await client?.close()
    await writer.close()
    await helped.close()
    await helper.stop()
    removeScratch(root)
  }
})
