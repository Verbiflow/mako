import { z } from "zod"
import { OutputRevisionSchema, RunArtifactSchema } from "./run-artifacts.js"

/**
 * A shared Thread: one conversation its person opened to anyone with a link, read-only and live, with what its turns
 * made, until they stop it. The viewer signs in to nothing, sends nothing and acts on nothing: no message, steer,
 * approval, fork or continue. It reads the conversation through the account, never a device: the gateway reads it of
 * whichever place runs it now (a Mac, another device, a cloud machine), so a Thread shares the same way wherever it
 * runs and goes on being shared as it moves. What its turns made is read from the account's copies of them
 * (`run-artifacts.ts`), which sharing turns on for the Thread.
 *
 * Shares are off until the person makes one. One conversation has at most one live share; sharing it again gives the
 * same link. Stopping it ends the link, its live view and its artifact URLs at once, and the link says so
 * (`SHARE_STOPPED`, 410) and nothing more.
 *
 * Everything the viewer reads is redacted by the gateway before it leaves (`sharedRedacted`): the owner's home folder
 * in any path reads `~`, and whatever looks like a credential is masked. The values of the person's environment
 * variables are hidden already by the host that ran the conversation, in everything it records or shows of it.
 */

/** A share's link token: the account it's kept by, encrypted, and the share's own 130 random bits, as base32. */
export const SHARE_TOKEN = /^s1-[a-z2-7]{26}-[a-z2-7]{26}$/
export const ShareTokenSchema = z.string().regex(SHARE_TOKEN)

/** The web app's page a share opens on, under the app's origin. */
export function sharePagePath(token: string): string {
  return `/s/${token}`
}

/** The token a share page's path names, or undefined for any other path. */
export function sharePageToken(path: string): string | undefined {
  const token = /^\/s\/([^/?#]+)\/?$/.exec(path)?.[1]
  return token && SHARE_TOKEN.test(token) ? token : undefined
}

/** The person's: `POST` a share of one conversation (`ShareStart`), `GET` the account's shares (`ShareList`). */
export const SHARES_PATH = "/v1/shares"

/** The person's: `PATCH` changes who may open a share (`ShareChange`), `DELETE` stops it. */
export function sharePath(token: string): string {
  return `${SHARES_PATH}/${encodeURIComponent(token)}`
}

/** The viewer's, signed in to nothing: `GET` the shared Thread (`SharedThread`), or 410 once it's stopped. */
export function sharedPath(token: string): string {
  return `/v1/shared/${encodeURIComponent(token)}`
}

/** The viewer's `POST` of one read of the conversation (`SharedRead`), answered as its host answers it, redacted. */
export function sharedReadPath(token: string): string {
  return `${sharedPath(token)}/read`
}

/**
 * The viewer's live view, as Server-Sent Events: `line`, one of the conversation's live updates as its owner's stream
 * carries it (an event line, whole, `live-batch` only), redacted; `reread`, read the conversation again (its owner
 * changed, or its stream couldn't be picked up where it was); `stopped`, the share ended. The stream ends on its own
 * now and then, and the viewer reads the conversation again as it follows it again.
 */
export function sharedLivePath(token: string): string {
  return `${sharedPath(token)}/live`
}

/**
 * One of a shared Thread's artifacts served by the gateway itself, beside its URL on the user-content origin, with the
 * same headers (sandboxed, never sniffed, active types saved, never shown): how the viewer reads a page `show` showed
 * as text, to draw it in a sandboxed frame of its own, and every artifact's URL where an environment serves no user
 * content. `path`: the artifact's own path under its grant (`<id>/<name>`, `<id>/files/<n>/<name>`, `<id>/preview`).
 */
export function sharedArtifactPath(token: string, path: string): string {
  return `${sharedPath(token)}/artifacts/${path.replace(/^\/+/, "")}`
}

export const SHARED_LIVE_EVENTS = ["line", "reread", "stopped"] as const
export type SharedLiveEvent = (typeof SHARED_LIVE_EVENTS)[number]

/** The problem type of a stopped share's answers: 410, on every route it had. */
export const SHARE_STOPPED = "share-stopped"
/** A share for named people, opened by someone not signed in: 401, and the page offers to sign in. */
export const SHARE_SIGN_IN = "share-sign-in"
/** A share for named people, opened by someone signed in as another: 403, saying nothing of who it's for. */
export const SHARE_NOT_INVITED = "share-not-invited"
/** An audience Mako doesn't open yet (a team's): 501 when it's made or changed to. */
export const SHARE_AUDIENCE_UNAVAILABLE = "share-audience-unavailable"

/** At most this many people a share names. */
export const SHARE_EMAILS_MAX = 50

function namedReaders() {
  return z.strictObject({ kind: z.literal("emails"), emails: z.array(z.email().max(254).transform(email => email.toLowerCase())).min(1).max(SHARE_EMAILS_MAX) })
}

/**
 * Who may open a share: anyone with its link (`link`), or only the people it names (`emails`), each proving their
 * address by signing in to Mako as it, or a team's members (`team`), which isn't open yet: it's refused as
 * `SHARE_AUDIENCE_UNAVAILABLE` until Teams is, so the primitive needn't change when it comes. Shares are always
 * read-only; an audience never grants an action.
 */
export const ShareAudienceSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("link") }).strict(),
  namedReaders(),
  z.object({ kind: z.literal("team"), team: z.string().min(1).max(200).optional() }).strict(),
]))
export type ShareAudience = z.infer<typeof ShareAudienceSchema>

