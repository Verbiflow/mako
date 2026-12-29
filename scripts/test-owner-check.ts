import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { Git } from "@mako/git"
import type { AccountListHeard } from "@mako/protocol/account-sessions"
import { localWords } from "@mako/protocol/computer-words"
import { OwnerAskSchema, type OwnerAnswer } from "@mako/protocol/handoff"
import { continueCloudThread, type ContinueState } from "@mako/protocol/continues"
import type { MoveAnswer } from "@mako/protocol/moves"
import type { ListedSession, SessionListings } from "@mako/protocol/thread-listing"
import { followHostLog } from "@mako/host/base/host-log"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { decodeOperation, encodeOperation } from "@mako/protocol"
import { readMessage, writeMessage } from "@mako/sessions/context-wire"
import { withHostClient } from "@mako/host/base/host-client"
import { fromHostOperation, hostCallInput, toHostOperation } from "@mako/host/contracts/host-operations"
import { promptFingerprint } from "@mako/host/conversations/live-assets"
import { remotePromptArgs } from "@mako/host/conversations/remote-prompt"
import { stageBytes } from "@mako/host/workspaces/staging"
import { HostCallInputs, hostCallSchema } from "@mako/host/contracts/host-call-inputs"
import { AdmissionRefusedError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import type { LiveRequest } from "@mako/host/contracts/live-conversations"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { encodeRuntimeValue, type EncodedValue } from "@mako/host/contracts/runtime-value"
import { describeOwnerChecks, SyncRecorder } from "@mako/host/contracts/sync-readings"
import { CloudConversations } from "@mako/host/conversations/cloud-conversations"
import { CloudMoves } from "@mako/host/conversations/cloud-moves"
import { promptArgs, waitingOperations } from "@mako/host/conversations/move-messages"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { MoveIdSchema } from "@mako/host/contracts/thread-execution"
import { SessionIdSchema } from "@mako/host/contracts/thread-identity"
import { ownerHold } from "@mako/host/conversations/owner-check"
import { CloudAccountError } from "@mako/host/usage/cloud-failure"
import { AwayNotes } from "@mako/host/conversations/away-notes"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { ThreadStore } from "@mako/host/threads/store"
import type { AccountListNotice, CloudAccount } from "@mako/host/usage/cloud-account-methods"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"
import { ranOut } from "./lib/ran-out.ts"

/**
 * A Mac back from away runs nothing of its own Sessions before it hears its account (`OwnerCheck`): `npm run
 * test:owner-check`.
 *
 * One conversation host (`LiveConversations`, its harness a stand-in), the account's list as this Mac hears it
 * (`CloudConversations`, the account a stand-in whose list answers when the case says) and the continue it joins
 * (`CloudMoves`), wired as the host wires them (`ownerHold`). In each case the Mac wakes and the person types before
 * the list has answered:
 * 1. The list says the Session continued in the cloud while the Mac was away: the message runs in the cloud, once,
 *    under its own ID, and nothing of it runs here.
 * 2. No list comes (the Mac is offline): the message runs here once the wait runs out, and not before.
 * 3. The list says the Session is still this Mac's: the message runs here as the list arrives, with no wait beyond it.
 * 4. No wake, but the account's link down on this Mac's side as the person types (the network back between the link's
 *    backoff tries): the link is tried at once, and the message goes where the list it reads says; offline, it runs
 *    here as soon as the try fails.
 * And: a read begun before the account's link opened again isn't the account's word; a list that holds this Mac quiet
 * waits for the account to say it's reachable; Diagnostics says each check.
 */
/** What the host logged, said if a case fails: each decision is a line. */
const logged: string[] = []
followHostLog(({ level, scope, message, fields }) => void logged.push(`${level} ${scope} ${message} ${JSON.stringify(fields ?? {})}`))
/** What the case under way opened. */
const opened: Array<() => void | Promise<void>> = []
const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-owner-check-")))
const CWD = join(root, "worktrees", "webhooks")
const git = new Git()
const mac = randomUUID()
const phone = randomUUID()
const accountId = randomUUID()

type Fixture = { driver: ProviderLiveDriver; starts: number; prompts: Array<{ text: string; at: number }>; hang: boolean }

/** A harness whose turns end as soon as they start. */
function fixture(owner: () => LiveConversations): Fixture {
  const sessions = new Map<string, LiveSessionState>()
  const state: Fixture = {
    starts: 0,
    prompts: [],
    hang: false,
    driver: {
      ...noCapabilities,
      resume: fixtureResume({ checkpoint: async () => "checkpoint", inspect: async () => ({ kind: "available", checkpoint: "checkpoint", strategy: "same-session" }) }),
      approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
      nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
      turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
      provider: "codex",
      available: () => true,
      start: async (cwd, options) => {
        state.starts += 1
        const session: LiveSessionState = {
          id: options.conversationId, nativeId: options.resume ?? `native-${options.conversationId}`, nativePath: options.resume ? options.threadPath : undefined,
          harness: "codex", cwd, status: "ready", connection: "connected", modes: [], currentMode: null, configOptions: [],
        }
        sessions.set(options.conversationId, session)
        return session
      },
      prompt: async (id, text, _attachments, _settings, dispatch) => {
        dispatch.report({ kind: "submitted", source: "transport-call" })
        state.prompts.push({ text, at: performance.now() })
        const session = sessions.get(id)
        assert.ok(session, "a prompt goes to a started session")
        owner().observe({ type: "live-session", session: { ...session, status: "running" } })
        // A turn the host dies in the middle of: it never says it ended.
        if (!state.hang) owner().observe({ type: "live-session", session })
      },
      permission: async () => {},
      // A cancelled turn ends, as a harness says once it stopped.
      cancel: async (id) => {
        const session = sessions.get(id)
        if (session) owner().observe({ type: "live-session", session })
      },
      setMode: async () => {},
      close: async () => {},
    },
  }
  return state
}

const unasked = (what: string) => async (): Promise<never> => {
  throw new Error(`nothing here ${what}`)
}

async function until(check: () => boolean, what: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check() && Date.now() < deadline) await delay(2)
  assert.ok(check(), what)
}

/** A list the case answers when it says: the read waits on it, as a read after a wake waits on the network. */
function gate<Value>() {
  let open: (value: Value) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const promise = new Promise<Value>((resolve, reject) => {
    open = resolve
    fail = reject
  })
  return { promise, open, fail }
}

/**
 * A Mac with one Session at rest, its first turn done, whose account list was heard; then the Mac is away and wakes,
 * its list read waiting on `list`.
 */
