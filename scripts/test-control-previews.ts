import assert from "node:assert/strict"
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises"
import { mock } from "node:test"
import sharp from "sharp"
import { BrowserService, type BrowserFrame } from "@mako/control-runtime/browser"
import {
  BrowserCommandSchema,
  BrowserTargetSchema,
  type ControlImage,
  type ControlPreview,
} from "@mako/control-runtime/contracts"
import { ControlPreviews, previewThumbnail } from "@mako/host/control/previews"
import { ComputerObservationClient } from "../packages/control-runtime/src/computer-observation-client.js"
import { startControlService } from "@mako/host/control/service"
import { browserFixture } from "./browser-control-fixture.js"

const fixture = await browserFixture()
const browser = new BrowserService([fixture.definition])
let events = 0
const previews = new ControlPreviews(
  browser,
  async (image) => image,
  () => {
    events++
  }
)
const run = (input: Parameters<typeof BrowserCommandSchema.parse>[0]) =>
  browser.execute(
    "task",
    BrowserCommandSchema.parse(input),
    AbortSignal.timeout(1000)
  )
try {
  await run({ action: "connect", browser: "fixture" })
  const target = BrowserTargetSchema.parse(
    await run({ action: "open", browser: "fixture" })
  )
  const activity = {
    conversationId: "task",
    kind: "browser",
    operation: "observe",
    target: "fixture:tab",
    status: "observed",
  } satisfies Parameters<typeof previews.observe>[0]
  for (let index = 0; index < 100; index++) previews.observe(activity)
  previews.browserTarget("task", target, () => {})
  assert.equal(
    fixture.calls.filter((call) => call.method === "Page.captureScreenshot")
      .length,
    0,
    "Hidden previews do not capture"
  )
  assert.equal(previews.read("other", true), null)
  previews.read("task", true)
  for (
    let i = 0;
    i < 100 && !fixture.calls.some((c) => c.method === "Page.startScreencast");
    i++
  )
    await delay(5)
  const session = fixture.sessionFor(target.tab)!
  const sourceAt = Date.now() - 1500
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII="
  const emit = (data = png, at = sourceAt) =>
    fixture.emit(session, "Page.screencastFrame", {
      sessionId: 1,
      data,
      metadata: {
        deviceWidth: 1600,
        deviceHeight: 1000,
        pageScaleFactor: 1,
        offsetTop: 0,
        timestamp: at / 1000,
      },
    })
  emit()
  for (let i = 0; i < 100 && !previews.read("task", true)?.frame; i++)
    await delay(5)
  assert.ok(previews.read("task", true)?.frame)
  assert.ok(Math.abs(previews.read("task", true)!.frame!.capturedAt - sourceAt) < 1)
  assert.ok(previews.read("task", true)!.frame!.publishedAt! > sourceAt,
    "Delayed source frames must not receive fresh capture timestamps")
  assert.equal(
    fixture.calls.filter((c) => c.method === "Page.captureScreenshot").length,
    0,
    "Preview never takes still screenshots"
  )
  assert.equal(
    fixture.calls.filter((c) => c.method === "Page.startScreencast").length,
    1,
    "Polling shares one stream"
  )
  await delay(260)
  assert.equal(
    events,
    2,
    "One frame notification plus one coalesced activity burst"
  )
  const before = previews.read("task", true)?.frame?.id
  previews.browserTarget("task", { ...target }, () => {})
  previews.read("task", true, "overlay")
  previews.read("task", false, "panel")
  emit()
  await delay(50)
  assert.notEqual(
    previews.read("task", true, "overlay")?.frame?.id,
    before,
    "Repeated target binding must keep delivering frames"
  )
  assert.equal(
    fixture.calls.filter((c) => c.method === "Page.stopScreencast").length,
    0,
    "Closing one consumer preserves the other"
  )
  previews.read("task", true, "desktop", "renderer:7")
  assert.deepEqual(previews.viewers("task", "local"), { own: 1, others: 1, capturing: true },
    "Another client's viewer of the same task is reported as someone else's")
  assert.deepEqual(previews.viewers("task", "renderer:7"), { own: 1, others: 1, capturing: true })
  previews.read("task", false, "desktop", "renderer:7")
  assert.deepEqual(previews.viewers("task", "local"), { own: 1, others: 0, capturing: true })
  assert.deepEqual(previews.viewers("other", "local"), { own: 0, others: 0, capturing: false })
  emit(Buffer.concat([Buffer.from(png, "base64"), Buffer.alloc(2 * 1024 * 1024)]).toString("base64"))
  await delay(50)
  assert.throws(() => previews.read("task", true, "overlay"), /size limit/,
    "Oversized frames report unavailable instead of silently resizing or pretending to stay live")
  assert.doesNotThrow(() => previews.read("task", false, "panel"), "A refused read cannot prevent watcher release")
  emit()
  await delay(50)
  assert.ok(previews.read("task", true, "overlay")?.frame, "Valid source frames resume delivery")
  const counted = previews.read("task", true, "overlay")!.frame!.sequence!
  const slot = 1000 / 60, base = (Math.floor(sourceAt / slot) + 10) * slot
  for (let i = 1; i <= 5; i++) emit(png, base + i * 20)
  await delay(50)
  assert.equal(previews.read("task", true, "overlay")?.frame?.sequence, counted + 5,
    "The host numbers every source frame, including those its 60 fps pace coalesces")
  for (const offset of [205, 208, 212]) emit(png, base + offset)
  await delay(50)
  assert.equal(previews.read("task", true, "overlay")?.frame?.sequence, counted + 6,
    "Frames within one 60 fps slot count once, so a faster source is not a shortfall")
  const shown = previews.read("task", true, "overlay")?.frame?.id
  previews.observe({ ...activity, kind: "computer", operation: "exec", target: "Selected application", status: "error" })
  previews.observe({ ...activity, operation: "open", target: "fixture", status: "running" }, undefined, false)
  previews.observe({ ...activity, operation: "click", status: "error" })
  const over = previews.read("task", true, "overlay")
  assert.deepEqual([over?.frame?.id, over?.activity.kind, over?.activity.target, over?.activity.status], [shown, "browser", "fixture:tab", "error"],
    "A failed program, a failed call and a call that names no tab report over the picture instead of blanking it")
  assert.deepEqual(previews.viewers("task", "local"), { own: 1, others: 0, capturing: true }, "and keep the live stream")
  assert.equal(fixture.calls.filter((c) => c.method === "Page.stopScreencast").length, 0)
  let turn = true
  previews.browserTarget("task", target, () => {
    if (!turn) throw new Error("This provider no longer owns an active turn in this conversation")
  })
  turn = false
  const between = previews.read("task", true, "overlay")
  assert.deepEqual([between?.paused, between?.frame?.id], [true, shown], "Between turns the card keeps its last picture")
  assert.equal(previews.viewers("task", "local").capturing, false, "and streams nothing")
  turn = true
  previews.observe({ ...activity, operation: "click", status: "running" })
  const resumed = previews.read("task", true, "overlay")
  assert.deepEqual([resumed?.paused, resumed?.frame?.id], [undefined, shown], "The next turn's call on that tab resumes over the same picture")
  assert.equal(previews.viewers("task", "local").capturing, true, "and streams again")
  previews.read("task", false, "overlay")
  for (let i = 0; i < 100 && previews.viewers("task", "local").capturing; i++) await delay(5)
  assert.deepEqual(previews.viewers("task", "local"), { own: 0, others: 0, capturing: false },
    "The last viewer leaving stops the stream")
  previews.observe({
    ...activity,
    kind: "computer",
    target: "different-window",
  })
  assert.equal(previews.read("task", false)?.frame, null, "A window never inherits a tab's picture")
  let authorized = true
  previews.computerTarget("task", { pid: 42, windowId: 70 }, () => {
    if (!authorized) throw new Error("Binding closed")
  })
  assert.deepEqual(previews.nativeWindow("task"), { pid: 42, windowId: 70 })
  assert.equal(
    previews.nativeWindow("other"),
    null,
    "Native sources are task scoped"
  )
  previews.observe({ ...activity, kind: "computer", target: "different-window" }, { mimeType: "image/png", data: png })
  await settle()
  const nativeShown = previews.read("task", true)?.frame
  assert.ok(nativeShown)
  assert.notEqual(nativeShown.id, shown)
  const now = Date.now()
  const clock = mock.method(Date, "now", () => now + 6_000)
  assert.equal(
    previews.read("task", true)?.window,
    undefined,
    "Idle native previews release the video source"
  )
  clock.mock.restore()
  authorized = false
  assert.throws(() => previews.nativeWindow("task"), /Binding closed/)
  const idle = previews.read("task", true)
  assert.deepEqual([idle?.paused, idle?.window, idle?.frame?.id], [true, undefined, nativeShown.id],
    "Between turns a native preview keeps its picture and releases live video")
  const ends = events
  previews.revoked("task", "binding")
  assert.equal(previews.read("task", true), null, "The end of its Local Control grant ends the card")
  await delay(300)
  assert.equal(events, ends + 1, "and tells viewers at once")

  const closing = new ControlPreviews(browser, async (image) => image, () => {})
  closing.observe(activity)
  closing.browserTarget("task", target, () => {}, "binding-a")
  closing.closed("task", { browser: target.browser, tab: "another-tab" })
  closing.revoked("task", "binding-b")
  assert.ok(closing.read("task", false), "Closing another tab or another binding's grant keeps the card")
  closing.closed("task", target)
  assert.equal(closing.read("task", false), null, "Closing the tab it shows ends the card")
  closing.observe(activity)
  closing.browserTarget("task", target, () => {}, "binding-a")
  closing.revoked("task", "binding-a")
  assert.equal(closing.read("task", false), null, "The grant of the binding it shows ends the card")
  closing.close()

  // Two sources with the same label and dimensions. Hold A's last thumbnail until B is bound.
  const solid = (background: string) => sharp({ create: { width: 160, height: 100, channels: 3, background } }).jpeg().toBuffer()
  const red = await solid("#ef1820"), blue = await solid("#1840ef")
  const jpegImage = (bytes: Buffer): ControlImage => ({ mimeType: "image/jpeg", data: bytes.toString("base64") })
  for (const [change, nextTarget, owner] of [
    ["tab", { ...target, tab: "other" }, "task"],
    ["browser", { ...target, browser: "other" }, "task"],
    ["connection", { ...target, generation: "other" }, "task"],
    ["lease", { ...target, lease: "other" }, "task"],
    ["owner", target, "other"],
  ] as const) {
    const streams: Array<(frame: BrowserFrame) => void> = []
    const late = Promise.withResolvers<ControlImage>()
    const tabs = new ControlPreviews({
      previewStream: async (_owner, _target, _authorize, frame) => {
        streams.push(frame)
        return async () => {}
      },
      previewResized: async () => {},
      previewPoster: async () => { throw new Error("no poster") },
    }, () => late.promise, () => {})
    const card = () => tabs.read("task", true, "card", "local", undefined, true)
    const frame = (bytes: BrowserFrame["bytes"]): BrowserFrame => ({
      bytes, width: 160, height: 100, viewportWidth: 160, viewportHeight: 100, pageScaleFactor: 1, offsetTop: 0, capturedAt: Date.now(),
    })
    mock.timers.enable({ apis: ["setTimeout"] })
    tabs.observe(activity)
    tabs.browserTarget("task", target, () => {})
    card()
    await settle()
    streams[0](frame(red))
    tabs.observe(activity, jpegImage(red))
    const lifetime = card()?.activity.sourceId
    assert.ok(lifetime)
    const source = card()?.pickSource
    assert.ok(source)
    const pick = tabs.browserTab("task", source)
    assert.ok(pick)
    const first = card()?.frame
    assert.ok(first)
    assert.deepEqual(first.image.bytes, red)
    const waiting = tabs.next("task", "card", first.id).then(card)
    tabs.browserTarget("task", nextTarget, () => {}, owner)
    assert.equal(pick.signal.aborted, true, `A pick ends on a new ${change}`)
    assert.equal(tabs.browserTab("task", source), null)
    assert.notEqual(card()?.pickSource, source)
    assert.notEqual(card()?.activity.sourceId, lifetime)
    const answer = await Promise.race([waiting, settle()])
    assert.ok(answer, "The switch must wake a held reader")
    assert.equal(answer.frame, null, `A held read cannot carry A across a new ${change}`)
    streams[0](frame(red))
    late.resolve(jpegImage(red))
    await settle()
    const fresh = tabs.look("task", true, "fresh")
    mock.timers.tick(500)
    assert.equal((await fresh)?.frame, null, `No fallback to A or its late snapshot on a new ${change}`)
    const next = tabs.look("task", true, "fresh")
    streams[1](frame(blue))
    mock.timers.tick(17)
    assert.deepEqual((await next)?.frame?.image.bytes, blue, `The new ${change} supplies its own frame`)
    const middle = card()?.activity.sourceId
    tabs.browserTarget("task", target, () => {})
    const returned = card()?.activity.sourceId
    assert.ok(returned && returned !== lifetime && returned !== middle, "A second visit has a distinct lifetime")
    streams[0](frame(red))
    streams[1](frame(blue))
    mock.timers.tick(17)
    assert.equal(card()?.frame, null, "Reused handles cannot revive either retired stream")
    tabs.closed("task", { ...target, lease: "retired" })
    assert.ok(tabs.isCurrent("task", returned))
    tabs.close()
    mock.timers.reset()
  }

  // The window server can reuse both handles. A new grant to the same binding starts from no pixels.
  const delayed = Promise.withResolvers<ControlImage>()
  const grants = new ControlPreviews(browser, () => delayed.promise, () => {})
  const handle = { pid: 42, windowId: 70 }
  const showWindow = (session: symbol, image?: ControlImage) => {
    const id = grants.observe({ ...activity, kind: "computer" }, image, { window: handle, owner: "task", session })
    grants.computerTarget("task", handle, () => {}, "task", session)
    return id
  }
  const grant = Symbol()
  const original = showWindow(grant, jpegImage(red))
  assert.equal(showWindow(grant), original)
  const renamed = grants.observe({ ...activity, kind: "computer", target: "Renamed" }, undefined, {
    window: handle, owner: "task", session: grant,
  })
  assert.equal(renamed, original, "A title change leaves the same lifetime in place")
  const replacement = showWindow(Symbol())
  assert.notEqual(original, replacement)
  delayed.resolve(jpegImage(red))
  await settle()
  assert.equal(grants.read("task", true)?.frame, null)
  assert.equal(grants.isCurrent("other", replacement), false)
  grants.revoked("task", "task")
  assert.notEqual(showWindow(grant), original)
  grants.close()

  // Hold the event loop across three submissions so only the first and last reach the host.
  const visits = new ControlPreviews(browser, async image => image, () => {})
  const service = await startControlService(new BrowserService([]), () => {}, visits)
  const access = service.mint("visit", "task")
  const client = new ComputerObservationClient({ MAKO_CONTROL_URL: access.url, MAKO_CONTROL_TOKEN: access.token })
  try {
    const a = { operation: "observe", target: "Window", status: "running" as const, window: handle }
    const original = client.submit(a)
    assert.ok(original)
    client.submit({ ...a, window: { ...handle, windowId: 71 } })
    const again = client.submit(a)
    assert.ok(again && again !== original)
    assert.equal(client.submit({ ...a, image: jpegImage(red) }, original), undefined)
    assert.equal(client.submit({ ...a, image: jpegImage(blue) }, again), again)
    for (let i = 0; i < 100 && !visits.read("visit", false)?.frame; i++) await delay(10)
    assert.deepEqual(visits.read("visit", false)?.frame?.image.bytes, blue)
    assert.notEqual(visits.sourceId("visit"), again, "The host only exposes its own opaque id")
  } finally {
    client.close()
    service.close()
  }

  // A held read: the viewer names the frame it has and the host answers with the next, with no event per frame.
  let heldEvents = 0
  const held = new ControlPreviews(browser, async (image) => image, () => { heldEvents++ })
  held.observe({ ...activity, conversationId: "held" })
  held.browserTarget("held", target, () => {}, "task")
  const starts = fixture.calls.filter((c) => c.method === "Page.startScreencast").length
  held.read("held", true, "card", "local", undefined, true)
  for (let i = 0; i < 100 && fixture.calls.filter((c) => c.method === "Page.startScreencast").length === starts; i++) await delay(5)
  emit(png, Date.now())
  for (let i = 0; i < 100 && !held.read("held", true, "card", "local", undefined, true)?.frame; i++) await delay(5)
  // The stream's cached frame and the one sent above have both arrived, and the activity's burst has gone out.
  await delay(300)
  const first = held.read("held", true, "card", "local", undefined, true)!.frame!.id
  const quiet = heldEvents
  let answeredAt = 0
  const waiting = held.next("held", "card", first).then(() => { answeredAt = performance.now() })
  await delay(40)
  assert.equal(answeredAt, 0, "A read holding the newest frame waits for the next")
  const sentAt = performance.now()
  emit(png, Date.now())
  await waiting
  assert.ok(answeredAt - sentAt < 50, `and answers once it comes (${Math.round(answeredAt - sentAt)} ms)`)
  assert.notEqual(held.read("held", true, "card", "local", undefined, true)?.frame?.id, first)
  assert.equal(heldEvents, quiet, "Only held watchers: no event per frame")
  const second = held.read("held", true, "card", "local", undefined, true)!.frame!.id
  const stillAt = performance.now()
  await held.next("held", "card", second, 120)
  assert.ok(performance.now() - stillAt >= 110, "A still page answers when the wait runs out")
  await held.next("held", "card", `${second}:576x324`, 1)
  const scaledAt = performance.now()
  await held.next("held", "other-watcher", second)
  assert.ok(performance.now() - scaledAt < 20, "A watcher not yet watching is answered at once")
  held.read("held", true, "old-desktop")
  emit(png, Date.now())
  await delay(50)
  assert.equal(heldEvents, quiet + 1, "A watcher that still reads on events gets one per frame")
  const stopping = held.next("held", "card", held.read("held", true, "card", "local", undefined, true)!.frame!.id)
  const stoppedAt = performance.now()
  held.revoked("held", "task")
  await stopping
  assert.ok(performance.now() - stoppedAt < 20, "A preview that ends answers its held reads at once")
  held.close()

  // A tab whose transport sends its frames to the frame server too: windows are told the stream and read it there.
  const tapsClosed: string[] = [], untapped: string[] = []
  let tapEvents = 0
  const tapping = new ControlPreviews({
    previewStream: browser.previewStream.bind(browser),
    previewResized: browser.previewResized.bind(browser),
    previewPoster: browser.previewPoster.bind(browser),
    previewTap: async () => true,
    previewUntap: async (_owner, _target, stream) => { untapped.push(stream) },
  }, async (image) => image, () => { tapEvents++ }, {
    frames: {
      open: async () => ({ stream: "stream-tapped", inKey: "i".repeat(24), outKey: "o".repeat(24), socket: "/frames.sock" }),
      close: (stream) => { tapsClosed.push(stream) },
    },
  })
  tapping.observe({ ...activity, conversationId: "tapped" })
  tapping.browserTarget("tapped", target, () => {}, "task")
  tapping.read("tapped", true, "card", "local", undefined, true)
  for (let i = 0; i < 100; i++) {
    const seen = tapping.read("tapped", true, "card", "local", undefined, true)
    if (seen?.frames && seen.frame) break
    emit(png, Date.now())
    await delay(5)
  }
  const tappedRead = tapping.read("tapped", true, "card", "local", undefined, true)
  assert.deepEqual(tappedRead?.frames, { stream: "stream-tapped", key: "o".repeat(24) }, "A read names the stream and its read key")
  const tappedFrame = tappedRead!.frame!.id
  const tappedAt = performance.now()
  const tappedWait = tapping.next("tapped", "card", tappedFrame, 150)
  emit(png, Date.now() + 100)
  await tappedWait
  assert.ok(performance.now() - tappedAt >= 140, "and its held read waits for the activity, not for frames the window takes elsewhere")
  const eventsBefore = tapEvents
  emit(png, Date.now() + 200)
  await delay(50)
  assert.equal(tapEvents, eventsBefore, "with no event per frame")
  tapping.revoked("tapped", "task")
  assert.deepEqual([tapsClosed, untapped], [["stream-tapped"], ["stream-tapped"]], "Its grant ending ends the stream at once and stops the tap")
  tapping.close()

  // A tab the frame server casts itself (a browser reached over its debugging port): sized to its viewers, and when the
  // cast is lost, the windows go back to this thread's reads, whose held reads wait for frames again.
  const castsClosed: string[] = [], resized: Array<{ width: number; height: number } | undefined> = []
  let castBox: (() => { width: number; height: number } | undefined) | undefined
  let loseCast = () => {}
  const casting = new ControlPreviews({
    previewStream: browser.previewStream.bind(browser),
    previewResized: browser.previewResized.bind(browser),
    previewPoster: browser.previewPoster.bind(browser),
    previewTap: async (_owner, _target, _authorize, sink) => {
      assert.ok(sink.cast, "A frame server that casts offers it to the browser")
      sink.cast({ endpoint: "ws://127.0.0.1:9/devtools/browser/x", targetId: target.tab })
      return true
    },
    previewUntap: async () => {},
  }, async (image) => image, () => {}, {
    frames: {
      open: async () => ({ stream: "stream-cast", inKey: "i".repeat(24), outKey: "o".repeat(24), socket: "/frames.sock" }),
      close: (stream) => { castsClosed.push(stream) },
      cast: (_stream, _source, box, lost) => {
        castBox = box
        loseCast = lost
        return { start: async () => true, pause: async () => {}, end: async () => {} }
      },
      resize: (_stream, box) => { resized.push(box) },
    },
  })
  casting.observe({ ...activity, conversationId: "cast" })
  casting.browserTarget("cast", target, () => {}, "task")
  for (let i = 0; i < 100; i++) {
    const seen = casting.read("cast", true, "card", "local", { width: 288, height: 162 }, true)
    if (seen?.frames && seen.frame) break
    emit(png, Date.now())
    await delay(5)
  }
  assert.equal(casting.read("cast", true, "card", "local", { width: 288, height: 162 }, true)?.frames?.stream, "stream-cast")
  assert.deepEqual(castBox?.(), { width: 288, height: 162 }, "The cast starts at its viewers' box")
  // This side's own screencast of the tab, as last started.
  const ownScreencast = () => {
    const params = fixture.calls.filter((c) => c.method === "Page.startScreencast").at(-1)?.params
    return params && [params.maxWidth, params.maxHeight]
  }
  assert.deepEqual(ownScreencast(), [288, 162], "This side's own screencast never takes more than the viewers' box")
  casting.read("cast", true, "card", "local", { width: 576, height: 324 }, true)
  for (let i = 0; i < 40 && !resized.length; i++) await delay(10)
  assert.deepEqual(resized, [{ width: 576, height: 324 }], "and follows them")
  for (let i = 0; i < 40 && ownScreencast()?.[0] !== 320; i++) await delay(10)
  assert.deepEqual(ownScreencast(), [320, 320], "while this side's own screencast, which no window paints, stays a thumbnail")
  casting.read("cast", true, "full")
  for (let i = 0; i < 60 && ownScreencast()?.[0] !== 1920; i++) await delay(10)
  assert.deepEqual(ownScreencast(), [1920, 1080], "A boxless read still gets the full capture from the host")
  assert.deepEqual(castBox?.(), { width: 576, height: 324 }, "That read never expands the independent cast")
  casting.read("cast", true, "card", "local", { width: 640, height: 400 }, true)
  for (let i = 0; i < 60 && resized.at(-1)?.width !== 640; i++) await delay(10)
  assert.deepEqual(resized.at(-1), { width: 640, height: 400 }, "The card can resize during a full read")
  casting.read("cast", true, "second", "local", undefined, true)
  assert.equal(castBox?.(), undefined, "A window that has yet to measure still gets full pixels")
  casting.read("cast", false, "second")
  casting.read("cast", false, "full")
  casting.read("cast", true, "card", "local", { width: 576, height: 324 }, true)
  loseCast()
  for (let i = 0; i < 40 && ownScreencast()?.[0] !== 576; i++) await delay(10)
  assert.deepEqual(ownScreencast(), [576, 324], "A lost cast brings this side's screencast back to the viewers' box")
  assert.deepEqual(castsClosed, ["stream-cast"], "A lost cast ends its stream")
  const after = casting.read("cast", true, "card", "local", { width: 576, height: 324 }, true)
  assert.equal(after?.frames, undefined, "and reads stop naming it")
  const lostAt = performance.now()
  let answered = false
  const lostWait = casting.next("cast", "card", after!.frame!.id, 2_000).then(() => { answered = true })
  // The resize above restarts the tab's screencast; frames go on until one lands.
  for (let i = 0; i < 40 && !answered; i++) {
    emit(png, Date.now() + 300 + i * 20)
    await delay(25)
  }
  await lostWait
  assert.ok(performance.now() - lostAt < 1_000, "so a held read waits for this thread's next frame again")
  casting.close()

  // A desk page a window paints from its own desktop's capture: reads name the page; once every watcher paints it this
  // side's screencast steps back, so no frame crosses here, and comes back for a watcher that doesn't. The page is
  // offered only while the preview may stream, and its painters' held reads wait for the activity alone.
  {
    let subscribed = 0, unsubscribed = 0, allowed = true
    let deliver: ((frame: Parameters<Parameters<BrowserService["previewStream"]>[3]>[0]) => void) | undefined
    const desk = new ControlPreviews({
      previewStream: async (_owner, _target, authorize, frame) => {
        subscribed++
        deliver = (value) => { authorize(); frame(value) }
        return async () => { unsubscribed++ }
      },
      previewResized: async () => {},
      previewPoster: async () => { throw new Error("no poster") },
    }, async (image) => image, () => {}, { deskPage: (shown) => shown.tab })
    const box = { width: 288, height: 162 }
    desk.observe({ ...activity, conversationId: "desk" })
    desk.browserTarget("desk", target, () => { if (!allowed) throw new Error("paused") }, "task")
    desk.read("desk", true, "card", "local", box, true)
    for (let i = 0; i < 100 && !deliver; i++) await delay(5)
    deliver!({ bytes: Buffer.from(png, "base64"), width: 1, height: 1, viewportWidth: 1, viewportHeight: 1, pageScaleFactor: 1, offsetTop: 0, capturedAt: Date.now() })
    for (let i = 0; i < 100 && !desk.read("desk", true, "card", "local", box, true)?.frame; i++) await delay(5)
    const named = desk.read("desk", true, "card", "local", box, true)
    assert.equal(named?.page, target.tab, "A read names the desk page it shows")
    assert.equal(desk.page("desk"), target.tab, "which a desktop may capture now")
    assert.equal(subscribed, 1)
    await delay(10)
    desk.read("desk", true, "card", "local", box, true, target.tab)
    for (let i = 0; i < 100 && unsubscribed < 1; i++) await delay(5)
    assert.equal(unsubscribed, 1, "Once its only watcher paints the page itself, this side's screencast stops")
    desk.read("desk", true, "card", "local", box, true, "another-page")
    for (let i = 0; i < 100 && subscribed < 2; i++) await delay(5)
    assert.equal(subscribed, 2, "A watcher painting another page isn't painting this one")
    desk.read("desk", true, "card", "local", box, true, target.tab)
    for (let i = 0; i < 100 && unsubscribed < 2; i++) await delay(5)
    assert.equal(unsubscribed, 2)
    const quietAt = performance.now()
    await desk.next("desk", "card", "an-older-frame", 150)
    assert.ok(performance.now() - quietAt >= 140, "A painter's held read waits for the activity, whatever frame it names")
    desk.read("desk", true, "panel", "local", box, true)
    for (let i = 0; i < 100 && subscribed < 3; i++) await delay(5)
    assert.equal(subscribed, 3, "A watcher reading frames brings this side's screencast back")
    await delay(10)
    desk.read("desk", false, "panel")
    for (let i = 0; i < 100 && unsubscribed < 3; i++) await delay(5)
    assert.equal(unsubscribed, 3, "and its leaving steps it back again")
    allowed = false
    assert.equal(desk.page("desk"), null, "Between turns the page isn't offered")
    assert.equal(desk.read("desk", true, "card", "local", box, true, target.tab)?.page, undefined, "nor named")
    allowed = true
    desk.read("desk", true, "card", "local", box, true, target.tab)
    const waiting = desk.next("desk", "card", named!.frame!.id, 1_000)
    const endedAt = performance.now()
    desk.revoked("desk", "task")
    await waiting
    assert.ok(performance.now() - endedAt < 50, "Its grant ending answers a painter's held read at once")
    assert.equal(desk.page("desk"), null, "and the page is offered no more")
    desk.close()
  }

  // A still, hidden desk page changes while no preview streams it (its painters stepped this side's screencast back, or
  // every watcher left). When a preview starts on it again, the first frame it shows is the page now: the frame kept
  // from before is never handed out as current, a read waits for the restarted screencast's first frame instead.
  {
    let shownState = "before"
    let streams = 0
    const still = new ControlPreviews({
      previewStream: async (_owner, _target, authorize, frame) => {
        streams++
        // A screencast sends the page as it is shortly after it starts, and nothing more while the page is still.
        const first = setTimeout(() => {
          authorize()
          frame({ bytes: Buffer.from(shownState), width: 1, height: 1, viewportWidth: 1, viewportHeight: 1, pageScaleFactor: 1, offsetTop: 0, capturedAt: Date.now() })
        }, 30)
        return async () => clearTimeout(first)
      },
      previewResized: async () => {},
      previewPoster: async () => { throw new Error("no poster") },
    }, async (image) => image, () => {}, { deskPage: (shown) => shown.tab })
    const box = { width: 288, height: 162 }
    const shows = (preview: ControlPreview | null) => preview?.frame && Buffer.from(preview.frame.image.bytes).toString()
    still.observe({ ...activity, conversationId: "still" })
    still.browserTarget("still", target, () => {}, "task")
    assert.equal(shows(await still.look("still", true, "card", "local", box, true)), "before", "A first look waits for the page's first frame")
    still.read("still", true, "card", "local", box, true, target.tab)
    for (let i = 0; i < 100 && still.viewers("still", "local").capturing; i++) await delay(5)
    assert.equal(still.viewers("still", "local").capturing, false, "Its painter steps this side's screencast back")
    shownState = "after"
    assert.equal(shows(await still.look("still", true, "panel", "local", box, true)), "after",
      "A preview that starts again on the still page shows the page now, not the frame kept from before")
    assert.equal(streams, 2)
    // Every watcher leaves, the page changes, and one comes back: the same.
    still.read("still", false, "card")
    still.read("still", false, "panel")
    for (let i = 0; i < 100 && still.viewers("still", "local").capturing; i++) await delay(5)
    shownState = "later"
    assert.equal(shows(await still.look("still", true, "card", "local", box, true)), "later", "and so does one a window opens again")
    // Between turns the last view answers at once: there's no stream to wait for.
    still.revoked("still", "task")
    still.observe({ ...activity, conversationId: "paused" })
    let allowed = true
    still.browserTarget("paused", target, () => { if (!allowed) throw new Error("paused") }, "task")
    await still.look("paused", true, "card", "local", box, true)
    allowed = false
    const pausedAt = performance.now()
    const paused = await still.look("paused", true, "card", "local", box, true)
    assert.ok(paused?.paused && performance.now() - pausedAt < 50, "A paused preview's last view isn't held back")
    still.close()
  }

  for (let index = 0; index < 65; index++)
    previews.observe({ ...activity, conversationId: `task-${index}` })
  assert.equal(previews.read("task", false), null, "Retention is bounded")

  const noise = Buffer.alloc(1920 * 1080 * 3)
  for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24
  const jpeg = await sharp(noise, { raw: { width: 1920, height: 1080, channels: 3 } }).jpeg({ quality: 90 }).toBuffer()
  const full = {
    activity: { ...activity, updatedAt: Date.now() },
    frame: { id: "frame", image: { mimeType: "image/jpeg" as const, bytes: new Uint8Array(jpeg) }, capturedAt: 1, publishedAt: 2, sequence: 3 },
  }
  const dimensions = async (preview: ControlPreview) => {
    assert.ok(preview.frame)
    const { width, height } = await sharp(preview.frame.image.bytes).metadata()
    return [preview.frame.id, width, height]
  }
  const card = await previews.sized(full, { width: 576, height: 324 })
  assert.deepEqual(await dimensions(card), ["frame:576x324", 576, 324],
    "A 576-pixel viewer gets exactly the pixels it displays")
  assert.ok(card.frame)
  assert.ok(card.frame.image.bytes.byteLength < jpeg.byteLength / 3, "The scaled frame is a fraction of the capture's bytes")
  assert.deepEqual([card.frame.capturedAt, card.frame.publishedAt, card.frame.sequence, card.activity], [1, 2, 3, full.activity],
    "Scaling keeps the frame's timing, sequence and activity")
  assert.equal((await previews.sized(full, { width: 576, height: 324 })).frame?.image.bytes, card.frame.image.bytes,
    "Viewers of one frame share one scaling")
  assert.deepEqual(await dimensions(await previews.sized(full, { width: 576, height: 100 })), ["frame:178x100", 178, 100],
    "A wide, short viewer is fitted by height, as the viewer fits it")
  assert.deepEqual(await dimensions(await previews.sized(full, { width: 1200, height: 700 })), ["frame:1200x675", 1200, 675],
    "A larger viewer gets a larger frame under a new id")
  for (const box of [undefined, { width: 1700, height: 960 }, { width: 1920, height: 1080 }, { width: 4000, height: 3000 }, { width: 0, height: 324 }, { width: -1, height: -1 }])
    assert.equal(await previews.sized(full, box), full, `No box, one saving under an eighth, a covering box or an unmeasured one keeps full pixels: ${JSON.stringify(box)}`)
  const pngFrame = { ...full, frame: { ...full.frame, image: { mimeType: "image/png" as const, bytes: full.frame.image.bytes } } }
  assert.equal(await previews.sized(pngFrame, { width: 100, height: 100 }), pngFrame, "Only JPEG frames are rescaled")
  const corrupt = { ...full, frame: { ...full.frame, id: "corrupt", image: { mimeType: "image/jpeg" as const, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 4, 56, 7, 128, 3, 1, 0x11, 0]) } } }
  assert.equal(await previews.sized(corrupt, { width: 100, height: 100 }), corrupt, "A frame that cannot be scaled is sent as captured")
  assert.equal(full.frame.image.bytes.byteLength, jpeg.byteLength, "The retained capture stays full size")

  const computer = { conversationId: "native", kind: "computer" as const, operation: "observe", target: "app:1", status: "observed" as const }
  const snapshotFrame = async (from: ControlPreviews) => {
    for (let attempt = 0; attempt < 200 && !from.read("native", false)?.frame; attempt++) await delay(10)
    return from.read("native", false)?.frame ?? null
  }
  const snapshotPng = await sharp(noise, { raw: { width: 1920, height: 1080, channels: 3 } }).png().toBuffer()
  const native = new ControlPreviews(browser, previewThumbnail, () => {})
  native.observe(computer, { mimeType: "image/png", data: snapshotPng.toString("base64") })
  const nativeFrame = await snapshotFrame(native)
  assert.ok(nativeFrame, "A native snapshot becomes the preview's frame")
  const nativeSize = await sharp(nativeFrame.image.bytes).metadata()
  assert.deepEqual([nativeFrame.image.mimeType, nativeSize.format, nativeSize.width, nativeSize.height], ["image/jpeg", "jpeg", 1440, 810],
    "A native snapshot is kept as a JPEG at most 1440 pixels wide")
  native.close()

  const thumbnails: Array<(image: ControlImage | null) => void> = []
  const ordered = new ControlPreviews(browser, () => new Promise((resolve) => thumbnails.push(resolve)), () => {})
  const image = (data: string): ControlImage => ({ mimeType: "image/jpeg", data: Buffer.from(data).toString("base64") })
  ordered.observe(computer, image("older"))
  ordered.observe(computer, image("newer"))
  thumbnails[1]?.(image("newer"))
  thumbnails[0]?.(image("older"))
  const kept = await snapshotFrame(ordered)
  await settle()
  assert.equal(Buffer.from(kept?.image.bytes ?? []).toString(), "newer", "An older snapshot finishing late never replaces a newer one")
  ordered.observe({ ...computer, target: "app:2" }, image("first window"))
  ordered.observe({ ...computer, target: "app:3" })
  thumbnails[2]?.(image("first window"))
  await settle()
  assert.equal(ordered.read("native", false)?.frame, null, "Neither a retained nor a late picture follows a changed label")
  ordered.close()

  for (const window of [{ pid: 42, windowId: 8 }, { pid: 43, windowId: 7 }]) {
    const a = { pid: 42, windowId: 7 }
    const late = Promise.withResolvers<ControlImage>()
    const pending = jpegImage(red)
    const windows = new ControlPreviews(browser, (value) => value === pending ? late.promise : Promise.resolve(value), () => {})
    windows.observe(computer, jpegImage(red), { window: a })
    windows.computerTarget("native", a, () => {})
    await settle()
    const first = windows.read("native", true)
    assert.ok(first?.frame)
    assert.deepEqual(first.frame.image.bytes, red)
    windows.observe(computer, pending)
    windows.computerTarget("native", { ...a }, () => {})
    assert.equal(windows.read("native", true)?.frame?.id, first.frame.id)
    const waiting = windows.next("native", "panel", first.frame.id).then(() => windows.read("native", true))
    windows.computerTarget("native", window, () => {})
    const answer = await Promise.race([waiting, settle()])
    assert.ok(answer, "The new window wakes a held reader")
    assert.equal(answer.frame, null, "Changing either PID or window clears the held picture")
    late.resolve(pending)
    await settle()
    const fresh = await windows.look("native", true, "new")
    assert.deepEqual([fresh?.window, fresh?.frame], [window, null], "A late thumbnail cannot fill the new window")
    windows.observe(computer, jpegImage(blue), { window: a })
    windows.computerTarget("native", a, () => {})
    await settle()
    assert.deepEqual(windows.read("native", true)?.frame?.image.bytes, blue, "The first observation on a switch may carry its own image")
    windows.close()
  }
  console.log(
    "Control previews: hidden capture suppression, one shared stream, task isolation, viewer ownership, event coalescing, target invalidation, bounded retention, viewer-sized frames, held reads, frame server taps and casts, desk pages painted locally, fresh first frames after a still page changed and native snapshot thumbnails passed"
  )
} finally {
  previews.close()
  browser.close()
  await fixture.close()
}
