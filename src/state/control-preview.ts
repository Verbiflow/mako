import { decodeControlVideoBatch, decodeFramePacket, type ControlVideoBatch } from "@mako/control-runtime/preview-contracts"
import { getMako } from "@/lib/bridge"
import {
  controlPreviewDemand,
  onControlPreviewDemand,
  type Size,
} from "@/lib/control-preview-demand"
import type { ControlActivity, ControlPreview } from "@/lib/types"
import { createHook, createStore } from "@/state/store"
import { causeText } from "@/lib/mend"

interface PreviewState {
  previews: Record<string, ControlPreview | null>
  activities: Record<string, ControlActivity>
  /** A conversation whose last look failed: its view, if any, is the one before, until a look succeeds. */
  errors: Record<string, "stale" | null>
  /** The conversation whose chat preview is enlarged over its transcript. */
  zoomed: string | null
}
export const controlPreviewStore = createStore<PreviewState>({
  previews: {},
  activities: {},
  errors: {},
  zoomed: null,
})
export const useControlPreview = createHook(controlPreviewStore)

/** A canvas and its pending decodes belong to one source. Two tabs can have the same title. */
export function controlPreviewKey(preview: ControlPreview) {
  const { conversationId, kind, target, sourceId } = preview.activity
  return JSON.stringify([conversationId, kind, sourceId, sourceId ? undefined : target, preview.frames?.stream, preview.pickSource,
    preview.page, preview.window?.pid, preview.window?.windowId])
}

function sameSource(a: ControlActivity, b: ControlActivity): boolean {
  return a.conversationId === b.conversationId && a.kind === b.kind &&
    (a.sourceId || b.sourceId ? a.sourceId === b.sourceId : a.target === b.target)
}

export function zoomControlPreview(conversationId: string | null) {
  if (controlPreviewStore.get().zoomed !== conversationId)
    controlPreviewStore.set({ zoomed: conversationId })
}

const watches = new Map<string, { users: number; stop: () => void }>()
/** The desk page each conversation's card paints from this window's own capture of it (`DeskControlPreview`). */
const painting = new Map<string, { page: string; users: number }>()

/**
 * The card now paints `page` itself, from its desktop's capture: reads say so, and the host sends no frames of it while
 * no other viewer needs them. Released when the capture ends.
 */
export function paintControlPreviewPage(conversationId: string, page: string): () => void {
  const current = painting.get(conversationId)
  const entry = current?.page === page ? current : { page, users: 0 }
  entry.users++
  painting.set(conversationId, entry)
  let released = false
  return () => {
    if (released) return
    released = true
    if (--entry.users === 0 && painting.get(conversationId) === entry) painting.delete(conversationId)
  }
}
/** A read that took this long with no newer frame was held by the host, which reads are then left to pace. */
const HELD_ANSWERED_MS = 500

export function watchControlPreview(conversationId: string): () => void {
  let watch = watches.get(conversationId)
  if (watch) watch.users++
  else {
    watch = { users: 1, stop: startWatchingControlPreview(conversationId) }
    watches.set(conversationId, watch)
  }
  let released = false
  const subscription = watch
  return () => {
    if (released) return
    released = true
    subscription.users--
    if (subscription.users === 0) {
      watches.delete(conversationId)
      subscription.stop()
    }
  }
}