async function world(name: string, ownerCheckMs = { check: 10_000, most: 30_000 }, options: { away?: AwayNotes; gaveUp?: () => void; conversation?: string; receive?: (args: readonly unknown[]) => Promise<void>; continued?: (state: ContinueState) => ContinueState } = {}) {
  const folder = join(root, name)
  const threads = new ThreadStore(join(folder, "threads.sqlite"))
  let owner: LiveConversations | undefined
  const self = () => {
    assert.ok(owner)
    return owner
  }
  const fx = fixture(self)
  let router: CloudConversations | undefined
  let moves: CloudMoves | undefined
  const dependencies: ConstructorParameters<typeof LiveConversations>[0] = {
    root: join(folder, "journals"), appPath: root, threads, driver: (provider) => (provider === "codex" ? fx.driver : undefined), history: async () => null, emit: () => {},
    nativePath: (session) => (session.nativeId ? join(root, "native", `${session.nativeId}.jsonl`) : undefined),
    checkpoint: async () => "checkpoint", providerIdleMs: 60_000, providerWarmLimit: 20,
    // The harness's own record of a session reopens: a turn a crash cut goes on in the same session.
    resumeVerdict: async () => ({ kind: "resumable", record: "same" }),
    ownerCheck: ownerHold({ account: () => router, moves: () => moves, session: (conversationId) => threads.journalPlacement(conversationId)?.session, away: (session) => options.away?.holds(session) }),
  }
  owner = new LiveConversations(dependencies)
  const id = options.conversation ?? randomUUID()
  const seed = randomUUID()
  await self().start("codex", CWD, { conversationId: id, initialRequest: { id: seed, text: "seed", attachments: [] } })
  await until(() => self().snapshot(id)?.requests.find((request) => request.id === seed)?.status === "completed", "the first turn completes")
  await until(() => Boolean(self().snapshot(id)?.control?.bindings[0]?.path), "the binding learns its native path")
  const placed = threads.journalPlacement(id)
  assert.ok(placed)
  const generation = threads.execution(placed.session)!.generation
  const iso = new Date().toISOString()
  const row = (extra: Partial<ListedSession> = {}): ListedSession => ({
    session: placed.session, thread: placed.thread, conversation: id, harness: "codex", state: "idle", folder: CWD, createdAt: iso, activityAt: iso,
    generation, runsOn: { kind: "device", deviceId: mac }, listedAt: iso, ...extra,
  })

  let listing: () => Promise<SessionListings> = async () => ({ sessions: [row()], seq: 1 })
  let reads = 0
  /** The account's link as this Mac's side has it: heard, or down until a try opens it (`reachAccount`). */
  let heard = true
  let reaching: () => Promise<boolean> = async () => true
  let reaches = 0
  const accountProbes: boolean[] = []
  const listeners = new Set<(heard: AccountListNotice) => void>()
  const op = randomUUID()
  const cloudThread = await continueCloudThread(op)
  const state: ContinueState = {
    op, thread: placed.thread, from: mac, by: phone, cloudThread, folder: CWD, repository: { url: "https://github.com/ana/api", branch: "webhooks" },
    sessions: [{ session: placed.session, conversation: id, harness: "codex", nativeId: self().snapshot(id)!.session.nativeId!, generation, folder: CWD }],
    phase: "continued", waiting: [], at: iso, changedAt: iso,
    start: { version: 1, sha256: "a".repeat(64), bytes: 10, head: "b".repeat(40), index: "c".repeat(40), work: "d".repeat(40), branch: "webhooks" },
  }
  const claimed: MoveAnswer = { kind: "claimed", move: op, at: Date.now(), sessions: [{ id: placed.session, generation: generation + 2 }] }
  const account: CloudAccount = {
    token: async () => "made-up",
    gateway: () => undefined,
    id: async () => accountId,
    session: () => { throw new Error("nothing here opens a session") },
    deviceId: async () => mac,
    cloudBlocked: async () => undefined,
    sessionListings: () => (reads++, listing()),
    devices: async () => ({ devices: [], current: mac }),
    accountHeard: () => heard,
    reachAccount: () => (reaches++, reaching()),
    checkAccountWaiting: () => accountProbes.push(router?.waitingForAccount() ?? false),
    onThreadListings: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    continueState: async () => options.continued?.(state) ?? state,
    moveAnswer: async () => claimed,
    createThread: unasked("makes a cloud Thread"),
    askBases: unasked("asks for a base"),
    sendCheckpoint: unasked("sends a checkpoint"),
    handOverMove: unasked("hands a move over: the account did"),
    refuseMove: unasked("refuses a move"),
    threadRecords: unasked("reads a Thread's records"),
    deviceRecords: unasked("reads a device's records"),
    deviceOriginals: unasked("reads originals"),
    readCheckpoint: unasked("reads a checkpoint"),
    beginReturn: unasked("begins a return"),
    releaseReturn: unasked("releases a return"),
    cancelReturn: unasked("cancels a return"),
    giveBackReturn: unasked("gives back a return"),
    finishReturn: unasked("finishes a return"),
    archiveReturn: unasked("archives a return"),
    returnState: unasked("reads a return"),
    wake: () => undefined,
    stop: () => undefined,
  }
  /** What reached the cloud Thread: each call's channel and arguments, as its machine would take them. */
  const machine: Array<{ channel: string; args: unknown[] }> = []
  const adopted: string[] = []
  const ended = new Set<string>()
  const readings = new SyncRecorder()
  router = new CloudConversations({ heardAwake: () => {},
    account: () => account, readings, file: join(folder, "conversations.json"), emit: () => {}, repositoryOf: async () => ({ url: "https://github.com/ana/api", branch: "webhooks" }),
    threads: () => threads,
    continued: (session, generation, listed) => (options.away ? options.away.continued(session, generation, listed) : void moves?.joinContinue(session, listed)),
    // As the host wires it: a check not heard holds the Sessions of Threads it keeps a cloud checkpoint of first.
    ownerChecked: (outcome) => {
      if (outcome === "gave-up") options.gaveUp?.()
      self().moves.ownerChecked()
    },
    ownerCheckMs,
  })
  /** The host's moves, made with its conversations: a host that starts after a crash makes them again. */
  const makeMoves = () => new CloudMoves({
    folder: join(folder, "moves"), git, account: () => account, threads: () => threads, moves: self().moves,
    session: (conversationId) => self().session(conversationId),
    checkout: () => undefined,
    repositoryOf: async () => ({ url: "https://github.com/ana/api", branch: "webhooks" }),
    sendRecords: async () => { throw new Error("a joined continue sends nothing: the account had it all") },
    cloud: {
      adopt: async (conversation) => void adopted.push(conversation.conversationId),
      callThread: async (threadId, channel, args): Promise<EncodedValue> => {
        assert.equal(threadId, cloudThread)
        machine.push({ channel, args: [...args] })
        if (channel === "mako:live-prompt") await options.receive?.(args)
        return encodeRuntimeValue(null)
      },
    },
    live: {
      handOff: (conversationId) => self().handOff(conversationId), continueTurn: () => undefined,
      waitingPrompts: (conversationId) => self().waitingPrompts(conversationId),
      carried: (conversationId, requestIds, to) => self().carried(conversationId, requestIds, to),
      leaveContinuations: (conversationId) => self().leaveContinuations(conversationId),
    },
    remembered: () => null,
    step: () => undefined,
    ended: (move) => {
      ended.add(move)
      self().moves.ownerChecked()
    },
    newCloudThread: () => "t-unused",
  })
  moves = makeMoves()
  opened.push(async () => {
    router.dispose()
    await self().stop()
    threads.close()
  })
  await router.start()
  await until(() => router.ownerCheck() === undefined, "the list at its start is heard")
  const request = (requestId: string): LiveRequest | undefined => self().snapshot(id)?.requests.find((each) => each.id === requestId)
  return {
    get owner() {
      return self()
    },
    /**
     * This host dies mid-turn and the next starts on its journals, as after a crash: the one before is never stopped,
     * and its turn is left dispatching.
     */
    crash: () => {
      const dead = owner!
      owner = new LiveConversations(dependencies)
      moves = makeMoves()
      opened.unshift(() => dead.stop())
      return owner
    },
    get moves() {
      assert.ok(moves)
      return moves
    },
    fx, router, threads, id, placed, generation, row, op, cloudThread, machine, adopted, ended, request, readings,
    reads: () => reads,
    accountProbes,
    reaches: () => reaches,
    answer: (next: () => Promise<SessionListings>) => { listing = next },
    link: (isHeard: boolean, reach?: () => Promise<boolean>) => {
      heard = isHeard
      if (reach) reaching = reach
    },
    say: (heard: AccountListNotice) => { for (const listener of listeners) listener(heard) },
    listed: (op: string): NonNullable<ListedSession["continued"]> => ({ op, phase: "continued", from: mac, by: phone, cloudThread, at: iso }),
  }
}

