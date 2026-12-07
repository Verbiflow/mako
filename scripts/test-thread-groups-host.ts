import { registeredHarnessIds } from "./registered-harnesses.ts"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { ThreadPlacement } from "@mako/host/contracts/thread-identity"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { ThreadStore } from "@mako/host/threads/store"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { SessionIdSchema } from "@mako/host/contracts/thread-identity"

/**
 * A Thread with several Sessions in the conversation host, for all six
 * harnesses: live summaries and snapshots name their Thread and Session, a
 * fork joins its parent's Thread unless asked for a new one, a `+` tab's
 * first message starts any harness in the Session the tab created, a title
 * someone chose names the new Thread itself (not only its first Session, which
 * a Codex session never keeps and a move or a harness switch leaves behind) while
 * a first prompt cut short, a resume and a `+` tab name none, and a restart
 * places every journal where it was.
 */

const HARNESSES = registeredHarnessIds()
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-thread-groups-host-")))
const storePath = join(root, "threads.sqlite")
const journals = join(root, "journals")
const CWD = "/tmp/thread-groups-project"

/** What each conversation's Thread was recorded as when its provider spawned. */
const purposeAtSpawn = new Map<string, string | undefined>()

function driver(harness: string, owner: () => LiveConversations, threads: ThreadStore): ProviderLiveDriver {
  const sessions = new Map<string, LiveSessionState>()
  return {
    ...noCapabilities,
    resume: fixtureResume(),
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider: harness,
    available: () => true,
    start: async (cwd, options) => {
      const thread = threads.journalPlacement(options.conversationId)?.thread
      purposeAtSpawn.set(options.conversationId, threads.purposes().find((purpose) => purpose.thread === thread)?.kind)
      const session: LiveSessionState = {
        id: options.conversationId,
        nativeId: options.resume ?? `native-${harness}-${options.conversationId}`,
        harness,
        cwd,
        status: "ready",
        connection: "connected",
        modes: [],
        currentMode: null,
        configOptions: [],
      }
      sessions.set(options.conversationId, session)
      return session
    },
    prompt: async (id, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const session = sessions.get(id)
      assert.ok(session, "a prompt goes to a started session")
      owner().observe({ type: "live-session", session: { ...session, status: "running" } })
      owner().observe({ type: "live-session", session })
    },
    permission: async () => {},
    cancel: async () => {},
    setMode: async () => {},
    close: async () => {},
  }
}

function host(threads: ThreadStore, events: HostEvent[]): LiveConversations {
  let owner: LiveConversations | undefined
  const self = () => {
    assert.ok(owner)
    return owner
  }
  const drivers = new Map<string, ProviderLiveDriver>(HARNESSES.map((harness) => [harness, driver(harness, self, threads)]))
  owner = new LiveConversations({
    root: journals,
    appPath: root,
    threads,
    driver: (provider) => drivers.get(provider),
    history: async () => null,
    emit: (event) => { events.push(event) },
    nativePath: (session) => session.nativeId ? join(root, "native", session.harness, `${session.nativeId}.jsonl`) : undefined,
    checkpoint: async () => "checkpoint",
    providerIdleMs: 60_000,
    providerWarmLimit: 20,
  })
  return owner
}

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check() && Date.now() < deadline) await delay(2)
  assert.ok(check(), what)
}

function placementOf(owner: LiveConversations, id: string): { thread: string; session: string } | undefined {
  const summary = owner.summaries().find((candidate) => candidate.session.id === id)
  return summary?.threadId && summary.sessionId ? { thread: summary.threadId, session: summary.sessionId } : undefined
}

function lastGroup(events: HostEvent[], thread: string): string[] | undefined {
  const found = events.findLast((event) => event.type === "thread-group" && event.change.thread === thread)
  return found?.type === "thread-group" ? found.change.group?.sessions.map((session) => session.id) : undefined
}

