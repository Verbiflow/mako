import assert from "node:assert/strict"
import { mock } from "node:test"
import { encodeControlVideoBatch, type ControlPreview } from "@mako/control-runtime/contracts"

const visibility = Object.assign(new EventTarget(), { hidden: false })
const calls: { id: string; watching: boolean; box?: { width: number; height: number }; after?: string }[] = []
/** The frame server's answers to `controlPreviewFrame`, in order; once they run out a read waits for `framesEnd`. */
const frameAnswers: Array<Uint8Array<ArrayBuffer> | "none" | "ended"> = []
const frameReads: Array<{ stream: string; after: number }> = []
let framesEnd: () => void = () => {}
const framesEnded = new Promise<void>((resolve) => { framesEnd = resolve })
/** A host that holds reads (`previewHeld`): a read naming the newest frame waits until this resolves. */
let streamGate: { promise: Promise<void>; resolve: () => void } | undefined
const previews = new Map<string, ControlPreview>()
let requestGate: Promise<void> | undefined
let replyGate: Promise<ControlPreview> | undefined
let streamStarts = 0, streamStops = 0
const videoReads: Array<{ viewer: string; sourceId?: string; answer: (batch: Uint8Array) => void }> = []
const priorNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { mediaDevices: { getUserMedia: async () => { streamStarts++; return { getTracks: () => [{ stop: () => { streamStops++ } }] } } } } })
const priorWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
const priorDocument = Object.getOwnPropertyDescriptor(globalThis, "document")
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: visibility,
})
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    mako: {
      nativeWindowVideo: true,
      controlVideo: (_id: string, viewer: string, _box?: { width: number; height: number }, sourceId?: string) => new Promise<Uint8Array>((answer) => videoReads.push({ viewer, answer, sourceId })),
      controlPreviewSource: async () => "window:42",
      controlPreviewFrame: async (stream: string, _key: string, after: number) => {
        frameReads.push({ stream, after })
        const answer = frameAnswers.shift()
        if (answer) return answer
        await framesEnded
        return "ended"
      },
      controlPreview: async (id: string, watching: boolean, _watcher: string, box?: { width: number; height: number }, after?: string) => {
        calls.push({ id, watching, box, after })
        if (watching && id === "lifetime" && replyGate) return replyGate
        if (watching) await requestGate
        if (watching && id === "stream" && after !== undefined && after === previews.get(id)?.frame?.id) await streamGate?.promise
        const preview = previews.get(id)
        return preview
          ? {
              ...preview,
              window:
                Date.now() - preview.activity.updatedAt >= 5_000
                  ? undefined
                  : preview.window,
            }
          : null
      },
    },
  },
})
const { controlPreviewKey, controlPreviewStore, receiveControlActivity, watchControlPreview, watchControlVideo, controlPreviewStream } =
  await import("../src/state/control-preview.js")