function startWatchingControlPreview(conversationId: string): () => void {
  const watcher = crypto.randomUUID()
  let closed = false
  let pending = false
  let revision = 0
  let refreshRequested = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let sent: Size | undefined
  /** The streamed frame this viewer holds: the next read asks the host to answer once a newer one is there. */
  let held: string | undefined
  /** The last read brought a newer streamed frame, or waited for one: read again at once. */
  let streaming = false
  /** The host's frame server stream this viewer takes the tab's frames from, while the host says there is one. */
  let following: { stream: string; stopped: boolean } | undefined
  /** A stream that ended or couldn't be read: not followed again, so a host read that still names it reads frames itself. */
  let left: string | undefined

  /** Takes the tab's frames from the frame server, newest first, until it ends or the host names another. */
  const follow = (frames: { stream: string; key: string }, activity: ControlActivity) => {
    if (following?.stream === frames.stream || left === frames.stream) return
    if (following) following.stopped = true
    const loop = { stream: frames.stream, stopped: false }
    following = loop
    void (async () => {
      let after = -1
      while (!loop.stopped && !closed && !document.hidden) {
        let answer
        try {
          answer = await getMako().controlPreviewFrame(frames.stream, frames.key, after)
        } catch {
          break
        }
        if (loop.stopped || closed) return
        if (answer === "ended") break
        if (answer === "none") continue
        const packet = decodeFramePacket(answer)
        after = packet.index
        const frame = {
          id: `${frames.stream}#${packet.index}`,
          image: { mimeType: "image/jpeg" as const, bytes: packet.jpeg },
          capturedAt: packet.capturedAt,
          publishedAt: packet.publishedAt,
          sequence: packet.sequence,
        }
        controlPreviewStore.set((state) => {
          const current = state.previews[conversationId]
          return current?.frames?.stream === loop.stream && sameSource(current.activity, activity) ? { previews: { ...state.previews, [conversationId]: { ...current, frame } } } : {}
        })
      }
      // The stream ended (the turn paused, the tab changed) or can't be read: the host's own read says what's shown now.
      if (following === loop) {
        following = undefined
        if (!loop.stopped) left = frames.stream
        if (!loop.stopped && !closed) void poll()
      }
    })()
  }
  const unfollow = () => {
    if (following) following.stopped = true
    following = undefined
  }

  const poll = async () => {
    timer = undefined
    if (closed || document.hidden) return
    if (pending) { refreshRequested = true; return }
    pending = true
    streaming = false
    try {
      sent = controlPreviewDemand()
      const requested = revision
      const asked = held
      const began = performance.now()
      const paints = painting.get(conversationId)?.page
      const preview = await getMako().controlPreview(
        conversationId,
        true,
        watcher,
        sent,
        asked,
        asked === undefined ? undefined : paints
      )
      if (closed || revision !== requested) return
      if (preview && preview.activity.conversationId !== conversationId) throw new Error("Preview belongs to another conversation")
      const previous = controlPreviewStore.get().previews[conversationId]
      if (preview && previous && !sameSource(previous.activity, preview.activity)) {
        unfollow()
        left = undefined
      }
      const frame = preview?.frame
      held = frame && frame.sequence !== undefined && !preview.paused ? frame.id : undefined
      if (!closed && preview?.frames && !preview.paused) follow(preview.frames, preview.activity)
      else unfollow()
      const stream = following?.stream
      const followed = stream && preview && previous && sameSource(previous.activity, preview.activity) ? previous.frame : undefined
      // While frames come from the frame server, the host's read is for the rest: its frame is older than the one shown.
      const shown = preview && followed?.id.startsWith(`${stream}#`) ? { ...preview, frame: followed } : preview
      // A host that holds reads answers a still preview after its wait; one that doesn't answers at once, and is
      // read again on its events and the timer below instead of in a loop.
      streaming = held !== undefined && (held !== asked || performance.now() - began >= HELD_ANSWERED_MS)
      if (!closed) {
        if (
          previous?.activity.sourceId !== shown?.activity.sourceId ||
          previous?.frame?.id !== shown?.frame?.id ||
          previous?.activity.updatedAt !== shown?.activity.updatedAt ||
          previous?.activity.kind !== shown?.activity.kind ||
          previous?.activity.target !== shown?.activity.target ||
          previous?.pickSource !== shown?.pickSource ||
          previous?.video !== shown?.video ||
          previous?.paused !== shown?.paused ||
          previous?.frames?.stream !== shown?.frames?.stream ||
          previous?.page !== shown?.page ||
          previous?.window?.windowId !== shown?.window?.windowId ||
          previous?.window?.pid !== shown?.window?.pid ||
          controlPreviewStore.get().errors[conversationId]
        )
          controlPreviewStore.set((state) => ({
            previews: { ...state.previews, [conversationId]: shown },
            errors: { ...state.errors, [conversationId]: null },
          }))
      }
    } catch (error) {
      // The next look replaces it: the last view stays on screen with its time, and the cause goes to the log once.
      if (!closed && !controlPreviewStore.get().errors[conversationId]) {
        console.warn(`The control preview wasn't read ${JSON.stringify({ error: causeText(error) })}`)
        controlPreviewStore.set((state) => ({
          errors: {
            ...state.errors,
            [conversationId]: "stale",
          },
        }))
      }
    } finally {
      pending = false
      if (closed || document.hidden) release()
      else if (refreshRequested || streaming) { refreshRequested = false; void poll() }
      else {
        // A paused or ended preview changes only when the agent acts, which arrives as an activity.
        const state = controlPreviewStore.get()
        const preview = state.previews[conversationId]
        const activity = preview?.activity ?? state.activities[conversationId]
        const settled = preview === null || preview?.paused
        if (!settled && (!activity || activity.kind === "browser" || activity.status === "running" || Date.now() - activity.updatedAt < 5000))
          timer = setTimeout(() => void poll(), 1000)
      }
    }
  }
  const release = () => {
    void getMako()
      .controlPreview(conversationId, false, watcher)
      .catch(() => {})
  }
  const visibility = () => {
    if (timer) clearTimeout(timer)
    if (document.hidden) release()
    else void poll()
  }
  let lastActivity = controlPreviewStore.get().activities[conversationId]
  const unsubscribe = controlPreviewStore.subscribe(() => {
    const activity = controlPreviewStore.get().activities[conversationId]
    if (activity === lastActivity) return
    if (activity && (activity.sourceEnded || !lastActivity || !sameSource(lastActivity, activity))) {
      revision++
      unfollow()
      held = left = undefined
    }
    lastActivity = activity
    if (timer) clearTimeout(timer)
    void poll()
  })
  // A viewer that grows past the last frame's size gets detail back without
  // waiting for the page to change.
  const undemand = onControlPreviewDemand(() => {
    if (!sent) return
    const demand = controlPreviewDemand()
    if (demand && demand.width <= sent.width && demand.height <= sent.height) return
    if (timer) clearTimeout(timer)
    void poll()
  })
  document.addEventListener("visibilitychange", visibility)
  void poll()
  return () => {
    if (closed) return
    closed = true
    unfollow()
    if (timer) clearTimeout(timer)
    document.removeEventListener("visibilitychange", visibility)
    unsubscribe()
    undemand()
    release()
    controlPreviewStore.set((state) => ({
      previews: Object.fromEntries(
        Object.entries(state.previews).filter(([id]) => id !== conversationId)
      ),
      errors: Object.fromEntries(
        Object.entries(state.errors).filter(([id]) => id !== conversationId)
      ),
    }))
  }
}