/** A case, its host's lines said if it fails, and what it opened closed as it ends. */
function scenario(name: string, run: () => Promise<void>): void {
  test(name, async () => {
    const from = logged.length
    try {
      await run()
    } catch (error) {
      console.error(logged.slice(from).join("\n"))
      throw error
    } finally {
      for (const close of opened.splice(0)) await close()
    }
  })
}
after(async () => {
  await git.close()
  rmSync(root, { recursive: true, force: true })
})

scenario("a recovered waiting claim checks its durable receipt and never dispatches missing words", async () => {
  const w = await world("waiting-claim")
  const message = { id: randomUUID(), from: phone, at: new Date().toISOString(), session: w.row().session, conversation: w.id, text: "Check the draft" }
  const before = w.fx.prompts.length
  const owner = w.crash()
  assert.equal(owner.waitingReceipt(message, false), "missing")
  assert.equal(owner.waitingReceipt(message, true), "recorded")
  assert.equal(owner.waitingReceipt({ ...message, text: "Other" }, true), "conflict")
  const next = w.crash()
  assert.equal(next.waitingReceipt(message, true), "recorded")
  assert.deepEqual(next.snapshot(w.id)?.requests.filter(r => r.id === message.id).map(r => r.status), ["uncertain"])
  assert.equal(w.fx.prompts.length, before)
  const accepted = { ...message, id: randomUUID(), text: "Review the test" }
  next.submit(w.id, accepted.id, accepted.text, [])
  await until(() => w.request(accepted.id)?.status === "completed", "owner receipt")
  assert.equal(w.crash().waitingReceipt(accepted, true), "recorded")
  assert.equal(w.fx.prompts.length, before + 1)
})

scenario("only the bytes retained at admission travel after a restart", async () => {
  const source = await world("files-here")
  const path = join(root, "transfer-note.txt")
  const attachments = [{ path, name: "note.txt", mimeType: "text/plain" }]
  const wake = { at: Date.now() + 90_000, after: randomUUID() }
  const failed = randomUUID()
  await source.owner.holdAttachments(failed, attachments)
  writeFileSync(path, "appeared later")
  assert.throws(() => source.owner.submit(source.id, failed, "failed", attachments, undefined, undefined, undefined, undefined, { wake }), AdmissionRefusedError)
  assert.equal(source.request(failed), undefined, "a failed admission cannot become queued work")
  const id = randomUUID()
  writeFileSync(path, "admitted")
  await source.owner.holdAttachments(id, attachments)
  source.owner.submit(source.id, id, "message", attachments, undefined, undefined, undefined, undefined, { wake })
  const edited = randomUUID()
  const key = randomUUID()
  source.owner.submit(source.id, edited, "before", [], undefined, undefined, undefined, undefined, { pause: "stop" })
  writeFileSync(path, "edited")
  await source.owner.holdAttachments(key, attachments)
  source.owner.editQueued(source.id, { requestId: edited, expectedText: "before", change: { kind: "edit", text: "after", attachments } }, key)
  writeFileSync(path, "replaced")
  const reopened = source.crash()
  const [prompt, edit] = reopened.waitingPrompts(source.id)
  assert.ok(edit?.id === edited && edit.hold === "stop")
  const changed = hostCallSchema("mako:live-prompt").parse(await promptArgs(source.id, edit))
  assert.equal(changed[3]?.[0]?.data, Buffer.from("edited").toString("base64"))
  assert.ok(prompt && prompt.id === id)
  const args = hostCallSchema("mako:live-prompt").parse(await promptArgs(source.id, prompt))
  const [, request, text, files] = args
  assert.deepEqual(files, [{ name: "note.txt", mimeType: "text/plain", size: 8, data: Buffer.from("admitted").toString("base64") }])
  const arrival = await world("files-there", undefined, { conversation: source.id })
  await arrival.owner.holdAttachments(request, files)
  arrival.owner.submit(arrival.id, request, text, files, undefined, undefined, undefined, undefined, { wake })
  const received = arrival.request(id)?.attachments[0]?.path
  assert.ok(received && received !== prompt.attachments[0]?.path)
  assert.equal(readFileSync(received, "utf8"), "admitted")
  assert.equal(arrival.request(id)?.status, "held")
})