const { demandControlPreview } = await import("../src/lib/control-preview-decoder.js")
mock.timers.enable({ apis: ["setTimeout", "Date"], now: 10_000 })
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const cleanups: (() => void)[] = []
try {
  for (const id of ["one", "two"]) {
    const activity = {
      conversationId: id,
      kind: "computer",
      operation: "observe",
      target: id,
      status: "observed",
      updatedAt: Date.now(),
    } satisfies ControlPreview["activity"]
    previews.set(id, {
      activity,
      window: { pid: 1, windowId: id === "one" ? 1 : 2 },
      frame: null,
    })
    receiveControlActivity(activity)
    cleanups.push(watchControlPreview(id))
  }
  await flush()
  assert.equal(
    controlPreviewStore.get().previews.one?.activity.conversationId,
    "one"
  )
  assert.equal(
    controlPreviewStore.get().previews.two?.activity.conversationId,
    "two"
  )
  const beforeInspector = calls.length
  const closeInspector = watchControlPreview("one")
  await flush()
  assert.equal(
    calls.length,
    beforeInspector,
    "The inspector and overlay share one polling subscription"
  )
  closeInspector()
  assert.ok(controlPreviewStore.get().previews.one)
  for (let tick = 0; tick < 12; tick++) {
    mock.timers.tick(500)
    await flush()
  }
  const idleCalls = calls.length
  assert.equal(controlPreviewStore.get().previews.one?.window, undefined)
  mock.timers.tick(60_000)
  await flush()
  assert.equal(calls.length, idleCalls, "Idle previews make zero polling calls")
  receiveControlActivity({
    conversationId: "finished",
    kind: "computer",
    operation: "observe",
    target: "finished",
    status: "observed",
    updatedAt: Date.now() - 60_000,
  })
  cleanups.push(watchControlPreview("finished"))
  await flush()
  const finishedReads = () => calls.filter((call) => call.id === "finished" && call.watching).length
  const afterFirstRead = finishedReads()
  mock.timers.tick(10_000)
  await flush()
  assert.equal(finishedReads(), afterFirstRead, "A finished task the host has no preview for stops polling")
  const preview = previews.get("one")!
  preview.activity = { ...preview.activity, updatedAt: Date.now() }
  receiveControlActivity(preview.activity)
  await flush()
  assert.ok(calls.length > idleCalls, "A new action wakes its preview")
  let complete = () => {}
  requestGate = new Promise<void>(resolve => { complete = resolve })
  const pendingCalls = calls.length
  receiveControlActivity({ ...preview.activity })
  await flush()
  receiveControlActivity({ ...preview.activity })
  receiveControlActivity({ ...preview.activity })
  await flush()
  assert.equal(calls.length, pendingCalls + 1, "Concurrent notifications never overlap preview reads")
  complete()
  requestGate = undefined
  await flush()
  assert.equal(calls.length, pendingCalls + 2, "The last notification during a read is delivered without waiting for polling")
  const [streamA, streamB] = await Promise.all([controlPreviewStream("one"), controlPreviewStream("one")])
  assert.equal(streamStarts, 1, "Inspector and overlay share one native stream")
  streamA!.release()
  await flush()
  assert.equal(streamStops, 0)
  streamB!.release()
  streamB!.release()
  await flush()
  assert.equal(streamStops, 1, "Last consumer stops capture exactly once")

  const reads = () => calls.filter((call) => call.id === "one" && call.watching)
  const panel = demandControlPreview()
  receiveControlActivity({ ...preview.activity })
  await flush()
  assert.equal(reads().at(-1)!.box, undefined, "An unmeasured viewer asks for full pixels")
  const unsized = reads().length
  panel.set(576, 324)
  await flush()
  assert.equal(reads().length, unsized, "Measuring a viewer that already has full pixels makes no read")
  const overlay = demandControlPreview()
  overlay.set(300, 600)
  receiveControlActivity({ ...preview.activity })
  await flush()
  assert.deepEqual(reads().at(-1)!.box, { width: 576, height: 600 }, "One box covers every viewer")
  const covered = reads().length
  panel.set(400, 200)
  await flush()
  assert.equal(reads().length, covered, "A shrinking viewer keeps the frame it has")
  panel.set(1200, 700)
  await flush()
  assert.equal(reads().length, covered + 1, "A viewer that outgrows its frame reads again at once")
  assert.deepEqual(reads().at(-1)!.box, { width: 1200, height: 700 })
  const zoomed = demandControlPreview()
  zoomed.set(1600, 900)
  await flush()
  assert.equal(reads().length, covered + 2, "A larger viewer opening reads again once it is measured")
  assert.deepEqual(reads().at(-1)!.box, { width: 1600, height: 900 })
  for (const viewer of [panel, overlay, zoomed]) viewer.release()
  receiveControlActivity({ ...preview.activity })
  await flush()
  assert.deepEqual(reads().at(-1)!.box, { width: 1600, height: 900 },
    "Before a reopened viewer lays out, the last measured box stands in")
  const reopened = demandControlPreview()
  receiveControlActivity({ ...preview.activity })
  await flush()
  assert.equal(reads().at(-1)!.box, undefined, "Once it exists but is unmeasured, it gets full pixels")
  reopened.release()
  const between = {
    conversationId: "between",
    kind: "browser",
    operation: "click",
    target: "fixture:tab",
    status: "observed",
    updatedAt: Date.now(),
  } satisfies ControlPreview["activity"]
  previews.set("between", { activity: between, frame: null, paused: true })
  receiveControlActivity(between)
  cleanups.push(watchControlPreview("between"))
  await flush()
  const pausedReads = () => calls.filter((call) => call.id === "between" && call.watching).length
  const paused = pausedReads()
  mock.timers.tick(10_000)
  await flush()
  assert.equal(pausedReads(), paused, "A browser preview paused between turns makes zero polling calls")
  previews.set("between", { activity: { ...between, updatedAt: Date.now() }, frame: null })
  receiveControlActivity({ ...between, updatedAt: Date.now() })
  await flush()
  mock.timers.tick(1_000)
  await flush()
  assert.ok(pausedReads() >= paused + 2, "The agent acting again resumes it, and a live browser preview keeps reading")
  // A streaming preview: each read names the frame it holds, and the next goes out as soon as one answers.
  const streamed = (id: string, sequence: number) => ({
    id, capturedAt: Date.now(), publishedAt: Date.now(), sequence,
    image: { mimeType: "image/jpeg" as const, bytes: new Uint8Array([0xff, 0xd8]) },
  })
  const live = { ...between, conversationId: "stream", status: "running" as const, updatedAt: Date.now() }
  const gate = () => {
    let resolve = () => {}
    const promise = new Promise<void>((done) => { resolve = done })
    streamGate = { promise, resolve }
    return streamGate
  }
  let open = gate()
  previews.set("stream", { activity: live, frame: streamed("f1", 1) })
  receiveControlActivity(live)
  cleanups.push(watchControlPreview("stream"))
  await flush()
  await flush()
  const streamReads = () => calls.filter((call) => call.id === "stream" && call.watching)
  assert.deepEqual(streamReads().map((call) => call.after), [undefined, "f1"],
    "A streamed frame's viewer reads again at once, naming the frame it holds")
  previews.set("stream", { activity: live, frame: streamed("f2", 2) })
  open.resolve()
  open = gate()
  await flush()
  await flush()
  assert.equal(controlPreviewStore.get().previews.stream?.frame?.id, "f2", "The held read brings the next frame")
  assert.deepEqual(streamReads().map((call) => call.after), [undefined, "f1", "f2"], "and the next read holds that one")
  // A tapped tab: frames come from the frame server, and the host's own reads no longer replace them.
  const { encodeFramePacket } = await import("@mako/control-runtime/preview-contracts")
  frameAnswers.push(encodeFramePacket({ index: 7, sequence: 3, capturedAt: Date.now(), publishedAt: Date.now(), jpeg: new Uint8Array([0xff, 0xd8, 9]) }), "none")
  const framedActivity = { ...live, conversationId: "framed" }
  previews.set("framed", { activity: framedActivity, frame: streamed("host-frame", 1), frames: { stream: "stream-framed", key: "k".repeat(24) } })
  receiveControlActivity(framedActivity)
  cleanups.push(watchControlPreview("framed"))
  for (let i = 0; i < 6; i++) await flush()
  assert.equal(controlPreviewStore.get().previews.framed?.frame?.id, "stream-framed#7", "The frame server's frame is shown")
  assert.deepEqual(frameReads.slice(0, 2), [{ stream: "stream-framed", after: -1 }, { stream: "stream-framed", after: 7 }],
    "and the next read asks for one newer than it")
  previews.set("framed", { activity: framedActivity, frame: streamed("host-frame-2", 2), frames: { stream: "stream-framed", key: "k".repeat(24) } })
  receiveControlActivity({ ...framedActivity, updatedAt: Date.now() + 1 })
  for (let i = 0; i < 4; i++) await flush()
  assert.equal(controlPreviewStore.get().previews.framed?.frame?.id, "stream-framed#7", "A host read doesn't put its older frame back")
  const firstSource = controlPreviewStore.get().previews.framed!
  const nextSource = { ...firstSource, frames: { stream: "stream-second", key: "k".repeat(24) }, frame: streamed("second", 1) }
  previews.set("framed", nextSource)
  receiveControlActivity({ ...framedActivity })
  await flush()
  const secondSource = controlPreviewStore.get().previews.framed!
  assert.equal(secondSource.frame?.id, "second")
  assert.notEqual(controlPreviewKey(firstSource), controlPreviewKey(secondSource), "A same-title stream gets a fresh canvas")
  assert.equal(controlPreviewKey(secondSource), controlPreviewKey({ ...secondSource, frame: streamed("third", 2) }),
    "The next picture of that stream keeps the canvas")
  framesEnd()
  // A host from before held reads answers at once with the frame the viewer has: no loop, its events and the timer pace it.
  previews.set("unheld", { activity: { ...live, conversationId: "unheld" }, frame: streamed("u1", 1) })
  receiveControlActivity({ ...live, conversationId: "unheld" })
  cleanups.push(watchControlPreview("unheld"))
  for (let i = 0; i < 5; i++) await flush()
  const unheld = calls.filter((call) => call.id === "unheld" && call.watching).length
  assert.equal(unheld, 2, "An unchanged frame answered at once is not read again in a loop")
  const cloud = { activity: { ...live, conversationId: "cloud" }, video: true, frame: null } satisfies ControlPreview
  previews.set("cloud", cloud)
  receiveControlActivity(cloud.activity)
  cleanups.push(watchControlPreview("cloud"))
  await flush()
  const changed = { ...cloud.activity, target: "other" }
  previews.set("cloud", { ...cloud, activity: changed })
  receiveControlActivity(changed)
  await flush()
  assert.notEqual(controlPreviewKey(controlPreviewStore.get().previews.cloud!), controlPreviewKey(cloud),
    "Different targets in one clock tick get different players")
  const received: number[] = []
  let resets = 0
  const watch = watchControlVideo("cloud", {
    box: () => undefined,
    packet: (packet) => { received.push(packet[0]!) },
    reset: () => { resets++ },
  })
  cleanups.push(watch.stop)
  const batch = (id: number) => encodeControlVideoBatch({ live: false, packets: [Uint8Array.of(id)] })
  watch.restart()
  videoReads[0]!.answer(batch(1))
  await flush()
  assert.deepEqual(received, [], "The old viewer cannot paint or pause its replacement")
  assert.equal(videoReads.length, 2)
  assert.notEqual(videoReads[0]!.viewer, videoReads[1]!.viewer)
  videoReads[1]!.answer(batch(2))
  await flush()
  assert.deepEqual(received, [2])
  receiveControlActivity({ ...changed })
  await flush()
  visibility.hidden = true
  visibility.dispatchEvent(new Event("visibilitychange"))
  videoReads[2]!.answer(batch(3))
  await flush()
  assert.deepEqual(received, [2], "An outstanding answer cannot paint a hidden document")
  assert.equal(videoReads.length, 3)
  visibility.hidden = false
  visibility.dispatchEvent(new Event("visibilitychange"))
  await flush()
  assert.notEqual(videoReads[2]!.viewer, videoReads[3]!.viewer)
  assert.equal(resets, 2, "Both a decoder restart and hiding a live viewer retire pending output")
  videoReads[3]!.answer(encodeControlVideoBatch({ live: true, packets: [Uint8Array.of(4)] }))
  await flush()
  receiveControlActivity(cloud.activity)
  videoReads[4]!.answer(batch(5))
  await flush()
  assert.deepEqual(received, [2, 4], "A switched target cannot finish a read for the previous canvas")
  assert.equal(resets, 3)
  assert.equal(videoReads.length, 5, "The old canvas never reads from the new target")
  watch.stop()
  const cancel = watchControlVideo("cancel", {
    box: () => undefined,
    packet: () => assert.fail("A stopped viewer received a packet"),
    reset: () => assert.fail("A stopped viewer was reset"),
  })
  cancel.stop()
  videoReads[5]!.answer(encodeControlVideoBatch({ live: true, packets: [] }))
  await flush()
  assert.equal(videoReads.length, 6, "Cancellation stops retries after an empty live batch")

  const a = { ...live, conversationId: "lifetime", sourceId: crypto.randomUUID() }
  const b = { ...a, sourceId: crypto.randomUUID() }
  const again = { ...a, sourceId: crypto.randomUUID() }
  const first = { activity: a, video: true, frame: null } satisfies ControlPreview
  const last = { ...first, activity: again }
  assert.notEqual(controlPreviewKey(first), controlPreviewKey(last))
  previews.set("lifetime", first)
  receiveControlActivity(a)
  cleanups.push(watchControlPreview("lifetime"))
  await flush()
  const old = Promise.withResolvers<ControlPreview>()
  replyGate = old.promise
  receiveControlActivity({ ...a })
  const invalid = watchControlVideo("lifetime", {
    box: () => undefined,
    packet: () => assert.fail("Old video reached another lifetime"),
    reset: () => { resets++ },
  })
  const reconnect = videoReads.at(-1)!
  const connected = resets
  reconnect.answer(encodeControlVideoBatch({ live: true, reset: true, packets: [] }))
  await flush()
  assert.equal(resets, connected + 1, "A lost media watch retires an outstanding decode on the same target")
  const pending = videoReads.at(-1)!
  assert.equal(pending.sourceId, a.sourceId)
  const resetAt = resets
  receiveControlActivity(b)
  assert.deepEqual(controlPreviewStore.get().previews.lifetime, { activity: b, frame: null, video: true })
  assert.equal(resets, resetAt + 1)
  receiveControlActivity(again)
  previews.set("lifetime", last)
  assert.deepEqual(controlPreviewStore.get().previews.lifetime, last)
  const seen: string[] = []
  const stopObserving = controlPreviewStore.subscribe(() => {
    const shown = controlPreviewStore.get().previews.lifetime
    if (shown?.activity.sourceId) seen.push(shown.activity.sourceId)
  })
  replyGate = undefined
  old.resolve({ ...first, frame: streamed("delayed", 1) })
  pending.answer(batch(9))
  await flush()
  stopObserving()
  invalid.stop()
  assert.deepEqual(controlPreviewStore.get().previews.lifetime, last)
  assert.ok(seen.every(id => id === again.sourceId), "No transient old frame on A to B to A, including while the old read completes")
  const firstWindow = await controlPreviewStream("lifetime", a.sourceId)
  const secondWindow = await controlPreviewStream("lifetime", again.sourceId)
  assert.ok(firstWindow && secondWindow && firstWindow.stream !== secondWindow.stream, "A reused native handle gets a new capture")
  firstWindow.release()
  secondWindow.release()
  const { controlPointerTrail, receiveControlPointer } = await import("../src/state/control-pointer.js")
  const point = { conversationId: "lifetime", width: 160, height: 100, at: Date.now(), x: 8, y: 4, pressed: false, glideMs: 0 }
  receiveControlPointer({ ...point, sourceId: a.sourceId })
  assert.equal(controlPointerTrail("lifetime", again.sourceId), undefined)
  receiveControlPointer({ ...point, sourceId: again.sourceId })
  assert.equal(controlPointerTrail("lifetime", again.sourceId)?.samples.length, 1)

  const accepted: number[] = []
  const switched = watchControlVideo("lifetime", {
    box: () => undefined,
    packet(bytes) {
      accepted.push(bytes[0]!)
      previews.set("lifetime", first)
      receiveControlActivity(a)
    },
    reset() {},
  })
  videoReads.at(-1)!.answer(encodeControlVideoBatch({ live: true, packets: [Uint8Array.of(11), Uint8Array.of(12)] }))
  await flush()
  switched.stop()
  assert.deepEqual(accepted, [11], "The rest of a batch belongs to the lifetime that asked for it")

  // Hold the reply across a same-target resume. Activity can arrive before the watcher has a waiter to wake.
  const resumed = { ...changed, conversationId: "resume" }
  receiveControlActivity(resumed)
  const firstRead = videoReads.length
  const resumeReads = () => videoReads.slice(firstRead)
  const finalFrames: number[] = []
  const resuming = watchControlVideo("resume", {
    box: () => undefined,
    packet: (packet) => { finalFrames.push(packet[0]!) },
    reset: () => assert.fail("A resume on the same target must keep its decoder"),
  })
  cleanups.push(resuming.stop)
  const sameTarget = () => receiveControlActivity({ ...resumed })
  const empty = (live: boolean) => encodeControlVideoBatch({ live, packets: [] })
  resumeReads()[0]!.answer(batch(6))
  sameTarget()
  sameTarget()
  await flush()
  assert.deepEqual(finalFrames, [6], "A late pause still carries its final picture exactly once")
  assert.equal(resumeReads().length, 2, "Activity during the paused read resumes once without another wake")
  resumeReads()[1]!.answer(batch(7))
  await flush()
  mock.timers.tick(10_000)
  await flush()
  assert.equal(resumeReads().length, 2, "A current pause still sleeps without polling")
  sameTarget()
  await flush()
  assert.equal(resumeReads().length, 3)
  sameTarget()
  resumeReads()[2]!.answer(empty(true))
  await flush()
  assert.equal(resumeReads().length, 4, "A full viewer list and a simultaneous nudge cause just one retry")
  sameTarget()
  resumeReads()[3]!.answer(empty(false))
  await flush()
  assert.equal(resumeReads().length, 5, "A pause in transit from a capacity wait cannot hide a resume")
  assert.equal(new Set(resumeReads().map((read) => read.viewer)).size, 1)
  assert.deepEqual(finalFrames, [6, 7])
  sameTarget()
  resuming.stop()
  resumeReads()[4]!.answer(batch(8))
  await flush()
  assert.equal(resumeReads().length, 5, "Stop still wins over a pending resume")
  assert.deepEqual(finalFrames, [6, 7])

  // A yield inside one batch must not outlive the viewer or read past the player.
  const heldPackets: number[] = []
  const heldBatch = encodeControlVideoBatch({ live: true, packets: [9, 10].map((id) => Uint8Array.of(id)) })
  const start = videoReads.length
  let unblock = () => {}
  const slow = watchControlVideo("paced", {
    box: () => undefined,
    packet(bytes) {
      heldPackets.push(bytes[0]!)
      if (bytes[0] === 9) return new Promise<void>((resolve) => { unblock = resolve })
    },
    reset() { unblock() },
  })
  cleanups.push(slow.stop)
  videoReads[start]!.answer(heldBatch)
  await flush()
  assert.deepEqual(heldPackets, [9])
  assert.equal(videoReads.length, start + 1, "The player paces only its own next packet and read")
  unblock()
  await flush()
  assert.deepEqual(heldPackets, [9, 10])
  videoReads[start + 1]!.answer(heldBatch)
  await flush()
  visibility.hidden = true
  visibility.dispatchEvent(new Event("visibilitychange"))
  await flush()
  assert.deepEqual(heldPackets, [9, 10, 9], "A hidden viewer drops the rest of the held batch")
  assert.equal(videoReads.length, start + 2)
  visibility.hidden = false
  visibility.dispatchEvent(new Event("visibilitychange"))
  await flush()
  assert.notEqual(videoReads[start + 2]!.viewer, videoReads[start + 1]!.viewer)
  videoReads[start + 2]!.answer(heldBatch)
  await flush()
  slow.stop()
  unblock()
  await flush()
  assert.deepEqual(heldPackets, [9, 10, 9, 9])
  assert.equal(videoReads.length, start + 3, "A stopped player cannot read again after its last yield")
  const ending = { ...changed, conversationId: "ending" }
  receiveControlActivity(ending)
  controlPreviewStore.set({ previews: { ...controlPreviewStore.get().previews, ending: { activity: ending, video: true, frame: null } } })
  const lastPackets: number[] = []
  const lastReads = videoReads.length
  let retired = 0
  const endingWatch = watchControlVideo("ending", {
    box: () => undefined,
    packet(bytes) {
      lastPackets.push(bytes[0]!)
      if (bytes[0] === 11) return new Promise<void>((resolve) => { unblock = resolve })
    },
    reset() { retired++; unblock() },
  })
  cleanups.push(endingWatch.stop)
  const lastBatch = encodeControlVideoBatch({ live: false, packets: [11, 12].map((id) => Uint8Array.of(id)) })
  videoReads[lastReads]!.answer(lastBatch)
  await flush()
  visibility.hidden = true
  visibility.dispatchEvent(new Event("visibilitychange"))
  assert.equal(retired, 0, "A pause already arrived, even while the player is catching up")
  visibility.hidden = false
  visibility.dispatchEvent(new Event("visibilitychange"))
  unblock()
  await flush()
  assert.deepEqual(lastPackets, [11, 12])
  assert.equal(videoReads.length, lastReads + 1, "Draining the last picture does not resume the reader")
  receiveControlActivity({ ...ending })
  await flush()
  assert.equal(videoReads[lastReads + 1]!.viewer, videoReads[lastReads]!.viewer)
  videoReads[lastReads + 1]!.answer(lastBatch)
  await flush()
  receiveControlActivity({ ...ending, target: "replacement" })
  await flush()
  assert.equal(retired, 1, "Switching targets retires even a paused decoder")
  assert.deepEqual(lastPackets, [11, 12, 11], "The old viewer drops the rest of its final batch")
  assert.equal(videoReads.length, lastReads + 2)
  endingWatch.stop()
  open.resolve()
  visibility.hidden = true
  visibility.dispatchEvent(new Event("visibilitychange"))
  await flush()
  const hiddenCalls = calls.length
  mock.timers.tick(10_000)
  await flush()
  assert.equal(
    calls.length,
    hiddenCalls,
    "Hidden documents make zero polling calls"
  )
  console.log(
    "Preview state: independent tasks, consumer cleanup, idle shutdown, event wakeup, viewer-sized reads, held streaming reads, frame server reads and zero hidden polling passed"
  )
} finally {
  for (const cleanup of cleanups) cleanup()
  mock.timers.reset()
  for (const [key, descriptor] of [
    ["window", priorWindow],
    ["document", priorDocument],
    ["navigator", priorNavigator],
  ] as const) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
}