/** The audiences a share is made with today: a team's waits for Teams. */
export function audienceOpen(audience: ShareAudience): boolean {
  return audience.kind !== "team"
}

const ConversationSchema = z.string().min(1).max(200)

/** Each output link names one complete account receipt. Only its owner sees this binding. */
function outputStart() {
  return z.strictObject({
    output: OutputRevisionSchema,
    audience: namedReaders(),
    expiresAt: z.iso.datetime(),
  })
}
export const OutputShareStartSchema = z.lazy(outputStart)
export type OutputShareStart = z.infer<typeof OutputShareStartSchema>
export const ShareStartSchema = z.lazy(() => z.union([
  z.strictObject({ conversation: ConversationSchema, audience: ShareAudienceSchema.optional() }),
  OutputShareStartSchema,
]))
export type ShareStart = z.infer<typeof ShareStartSchema>

/** `PATCH` of a share: who may open it now. Its link stays the same. */
export const ShareChangeSchema = z.lazy(() => z.object({ audience: ShareAudienceSchema }).strict())
export type ShareChange = z.infer<typeof ShareChangeSchema>

/**
 * One share as its person sees it, live or stopped. `url`: the page it opens. The gateway's answers are read leniently:
 * a field a newer one adds is passed over.
 */
export const ShareListingSchema = z.lazy(() => z.object({
  token: ShareTokenSchema,
  url: z.url(),
  conversation: ConversationSchema,
  thread: z.string().min(1).max(200),
  title: z.string().max(500),
  harness: z.string().max(60),
  /** Who may open it; a share from before audiences is `link`. */
  audience: ShareAudienceSchema.default({ kind: "link" }),
  createdAt: z.iso.datetime(),
  stoppedAt: z.iso.datetime().optional(),
}))
export type ShareListing = z.infer<typeof ShareListingSchema>

export const OutputListingSchema = z.lazy(() => outputStart().extend({
  token: ShareTokenSchema,
  url: z.url(),
  createdAt: z.iso.datetime(),
  stoppedAt: z.iso.datetime().optional(),
  unavailable: z.boolean().optional(),
}))
export type OutputListing = z.infer<typeof OutputListingSchema>
export const ManagedShareSchema = z.lazy(() => z.union([ShareListingSchema, OutputListingSchema]))
export type ManagedShare = z.infer<typeof ManagedShareSchema>

export const SharedOutputSchema = z.lazy(() => OutputRevisionSchema.pick({ file: true, bytes: true, revision: true }).extend({ expiresAt: z.iso.datetime() }))
export type SharedOutput = z.infer<typeof SharedOutputSchema>
export function sharedOutputPath(token: string): string {
  return `${sharedPath(token)}/output`
}

/** Keep the Thread list readable by earlier clients. */
export function managedShares({ shares, outputs }: ShareList): ManagedShare[] {
  return outputs?.length ? [...shares, ...outputs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) : shares
}

/** `GET` of the account's shares, newest first: the live ones, and those stopped in the last week. */
export const ShareListSchema = z.lazy(() => z.object({ shares: z.array(ShareListingSchema).max(1_000), outputs: z.array(OutputListingSchema).optional() }))
export type ShareList = z.infer<typeof ShareListSchema>

/**
 * A shared Thread as its viewer opens it: what to call it, the conversation to read (`SharedRead`) and follow
 * (`sharedLivePath`), and what its turns made, each with a URL that reads it until `expires_at`.
 * `asleep`: the place that runs it is off now, and `asOf` says when what's shown was read there.
 */
export const SharedThreadSchema = z.lazy(() => z.object({
  title: z.string().max(500),
  harness: z.string().max(60),
  conversation: ConversationSchema,
  createdAt: z.iso.datetime(),
  artifacts: z.array(RunArtifactSchema).max(1_000),
  /**
   * The person's look, as their account keeps it, so the page wears it: `theme` (`system`, `light`, `dark`) and
   * `appearance` (the palette preference, any JSON, read by the client as it reads the person's own).
   */
  look: z.object({ theme: z.enum(["system", "light", "dark"]).optional(), appearance: z.unknown().optional() }).strict().optional(),
  asleep: z.boolean(),
  asOf: z.iso.datetime().optional(),
}))
export type SharedThread = z.infer<typeof SharedThreadSchema>

/**
 * The reads a viewer may make of the shared conversation, each a host call its owner answers: its history, by the page
 * (`mako:live-read`; a record's raw bytes, `original`, aren't offered), which files its turns made
 * (`mako:live-turn-media`), and the whole of it as Markdown (`mako:transcript-document`, its one argument the depth,
 * `concise` or `full`). Every other call is refused unsent. The conversation a read names is always the share's,
 * whatever the viewer sent: the gateway puts it first (for the Markdown, as its source, `{kind: "live", id}`), ahead of
 * the viewer's `args`.
 */