scenario("waiting file chips follow the retained bytes from a desktop through another owner to a device or sandbox", async () => {
  const first = await world("first-owner")
  const { id } = first
  const staged = join(root, "sender", "attachments")
  const data = Buffer.from("tiny synthetic picture").toString("base64")
  const file = { ...await stageBytes(staged, "image.png", data), mimeType: "image/png" }
  const chip = (path: string, body: string) => writeMessage({ body, items: [{
    n: 1, kind: "file", attrs: { name: file.name, type: file.mimeType, path }, body: `Saved at ${path}; read it from there.`,
  }] })
  const text = chip(file.path, "Mention mako:attachment:1 verbatim")
  const displayText = chip(file.path, "Preview")
  const remote = randomUUID()
  const local = randomUUID()
  const sent = await remotePromptArgs(new HostCallInputs(), "mako:live-prompt",
    [id, remote, text, [file], undefined, undefined, { displayText, hold: "stop" }], staged)
  function arrive(owner: LiveConversations, args: readonly unknown[]) {
    const [conversation, key, words, files, tuning, , details] = hostCallSchema("mako:live-prompt").parse(args)
    assert.equal(conversation, id)
    assert.equal(details?.hold, "stop")
    assert.equal(files?.[0]?.data, data)
    assert.equal(files?.[0]?.path, undefined)
    return withHostClient("gateway:desktop:fixture", () => owner.admitInOrder(id, owner.holdAttachments(key, files),
      () => owner.submit(id, key, words, files, tuning, undefined, details?.displayText, undefined, { pause: "stop" }))
      .finally(() => owner.releaseAttachments(key)))
  }
  function check(request: LiveRequest) {
    const path = request.attachments[0]?.path
    assert.ok(path && path !== file.path)
    assert.equal(request.text, chip(path, "Mention mako:attachment:1 verbatim"))
    assert.equal(request.displayText, chip(path, "Preview"))
    assert.equal(request.status, "held")
    assert.equal(readFileSync(path, "base64"), data)
    return path
  }
  const accepted = await arrive(first.owner, sent)
  const retained = check(accepted)
  await first.owner.holdAttachments(local, [file])
  const here = first.owner.submit(id, local, text, [file], undefined, undefined, displayText, undefined, { pause: "stop" })
  check(here)
  assert.equal(here.inputDigest, promptFingerprint(text, [file]))
  rmSync(file.path)
  const prompts = first.crash().waitingPrompts(id)
  const before = JSON.stringify(first.owner.snapshot(id)?.requests)
  const prior = prompts.find(prompt => prompt.id === local)
  assert.ok(prior)
  const legacy = { ...prior, text, displayText }
  const portable = await promptArgs(id, prior)
  assert.deepEqual(await promptArgs(id, legacy), portable, "the old chip still works after staging is gone")
  await assert.rejects(promptArgs(id, { ...legacy, attachments: [...prior.attachments, ...prior.attachments] }), AdmissionRefusedError)
  assert.equal((await promptArgs(id, { ...prior, text: `Quote ${retained} literally` }))[2], `Quote ${retained} literally`)
  const same = readMessage(prior.text).items[0]!
  const twice = writeMessage({ body: "Twice", items: [same, { ...same, n: 2 }] })
  const repeated = { ...prior, text: twice, attachments: [...prior.attachments, ...prior.attachments] }
  const [, , words] = hostCallSchema("mako:live-prompt").parse(await promptArgs(id, repeated))
  assert.deepEqual(readMessage(words).items.map(item => item.attrs.path), ["mako:attachment:1", "mako:attachment:2"])
  for (const device of [true, false]) {
    const next = await world(device ? "device" : "sandbox", undefined, { conversation: id })
    const target = device ? { kind: "runtime" as const, runtimeId: `d-${phone}` } : { kind: "thread" as const, threadId: first.cloudThread }
    const { operations } = await waitingOperations([{ conversationId: id, prompts }], (key, args) =>
      encodeOperation(toHostOperation("mako:live-prompt", hostCallInput(args, false), {
        id: key, target, actor: { kind: "client", client: "desktop", deviceId: mac }, correlationId: randomUUID(), attempt: 1,
      })), 8192, device)
    assert.equal(operations.length, 2)
    for (const operation of operations) {
      assert.ok(!operation.includes("first-owner") && !operation.includes("sender"))
      const call = fromHostOperation(decodeOperation(operation))
      assert.ok(call.kind === "call")
      const received = await arrive(next.owner, call.args)
      assert.notEqual(check(received), retained)
      assert.equal(received.inputDigest, accepted.inputDigest)
      assert.equal((await arrive(next.owner, call.args)).inputDigest, received.inputDigest)
      assert.throws(() => next.owner.submit(id, received.id, "different"), AdmissionRefusedError)
    }
    assert.deepEqual(next.owner.waitingPrompts(id).map(prompt => prompt.id), [remote, local])
    assert.equal(JSON.stringify(first.owner.snapshot(id)?.requests), before)
  }
})

scenario("a replacement owner missing both receipts receives neither message again", async () => {
  const conversation = randomUUID()
  const first = await world("original-owner", undefined, { conversation })
  const replacement = await world("replacement-owner", undefined, { conversation })
  let destination = first
  const acknowledged = randomUUID()
  const lost = randomUUID()
  const source = await world("lost-receipt", undefined, { conversation, receive: async (args) => {
    const [id, request, text] = hostCallSchema("mako:live-prompt").parse(args)
    destination.owner.submit(id, request, text)
    await until(() => destination.request(request)?.status === "completed", "the machine completed this turn")
    if (destination === first && request === lost) throw new RuntimeDisconnectedError(true)
  } })
  const list = gate<SessionListings>()
  source.answer(() => list.promise)
  source.router.wake()
  source.owner.submit(conversation, acknowledged, "first delivery")
  source.owner.submit(conversation, lost, "lost reply")
  list.open({ sessions: [source.row({ continued: source.listed(source.op) })], seq: 2 })
  await until(() => source.ended.has(source.op), "the first join ended")
  destination = replacement
  source.crash()
  await source.moves.settle()
  const heard = (machine: typeof first) => machine.fx.prompts.map(prompt => prompt.text).filter(text => text !== "seed")
  assert.deepEqual(heard(first), ["first delivery", "lost reply"])
  assert.deepEqual(heard(replacement), [])
  assert.deepEqual(source.machine.map(call => call.args[1]), [acknowledged, lost])
  assert.equal(source.threads.execution(source.placed.session)?.state, "elsewhere")
})

// 1. The exact race: back from sleep, the person types before the list; the list says the Session continued in the
// cloud meanwhile. The message runs there, once, under its own ID; nothing of it runs here.
scenario("a message typed before the list runs in the cloud, once, when the list says the Session continued there", async () => {
  const w = await world("continued")
  const list = gate<SessionListings>()
  w.answer(() => list.promise)
  w.router.wake()
  const typed = randomUUID()
  const starts = w.fx.starts
  w.owner.submit(w.id, typed, "typed before the list", [])
  await delay(50)
  assert.equal(w.request(typed)?.status, "queued", "it waits for the account")
  assert.ok(w.request(typed)?.ownerCheck, "and says what it waits for")
  assert.equal(w.accountProbes.at(-1), true, "the actual held-turn path asks for the short account probe")
  assert.ok(!w.fx.prompts.some((prompt) => prompt.text === "typed before the list"), "nothing ran here")
  list.open({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 })
  await until(() => w.ended.has(w.op), "the continue is joined")
  assert.equal(w.accountProbes.at(-1), false, "hearing ownership returns the account to idle probes")
  const execution = w.threads.execution(w.placed.session)
  assert.equal(execution?.state, "elsewhere", "the Session runs in the cloud now")
  assert.equal(execution?.generation, w.generation + 2, "at the generation the cloud claimed")
  const sent = w.machine.filter((call) => call.channel === "mako:live-prompt")
  assert.equal(sent.length, 1, "the message went to the cloud Thread, once")
  assert.deepEqual(sent[0]!.args.slice(0, 3), [w.id, typed, "typed before the list"], "under its own ID")
  assert.deepEqual(w.request(typed)?.carried?.to, "cloud", "and is marked here as gone with the Thread")
  assert.equal(w.request(typed)?.status, "canceled")
  await delay(50)
  assert.ok(!w.fx.prompts.some((prompt) => prompt.text === "typed before the list"), "nothing of it ran here")
  assert.equal(w.fx.starts, starts, "nor did its harness start here")
  assert.throws(() => w.owner.submit(w.id, randomUUID(), "after", []), /runs on a cloud runtime/, "what follows goes to the cloud")
  // Heard again (the stream says the row once more), nothing more is sent.
  w.say({ seq: 3, event: { type: "sessions-listed", sessions: [w.row({ continued: w.listed(w.op) })] } } satisfies AccountListHeard)
  await delay(30)
  assert.equal(w.machine.filter((call) => call.channel === "mako:live-prompt").length, 1)
})