async function main(): Promise<void> {
  const threads = new ThreadStore(storePath, { realPath: (path) => path })
  const events: HostEvent[] = []
  let owner = host(threads, events)
  const expected = new Map<string, ThreadPlacement>()

  for (const [index, harness] of HARNESSES.entries()) {
    const id = randomUUID()
    const seed = randomUUID()
    await owner.start(harness, CWD, { conversationId: id, initialRequest: { id: seed, text: "seed", attachments: [] } })
    await until(() => owner.snapshot(id)?.requests[0]?.status === "completed", `${harness}: the first turn completes`)
    const home = threads.journalPlacement(id)
    assert.ok(home, `${harness}: the conversation has a Session`)
    assert.deepEqual(placementOf(owner, id), { thread: home.thread, session: home.session }, `${harness}: its summary names them`)
    assert.equal(owner.snapshot(id)?.threadId, home.thread, `${harness}: so does its snapshot`)
    expected.set(id, home)

    const forkId = randomUUID()
    const fork = owner.fork(id, { id: forkId, provider: harness, point: { kind: "run", requestId: seed } })
    assert.equal(fork.threadId, home.thread, `${harness}: a fork joins its parent's Thread`)
    assert.notEqual(fork.sessionId, home.session, `${harness}: as its own Session`)
    assert.deepEqual(lastGroup(events, home.thread), [home.session, fork.sessionId], `${harness}: windows hear the Thread's new tab`)
    assert.throws(() => owner.fork(id, { id: forkId, provider: harness, point: { kind: "run", requestId: seed }, thread: "new" }), /another Thread/,
      `${harness}: a fork ID is not reused for the other placement`)
    const apart = owner.fork(id, { id: randomUUID(), provider: harness, point: { kind: "run", requestId: seed }, thread: "new" })
    assert.notEqual(apart.threadId, home.thread, `${harness}: asked for a new Thread, it gets one`)
    const forked = threads.journalPlacement(forkId)
    assert.ok(forked)
    expected.set(forkId, forked)

    const other = HARNESSES[(index + 1) % HARNESSES.length] ?? "codex"
    const tab = threads.createSession({ operationId: randomUUID(), thread: home.thread, actor: threads.person() })
    const tabId = randomUUID()
    await owner.start(other, CWD, { conversationId: tabId, session: tab.session, initialRequest: { id: randomUUID(), text: "from the new tab", attachments: [] } })
    await until(() => owner.snapshot(tabId)?.requests[0]?.status === "completed", `${other}: the new tab's first turn completes`)
    assert.deepEqual(threads.journalPlacement(tabId), tab, `${other}: a new tab's conversation runs in the tab's Session`)
    assert.deepEqual(placementOf(owner, tabId), { thread: home.thread, session: tab.session })
    assert.deepEqual(threads.group(home.thread)?.sessions.map((session) => [session.id, session.started]), [[home.session, true], [forked.session, true], [tab.session, true]])
    expected.set(tabId, tab)

    // A fork into the Session its asker named, as a device forking its Thread on a cloud machine does: filed under
    // that ID, the same ID again a replay, another Session for the same fork refused, a Session the store has refused.
    const named = SessionIdSchema.parse(randomUUID())
    const namedFork = randomUUID()
    const asked = { id: namedFork, provider: harness, point: { kind: "run" as const, requestId: seed }, session: named }
    const into = owner.fork(id, asked)
    assert.deepEqual({ thread: into.threadId, session: into.sessionId }, { thread: home.thread, session: named }, `${harness}: a fork goes into the Session it was given`)
    assert.equal(owner.fork(id, asked).sessionId, named, `${harness}: a repeat answers the same`)
    assert.throws(() => owner.fork(id, { ...asked, session: randomUUID() }), /another Session/, `${harness}: a fork ID is not reused for another Session`)
    assert.throws(() => owner.fork(id, { ...asked, id: randomUUID() }), /has already/, `${harness}: a Session the store has isn't taken`)
    expected.set(namedFork, { thread: home.thread, session: named })

    await assert.rejects(owner.start(other, CWD, { conversationId: randomUUID(), session: randomUUID() }), /no longer exists/,
      `${other}: a tab whose Session is gone starts nothing`)

    const setupId = randomUUID()
    const told = events.length
    await owner.start(harness, `${CWD}-worktree`, { conversationId: setupId, title: "Set up project", initialRequest: { id: randomUUID(), text: "set up", attachments: [] } }, undefined, { kind: "setup", project: CWD })
    await until(() => purposeAtSpawn.has(setupId), `${harness}: the setup Thread's provider spawns`)
    const setup = threads.journalPlacement(setupId)
    assert.ok(setup)
    assert.equal(purposeAtSpawn.get(setupId), "setup", `${harness}: a setup Thread is recorded before its provider spawns`)
    const heard = events.slice(told).find((event) => event.type === "thread-purposes")
    assert.ok(heard?.type === "thread-purposes" && heard.purposes.some((purpose) => purpose.thread === setup.thread && purpose.project === CWD),
      `${harness}: windows hear it, with the project it sets up rather than the worktree it runs in`)
    const setupTab = threads.createSession({ operationId: randomUUID(), thread: home.thread, actor: threads.person() })
    const setupTabId = randomUUID()
    await owner.start(harness, CWD, { conversationId: setupTabId, session: setupTab.session, initialRequest: { id: randomUUID(), text: "set up", attachments: [] } }, undefined, { kind: "setup", project: CWD })
    await until(() => purposeAtSpawn.has(setupTabId), `${harness}: the new tab's provider spawns`)
    assert.equal(purposeAtSpawn.get(setupTabId), undefined, `${harness}: a new tab of a Thread never makes it a setup Thread`)
    expected.set(setupId, setup)
    expected.set(setupTabId, setupTab)

    // A Thread started under a title someone chose is called that by its own name, the one every device's list reads
    // (`titlesOf`) and a move carries, whatever its harness keeps of it; a first prompt cut short, a resume of a
    // native session and a `+` tab's start name no Thread.
    const titledId = randomUUID()
    const chosen = `Fix the flaky test (${harness})`
    const toldTitles = events.length
    await owner.start(harness, CWD, { conversationId: titledId, title: chosen, initialRequest: { id: randomUUID(), text: "fix it", attachments: [] } })
    const titled = threads.journalPlacement(titledId)
    assert.ok(titled)
    assert.deepEqual(threads.titleEntry(titled.thread), { thread: titled.thread, title: chosen, source: "frozen" }, `${harness}: a title someone chose is its Thread's own name`)
    assert.deepEqual(threads.titlesOf([titled.thread]).get(titled.thread), { title: chosen, titleSource: "frozen" }, `${harness}: which the account's list reads`)
    assert.ok(events.slice(toldTitles).some((event) => event.type === "thread-titles" && event.titles.some((entry) => entry.thread === titled.thread && entry.title === chosen)),
      `${harness}: windows hear it`)
    expected.set(titledId, titled)
    const unnamed = async (what: string, options: Omit<Parameters<LiveConversations["start"]>[2], "conversationId">) => {
      const startId = randomUUID()
      await owner.start(harness, CWD, { conversationId: startId, ...options })
      const placed = threads.journalPlacement(startId)
      assert.ok(placed)
      if (placed.thread !== home.thread) assert.equal(threads.titleEntry(placed.thread)?.title, null, `${harness}: ${what} names no Thread`)
      else assert.equal(threads.titleEntry(home.thread)?.title, null, `${harness}: ${what} leaves its Thread's name alone`)
      expected.set(startId, placed)
    }
    await unnamed("a first prompt cut short", { title: "fix it", placeholderTitle: true, initialRequest: { id: randomUUID(), text: "fix it", attachments: [] } })
    await unnamed("a resume", { title: "An old session", resume: `native-${harness}-resumed` })
    const titledTab = threads.createSession({ operationId: randomUUID(), thread: home.thread, actor: threads.person() })
    await unnamed("a + tab", { title: "Another tab", session: titledTab.session, initialRequest: { id: randomUUID(), text: "from the tab", attachments: [] } })
  }
  assert.equal(threads.purposes().length, HARNESSES.length, "one setup Thread per harness, and nothing else marked")
  await owner.stop()
  threads.close()

  const reopened = new ThreadStore(storePath, { realPath: (path) => path })
  owner = host(reopened, [])
  for (const [id, placed] of expected) {
    assert.deepEqual(reopened.journalPlacement(id), placed, "a restart places every journal where it was")
    assert.deepEqual(placementOf(owner, id), { thread: placed.thread, session: placed.session }, "and its summary says so")
  }
  assert.equal(reopened.purposes().length, HARNESSES.length, "setup Threads stay marked across a restart")
  await owner.stop()
  reopened.close()
  console.log(`thread groups host: ${HARNESSES.length} harnesses name their Thread, fork into it, start in a new tab, record setup Threads before spawning and keep a chosen title as the Thread's name, stable across restart`)
}

try {
  await main()
} finally {
  rmSync(root, { recursive: true, force: true })
}
