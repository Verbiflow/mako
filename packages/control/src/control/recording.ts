import { z } from "zod"
import { ControlTargetSchema, type ControlTarget } from "./contract.js"
import type { ControlCall } from "./client.js"

export const RecordingOptionsSchema = z.lazy(() => z
  .object({
    directory: z.string().min(1).optional(),
    name: z.string().min(1).max(80).default("Recording"),
    /** Draws the agent's pointer and click ripples. In browser recordings, very fast transfers fade between targets. */
    cursor: z.boolean().default(true),
    /** Shows what the agent typed and the keys it pressed in a small hint at the bottom; secret fields are masked. */
    keys: z.boolean().default(true),
    /** Browser recordings ease in and out around isolated clicks, keeping the clicked point fixed.
     * Rapid taps keep the view still. Set to `false` to keep the whole viewport. */
    zoom: z.boolean().default(true),
    maxDurationMs: z.number().int().min(1000).max(600_000).default(120_000),
    maxSide: z.number().int().min(320).max(2560).default(1920),
    fps: z.number().int().min(1).max(60).optional(),
    /** `trim` plays any still stretch for at most `RECORDING_IDLE_HOLD_MS`; a
     * blinking caret or a spinner is no change. The timeline keeps wall-clock
     * times and every cut. `keep` plays the recording in real time. */
    idle: z.enum(["trim", "keep"]).default("trim"),
  })
  .strict())
/** How long a still stretch plays once idle time is trimmed: long enough to read the result of an action. */
export const RECORDING_IDLE_HOLD_MS = 700
export type RecordingOptions = z.input<typeof RecordingOptionsSchema>
/**
 * How to cut a clip from a recording, said where a recording is handed to an agent: a plain `ffmpeg -ss -to` re-encodes
 * with libx264, which took 24 s of CPU and 3.4 GB for a 10 s 4K clip, against 0.9 s with VideoToolbox and 0.05 s
 * copying the stream. `keyFrameGap` is the longest stretch in seconds from a key frame to the next or to the end, where
 * the video was read; it says how far before A a stream copy can start.
 */
export function recordingTrimGuidance(keyFrameGap?: number): string {
  const early = keyFrameGap === undefined ? "" : `, up to ${keyFrameGap.toFixed(1)} s earlier here`
  return `To cut a clip, ffmpeg -ss A -to B -i <video> -c copy takes no re-encode, but its file starts at the key frame before A${early}. For an exact cut, re-encode with the hardware encoder (h264_videotoolbox on macOS; h264_nvenc, h264_amf or h264_qsv on Windows; h264_vaapi on Linux), else libx264 -preset ultrafast: a default libx264 re-encode costs about 25 times the CPU.`
}
export const RecordingReceiptSchema = z.lazy(() => z.object({
  id: z.string().min(1),
  target: ControlTargetSchema,
  status: z.enum([
    "recording",
    "finalizing",
    "finished",
    "interrupted",
    "failed",
  ]),
  directory: z.string(),
  startedAt: z.number(),
  durationMs: z.number().nonnegative(),
  frames: z.number().int().nonnegative(),
  droppedFrames: z.number().int().nonnegative(),
  sampledFrames: z.number().int().nonnegative().optional(),
  /** Retained video, which may be shorter than capture after interruption. */
  encodedFrames: z.number().int().nonnegative().optional(),
  encodedDurationMs: z.number().nonnegative().optional(),
  /** Still time cut from the video; durationMs stays wall-clock. */
  idleTrimmedMs: z.number().nonnegative().optional(),
  /** Timestamped browser encoding: encoded FPS is not distinct visual FPS.
   * Unchanged slots save work; skipped slots report scheduling/backpressure loss.
   * droppedFrames separately counts source images evicted by queue limits. */
  frameRate: z.object({
    requestedFps: z.number().positive(),
    encodedFps: z.number().nonnegative(),
    skippedFrameSlots: z.number().int().nonnegative(),
    unchangedFrameSlots: z.number().int().nonnegative(),
  }).optional(),
  video: z.string().optional(),
  /** How to cut a clip from `video` cheaply (`recordingTrimGuidance`), with the video. */
  trim: z.string().optional(),
  /** A still of the recording's last picture (JPEG), for a player to show before it plays. */
  poster: z.string().optional(),
  timeline: z.string().optional(),
  dimensions: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
  error: z.string().optional(),
}))
export type RecordingReceipt = z.infer<typeof RecordingReceiptSchema>

export function recordingReceipt(
  receipt: RecordingReceipt,
  target: ControlTarget,
  id?: string
) {
  if (
    !sameRecordingTarget(receipt.target, target) ||
    (id !== undefined && receipt.id !== id)
  )
    throw new Error(
      "Recording response does not belong to the requested target and recording"
    )
  return receipt
}

/** The recording is host-owned and survives cells. Stop never repeats input. */
export class RecordingHandle {
  constructor(
    private readonly call: ControlCall,
    readonly initial: RecordingReceipt
  ) {}
  status() {
    return this.request("status")
  }
  stop() {
    return this.request("stop")
  }
  private async request(operation: "status" | "stop") {
    return recordingReceipt(
      RecordingReceiptSchema.parse(
        await this.call("recording", {
          operation,
          target: this.initial.target,
          id: this.initial.id,
        })
      ),
      this.initial.target,
      this.initial.id
    )
  }
  toJSON() {
    return this.initial
  }
}

/** Recording schemas are also imported by the renderer; identity needs no Node runtime. */
function sameRecordingTarget(left: ControlTarget, right: ControlTarget): boolean {
  if (left.kind === "window")
    return right.kind === "window" && left.pid === right.pid && left.window_id === right.window_id
  return right.kind === "page" && left.browser === right.browser && left.tab === right.tab &&
    left.generation === right.generation && left.lease === right.lease
}