/** After a failed video read, the next waits this long, doubling to the most. */
const VIDEO_RETRY_MS = 250
const VIDEO_RETRY_MAX_MS = 5_000

export interface ControlVideoWatch {
  /** Start over as a new viewer, which the machine sends a fresh picture. */
  restart(): void
  stop(): void
}

/**
 * Reads a cloud machine's tab as video packets while the page is visible. When the machine stops sending (the turn
 * paused), it waits for the agent's next action rather than asking again. A packet the caller can't take restarts the
 * viewer. Waiting for decoder room holds only this read, including the remainder of its batch.
 */
export function watchControlVideo(
  conversationId: string,
  options: { box(): Size | undefined; packet(bytes: Uint8Array): void | Promise<void>; reset(): void }
): ControlVideoWatch {
  let closed = false
  let viewer = crypto.randomUUID()
  let wake: (() => void) | undefined
  const woken = () => new Promise<void>((resolve) => { wake = resolve })
  const nudge = () => { wake?.(); wake = undefined }
  const restart = () => {
    viewer = crypto.randomUUID()
    options.reset()
    nudge()
  }
  const source = controlPreviewStore.get().previews[conversationId]?.activity
  let activity = controlPreviewStore.get().activities[conversationId]
  let switched = false
  let paused = false
  const unsubscribe = controlPreviewStore.subscribe(() => {
    if (switched) return
    const state = controlPreviewStore.get()
    const next = state.activities[conversationId]
    const shown = state.previews[conversationId]?.activity
    if (source && (!shown || !sameSource(source, shown))) {
      switched = true
      restart()
    } else if (activity !== next) {
      activity = next
      nudge()
    }
  })
  const visibility = () => {
    // A hidden live viewer can miss dependencies. A paused viewer keeps its last picture between turns.
    if (document.hidden && !paused) restart()
    else nudge()
  }
  document.addEventListener("visibilitychange", visibility)
  void (async () => {
    let failures = 0
    while (!closed) {
      // Activity can arrive before the card has replaced its old canvas.
      if (document.hidden || switched) {
        await woken()
        continue
      }
      paused = false
      const requested = viewer
      const requestedActivity = activity
      let batch: ControlVideoBatch
      try {
        batch = decodeControlVideoBatch(await getMako().controlVideo(conversationId, requested, options.box(), source?.sourceId))
        failures = 0
      } catch {
        if (closed) return
        if (requested !== viewer) continue
        const wait = Math.min(VIDEO_RETRY_MAX_MS, VIDEO_RETRY_MS * 2 ** failures++)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait)
          wake = () => { clearTimeout(timer); resolve() }
        })
        continue
      }
      if (closed) return
      if (requested !== viewer || document.hidden) continue
      if (batch.reset) options.reset()
      // The final batch can yield to a full decoder. Hiding the window then must keep its last picture.
      paused = !batch.live && activity === requestedActivity
      for (const packet of batch.packets) {
        if (closed || requested !== viewer) break
        try {
          const ready = options.packet(packet)
          if (ready) await ready
        } catch {
          if (!closed && requested === viewer) restart()
          break
        }
      }
      // An action can arrive before this pause reaches us. Keep its final packets, then read for the new action.
      if (!closed && paused && requested === viewer && activity === requestedActivity) await woken()
    }
  })()
  return {
    restart,
    stop() {
      closed = true
      nudge()
      unsubscribe()
      document.removeEventListener("visibilitychange", visibility)
    },
  }
}

