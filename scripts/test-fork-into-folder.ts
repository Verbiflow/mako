import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver, ProviderStartOptions } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

// A fork into another folder, as a move into a Thread's worktree makes when the conversation can't go as itself,
// forks the harness's own session where the harness both forks natively and goes on with a session in another folder
// (`resume.elsewhere`): the fork opens in the new folder from the source's session. Any other harness starts it there
// from the transcript, and so does a native fork the harness fails to open.

const root = mkdtempSync(join(tmpdir(), "mako-fork-into-folder-"))
const main = join(root, "main")
const worktree = join(root, "worktree")
mkdirSync(main)
mkdirSync(worktree)

const until = async (check: () => boolean, message: string) => {
  for (let i = 0; i < 400 && !check(); i++) await delay(5)
  assert.ok(check(), message)
}

type Start = { cwd: string; options: ProviderStartOptions }

/** A harness that forks natively at a run; `elsewhere` when it resumes in another folder, `refusesFork` when its fork fails to open. */
function harness(provider: string, { elsewhere, refusesFork = false }: { elsewhere: boolean; refusesFork?: boolean }) {
  const starts: Start[] = []
  const emits = new Map<string, (event: LiveDriverEvent) => void>()
  let runs = 0
  const state = (cwd: string, id: string, status: LiveSessionState["status"] = "ready", nativeRunId?: string): LiveSessionState => ({
    id, nativeId: `native-${id}`, nativePath: join(root, `${provider}-${id}.jsonl`), harness: provider, cwd,
    status, connection: "connected", modes: [], currentMode: null, configOptions: [], nativeRunId,
  })
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(elsewhere ? { elsewhere: { via: "fixture", verified: "fixture" } } : {}),
    fork: { kind: "native", point: "run", via: "fixture" },
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider, available: () => true,
    start: async (cwd, options) => {
      starts.push({ cwd, options })
      if (options.fork && refusesFork) throw new Error("The fixture's fork refused to open")
      emits.set(options.conversationId, options.emit)
      return state(cwd, options.conversationId)
    },
    prompt: async (id, _text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      const emit = emits.get(id)!
      const cwd = starts.findLast((start) => start.options.conversationId === id)!.cwd
      emit({ type: "live-session", session: state(cwd, id, "running", `run-${runs++}`) })
      emit({ type: "live-update", id, update: { kind: "text", text: "Answered." } })
      emit({ type: "live-session", session: state(cwd, id) })
    },
    permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
  }
  return { driver, starts }
}

const capable = harness("lands-elsewhere", { elsewhere: true })
const staysPut = harness("stays-put", { elsewhere: false })
const failing = harness("fork-fails", { elsewhere: true, refusesFork: true })
const drivers = new Map([capable, staysPut, failing].map((each) => [each.driver.provider, each.driver]))
const owner = new LiveConversations({
  appPath: root, root: join(root, "journals"), driver: (provider) => drivers.get(provider), emit: () => {},
  history: async () => null, checkpoint: async () => "checkpoint",
})

/** A conversation on `provider` in the main folder with one answered turn, and that turn's request. */
async function answered(provider: string): Promise<{ id: string; requestId: string; nativeId: string; runId: string; path: string | undefined }> {
  const id = randomUUID()
  await owner.start(provider, main, { conversationId: id })
  const requestId = randomUUID()
  owner.submit(id, requestId, "Which file holds the parser?")
  await until(() => owner.snapshot(id)?.requests[0]?.status === "completed", `${provider}'s first turn did not complete`)
  const request = owner.snapshot(id)!.requests[0]!
  const binding = owner.snapshot(id)!.control!.bindings.find((each) => each.id === request.nativeRun?.bindingId)
  assert.ok(binding?.nativeId && request.nativeRun?.runId, `${provider}'s turn ran under a native run`)
  return { id, requestId, nativeId: binding.nativeId, runId: request.nativeRun.runId, path: binding.path }
}

const forkInto = (source: { id: string; requestId: string }, provider: string, cwd?: string) =>
  owner.fork(source.id, { id: randomUUID(), provider, point: { kind: "run", requestId: source.requestId } }, cwd)

