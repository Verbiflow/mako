import { z } from "zod"
import { AppshotTargetSchema } from "./appshots.js"

export const ControlImageSchema = z.lazy(() => z.object({
  data: z.string().max(8 * 1024 * 1024),
  mimeType: z.enum(["image/png", "image/jpeg"]),
}))
export const ComputerObservationSchema = z.lazy(() => z
  .object({
    operation: z.string().min(1).max(100),
    target: z.string().max(200),
    status: z.enum(["running", "observed", "error"]),
    image: ControlImageSchema.optional(),
    window: AppshotTargetSchema.optional(),
  })
  .strict())
export type ControlImage = z.infer<typeof ControlImageSchema>
export const ControlActivitySchema = z.lazy(() => z.object({
  conversationId: z.string().max(1024),
  kind: z.enum(["browser", "computer"]),
  operation: z.string().max(1024),
  target: z.string().max(4096),
  status: z.enum(["running", "observed", "error"]),
  updatedAt: z.number(),
}))
export type ControlActivity = z.infer<typeof ControlActivitySchema>
export const ControlPreviewFrameSchema = z.object({
  id: z.string().max(128),
  image: z.object({
    bytes: z.custom<Uint8Array<ArrayBuffer>>(
      (bytes) =>
        bytes instanceof Uint8Array &&
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteLength > 0 &&
        bytes.byteLength <= 2 * 1024 * 1024
    ),
    mimeType: z.enum(["image/png", "image/jpeg"]),
  }),
  capturedAt: z.number(),
  /** Host publication is separate from the source's epoch timestamp. */
  publishedAt: z.number().optional(),
  /** Count of source-clock 60 fps slots in which the live source produced a
   * frame; gaps a viewer sees between painted frames are frames it missed. */
  sequence: z.number().int().nonnegative().optional(),
})
export const ControlPreviewSchema = z.object({
  activity: ControlActivitySchema,
  /** Opaque identity of the local tab binding. Never carries the browser lease. */
  pickSource: z.string().uuid().optional(),
  window: AppshotTargetSchema.optional(),
  frame: ControlPreviewFrameSchema.nullable(),
  /** No turn is driving the target: `frame` is the last one and nothing streams until the agent acts again. */
  paused: z.boolean().optional(),
  /** The picture comes as live video (`mako:control-video`) rather than as `frame`: a cloud machine's tab. */
  video: z.literal(true).optional(),
  /**
   * The tab's frames also come, newest first, from the host's frame server (`mako:control-preview-frame`), which
   * neither the host's thread nor its events carry: the stream and the key that reads it.
   */
  /**
   * The tab is a page of Mako's desk browser, by its page id: a desktop that made it paints it from its own capture
   * (`mako:control-preview-page`), and no frame of it crosses the host.
   */
  page: z.string().max(200).optional(),
  frames: z.object({ stream: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/), key: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) }).optional(),
})
export type ControlPreview = z.infer<typeof ControlPreviewSchema>

/** Where the agent's pointer goes next on a watched tab, sent before the input it leads to (`live-pointer.ts`). */
export const ControlPointerSchema = z.lazy(() => z.object({
  conversationId: z.string().max(1024),
  /** Epoch milliseconds when it arrives and the input happens. */
  at: z.number(),
  x: z.number(),
  y: z.number(),
  pressed: z.boolean(),
  glideMs: z.number().min(0).max(2_000),
  /** The page's size, in the units of `x` and `y`. */
  width: z.number().positive(),
  height: z.number().positive(),
}))
export type ControlPointer = z.infer<typeof ControlPointerSchema>
