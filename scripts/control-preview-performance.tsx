// Private fixture: production state, bridge and component; no app session or providers.
import { createRoot } from "react-dom/client"
import { ControlPreviewOverlay } from "../src/components/inspector/control-preview-overlay"
import { getMako } from "../src/lib/bridge"
import { controlPreviewDemand, controlPreviewSize } from "../src/lib/control-preview-decoder"
import {
  controlPreviewStore,
  receiveControlActivity,
} from "../src/state/control-preview"
import "../src/index.css"

// Stage trace on the wall clock the audit's main process also uses, so a
// compositor freeze can be attributed to the viewer stage that went quiet.
const wall = () => performance.timeOrigin + performance.now()
interface StageTrace {
  notified: number[]
  stored: { at: number; id: string; capturedAt: number; publishedAt?: number }[]
  decoded: { at: number; ms: number }[]
  drawn: number[]
  /** Main-thread milliseconds each connected canvas's drawImage call held. */
  drawMs: number[]
  lagged: { at: number; ms: number }[]
}
const stages: StageTrace = { notified: [], stored: [], decoded: [], drawn: [], drawMs: [], lagged: [] }
if ("ImageDecoder" in globalThis) {
  const decode = ImageDecoder.prototype.decode
  ImageDecoder.prototype.decode = function (this: ImageDecoder, options) {
    const started = wall()
    return decode.call(this, options).then((result) => {
      const at = wall()
      stages.decoded.push({ at, ms: at - started })
      return result
    })
  }
}
const drawImage = CanvasRenderingContext2D.prototype.drawImage
CanvasRenderingContext2D.prototype.drawImage = function (
  this: CanvasRenderingContext2D,
  image: CanvasImageSource,
  ...place: [number, number] | [number, number, number, number] | [number, number, number, number, number, number, number, number]
) {
  const connected = this.canvas.isConnected
  if (connected) stages.drawn.push(wall())
  const draw = drawImage.bind(this)
  const started = performance.now()
  try {
    if (place.length === 2) return draw(image, ...place)
    if (place.length === 4) return draw(image, ...place)
    return draw(image, ...place)
  } finally {
    if (connected) stages.drawMs.push(performance.now() - started)
  }
}
let tick = performance.now()
setInterval(() => {
  const now = performance.now()
  if (now - tick > 60) stages.lagged.push({ at: wall(), ms: now - tick - 20 })
  tick = now
}, 20)
let storedId: string | undefined
controlPreviewStore.subscribe(() => {
  const frame = controlPreviewStore.get().previews["preview-audit"]?.frame
  if (!frame || frame.id === storedId) return
  storedId = frame.id
  stages.stored.push({ at: wall(), id: frame.id, capturedAt: frame.capturedAt, publishedAt: frame.publishedAt })
})

getMako().onEvent((event) => {
  if (event.type !== "control-activity") return
  stages.notified.push(wall())
  receiveControlActivity(event.activity)
})
const query = new URLSearchParams(location.search)
// The transcript's box the overlay sits in; the audit's `--viewer` and `--enlarge` set it.
const pane = { position: "relative", width: Number(query.get("width") ?? 640), height: Number(query.get("height") ?? 240) } as const
createRoot(document.getElementById("root")!).render(
  <>
    <div style={pane}>
      <ControlPreviewOverlay conversationId="preview-audit" />
    </div>
    {query.get("viewers") === "2" && (
      <div style={pane}>
        <ControlPreviewOverlay conversationId="preview-audit" />
      </div>
    )}
  </>
)