export const SHARED_READS = ["mako:live-read", "mako:live-snapshot", "mako:live-earlier", "mako:live-turn-media", "mako:transcript-document"] as const
export type SharedReadChannel = (typeof SHARED_READS)[number]
export const SHARED_HISTORY_KINDS: ReadonlySet<string> = new Set(["snapshot", "earlier", "range", "detail", "part"])

/** One read: its channel and the arguments after the conversation. */
export const SharedReadSchema = z.lazy(() => z.object({ channel: z.enum(SHARED_READS), args: z.array(z.unknown()).max(2) }).strict())
export type SharedRead = z.infer<typeof SharedReadSchema>

/** Whether a read is one a viewer may make: `mako:live-read` only for its history's kinds a viewer reads. */
export function sharedReadAllowed(read: SharedRead): boolean {
  if (read.channel === "mako:transcript-document") return read.args.length === 1 && (read.args[0] === "concise" || read.args[0] === "full")
  if (read.channel !== "mako:live-read") return true
  const kind = HistoryReadSchema.safeParse(read.args[0]).data?.kind
  return kind !== undefined && SHARED_HISTORY_KINDS.has(kind)
}

/** A history read, as far as its kind. */
const HistoryReadSchema = z.lazy(() => z.object({ kind: z.string() }).loose())

/** What the home folder of any path a viewer reads becomes. */
export const SHARED_HOME = "~"

const HOMES: ReadonlyArray<[RegExp, string]> = [
  // `/Users/<name>` and `/home/<name>`, where a path begins or follows a quote, a space or another delimiter.
  [/(^|[^\w.~-])\/(?:Users|home)\/[^/\s"'`<>:;,()[\]{}|]+(?=\/|$|[\s"'`<>:;,()[\]{}|])/g, `$1${SHARED_HOME}`],
  [/(^|[^\w])[A-Za-z]:\\Users\\[^\\\s"'`<>:;,()[\]{}|]+(?=\\|$|[\s"'`<>:;,()[\]{}|])/g, `$1${SHARED_HOME}`],
  // `file://` URLs of the same.
  [/file:\/\/\/(?:Users|home)\/[^/\s"'`<>]+/g, `file://${SHARED_HOME}`],
]

const SECRET = "••••"
const CREDENTIALS: ReadonlyArray<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, `$1 ${SECRET}`],
  [/\b(?:sk|pk|rk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}/g, SECRET],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}/g, SECRET],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, SECRET],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, SECRET],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, SECRET],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, SECRET],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, SECRET],
  [/\b(?:mako_dc|mmc|mk_live|mk_test)_[A-Za-z0-9_-]{12,}/g, SECRET],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, SECRET],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, SECRET],
  // A URL's password: `scheme://user:password@host`.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']+:)[^\s/@"']+@/gi, `$1${SECRET}@`],
  // An environment variable named for a secret, set: `API_KEY=…`, `export GITHUB_TOKEN="…"`, `"DB_PASSWORD": "…"`.
  [/\b([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH)[A-Z0-9_]*)(["']?\s*[=:]\s*["']?)(?!\$\{?\w)[^\s"'`,;&]{4,}/g, `$1$2${SECRET}`],
]

/** A string that is a picture's or a file's bytes (a data URL, or base64 alone): passed as it is, since a change would break it. */
const DATA_URL = /^data:[\w.+-]+\/[\w.+-]+(?:;[\w=.+-]+)*;base64,/
const BASE64 = /^[A-Za-z0-9+/=\r\n]{512,}$/

/** `text` as a viewer reads it: home folders as `~`, credentials masked. */
export function redactSharedText(text: string): string {
  if (text.length < 4 || DATA_URL.test(text) || BASE64.test(text)) return text
  let out = text
  for (const [pattern, replacement] of HOMES) out = out.replace(pattern, replacement)
  for (const [pattern, replacement] of CREDENTIALS) out = out.replace(pattern, replacement)
  return out
}

/** A JSON string literal, escapes and all: outside them, JSON text holds no quote. */
const STRING_LITERAL = /"(?:[^"\\]|\\.)*"/g

/**
 * `value` as a viewer reads it: every string in it, at any depth, through `redactSharedText`; keys too, which name
 * paths in some answers (a turn's media by path). Numbers, booleans and null stay as they are.
 */
export function sharedRedacted<T>(value: T): T {
  const text = JSON.stringify(value)
  if (text === undefined) return value
  // SAFETY: only the contents of JSON strings changed, each written back as a JSON string, so it parses to `value`'s shape.
  return JSON.parse(redactSharedJson(text)) as T
}

/** JSON text with each of its strings, keys and values, through `redactSharedText`: a live update's line as it travels. */
export function redactSharedJson(text: string): string {
  return text.replace(STRING_LITERAL, (literal) => {
    // SAFETY: a JSON string literal, whole, parses to a string.
    const plain = JSON.parse(literal) as string
    const redacted = redactSharedText(plain)
    return redacted === plain ? literal : JSON.stringify(redacted)
  })
}