/** Send the fork its first message and wait for its answer. */
async function goOn(forkId: string) {
  owner.submit(forkId, randomUUID(), "Go on from here")
  await until(() => owner.snapshot(forkId)?.requests.at(-1)?.status === "completed", "the fork's first message was not answered")
  return owner.snapshot(forkId)!
}

try {
  // A harness that forks natively and resumes elsewhere forks its own session into the worktree.
  const source = await answered(capable.driver.provider)
  const fork = forkInto(source, capable.driver.provider, worktree)
  assert.equal(fork.session.cwd, worktree)
  assert.deepEqual(fork.control?.ancestry?.nativeFork, { provider: capable.driver.provider, nativeId: source.nativeId, runId: source.runId, path: source.path },
    "a fork into another folder keeps the source's native session where its harness goes on in another folder")
  const before = capable.starts.length
  const went = await goOn(fork.session.id)
  const opened = capable.starts.slice(before)
  assert.equal(opened.length, 1)
  assert.equal(opened[0]!.cwd, worktree, "the native fork opens in the new folder")
  assert.equal(opened[0]!.options.fork?.nativeId, source.nativeId, "from the source's session")
  assert.equal(opened[0]!.options.fork?.runId, source.runId, "at the answer")
  assert.equal(went.requests.at(-1)?.context?.length ?? 0, 0, "the native fork carries its history itself, with no transcript")

  // The same harness forked in its own folder forks natively too, as it always did.
  assert.ok(forkInto(source, capable.driver.provider).control?.ancestry?.nativeFork, "a fork in the source's folder forks natively")

  // A harness whose sessions stay in their folder starts a fork elsewhere from its transcript.
  const kept = await answered(staysPut.driver.provider)
  const here = forkInto(kept, staysPut.driver.provider)
  assert.ok(here.control?.ancestry?.nativeFork, "in its own folder it forks natively")
  const away = forkInto(kept, staysPut.driver.provider, worktree)
  assert.equal(away.control?.ancestry?.nativeFork, undefined, "a fork into another folder goes from the transcript when its harness can't go on there")
  const stayed = staysPut.starts.length
  const awayWent = await goOn(away.session.id)
  assert.equal(staysPut.starts.at(stayed)?.options.fork, undefined)
  assert.equal(staysPut.starts.at(stayed)?.cwd, worktree)
  assert.ok(awayWent.requests.at(-1)?.context?.length, "the transcript goes with its first message")

  // A fork made in its folder that hasn't launched yet keeps its native source when it moves, where its harness goes
  // on in another folder, and drops it where it doesn't.
  const movable = forkInto(source, capable.driver.provider)
  assert.equal(await owner.relocate(movable.session.id, worktree), main)
  assert.ok(owner.snapshot(movable.session.id)?.control?.ancestry?.nativeFork, "an unlaunched fork moved where its harness goes on keeps its native fork")
  assert.equal(await owner.relocate(here.session.id, worktree), main)
  assert.equal(owner.snapshot(here.session.id)?.control?.ancestry?.nativeFork, undefined, "one whose harness stays put starts from its transcript")

  // A native fork the harness fails to open goes again at once from the transcript, in the same folder.
  const refused = await answered(failing.driver.provider)
  const doomed = forkInto(refused, failing.driver.provider, worktree)
  assert.ok(doomed.control?.ancestry?.nativeFork)
  const tried = failing.starts.length
  const recovered = await goOn(doomed.session.id)
  const attempts = failing.starts.slice(tried)
  assert.equal(attempts.length, 2, "one native fork and one start from the transcript")
  assert.ok(attempts[0]!.options.fork, "it tried the native fork first")
  assert.equal(attempts[1]!.options.fork, undefined, "then started without it")
  assert.equal(attempts[1]!.cwd, worktree, "in the folder the fork was made in")
  assert.equal(recovered.control?.ancestry?.nativeFork, undefined, "the native source it couldn't open is forgotten")
  assert.ok(recovered.requests.at(-1)?.context?.length, "the transcript goes with its first message")
  assert.ok(!recovered.control?.transfers.some((transfer) => transfer.state.kind === "failed"), "nothing failed in the person's sight")

  console.log("Fork into a folder: native where the harness forks and resumes elsewhere, from the transcript otherwise and when the native fork fails to open")
} finally {
  await owner.stop()
  rmSync(root, { recursive: true, force: true })
}
