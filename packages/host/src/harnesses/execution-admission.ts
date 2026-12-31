import { traceProviderLaunch } from "./provider-launch.js"
import { outlivedProcess } from "./provider-process.js"
import { unwatchedWork, type HostWork } from "../base/event-loop.js"
import { errorMessage, type FailureBoundary } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { ExecutionIdentityMismatch, type AccountLaunch, type HarnessAccounts, type LaunchingThread } from "./accounts.js"
import type { UsageAmendment } from "./account-usage-readings.js"
import { confirmAccount, type ExecutionContext } from "../contracts/execution-context.js"
import type { LiveDriverEvent } from "../contracts/live-conversations.js"
import type { LiveSessionState } from "../contracts/providers-acp.js"
import type { AdmittedLiveDriver, ProviderLiveDriver, ProviderStartOptions } from "./live-driver.js"
import { preparePrompt, preparePromptAsync } from "./prompt-dispatch.js"
import type { RuntimeFloor } from "./runtime-floor.js"

export interface AccountAdmission {
  /**
   * Holds the account for `binding` until the launch's `hold` is released; `pinned` runs it on that account instead of
   * the selected one. `launching`: the Thread it's for, which the keys its routes take are lent to until `lent` ends.
   */
  /** `cwd`: the folder the session starts in, whose own settings a sealed host reads too. */
  resolve(provider: string, binding: string, pinned?: string, launching?: LaunchingThread, cwd?: string): Promise<AccountLaunch>
  assertCurrent(provider: string, launch: AccountLaunch, pinned?: string, approvedLogin?: string): Promise<void>
  /** The email listed for the launch account, compared with what the native process reports. */
  principal(provider: string, launch: AccountLaunch): Promise<string | undefined>
  mismatch(principal: string, expected: string): Error
  /** A session's own report of its launch account's limits. */
  observeUsage(provider: string, launch: AccountLaunch, amend: UsageAmendment): void
}

/** Admission as the host's accounts decide it. */
export function accountAdmission(accounts: HarnessAccounts): AccountAdmission {
  return {
    resolve: (provider, binding, pinned, launching, cwd) => accounts.launch(provider, process.env, { holder: { kind: "session", binding }, ...(cwd !== undefined && { cwd }), ...(pinned !== undefined && { account: pinned }), ...(launching && { thread: launching }) }),
    assertCurrent: (provider, launch, pinned, approvedLogin) => accounts.assertLaunch(provider, launch, pinned, approvedLogin),
    principal: async (provider, launch) => launch.selection.kind === "unavailable" ? undefined : accounts.principal(provider, launch.account.name),
    mismatch: (principal, expected) => new ExecutionIdentityMismatch(principal, expected),
    observeUsage: (provider, launch, amend) => accounts.usage.observe(provider, launch.account.name, amend, launch.credential?.revision),
  }
}

/** The first wait before a close that failed goes again by itself, doubling up to `CLOSE_AGAIN_MAX_MS`. */
const CLOSE_AGAIN_MS = 15_000
const CLOSE_AGAIN_MAX_MS = 5 * 60_000

/**
 * A binding whose close failed: its process may still be alive and write its session, so its owner takes no input and
 * nothing else starts under the binding. It is closed again when Node sees the process exit, on a doubling backoff, and
 * at once when a start of the binding waits for it, until a close confirms it gone.
 */
interface Lingering {
  /** Settles once a close confirms the process gone and the binding is free. Never rejects. */
  gone: Promise<void>
  settle: () => void
  attempts: number
  timer?: ReturnType<typeof setTimeout>
  /** Starts waiting for the process to be gone; an explicit close of the binding turns them away. */
  waiting: Set<(error: Error) => void>
}