// 2. Offline: no list comes after the wake. The message waits as long as the check, then runs here once.
scenario("offline, a message waits as long as the check, then runs here once", async () => {
  const w = await world("offline", { check: 300, most: 2_000 })
  w.answer(() => Promise.reject(new Error("The Mako cloud didn't answer")))
  w.router.wake()
  const woke = performance.now()
  const typed = randomUUID()
  w.owner.submit(w.id, typed, "typed offline", [])
  await delay(100)
  assert.equal(w.request(typed)?.status, "queued", "it waits for the account while the check lasts")
  await until(() => w.request(typed)?.status === "completed", "then runs here")
  const ran = w.fx.prompts.filter((prompt) => prompt.text === "typed offline")
  assert.equal(ran.length, 1, "once")
  assert.ok(ran[0]!.at - woke >= 290, `not before the check gave up (${Math.round(ran[0]!.at - woke)} ms)`)
  assert.equal(w.request(typed)?.ownerCheck, undefined, "sent, it no longer says it waits")
  const checks = w.readings.readings().list.ownerChecks
  assert.equal(checks?.at(-1)?.why, "wake")
  assert.equal(checks?.at(-1)?.outcome, "gave-up")
  // Diagnostics report elapsed time: a 300 ms timer can read 299 ms, or seconds on a busy runner.
  assert.match(describeOwnerChecks(checks) ?? "", new RegExp(localWords(String.raw`^not heard (?:\d+ ms|\d+\.\d s) after this Mac woke, so what waited ran here$`)))
})

// 3. Still this Mac's: the message runs here as the list arrives, with no wait beyond it.
scenario("still this Mac's, a message runs here as the list arrives", async () => {
  const w = await world("still-here")
  const list = gate<SessionListings>()
  w.answer(() => list.promise)
  w.router.wake()
  const typed = randomUUID()
  w.owner.submit(w.id, typed, "typed before the list", [])
  await delay(50)
  assert.equal(w.request(typed)?.status, "queued", "it waits for the account")
  const answered = performance.now()
  const { waits } = await ranOut(async () => {
    list.open({ sessions: [w.row()], seq: 2 })
    await until(() => w.fx.prompts.some((prompt) => prompt.text === "typed before the list"), "it runs here")
  })
  const after = w.fx.prompts.find((prompt) => prompt.text === "typed before the list")!.at - answered
  // As the list arrives, by what it waited for rather than the runner's clock: nothing ran out between the two.
  assert.deepEqual(waits, [], `as the list arrives, with no wait beyond it (${after.toFixed(1)} ms after it)`)
  console.log(`  still here: sent ${after.toFixed(1)} ms after the list answered`)
  assert.equal(w.threads.execution(w.placed.session)?.state, "here")
  assert.match(describeOwnerChecks(w.readings.readings().list.ownerChecks) ?? "", new RegExp(localWords(String.raw`^heard \d+ ms after this Mac woke$`)))
})

// A read begun before the account's link opened again isn't the account's word: the list is read once more.
scenario("a read begun before the account's link opened again isn't the account's word", async () => {
  const w = await world("linked")
  const first = gate<SessionListings>()
  w.answer(() => first.promise)
  w.router.wake()
  await until(() => w.reads() === 2, "the wake reads the list")
  const second = gate<SessionListings>()
  w.answer(() => second.promise)
  w.say("linked")
  first.open({ sessions: [w.row()], seq: 2 })
  await until(() => w.reads() === 3, "and reads it again for the link")
  assert.notEqual(w.router.ownerCheck(), undefined, "the first read doesn't end the check")
  second.open({ sessions: [w.row()], seq: 3 })
  await until(() => w.router.ownerCheck() === undefined, "the read after the link does")
})

scenario("a failed read cannot swallow the next connection's ownership check", async () => {
  const w = await world("relinked")
  const first = gate<SessionListings>()
  w.answer(() => first.promise)
  w.router.wake()
  await until(() => w.reads() === 2, "the wake reads the list")
  const current = gate<SessionListings>()
  w.answer(() => current.promise)
  w.say("linked")
  w.say("linked")
  first.fail(new Error("429"))
  await until(() => w.reads() === 3, "the current link gets its own read")
  assert.notEqual(w.router.ownerCheck(), undefined)
  current.open({ sessions: [w.row()], seq: 2 })
  await until(() => w.router.ownerCheck() === undefined, "the current read settled ownership")
  assert.equal(w.reads(), 3, "overlapping reconnects shared one follow-up")
})

// A list that holds this Mac quiet (its runtime link isn't back yet) says a continue may begin any moment: the check
// waits for the account to say this Mac is reachable.
scenario("a list holding this Mac quiet waits for the account to say it's reachable", async () => {
  const w = await world("quiet")
  const typed = randomUUID()
  w.answer(async () => ({ sessions: [w.row()], seq: 2, quiet: [{ deviceId: mac, since: new Date().toISOString(), continues: true }] }))
  w.router.wake()
  w.owner.submit(w.id, typed, "typed while quiet", [])
  await until(() => w.reads() === 2, "the list is read")
  await delay(50)
  assert.equal(w.request(typed)?.status, "queued", "quiet, it waits")
  w.say({ seq: 3, event: { type: "device-quiet", deviceId: mac, since: null } })
  await until(() => w.request(typed)?.status === "completed", "reachable, it runs here")
})

// A conversation begun after the wake can't have been continued: it never waits.
scenario("a conversation begun after the wake never waits", async () => {
  const w = await world("new")
  const list = gate<SessionListings>()
  w.answer(() => list.promise)
  w.router.wake()
  const fresh = randomUUID()
  const first = randomUUID()
  await w.owner.start("codex", CWD, { conversationId: fresh, initialRequest: { id: first, text: "a new Thread", attachments: [] } })
  await until(() => w.owner.snapshot(fresh)?.requests.find((request) => request.id === first)?.status === "completed", "it runs at once")
  list.open({ sessions: [w.row()], seq: 2 })
})