export function receiveControlActivity(activity: ControlActivity) {
  controlPreviewStore.set((state) => {
    const id = activity.conversationId
    const previous = state.previews[id]
    const shown = previous?.activity
    if (activity.sourceEnded && shown && !sameSource(shown, activity)) return {}
    const invalidate = shown && (activity.sourceEnded || !sameSource(shown, activity))
    // A cloud activity already names the watch to open. Keep the control focused while the new canvas connects.
    const connecting = previous?.video && activity.sourceId && !activity.sourceEnded
      ? { activity, video: true as const, frame: null }
      : null
    const entries = Object.entries(state.activities)
      .filter(([id]) => id !== activity.conversationId)
      .slice(-63)
    return {
      ...(invalidate && { previews: { ...state.previews, [id]: connecting } }),
      activities: Object.fromEntries([
        ...entries,
        [activity.conversationId, activity],
      ]),
    }
  })
}
/** Chromium's own constraints for a tab capture source, which `getUserMedia`'s types don't declare. */
interface TabCaptureConstraints {
  mandatory: {
    chromeMediaSource: "tab"
    chromeMediaSourceId: string
    maxWidth: number
    maxHeight: number
    /** With a floor below the ceiling Chromium keeps the tab's own shape rather than letterboxing it to the ceiling. */
    minWidth: number
    minHeight: number
    maxFrameRate: number
  }
}

/**
 * The desk page a conversation's preview shows, captured by this window's own desktop (which made the page) on the
 * host's word that the preview shows it now: none when it doesn't, or another app made the page.
 */
export async function controlPreviewPageStream(id: string, page: string, sourceId?: string): Promise<MediaStream | null> {
  const source = await getMako().controlPreviewPage(id, page, sourceId)
  if (!source) return null
  const video: TabCaptureConstraints = {
    mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: source, maxWidth: 1920, maxHeight: 1080, minWidth: 2, minHeight: 2, maxFrameRate: 60 },
  }
  // SAFETY: Chromium reads `mandatory` from a video constraint (its tab capture predates the standard constraints and
  // still needs it to name the source); the DOM library declares only the standard fields.
  return navigator.mediaDevices.getUserMedia({ audio: false, video: video as MediaTrackConstraints })
}

/** Electron captures only the already-authorized native window. No AX query or input is involved. */
const nativeStreams = new Map<string, { users: number; stream: Promise<MediaStream> }>()
export async function controlPreviewStream(
  id: string, sourceId?: string
): Promise<{ stream: MediaStream; release: () => void } | null> {
  if (!getMako().nativeWindowVideo) return null
  const source = await getMako().controlPreviewSource(id, sourceId)
  if (!source) return null
  const video: MediaTrackConstraints & {
    mandatory: {
      chromeMediaSource: string
      chromeMediaSourceId: string
      maxWidth: number
      maxHeight: number
      maxFrameRate: number
    }
  } = {
    mandatory: {
      chromeMediaSource: "desktop",
      chromeMediaSourceId: source,
      maxWidth: 1920,
      maxHeight: 1080,
      maxFrameRate: 60,
    },
  }
  const key = JSON.stringify([id, sourceId, source])
  let entry = nativeStreams.get(key)
  if (!entry) {
    entry = { users: 0, stream: navigator.mediaDevices.getUserMedia({ audio: false, video }) }
    nativeStreams.set(key, entry)
  }
  entry.users++
  const owned = entry
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (--owned.users === 0) {
      if (nativeStreams.get(key) === owned) nativeStreams.delete(key)
      void owned.stream.then(stream => stream.getTracks().forEach(track => track.stop())).catch(() => {})
    }
  }
  try { return { stream: await owned.stream, release } }
  catch (error) { release(); throw error }
}
