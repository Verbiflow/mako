import { z } from "zod"
import { SessionDescriptorSchema } from "./control-session-protocol.js"

/** The host's driver broker and a task's grant on it (`DriverBroker.grant`). */
export const NativeDriverSchema = z.lazy(() => z.object({ broker: z.string().min(1), token: z.string().min(1), proof: z.string().optional() }).strict())

/**
 * What the host answers a session that had no driver when its agent first used the computer (`nativeOnDemand`): its
 * grant, with one line for the transcript when a desktop started for it (`note`), or why there's none, in one line.
 */
export const NativeAnswerSchema = z.lazy(() => z.union([
  z.object({ native: NativeDriverSchema, note: z.string().min(1).max(300).optional() }).strict(),
  z.object({ refused: z.string().min(1).max(600) }).strict(),
]))
export type NativeAnswer = z.infer<typeof NativeAnswerSchema>

export const DesktopSessionConfigSchema = z.lazy(() => z
  .object({
    taskId: z.string().min(1),
    /** The host's driver broker and this task's grant on it (`DriverBroker.grant`). */
    native: NativeDriverSchema.optional(),
    /**
     * Without `native`: the host can start a desktop for the task at its first computer use (a cloud machine's), which
     * the worker asks for then (`native-wanted`, answered by `native-answer`).
     */
    nativeOnDemand: z.literal(true).optional(),
    browser: z
      .object({ url: z.string(), token: z.string(), browserOnly: z.literal(true).optional() })
      .strict()
      .optional(),
    artifacts: z.string().optional(),
    /** The JSONL file the worker appends one line to per request. */
    journal: z.string().optional(),
  })
  .strict())
export type DesktopSessionConfig = z.infer<typeof DesktopSessionConfigSchema>

/**
 * From the host to a worker. `bind` carries the listening socket as its
 * handle, and each `connection` one connection that reached the host first.
 */
export const DesktopSessionMessageSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("bind"),
      config: DesktopSessionConfigSchema,
      descriptor: SessionDescriptorSchema,
      directory: z.string(),
      /**
       * On Windows, where no listener or connection can be handed to another process: the pipe the worker listens on
       * itself, and its secret. The host relays each connection it accepted there (`ControlWorker.hand`).
       */
      relay: z.object({ pipe: z.string(), proof: z.string() }).strict().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("connection") }).strict(),
  z.object({ kind: z.literal("stop") }).strict(),
  z.object({ kind: z.literal("native-answer"), id: z.string().min(1).max(100), answer: NativeAnswerSchema }).strict(),
]))

/** From a worker to the host: loaded and waiting, then serving or not. */
export const DesktopWorkerReplySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("loaded"), build: z.string() }).strict(),
  z.object({ kind: z.literal("ready") }).strict(),
  z.object({ kind: z.literal("failed") }).strict(),
  /** The task's agent first used the computer and the session has no driver: the host's answer is `native-answer`. */
  z.object({ kind: z.literal("native-wanted"), id: z.string().min(1).max(100) }).strict(),
]))
export type DesktopWorkerReply = z.infer<typeof DesktopWorkerReplySchema>