interface Owner {
  /** The account the conversation runs on instead of the selected one, read at launch and before each input. */
  pinned?: () => string | undefined
  approvedLogin?: () => string | undefined
  opening: Promise<LiveSessionState>
  releaseBuild?: () => void
  launch?: AccountLaunch
  closing?: Promise<void>
  lingering?: Lingering
  opened?: boolean
  /** Read beside startup so confirming identity adds no launch latency. */
  expected?: Promise<string | undefined>
  /** Settled `expected`, so session events can be confirmed synchronously. */
  known?: { email: string | undefined }
  identity?: ExecutionContext["identity"]
  /** The newest session the driver reported, confirmed again once the email is known. */
  last?: LiveSessionState
}

/** Attach whether the reported identity is the launch account; unchanged until both are known. */
function confirmed(owner: Owner, session: LiveSessionState): LiveSessionState {
  const context = session.executionContext
  if (!context) return session
  owner.identity = context.identity
  owner.last = session
  const confirmation = owner.known && confirmAccount(context.identity, owner.known.email)
  return confirmation ? { ...session, executionContext: { ...context, confirmation } } : session
}

/** Shared admission for every registered driver, including future adapters.
 * Account selection is global; the environment is prepared once per process.
 * This owns startup/close races and warm-input admission, not native auth or
 * external-CLI exclusion. No checks run on streamed tokens. The launch
 * account stays held while its owner exists, so removing it waits for the
 * process; an owner whose cleanup failed may still have one and keeps it.
 *
 * This is the one place that knows a binding's process may still be alive
 * after a close of it failed (`lingering`), whichever path asked for the
 * close: it closes that process again by itself until it is gone, a start of
 * the binding waits for that instead of being refused, and the conversation
 * reads it here rather than keeping its own copy (2026-12-10: a close judged
 * a process still running while the host's loop was held, and its Thread
 * refused every message until the host restarted). */
