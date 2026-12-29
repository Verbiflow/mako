import { personNow } from "@/state/screen-origin"
import { cloudHold, holdCloud } from "./cloud-recovery"
import { getMako } from "@/lib/bridge"
import { acpStore, activeAcp, activeLiveAcp } from "@/state/acp-state"
import { store as sessionStore } from "@/state/session"
import { openSessionDraft, threadGroupsStore } from "@/state/thread-groups"
import { composerDraftKey, runPlaceStore } from "@/state/run-place"
import { pendingPlan, withNativePlan } from "@/state/plan-choice"
import { startAccountFor } from "@/state/start-account"
import { settingsForSend } from "@/state/composer-settings"
import { chosenAccessModes } from "@/state/access-choices"
import { threadsStore } from "@/state/thread-store"
import { personActed } from "@/state/open-when-listed"
import type { CloudPrepareLaunch } from "@mako/host/contracts/cloud-threads"

/** One signal per conversation or folder per window: enough to wake it, or to restart its idle timer during a long draft. */
const PREWARM_EVERY_MS = 30_000
const signalled = new Map<string, number>()
/** A draft this long reads as a message being written, not a stray key: only then is a cloud Thread made ahead. */
const CLOUD_PREPARE_FROM_CHARS = 8
/** Asked to write more first, the composer asks again this much later. */
const CLOUD_LATER_MS = 2_000
/** When the new Thread's draft got its first text, by folder: how long the person has been writing it. */
const composingSince = new Map<string, number>()

/**
 * A conversation whose process has gone (hibernated, or ended by a Stop, as Claude Code's is) is signalled again this
 * soon after its last signal: that signal found it awake and woke nothing, so the half minute it bought would leave
 * the next message to start the process after Send. The host says `starting` as it wakes it, which ends the asking.
 */
const WAKE_EVERY_MS = 1_000

function due(key: string, now: number, every = PREWARM_EVERY_MS): boolean {
  if (now - (signalled.get(key) ?? Number.NEGATIVE_INFINITY) < every) return false
  signalled.set(key, now)
  return true
}

/**
 * Writing to the active live conversation wakes it on its host, and writing a new
 * conversation's first message prepares its launch, so either overlaps the typing
 * instead of following Send.
 */
export function noteComposing(text: string, now = Date.now()): void {
  // The person is writing where they are: an open the window held for its listing doesn't take the screen from them.
  personActed(personNow())
  if (!text.trim()) {
    // Nothing written: the next draft is timed from its own first key.
    composingSince.clear()
    return
  }
  const acpState = acpStore.get()
  const live = activeLiveAcp(acpState)
  if (live) {
    // Written for another harness (one of its models chosen), the message switches there: waking this one only puts
    // its start ahead of the switch, which waits for it.
    if (threadsStore.get().composerHarness !== live.session.harness) return
    const asleep = live.session.connection === "hibernated" || live.session.connection === "disconnected"
    if (cloudHold(live.key) || live.session.status === "closed" || !due(live.key, now, asleep ? WAKE_EVERY_MS : PREWARM_EVERY_MS)) return
    void getMako().livePrewarm(live.key).catch(error => {
      if (!holdCloud(live.key, { error })) signalled.delete(live.key)
    })
    return
  }
  if (activeAcp(acpState)) return
  const tab = openSessionDraft(threadGroupsStore.get())
  const cwd = tab?.cwd ?? sessionStore.get().meta?.cwd
  if (!cwd) return
  if (runPlaceStore.get().cloud) {
    // Replies and new tabs run where their Thread lives, regardless of the new Thread picker.
    const { opening, viewing } = threadsStore.get()
    if (tab || opening || viewing) return
    return prepareCloud(cwd, text, now)
  }
  // Another device starts its own harness: nothing here is warmed for it.
  const { device, project } = runPlaceStore.get()
  if (device || (project && !project.local)) return
  const key = `folder\0${cwd}`
  if (!due(key, now)) return
  void getMako().launchPrewarm(cwd).catch(() => signalled.delete(key))
}

/**
 * Writing a new Thread's first message with Cloud chosen: once it reads like a message, its cloud Thread is made
 * ahead, so its machine starts and clones while the person writes, and asking again as they go on keeps it running.
 * Once the machine is ready, the harness the composer would start is started there too, with the settings a send
 * would use. Choosing Cloud makes nothing; writing does. The draft itself never leaves this Mac before it's sent.
 */
function prepareCloud(cwd: string, text: string, now: number): void {
  if (text.trim().length < CLOUD_PREPARE_FROM_CHARS) {
    composingSince.set(cwd, composingSince.get(cwd) ?? now)
    return
  }
  prepareCloudNow(cwd, now)
}

/**
 * A cloud Thread in `cwd` made ahead now, not after the first words: when starting one is the person's whole intent
 * (turning the cloud on's Start, pressed). Asked as the composer asks, and the draft that follows is timed from here.
 */
export function prepareCloudNow(cwd: string, now = Date.now()): void {
  const began = composingSince.get(cwd) ?? now
  composingSince.set(cwd, began)
  const key = `cloud\0${cwd}`
  if (!due(key, now)) return
  void composerLaunch(cwd).then((launch) => getMako().cloudPrepare(cwd, now - began, launch)).then(
    (outcome) => {
      if (signalled.get(key) === now && outcome === "later") signalled.set(key, now - PREWARM_EVERY_MS + CLOUD_LATER_MS)
    },
    () => { if (signalled.get(key) === now) signalled.delete(key) }
  )
}

/** Send takes this draft's preparation. The next draft in this folder gets its own writing time and signal. */
export function sendingCloudDraft(cwd: string): void {
  composingSince.delete(cwd)
  signalled.delete(`cloud\0${cwd}`)
}

/** Use Send's plan without consuming it. A launch the preparation cannot express waits for Send. */
async function composerLaunch(cwd: string): Promise<CloudPrepareLaunch | undefined> {
  const harness = threadsStore.get().composerHarness
  if (startAccountFor(harness, composerDraftKey(cwd)) || runPlaceStore.get().bring) return undefined
  const target = { kind: "new" as const, cwd, harness }
  const start = withNativePlan(pendingPlan(target), {
    modeId: chosenAccessModes()[harness],
    tuning: await settingsForSend(target),
  })
  if (start.launchModeId) return undefined
  return { harness, ...start }
}