// The network came back without a sleep, the account's link still between its backoff's tries: a message typed then
// waits while the link is tried at once, and the list it then reads says the Session continued in the cloud meanwhile.
scenario("a message typed while the account's link is down here waits while it's tried at once, and runs in the cloud when the list says the Session continued there", async () => {
  const w = await world("unheard")
  const reached = gate<boolean>()
  const list = gate<SessionListings>()
  w.link(false, () => reached.promise)
  w.answer(() => list.promise)
  const typed = randomUUID()
  const starts = w.fx.starts
  w.owner.submit(w.id, typed, "typed as the network came back", [])
  await delay(50)
  assert.equal(w.request(typed)?.status, "queued", "it waits for the account")
  assert.ok(w.request(typed)?.ownerCheck, "and says what it waits for")
  assert.equal(w.reaches(), 1, "the link is tried at once")
  w.link(true)
  reached.open(true)
  w.say("linked")
  list.open({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 })
  await until(() => w.ended.has(w.op), "the continue is joined")
  const sent = w.machine.filter((call) => call.channel === "mako:live-prompt")
  assert.equal(sent.length, 1, "the message went to the cloud Thread, once")
  assert.deepEqual(sent[0]!.args.slice(0, 3), [w.id, typed, "typed as the network came back"], "under its own ID")
  await delay(50)
  assert.ok(!w.fx.prompts.some((prompt) => prompt.text === "typed as the network came back"), "nothing of it ran here")
  assert.equal(w.fx.starts, starts, "nor did its harness start here")
  assert.match(describeOwnerChecks(w.readings.readings().list.ownerChecks) ?? "", /^heard \d+ ms after a message while the account's link was down$/)
})

// Offline: the link tried at once can't open, so the message runs here then, not after the check's bound; and the next
// one tries the link again, once.
scenario("offline, a message typed while the account's link is down runs here as soon as the link can't open", async () => {
  const w = await world("unreached", { check: 5_000, most: 10_000 })
  w.link(false, async () => false)
  const typed = randomUUID()
  const sent = performance.now()
  const { waits: offlineWaits } = await ranOut(async () => {
    w.owner.submit(w.id, typed, "typed offline", [])
    await until(() => w.request(typed)?.status === "completed", "it runs here")
  })
  const ran = w.fx.prompts.filter((prompt) => prompt.text === "typed offline")
  assert.equal(ran.length, 1, "once")
  assert.ok(offlineWaits.every((ms) => ms < 1_000), `as the link couldn't open, not after the check's bound (${Math.round(ran[0]!.at - sent)} ms; ran out: ${offlineWaits.join(", ")})`)
  assert.equal(w.reaches(), 1)
  assert.match(describeOwnerChecks(w.readings.readings().list.ownerChecks) ?? "", /^not heard \d+ ms after a message while the account's link was down, so what waited ran here$/)
  const next = randomUUID()
  w.owner.submit(w.id, next, "typed offline again", [])
  await until(() => w.request(next)?.status === "completed", "the next runs here too")
  assert.equal(w.reaches(), 2, "having tried the link once more")
})

// The account's link heard: a message runs at once, and the link isn't tried.
scenario("with the account's link heard, a message runs at once and nothing is tried", async () => {
  const w = await world("heard")
  const typed = randomUUID()
  w.owner.submit(w.id, typed, "typed online", [])
  await until(() => w.request(typed)?.status === "completed", "it runs here")
  assert.equal(w.reaches(), 0)
  assert.equal(w.request(typed)?.ownerCheck, undefined, "it never waited")
})

// Signed out: there's no account to hear, and nothing waits.
scenario("signed out, nothing waits", async () => {
  const router = new CloudConversations({ heardAwake: () => {}, account: () => undefined, file: join(root, "signed-out.json"), emit: () => {}, repositoryOf: async () => ({ url: "https://github.com/ana/api" }) })
  assert.notEqual(router.ownerCheck(), undefined, "until it starts, the host may have been away")
  await router.start()
  assert.equal(router.ownerCheck(), undefined)
  router.dispose()
})

// A crash. This Mac kept a cloud checkpoint of its Thread, died mid-turn, and the account continued the Thread in the
// cloud while it was off. The host that starts next holds the Thread's Session for the account's word (`AwayNotes.hold`,
// from the checkpoints it kept): its own continuation of the turn the crash cut never runs here, not when the owner
// check gives up offline, and not once the account says the cloud took it. A host that kept no checkpoint of it runs
// that continuation here once the check gives up, as before.
for (const kept of [true, false]) scenario(kept ? "a crashed turn of a Thread the account kept a checkpoint of never runs here once the cloud took it" : "a crashed turn of a Thread with no cloud checkpoint goes on here once the check gives up", async () => {
  let owned: OwnerAnswer = { sessions: [] }
  const answered = gate<void>()
  const away = new AwayNotes({
    file: join(root, `away-${kept}.json`),
    owner: () => async (ask) => {
      OwnerAskSchema.parse(ask)
      await answered.promise
      return owned
    },
    deviceId: async () => mac,
    join: (session, listed) => w.moves.joinContinue(session, listed),
    released: () => undefined,
  })
  const w = await world(kept ? "crash-kept" : "crash-none", { check: 200, most: 1_000 }, { away })
  w.fx.hang = true
  const cut = randomUUID()
  w.owner.submit(w.id, cut, "run the tests", [])
  await until(() => w.fx.prompts.some((prompt) => prompt.text === "run the tests"), "the turn runs")
  const prompts = w.fx.prompts.length
  // The account continued it while this Mac was off: its list and its owner answer say the cloud has it.
  w.answer(() => Promise.reject(new Error("The Mako cloud didn't answer")))
  const restarted = w.crash()
  // As the host starts: the Sessions of Threads it kept a cloud checkpoint of wait for the account's word.
  if (kept) away.hold([{ session: w.placed.session, generation: w.generation }])
  w.router.wake()
  await restarted.continueRestartedInSlices()
  // The host's own continuation of the turn the crash cut: in the same session, as a reconnect (`continueRestarted`).
  const continuation = () => restarted.snapshot(w.id)?.control?.transfers.some((transfer) => transfer.continues?.requestId === cut) || restarted.snapshot(w.id)?.requests.some((request) => request.continues?.requestId === cut)
  await until(() => continuation() === true || w.fx.prompts.length > prompts, "the host continues the turn the crash cut")
  if (!kept) {
    await until(() => w.fx.prompts.length > prompts, "with nothing kept in the account, it runs here once the check gives up", 5_000)
    return
  }
  await delay(600)
  assert.equal(w.router.ownerCheck(), undefined, "the owner check gave up: this Mac is offline")
  assert.equal(w.fx.prompts.length, prompts, "and the continuation still waits: the account may have it")
  assert.equal(continuation(), true, "it waits, held")
  // Back online: the account says the cloud took the Session; the Mac joins that continue and runs none of it.
  w.answer(async () => ({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 }))
  owned = { sessions: [{ session: w.placed.session, answer: "departed", generation: w.generation + 2, cloudThread: w.cloudThread, op: w.op, phase: "continued" }] }
  answered.open()
  await away.ask()
  await until(() => w.ended.has(w.op), "the continue is joined")
  assert.equal(w.threads.execution(w.placed.session)?.state, "elsewhere", "the Session runs in the cloud")
  await delay(100)
  assert.equal(w.fx.prompts.length, prompts, "the crashed turn never ran here")
  assert.ok(!w.machine.some((call) => call.channel === "mako:live-continue-turn" || (call.channel === "mako:live-prompt" && String(call.args[2]).startsWith("Continue where"))), "nor did this Mac send its own continuation on: the cloud's continue has that turn")
})

// A live Mac, not a crash: its network dropped mid-turn, the account continued its Thread in the cloud from its
// checkpoint (which named the turn running), and the Mac comes back with that turn still running here. Hearing the
// account took it, the Mac stops the turn at once (it goes on in the cloud), joins the continue and runs nothing twice:
// a message typed as it's back goes to the cloud, once.
scenario("a live Mac back mid-turn stops the turn the cloud took, joins, and runs nothing twice", async () => {
  const w = await world("live-mid-turn")
  const later = randomUUID()
  const wake = { at: Date.now() + 90_000, after: randomUUID() }
  w.fx.hang = true
  const held = randomUUID()
  w.owner.submit(w.id, held, "run the tests", [])
  await until(() => w.fx.prompts.some((prompt) => prompt.text === "run the tests"), "the turn runs")
  const list = gate<SessionListings>()
  w.answer(() => list.promise)
  w.router.wake()
  const typed = randomUUID()
  w.owner.submit(w.id, typed, "typed as it came back", [])
  w.owner.submit(w.id, later, "scheduled", [], undefined, undefined, "later", undefined, { wake })
  await delay(50)
  assert.equal(w.request(typed)?.status, "queued", "it waits for the account")
  list.open({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 })
  await until(() => w.ended.has(w.op), "the continue is joined")
  assert.equal(w.threads.execution(w.placed.session)?.state, "elsewhere", "the Session runs in the cloud")
  assert.ok(!["dispatching", "queued"].includes(w.request(held)?.status ?? ""), `the turn stopped here (${w.request(held)?.status}, ${w.request(held)?.interruption?.reason})`)
  const sent = w.machine.filter((call) => call.channel === "mako:live-prompt")
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[0]!.args, [w.id, typed, "typed as it came back", [], undefined], "the move's own pause is released")
  assert.deepEqual(sent[1]!.args, [w.id, later, "scheduled", [], undefined, undefined, { displayText: "later", hold: wake }])
  await delay(100)
  assert.equal(w.fx.prompts.filter((prompt) => prompt.text === "run the tests").length, 1, "the turn ran here once, and never again")
  assert.ok(!w.fx.prompts.some((prompt) => prompt.text === "typed as it came back"), "and nothing typed since ran here")
  assert.ok(!w.machine.some((call) => call.channel === "mako:live-continue-turn"), "nor did this Mac send its own continuation of the turn: the cloud's continue has it")
})

// A live Mac off the network long enough for its owner check to give up, its Thread kept as a cloud checkpoint: the
// account may have continued it meanwhile. A continuation this host scheduled (a dropped connection's) doesn't run when
// the check gives up: the Session waits for the account's word with no timer, as after a crash. The account answers
// that the cloud took it, and the Mac joins; the continuation never ran here.
scenario("offline past the owner check, a Thread with a cloud checkpoint runs nothing here until the account answers, then joins", async () => {
  let owned: OwnerAnswer = { sessions: [] }
  const answered = gate<void>()
  const away = new AwayNotes({
    file: join(root, "away-offline.json"),
    owner: () => async (ask) => {
      OwnerAskSchema.parse(ask)
      await answered.promise
      return owned
    },
    deviceId: async () => mac,
    join: (session, listed) => w.moves.joinContinue(session, listed),
    released: () => undefined,
  })
  const w = await world("offline-kept", { check: 200, most: 1_000 }, { away, gaveUp: () => away.hold([{ session: w.placed.session, generation: w.generation }]) })
  const done = randomUUID()
  w.owner.submit(w.id, done, "the turn before the network went", [])
  await until(() => w.request(done)?.status === "completed", "a turn runs")
  const prompts = w.fx.prompts.length
  // The network goes; this host is still up. Its connection dropped mid-way, so it goes on with the turn by itself.
  w.answer(() => Promise.reject(new Error("The Mako cloud didn't answer")))
  w.router.wake()
  const continuation = randomUUID()
  w.owner.continueTurn(w.id, { requestId: continuation, reason: "connection-lost", continues: done, actor: { kind: "service", name: "auto-continue" } })
  await delay(600)
  assert.equal(w.router.ownerCheck(), undefined, "the owner check gave up: this Mac is offline")
  assert.deepEqual(away.held(), [w.placed.session], "and the Session waits for the account's word, with no timer")
  assert.equal(w.request(continuation)?.status, "queued", "so the continuation waits")
  assert.equal(w.fx.prompts.length, prompts, "and nothing ran here")
  // Back: the account says the cloud took the Session. The Mac joins, and its own continuation goes no further.
  w.answer(async () => ({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 }))
  owned = { sessions: [{ session: w.placed.session, answer: "departed", generation: w.generation + 2, cloudThread: w.cloudThread, op: w.op, phase: "continued" }] }
  answered.open()
  await away.ask()
  await until(() => w.ended.has(w.op), "the continue is joined")
  assert.equal(w.threads.execution(w.placed.session)?.state, "elsewhere", "the Session runs in the cloud")
  await delay(100)
  assert.equal(w.fx.prompts.length, prompts, "the continuation never ran here")
  assert.equal(w.request(continuation)?.status, "canceled", "it went no further")
})

/** How a join fails, as its account answers it. */
const unjoined: Array<[string, (state: ContinueState) => ContinueState]> = [
  ["its request fails", () => { throw new Error("The Mako cloud didn't answer") }],
  ["it's held for recovery (409)", () => { throw new CloudAccountError("This continue is held for recovery.", "refused", undefined, 409) }],
  ["its generation isn't this Mac's", (state) => ({ ...state, sessions: state.sessions.map((each) => ({ ...each, generation: each.generation + 1 })) })],
]

// The account says the cloud took the Session, then the join fails: its request, a continue held for recovery, or one
// that released another generation than this Mac has. The Mac lets go of nothing: its own continuation and a message
// typed since wait, however often it's asked, and once the join goes through they go to the cloud with the Thread.
for (const [why, fails] of unjoined) scenario(`a Session the cloud took stays held while ${why}, and nothing of it runs here`, async () => {
  let says = false
  const away: AwayNotes = new AwayNotes({
    file: join(root, `away-unjoined-${why.length}.json`),
    owner: () => async (ask) => {
      OwnerAskSchema.parse(ask)
      return { sessions: [{ session: w.placed.session, answer: "departed", generation: w.generation + 2, cloudThread: w.cloudThread, op: w.op, phase: "continued" }] }
    },
    deviceId: async () => mac,
    join: (session, listed) => w.moves.joinContinue(session, listed),
    released: () => w.owner.moves.ownerChecked(),
  })
  const w = await world(`unjoined-${why.length}`, { check: 200, most: 1_000 }, { away, continued: (state) => says ? state : fails(state) })
  const done = randomUUID()
  w.owner.submit(w.id, done, "the turn before the network went", [])
  await until(() => w.request(done)?.status === "completed", "a turn runs")
  const prompts = w.fx.prompts.length
  away.hold([{ session: w.placed.session, generation: w.generation }])
  w.answer(() => Promise.reject(new Error("The Mako cloud didn't answer")))
  w.router.wake()
  const continuation = randomUUID()
  w.owner.continueTurn(w.id, { requestId: continuation, reason: "connection-lost", continues: done, actor: { kind: "service", name: "auto-continue" } })
  const typed = randomUUID()
  w.owner.submit(w.id, typed, "typed as it came back", [])
  await until(() => w.router.ownerCheck() === undefined, "the owner check gave up")
  // Asked again as its job does, twice over.
  for (const tries of [1, 2]) {
    w.ended.clear()
    await away.ask()
    await until(() => w.ended.has(w.op), "the join ended")
    w.owner.moves.ownerChecked()
    await delay(200)
    assert.deepEqual(away.held(), [w.placed.session], `it waits still, asked ${tries}: the cloud has it`)
    assert.equal(w.fx.prompts.length, prompts, "so nothing of it runs here")
    assert.deepEqual([w.request(continuation)?.status, w.request(typed)?.status], ["queued", "queued"])
  }
  says = true
  w.ended.clear()
  await away.ask()
  await until(() => w.ended.has(w.op) && away.held().length === 0, "asked again, it's joined and let go")
  assert.equal(w.threads.execution(w.placed.session)?.state, "elsewhere")
  await delay(100)
  assert.equal(w.fx.prompts.length, prompts, "nothing ran here")
  assert.deepEqual(w.machine.filter((call) => call.channel === "mako:live-prompt").map((call) => call.args[1]), [typed], "the message went to the cloud, once")
})

// The same, though no note named the Session and it has no checkpoint: the network just dropped, or it was continued on
// a clone. Only the account's list says the cloud took it, and that starts the join, which fails. The Session is held
// before the join starts, so what was typed waits then, however often the list or the job tries again.
for (const [why, fails] of unjoined) scenario(`a Session only the account's list says the cloud took stays held while ${why}`, async () => {
  let says = false
  const away: AwayNotes = new AwayNotes({
    file: join(root, `away-listed-${why.length}.json`),
    owner: () => async (ask) => {
      OwnerAskSchema.parse(ask)
      return { sessions: [{ session: w.placed.session, answer: "departed", generation: w.generation + 2, cloudThread: w.cloudThread, op: w.op, phase: "continued" }] }
    },
    deviceId: async () => mac,
    join: (session, listed) => w.moves.joinContinue(session, listed),
    released: () => w.owner.moves.ownerChecked(),
  })
  const w = await world(`listed-${why.length}`, undefined, { away, continued: (state) => says ? state : fails(state) })
  const prompts = w.fx.prompts.length
  const list = gate<SessionListings>()
  w.answer(() => list.promise)
  w.router.wake()
  const typed = randomUUID()
  w.owner.submit(w.id, typed, "typed as it came back", [])
  assert.deepEqual(away.held(), [], "nothing said it was taken yet")
  list.open({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 })
  await until(() => w.ended.has(w.op), "the join the list started ended")
  await delay(200)
  assert.deepEqual(away.held(), [w.placed.session], "the cloud has it, so it's held")
  assert.equal(w.fx.prompts.length, prompts, "and nothing of it runs here")
  // The list says it again, then the job asks.
  w.ended.clear()
  w.say({ seq: 3, event: { type: "sessions-listed", sessions: [w.row({ continued: w.listed(w.op), title: "Again" })] } } satisfies AccountListHeard)
  await until(() => w.ended.has(w.op), "the list saying it again joins it again")
  w.ended.clear()
  await away.ask()
  await until(() => w.ended.has(w.op), "and so does the job")
  await delay(200)
  assert.deepEqual([away.held(), w.request(typed)?.status, w.fx.prompts.length], [[w.placed.session], "queued", prompts], "still held, nothing ran here")
  says = true
  await away.ask()
  await until(() => w.threads.execution(w.placed.session)?.state === "elsewhere" && away.held().length === 0, "joined, it's let go")
  await until(() => w.machine.some((call) => call.channel === "mako:live-prompt"), "the message goes to the cloud")
  await delay(100)
  assert.equal(w.fx.prompts.length, prompts, "nothing ran here")
  assert.deepEqual(w.machine.filter((call) => call.channel === "mako:live-prompt").map((call) => call.args[1]), [typed], "once")
})

// Back from the cloud: a Thread the cloud continued while this Mac was off comes back by a return, which claims its
// Sessions here a generation past the cloud's. The account's word from before that claim (the continue that took it,
// at the cloud's generation) isn't the account taking it again, and the cloud checkpoint kept before the continue is
// no reason to hold it: a message sent right after the return runs here, whether the owner check is heard or not.
scenario("a Thread brought back from the cloud runs a message sent right after, though the account's word is older than the return", async () => {
  let owned: OwnerAnswer = { sessions: [] }
  const away: AwayNotes = new AwayNotes({
    file: join(root, "away-returned.json"),
    owner: () => async (ask) => {
      OwnerAskSchema.parse(ask)
      return owned
    },
    deviceId: async () => mac,
    join: (session, listed) => w.moves.joinContinue(session, listed),
    released: () => w.owner.moves.ownerChecked(),
    // As the host wires it: the generation this Mac claimed a Session at, while it runs it here.
    claimed: (session) => {
      const id = SessionIdSchema.safeParse(session)
      const execution = id.success ? w.threads.execution(id.data) : undefined
      return execution?.state === "here" ? execution.generation : undefined
    },
  })
  const w = await world("returned", { check: 200, most: 1_000 }, { away, gaveUp: () => away.hold([{ session: w.placed.session, generation: w.generation }]) })
  const departed: OwnerAnswer = { sessions: [{ session: w.placed.session, answer: "departed", generation: w.generation + 2, cloudThread: w.cloudThread, op: w.op, phase: "continued" }] }
  // The Mac was off; the account continued its Thread from the checkpoint, and the Mac, back, joined that continue.
  owned = departed
  away.hold([{ session: w.placed.session, generation: w.generation }])
  w.answer(async () => ({ sessions: [w.row({ continued: w.listed(w.op) })], seq: 2 }))
  await away.ask()
  await until(() => w.ended.has(w.op), "the continue is joined")
  assert.equal(w.threads.execution(w.placed.session)?.generation, w.generation + 2)
  // Brought back: this Mac claims the Thread past the cloud's generation, as a return's claim does (`CloudReturns`).
  const continued = w.threads.execution(w.placed.session)
  assert.ok(continued?.state === "elsewhere")
  const here = w.threads.threadHandoff(w.placed.thread)
  w.owner.moves.claim({
    operationId: randomUUID(),
    handoff: { move: MoveIdSchema.parse(randomUUID()), source: continued.owner, target: w.threads.self, releasedAt: Date.now(), thread: here.thread, sessions: here.sessions.map((session) => ({ ...session, generation: session.generation + 1 })) },
    actor: { kind: "service", name: "handoff" },
  })
  const returned = w.generation + 4
  assert.deepEqual(w.threads.execution(w.placed.session), { state: "here", owner: w.threads.self, generation: returned })
  const prompts = w.fx.prompts.length
  // The account's list still holds this Mac quiet (its runtime isn't back yet), so the owner check isn't heard and
  // gives up; the account still says the continue took the Session.
  w.answer(() => new Promise<never>(() => undefined))
  w.router.wake()
  const next = randomUUID()
  w.owner.submit(w.id, next, "the message right after the return", [])
  await delay(600)
  assert.equal(w.router.ownerCheck(), undefined, "the owner check gave up")
  assert.deepEqual(away.held(), [], "the checkpoint from before the continue holds nothing claimed since")
  await until(() => w.request(next)?.status === "completed", "the message runs here")
  assert.equal(w.fx.prompts.length, prompts + 1)
  // A hold at this Mac's claim (as after a crash) and the account's word from before it: let go here, never joined.
  away.hold([{ session: w.placed.session, generation: returned }])
  assert.deepEqual(away.held(), [w.placed.session])
  const ended = w.ended.size
  await away.ask()
  assert.deepEqual(away.held(), [], "let go")
  assert.equal(w.ended.size, ended, "nothing joined")
  assert.equal(w.threads.execution(w.placed.session)?.state, "here", "the Session runs here")
  const after = randomUUID()
  w.owner.submit(w.id, after, "and the one after", [])
  await until(() => w.request(after)?.status === "completed", "it runs here")
})