// Called only after the fixture has stopped animating. Each viewer must hold
// exactly its displayed device pixels, matching an independent full-resolution
// decode of the same retained frame downscaled with high-quality smoothing.
Object.assign(window, {
  previewAudit: {
    trace: () => stages,
    demand: () => controlPreviewDemand() ?? null,
    /**
     * Whether the retained frame was published after `after` (wall-clock ms) and is no larger than the canvas showing
     * it: a viewer-sized frame from after a full-size read, not the full one.
     */
    retainedFits: (after: number) => {
      const frame = controlPreviewStore.get().previews["preview-audit"]?.frame
      const size = frame && controlPreviewSize(frame)
      const canvas = document.querySelector("canvas")
      return !!size && !!canvas && (frame.publishedAt ?? 0) > after && size.width <= canvas.width + 1 && size.height <= canvas.height + 1
    },
    // `capture`: the same page's full-resolution frame as base64 JPEG, when
    // the host sent the viewer a scaled one.
    fidelity: async (capture?: string) => {
      const frame = controlPreviewStore.get().previews["preview-audit"]?.frame
      if (!frame) throw new Error("Missing retained frame")
      const decode = async (bytes: Uint8Array<ArrayBuffer>, mimeType: string) => {
        const image = new Image()
        const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }))
        image.src = url
        try { await image.decode() } finally { URL.revokeObjectURL(url) }
        return image
      }
      const image = await decode(frame.image.bytes, frame.image.mimeType)
      const full = capture
        ? await decode(Uint8Array.from(atob(capture), (c) => c.charCodeAt(0)), "image/jpeg")
        : undefined
      const compare = (canvas: HTMLCanvasElement, source: CanvasImageSource) => {
        const reference = document.createElement("canvas")
        reference.width = canvas.width
        reference.height = canvas.height
        const context = reference.getContext("2d")!
        context.imageSmoothingQuality = "high"
        context.drawImage(source, 0, 0, canvas.width, canvas.height)
        const expected = context.getImageData(0, 0, canvas.width, canvas.height).data
        const actual = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data
        let sum = 0, squares = 0, largest = 0
        for (let i = 0; i < expected.length; i++) {
          if (i % 4 === 3) continue
          const difference = Math.abs(expected[i]! - actual[i]!)
          sum += difference
          squares += difference * difference
          largest = Math.max(largest, difference)
        }
        const channels = (expected.length / 4) * 3
        return {
          meanAbsolute: sum / channels,
          largestDifference: largest,
          // Identical pixels report 100 dB so the value survives JSON.
          psnr: squares ? 10 * Math.log10((255 * 255 * channels) / squares) : 100,
          bytes: actual.length,
        }
      }
      // A desk page the window paints from its own capture: its picture now, as displayed, against `capture`, the
      // host's full frame read after the fixture stopped (the retained frame is older: the host sent none while the
      // window painted).
      const painted = Array.from(document.querySelectorAll("video"), (video) => {
        const box = video.getBoundingClientRect()
        const scale = Math.min((box.width * devicePixelRatio) / video.videoWidth, (box.height * devicePixelRatio) / video.videoHeight, 1)
        // At its own size first, then scaled down as the reference is.
        const frame = document.createElement("canvas")
        frame.width = video.videoWidth
        frame.height = video.videoHeight
        frame.getContext("2d")!.drawImage(video, 0, 0)
        const canvas = document.createElement("canvas")
        canvas.width = Math.round(video.videoWidth * scale)
        canvas.height = Math.round(video.videoHeight * scale)
        const context = canvas.getContext("2d")!
        context.imageSmoothingQuality = "high"
        context.drawImage(frame, 0, 0, canvas.width, canvas.height)
        // The reference takes the same path: at the video's size first, then down, so only the pictures differ.
        const against = document.createElement("canvas")
        against.width = video.videoWidth
        against.height = video.videoHeight
        const drawn = against.getContext("2d")!
        drawn.imageSmoothingQuality = "high"
        drawn.drawImage(full ?? image, 0, 0, against.width, against.height)
        return {
          frameId: "page",
          page: true,
          box: [box.width * devicePixelRatio, box.height * devicePixelRatio],
          width: canvas.width,
          height: canvas.height,
          displayed: [canvas.width, canvas.height],
          sourceWidth: video.videoWidth,
          sourceHeight: video.videoHeight,
          ...compare(canvas, against),
        }
      })
      return [...painted, ...Array.from(document.querySelectorAll("canvas"), (canvas) => {
        const box = canvas.getBoundingClientRect()
        const scale = Math.min(
          (box.width * devicePixelRatio) / image.naturalWidth,
          (box.height * devicePixelRatio) / image.naturalHeight,
          1
        )
        const displayed = [Math.round(image.naturalWidth * scale), Math.round(image.naturalHeight * scale)]
        return {
          frameId: frame.id,
          box: [box.width * devicePixelRatio, box.height * devicePixelRatio],
          width: canvas.width,
          height: canvas.height,
          displayed,
          sourceWidth: image.naturalWidth,
          sourceHeight: image.naturalHeight,
          ...compare(canvas, image),
          capture: full && { width: full.naturalWidth, height: full.naturalHeight, ...compare(canvas, full) },
        }
      })]
    },
  },
})