export function withExecutionAdmission(driver: ProviderLiveDriver, admission: AccountAdmission, work: HostWork = unwatchedWork, floor?: RuntimeFloor, holdBuild?: () => (() => void) | undefined): AdmittedLiveDriver {
  const owners = new Map<string, Owner>()
  const release = (id: string, owner: Owner): void => {
    if (owners.get(id) !== owner) return
    owners.delete(id)
    owner.releaseBuild?.()
    owner.launch?.hold?.release()
    const lent = owner.launch?.lent
    if (lent) void (async () => {
      try { await lent.release() }
      catch (error) { hostWarn("provider", "a closed launch's keys weren't released", { harness: driver.provider, binding: id, error: errorMessage({ error }) }) }
    })()
    const lingering = owner.lingering
    if (!lingering) return
    owner.lingering = undefined
    clearTimeout(lingering.timer)
    hostLog("provider", "a provider process whose close failed is gone; its binding is free", { harness: driver.provider, binding: id, attempts: lingering.attempts })
    lingering.settle()
  }
  const current = (id: string, owner: Owner): void => {
    if (owners.get(id) !== owner || owner.closing || owner.lingering)
      throw new Error("The agent execution owner changed or is closing. No input was dispatched.")
  }
  /** A close of `owner`'s process failed: it is kept, and closed again when its process exits and on the backoff. */
  const linger = (id: string, owner: Owner, failure: FailureBoundary): void => {
    if (owners.get(id) !== owner) return
    let lingering = owner.lingering
    if (!lingering) {
      let settle = () => {}
      const gone = new Promise<void>((resolve) => { settle = resolve })
      lingering = { gone, settle, attempts: 0, waiting: new Set() }
      owner.lingering = lingering
    }
    lingering.attempts += 1
    clearTimeout(lingering.timer)
    lingering.timer = setTimeout(() => closeAgain(id, owner), Math.min(CLOSE_AGAIN_MS * 2 ** (lingering.attempts - 1), CLOSE_AGAIN_MAX_MS))
    lingering.timer.unref?.()
    hostWarn("provider", "a provider process didn't confirm it closed; Mako closes it again by itself", { harness: driver.provider, binding: id, attempt: lingering.attempts, error: errorMessage(failure) })
    // After this failure has settled, which an exit already seen would otherwise race.
    void outlivedProcess(failure)?.exited.then(() => setImmediate(() => closeAgain(id, owner)))
  }
  const closeAgain = (id: string, owner: Owner): void => {
    if (owners.get(id) === owner && owner.lingering) void closeOwner(id, owner).catch(() => undefined)
  }
  const start = (cwd: string, options: ProviderStartOptions): Promise<LiveSessionState> => {
    const id = options.conversationId
    const previous = owners.get(id)
    const lingering = previous?.lingering
    if (previous && lingering) {
      // Its earlier process may still write the session, so nothing starts beside it: that one is closed again now, and
      // this start goes once a close confirms it gone. A Close of the binding meanwhile turns the start away.
      hostLog("provider", "a start waits for its binding's earlier process to close", { harness: driver.provider, binding: id })
      return new Promise<void>((resolve, reject) => {
        const turnAway = (error: Error) => {
          lingering.waiting.delete(turnAway)
          reject(error)
        }
        lingering.waiting.add(turnAway)
        void lingering.gone.then(() => {
          lingering.waiting.delete(turnAway)
          resolve()
        })
        closeAgain(id, previous)
      }).then(() => start(cwd, options))
    }
    if (previous) return Promise.reject(new Error("This binding already has an execution owner."))
    const emit = (event: LiveDriverEvent) =>
      options.emit(event.type === "live-session" && owners.get(id) === owner ? { ...event, session: confirmed(owner, event.session) } : event)
    // A start that fails ends what it began. A cleanup that fails keeps the owner, which closes it again by itself
    // (`linger`): the start fails for its own reason, never for that, so what waited for it is judged by its reason.
    const cleanUp = async (): Promise<void> => {
      if (owner.closing) return
      try { await driver.close(id) }
      catch (cleanup) { linger(id, owner, { error: cleanup }) }
    }
    const owner: Owner = { pinned: options.pinnedAccount, approvedLogin: options.approvedLogin, opening: Promise.resolve().then(() => traceProviderLaunch(driver.provider, id, async (trace) => {
      owner.releaseBuild = holdBuild?.()
      // An installation already read as below its harness's oldest version starts nothing.
      const tooOld = floor && await trace.step("runtime-discovery", () => floor.before(driver.provider))
      if (tooOld) throw new Error(tooOld)
      const thread = options.threadEnvironment?.thread
      const launch = await trace.step("account", () => admission.resolve(driver.provider, id, options.pinnedAccount?.(), thread ? { thread, repository: cwd } : undefined, cwd))
      // Kept before any check can throw, so a superseded open still releases its hold.
      owner.launch = launch
      current(id, owner)
      if (driver.launchEnvironment.kind === "unavailable" && launch.selection.kind === "selectable" && launch.selection.name !== null)
        throw new Error("This agent cannot apply the selected account environment. No native session was started.")
      await admission.assertCurrent(driver.provider, launch, options.pinnedAccount?.(), options.approvedLogin?.())
      current(id, owner)
      owner.expected = admission.principal(driver.provider, launch).catch(() => undefined).then(email => {
        owner.known = { email }
        // An identity reported before the email was read is confirmed now.
        if (owner.last && owners.get(id) === owner && !owner.closing && owner.identity?.kind !== "pending")
          emit({ type: "live-session", session: owner.last })
        return email
      })
      let session: LiveSessionState
      try {
        session = await driver.start(cwd, {
          ...options, emit, trace,
          accountLaunch: {
            env: { ...launch.env }, account: { ...launch.account }, selection: { ...launch.selection },
            credential: launch.credential && { ...launch.credential },
          },
          observeUsage: (amend) => admission.observeUsage(driver.provider, launch, amend),
        })
      } catch (error) {
        // A rejected handshake may already own a child. Release only after
        // cleanup succeeds; a concurrent Close owns and drains its own path.
        await cleanUp()
        throw error
      }
      owner.opened = true
      // Close owns late startup cleanup. Do not publish its returned session.
      current(id, owner)
      // A runtime that reports a version below its harness's oldest, which no reading had, is not kept.
      const reported = floor?.refusal(driver.provider, session.executionContext)
      if (reported) {
        await cleanUp()
        throw new Error(reported)
      }
      try {
        await admission.assertCurrent(driver.provider, launch, options.pinnedAccount?.(), options.approvedLogin?.())
        current(id, owner)
      } catch (error) {
        await cleanUp()
        throw error
      }
      return confirmed(owner, session)
    }, work)) }
    owners.set(id, owner)
    void owner.opening.catch(() => {
      if (!owner.closing && !owner.lingering) release(id, owner)
    })
    return owner.opening
  }
  const closeOwner = (id: string, owner: Owner): Promise<void> => {
    if (owner.closing) return owner.closing
    const closing = Promise.resolve().then(async () => {
      // Let provider-owned cancellation interrupt an initialized startup, then
      // drain the late result before releasing this binding for replacement.
      let earlyFailure: { error: unknown } | undefined
      if (!owner.opened) {
        try { await driver.close(id) }
        catch (error) { earlyFailure = { error } }
      }
      await owner.opening.catch(() => undefined)
      try { await driver.close(id) }
      catch (error) {
        if (earlyFailure) throw new AggregateError([earlyFailure.error, error], "Agent startup and final cleanup failed.", { cause: error })
        throw error
      }
      // Drain even when early cancellation failed. Keep the failed owner, closed
      // again by itself; never lose a process that starts afterward.
      if (earlyFailure) throw earlyFailure.error
      release(id, owner)
    }).catch(error => { linger(id, owner, { error }); throw error })
      .finally(() => { if (owner.closing === closing) owner.closing = undefined })
    owner.closing = closing
    return closing
  }
  const close = (id: string): Promise<void> => {
    const owner = owners.get(id)
    if (!owner) return Promise.resolve().then(() => driver.close(id))
    // A Close asked of the binding is no longer waited out by a start behind its earlier process.
    for (const turnAway of owner.lingering?.waiting ?? [])
      turnAway(new Error("The conversation closed before its earlier process finished closing. Nothing was started."))
    return closeOwner(id, owner)
  }
  const ready = async (id: string): Promise<Owner> => {
    const owner = owners.get(id)
    if (!owner) throw new Error("The agent execution owner is unavailable. Reconnect before sending.")
    current(id, owner)
    await owner.opening
    current(id, owner)
    if (!owner.launch) throw new Error("The agent launch account is unavailable. Reconnect before sending.")
    await admission.assertCurrent(driver.provider, owner.launch, owner.pinned?.(), owner.approvedLogin?.())
    const expected = await owner.expected
    current(id, owner)
    const confirmation = owner.identity && confirmAccount(owner.identity, expected)
    if (confirmation?.kind === "differs") throw admission.mismatch(confirmation.principal, confirmation.expected)
    return owner
  }
  const steering = driver.steering
  const compaction = driver.compaction
  return {
    ...driver, start, close,
    lingering: (id) => {
      const owner = owners.get(id)
      if (!owner?.lingering) return undefined
      closeAgain(id, owner)
      return owner.lingering.gone
    },
    runtimeOldest: () => floor?.oldest(driver.provider),
    // What it finds decides nothing: the prompt's own admission reads again as it is sent, and refuses there.
    admitAhead: (id) => { void ready(id).catch(() => undefined) },
    prompt: async (id, ...args) => {
      const dispatch = args[3]
      const owner = await preparePromptAsync(dispatch, () => ready(id))
      preparePrompt(dispatch, () => current(id, owner))
      return driver.prompt(id, ...args)
    },
    steering: steering.kind === "supported"
      ? { ...steering, steer: async (id, input) => { const owner = await ready(id); current(id, owner); return steering.steer(id, input) } }
      : steering,
    compaction: compaction.kind === "supported"
      ? { kind: "supported", start: async (id, actionId) => { const owner = await ready(id); current(id, owner); return compaction.start(id, actionId) } }
      : compaction,
    // Approvals and Stop concern already admitted work and remain available
    // after a global account change. Never cancel it just to change accounts.
  }
}
