import { z } from "zod"
import { ProjectKeySchema } from "./account-rules.js"

/**
 * The account's index of every Thread, from every device and of any age: one row a Thread, so any device finds an
 * old or another device's Thread by its name or words without that device being on. Each device publishes its own
 * Threads' rows. Rows carry masked text only (the owner masks before sending), never a path, attachment or command,
 * and finding a row grants nothing: reading a Thread still goes through its reading copy, and acting on it through
 * its owner.
 */
export const THREAD_INDEX_PATH = "/v1/thread-index"
/** Where a device reads a page of it (POST, so the words stay out of URLs and logs). */
export const THREAD_INDEX_SEARCH_PATH = THREAD_INDEX_PATH + "/search"
/** Rows a device sends in one request. */
export const THREAD_INDEX_WRITE_ROWS = 25
/** Rows a page of a listing or search holds. */
export const THREAD_INDEX_READ_ROWS = 50
export const THREAD_INDEX_TITLE_CHARS = 200
/** The searchable words a row carries: its prompts and final replies, newest first, masked and cut to this. */
export const THREAD_INDEX_TEXT_CHARS = 8_000
/** The Sessions a row names, newest first: enough to open its reading copies. */
export const THREAD_INDEX_SESSIONS = 16
export const THREAD_INDEX_SNIPPET_CHARS = 300

const Harness = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)
const At = z.int().nonnegative().max(8_640_000_000_000_000)

/** Where a Session's reading copy is found: the same coordinates the history inventory uses. */
export const ThreadIndexSessionSchema = z.lazy(() => z.strictObject({
  session: z.uuid(), conversation: z.string().min(1).max(128), harness: Harness, nativeId: z.string().min(1).max(512),
  generation: z.int().positive(), kind: z.enum(["journal", "native"]),
}))
export type ThreadIndexSession = z.infer<typeof ThreadIndexSessionSchema>

/**
 * A Thread as its owner publishes it. `state` is the owner's: `hot` while its execution state is on the owner, `cold`
 * once that went to the account. A reader calls a row from another device `remote` itself.
 */
export const ThreadIndexRowSchema = z.lazy(() => z.strictObject({
  thread: z.uuid(),
  title: z.string().max(THREAD_INDEX_TITLE_CHARS).optional(),
  project: ProjectKeySchema.optional(),
  harness: Harness,
  /** The Thread that started it, for a Fin. */
  parent: z.uuid().optional(),
  created: At,
  activity: At,
  state: z.enum(["hot", "cold"]),
  sessions: z.array(ThreadIndexSessionSchema).max(THREAD_INDEX_SESSIONS),
  text: z.string().max(THREAD_INDEX_TEXT_CHARS).optional(),
}))
export type ThreadIndexRow = z.infer<typeof ThreadIndexRowSchema>

/** A device's rows and the Threads it no longer has (deleted, or archived by the person). */
export const ThreadIndexWriteSchema = z.lazy(() => z.strictObject({
  account: z.string().min(1).max(160), device: z.uuid(),
  rows: z.array(ThreadIndexRowSchema).max(THREAD_INDEX_WRITE_ROWS),
  withdrawn: z.array(z.uuid()).max(THREAD_INDEX_WRITE_ROWS).optional(),
}))
export type ThreadIndexWrite = z.infer<typeof ThreadIndexWriteSchema>

/**
 * What the account took. A row is refused when another device holds a newer row for the same Thread (it moved).
 * `held` counts the rows the account holds from this device after the write.
 */
export const ThreadIndexReceiptSchema = z.lazy(() => z.strictObject({
  taken: z.array(z.uuid()).max(THREAD_INDEX_WRITE_ROWS * 2),
  refused: z.array(z.uuid()).max(THREAD_INDEX_WRITE_ROWS),
  held: z.int().nonnegative(),
}))
export type ThreadIndexReceipt = z.infer<typeof ThreadIndexReceiptSchema>

const Position = z.lazy(() => z.strictObject({ activity: At, thread: z.uuid() }))
export type ThreadIndexPosition = z.infer<typeof Position>

/**
 * A page of the account's Threads, newest activity first. `text` matches whole words and prefixes of the title and
 * text; `project`, `device` and `parent` narrow it. `before` is the last page's `next`.
 */
export const ThreadIndexQuerySchema = z.lazy(() => z.strictObject({
  account: z.string().min(1).max(160),
  text: z.string().trim().min(2).max(200).optional(),
  project: ProjectKeySchema.optional(),
  device: z.uuid().optional(),
  parent: z.uuid().optional(),
  /** Only rows active at or after this time: a device catching up on what changed. */
  since: At.optional(),
  before: Position.optional(),
  limit: z.int().min(1).max(THREAD_INDEX_READ_ROWS).optional(),
}))
export type ThreadIndexQuery = z.infer<typeof ThreadIndexQuerySchema>

export const ThreadIndexItemSchema = z.lazy(() => ThreadIndexRowSchema.unwrap().omit({ text: true }).extend({
  device: z.uuid(),
  /** Where the words matched, for a search. */
  snippet: z.string().max(THREAD_INDEX_SNIPPET_CHARS).optional(),
}))
export type ThreadIndexItem = z.infer<typeof ThreadIndexItemSchema>

export const ThreadIndexResultsSchema = z.lazy(() => z.strictObject({
  rows: z.array(ThreadIndexItemSchema).max(THREAD_INDEX_READ_ROWS),
  next: Position.optional(),
}))
export type ThreadIndexResults = z.infer<typeof ThreadIndexResultsSchema>
