import { ControlVideoPace } from "./control-video-pace"
import { controlVideoCodec, decodeControlVideo, type ControlVideoPacket } from "@mako/control-runtime/preview-contracts"

export interface ControlVideoStats {
  decoded: number
  /** Units dropped while waiting for a key frame. */
  skipped: number
  /** Source frames this viewer was not sent: paced out, or skipped while it was behind. */
  unsent: number
  /** The machine's capture time of the newest decoded picture. */
  capturedAt?: number
  /** The source sequence of the newest picture decoded. */
  sequence?: number
}

type Picture = VideoFrame | ImageBitmap

/** Decodes a remote preview's H.264 units with WebCodecs and hands each
 * picture to `draw`, which must use it before returning; it is closed after.
 * A poster JPEG is drawn until a frame decodes after it. A poster after decoded
 * frames means the sender started its stream again or switched to JPEGs, so the
 * decoder is let go and posters are drawn until the next key decodes. Every key
 * unit carries its configuration, so a new size or a recovered viewer
 * reconfigures without asking the sender for anything. */
export class ControlVideoPlayer {
  readonly stats: ControlVideoStats = { decoded: 0, skipped: 0, unsent: 0 }
  private readonly pace?: ControlVideoPace
  private decoder?: VideoDecoder
  private configured?: string
  private awaitingKey = true
  // JPEG fallback may be continuous. Paint in arrival order, skipping only pictures overtaken while decoding.
  private posters = 0
  private retired = 0
  private readonly remote?: { clear(): void }
  private lastSequence?: number
  private readonly captured = new Map<number, number>()
  private readonly draw: (picture: Picture, width: number, height: number, capturedAt: number) => void
  private readonly failed: (reason: string) => void

  constructor(
    draw: (picture: Picture, width: number, height: number, capturedAt: number) => void,
    failed: (reason: string) => void,
    /** A remote tab sends one poster per stream. A simulator can instead stream consecutive JPEGs. */
    remote?: { clear(): void }
  ) {
    if (remote) this.pace = new ControlVideoPace((frame, time) => draw(frame, frame.displayWidth, frame.displayHeight, time))
    this.remote = remote
    this.draw = draw
    this.failed = failed
  }

  /** A remote reader must wait for the returned promise, if any, before submitting another unit. */
  push(bytes: Uint8Array) {
    const packet = decodeControlVideo(bytes)
    if (packet.kind === "poster") {
      if (this.decoder || this.remote) this.restart()
      void this.poster(packet, ++this.posters)
      return
    }
    // A new capture can start with a key alone, including at the previous size, codec and sequence.
    if (packet.kind === "key" && this.lastSequence !== undefined && packet.sequence <= this.lastSequence)
      this.restart()
    if (this.lastSequence !== undefined && packet.sequence > this.lastSequence + 1)
      this.stats.unsent += packet.sequence - this.lastSequence - 1
    this.lastSequence = packet.sequence
    if (packet.kind === "key") {
      const codec = controlVideoCodec(packet.description)
      const identity = `${codec}:${packet.width}x${packet.height}:${packet.description.join(",")}`
      if (identity !== this.configured || this.decoder?.state !== "configured") {
        this.releaseDecoder()
        const decoder = new VideoDecoder({
          output: (frame) => {
            if (this.decoder === decoder) this.present(frame)
            else frame.close()
          },
          error: (error) => {
            if (this.decoder !== decoder) return
            this.restart()
            this.failed(error.message)
          },
        })
        this.decoder = decoder
        decoder.configure({
          codec,
          description: packet.description,
          codedWidth: packet.width,
          codedHeight: packet.height,
          optimizeForLatency: true,
        })
        this.configured = identity
      }
      this.awaitingKey = false
    }
    if (this.awaitingKey || !this.decoder) {
      this.stats.skipped++
      return
    }
    // The chunk's timestamp is the source sequence; the capture time travels beside it.
    this.captured.set(packet.sequence, packet.capturedAt)
    this.decoder.decode(new EncodedVideoChunk({
      type: packet.kind,
      timestamp: packet.sequence,
      data: packet.data,
    }))
    return this.pace?.submitted(this.captured.size)
  }

  private async poster(packet: ControlVideoPacket, order: number) {
    let bitmap: ImageBitmap
    try {
      bitmap = await createImageBitmap(new Blob([packet.data.slice()], { type: "image/jpeg" }))
    } catch {
      // A corrupt poster mustn't interrupt the key frame already on its way.
      return
    }
    try {
      if (order <= this.retired) return
      this.retired = order
      this.draw(bitmap, bitmap.width, bitmap.height, packet.capturedAt)
    } finally {
      bitmap.close()
    }
  }

  /** The viewer changed while its old decoder or poster may still be working. */
  restart() {
    this.retired = this.posters
    this.lastSequence = undefined
    this.releaseDecoder()
    this.remote?.clear()
  }

  private releaseDecoder() {
    const decoder = this.decoder
    this.decoder = undefined
    if (decoder && decoder.state !== "closed") decoder.close()
    this.configured = undefined
    this.awaitingKey = true
    this.pace?.reset()
    this.captured.clear()
  }

  private present(frame: VideoFrame) {
    const capturedAt = this.captured.get(frame.timestamp) ?? Date.now()
    for (const sequence of this.captured.keys())
      if (sequence <= frame.timestamp) this.captured.delete(sequence)
    this.stats.decoded++
    this.stats.sequence = frame.timestamp
    this.stats.capturedAt = capturedAt
    this.retired = this.posters
    if (this.pace) return this.pace.output(frame, capturedAt, this.captured.size)
    try {
      this.draw(frame, frame.displayWidth, frame.displayHeight, capturedAt)
    } finally {
      frame.close()
    }
  }

  close() {
    this.retired = this.posters
    this.releaseDecoder()
  }
}
