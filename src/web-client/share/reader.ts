import { z } from "zod"
import {
  SHARE_NOT_INVITED, SHARE_SIGN_IN, SHARE_STOPPED, SharedOutputSchema, type SharedOutput, SharedThreadSchema, sharedArtifactPath, sharedPath, sharedReadPath, type SharedRead, type SharedReadChannel, type SharedThread,
} from "@mako/protocol/shares"
import type { RunArtifact } from "@mako/protocol/run-artifacts"
import { createMakoBridge, type MakoBridge } from "@mako/host/contracts/renderer-bridge"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { openableLink, UNOPENABLE_LINK } from "@mako/host/contracts/client-calls"
import type { JsonValue } from "@mako/host/contracts/json"
import type { FileContents } from "@mako/host/contracts/git-workspace-search"
import type { HarnessDescriptor } from "@/lib/types"
import { webHarnessDescriptors } from "../descriptors"

/** The share ended while it was open, or was stopped before: the page says so and nothing more. */
export class ShareStoppedError extends Error {
  constructor() {
    super("This share was stopped")
    this.name = "ShareStoppedError"
  }
}

/**
 * A share for named people, opened by someone not signed in (`signIn`), or signed in as someone it doesn't name
 * (`other`): the page offers the one way in, signing in as their own address.
 */
export class ShareAccessError extends Error {
  readonly why: "signIn" | "other"
  constructor(why: "signIn" | "other", message: string) {
    super(message)
    this.name = "ShareAccessError"
    this.why = why
  }
}

/** A link that opens nothing: no share was ever made with it. */
export class ShareMissingError extends Error {
  constructor() {
    super("This link doesn't open a shared Thread")
    this.name = "ShareMissingError"
  }
}

/** Every call a viewer's transcript might make that isn't a read: refused here, as the gateway refuses it. */
export const VIEW_ONLY = "A shared Thread can be read, not changed."

const ProblemSchema = z.object({ type: z.string().optional(), title: z.string().optional(), detail: z.string().optional() }).loose()

/** A turn's kept media as its host confirms it (`MediaConfirmation`), read as far as what finds its artifact. */
type Kept = z.infer<typeof KeptSchema>
const KeptSchema = z.object({ kind: z.literal("kept"), media: z.object({ path: z.string(), file: z.string(), digest: z.string().optional(), mimeType: z.string(), bytes: z.number().optional(), width: z.number().optional(), height: z.number().optional() }).loose() }).loose()

/** How often the Thread's artifacts are read again at most, as a picture the transcript names isn't listed yet. */
const ARTIFACTS_AGAIN_MS = 10_000
/** A grant's URLs last an hour; they're read again well inside it. */
const ARTIFACTS_FRESH_MS = 20 * 60_000

type Media = { digest?: string; mimeType: string; bytes?: number; width?: number; height?: number }

/**
 * A shared Thread as its viewer reads it, through the gateway's routes for its link (`@mako/protocol/shares`), signed in
 * to nothing: the Thread, its reads, its artifacts. The renderer's bridge (`bridge`) answers the transcript's reads with
 * them and refuses everything else; a file a turn made is drawn from its artifact, found by its content's hash, never
 * from the device that made it.
 */
export class ShareReader {
  readonly origin: string
  readonly token: string
  readonly bridge: MakoBridge
  #thread: SharedThread | undefined
  #readAt = 0
  #reading: Promise<SharedThread> | undefined
  /** What the transcript's turns made, by the path its host confirmed them at (as redacted). */
  readonly #media = new Map<string, Media>()
  readonly #listeners = new Set<(event: HostEvent) => void>()
  readonly #changed = new Set<() => void>()
  /** Pages fetched as text and drawn from a blob of their own, by artifact. */
  readonly #pages = new Map<string, Promise<string>>()
  stopped = false

  constructor(options: { origin: string; token: string }) {
    this.origin = options.origin
    this.token = options.token
    this.bridge = createMakoBridge({
      // SAFETY: each answer is the one the bridge's method for its channel declares: the owner's host's own, redacted
      // by the gateway, or what this page answers for a file from its artifact.
      invoke: async <Result,>(channel: string, ...args: unknown[]) => (await this.#answer(channel, args)) as Result,
      onEvent: (listener) => {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
      },
      pathForFile: () => null,
      resolveFileUrl: (url) => url,
    })
  }

  get thread(): SharedThread | undefined {
    return this.#thread
  }

  /** Told each time the Thread (its artifacts, whether its place is asleep) is read again. */
  onChange(listener: () => void): () => void {
    this.#changed.add(listener)
    return () => this.#changed.delete(listener)
  }

  /** A live update heard, told to the renderer as its host's event would be. */
  told(event: HostEvent): void {
    for (const listener of this.#listeners) listener(event)
  }

  /** An output ends here, before installing any transcript or live subscription. */
  async open(): Promise<SharedOutput | undefined> {
    const answer = await this.#fetch("GET", sharedPath(this.token))
    const output = SharedOutputSchema.safeParse(answer).data
    if (output) return output
    this.#acceptThread(SharedThreadSchema.parse(answer))
    return undefined
  }

  #acceptThread(thread: SharedThread): SharedThread {
    this.#thread = thread
    this.#readAt = Date.now()
    for (const listener of this.#changed) listener()
    return thread
  }

  async read(): Promise<SharedThread> {
    this.#reading ??= this.#fetch("GET", sharedPath(this.token))
      .then(answer => this.#acceptThread(SharedThreadSchema.parse(answer)))
      .finally(() => {
        this.#reading = undefined
      })
    return this.#reading
  }

  /** One read of the conversation, its owner's answer redacted by the gateway. */
  async call(channel: SharedReadChannel, args: unknown[]): Promise<JsonValue | undefined> {
    return this.#fetch("POST", sharedReadPath(this.token), { channel, args })
  }

  /** One request on the link's routes: the gateway's JSON, unread, or undefined for an answer without one (204). */
  async #fetch(method: "GET" | "POST", path: string, body?: SharedRead): Promise<JsonValue | undefined> {
    if (this.stopped) throw new ShareStoppedError()
    const response = await fetch(new URL(path, this.origin), {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      // The browser's own sign-in, which only a share for named people reads: it proves who's watching.
      credentials: "same-origin",
      cache: "no-store",
    })
    if (response.status === 410) {
      this.stopped = true
      throw new ShareStoppedError()
    }
    if (response.status === 404 && path === sharedPath(this.token)) throw new ShareMissingError()
    if (response.status === 204) return undefined
    const answer: JsonValue | undefined = await response.json().catch(() => undefined)
    if (!response.ok) {
      const problem = ProblemSchema.safeParse(answer).data
      if (problem?.type?.endsWith(SHARE_SIGN_IN)) throw new ShareAccessError("signIn", problem.title ?? "Sign in to watch this Thread")
      if (problem?.type?.endsWith(SHARE_NOT_INVITED)) throw new ShareAccessError("other", problem.title ?? "This Thread is shared with other people")
      if (problem?.type?.endsWith(SHARE_STOPPED)) {
        this.stopped = true
        throw new ShareStoppedError()
      }
      throw new Error([problem?.title ?? `Mako answered ${response.status}`, problem?.detail].filter(Boolean).join(": "))
    }
    return answer
  }

  /** What the renderer's bridge is answered for a call: a read's JSON, a file from its artifact, or nothing. */
  async #answer(channel: string, args: unknown[]): Promise<JsonValue | FileContents | readonly HarnessDescriptor[] | undefined> {
    switch (channel) {
      case "mako:live-read":
      case "mako:live-snapshot":
      case "mako:live-earlier":
        // The conversation the transcript names is the share's, which the gateway puts first itself.
        return this.call(channel, args.slice(1))
      case "mako:resolve-turn-media":
      case "mako:live-turn-media": {
        // The share supplies the conversation. Only the batch goes to the gateway.
        const answers = await this.call("mako:live-turn-media", [args.at(-1)])
        if (Array.isArray(answers)) for (const answer of answers) this.#heardMedia(KeptSchema.safeParse(answer).data)
        return answers
      }
      case "mako:read-live-file":
        return this.#file(String(args[1] ?? ""))
      case "mako:transcript-document":
        return this.call(channel, [args[1]])
      case "mako:harness-descriptors":
        return webHarnessDescriptors()
      // Links in the transcript are drawn as written: nothing here knows the owner's files.
      case "mako:resolve-file-references":
        return null
      case "mako:copy":
        await navigator.clipboard.writeText(String(args[0] ?? ""))
        return undefined
      case "mako:open-url": {
        const link = openableLink(String(args[0] ?? ""))
        if (!link) throw new Error(UNOPENABLE_LINK)
        window.open(link, "_blank", "noopener,noreferrer")
        return undefined
      }
      default:
        throw new Error(VIEW_ONLY)
    }
  }

  #heardMedia(kept: Kept | undefined): void {
    if (!kept) return
    const { path, file, digest, mimeType, bytes, width, height } = kept.media
    const media: Media = { mimeType, ...(digest && { digest }), ...(bytes !== undefined && { bytes }), ...(width !== undefined && { width }), ...(height !== undefined && { height }) }
    this.#media.set(file, media)
    this.#media.set(path, media)
  }

  /** The Thread's artifact with this content, read again once if it isn't listed yet (its turn's copy may be on its way). */
  async #artifact(digest: string): Promise<RunArtifact | undefined> {
    const stale = Date.now() - this.#readAt > ARTIFACTS_FRESH_MS
    let found = stale ? undefined : this.#thread?.artifacts.find((each) => each.sha256 === digest)
    if (!found && (stale || Date.now() - this.#readAt > ARTIFACTS_AGAIN_MS)) found = (await this.read()).artifacts.find((each) => each.sha256 === digest)
    return found
  }

  /**
   * A file the transcript draws, as its host would answer it: from the artifact its turn's copy made, found by the hash
   * its host confirmed. A page is drawn from its own text in a sandboxed frame (`HtmlFrame`), never from the user-content
   * origin, which serves a page only to save. None kept: the transcript says the file isn't here.
   */
  async #file(path: string): Promise<FileContents> {
    const media = this.#media.get(path)
    const artifact = media?.digest ? await this.#artifact(media.digest) : undefined
    if (!media || !artifact) throw new Error("What this turn made wasn't kept for this link.")
    const kind: FileContents["media"] = artifact.mime === "application/pdf" ? "pdf" : artifact.kind === "image" || artifact.kind === "video" || artifact.kind === "audio" ? artifact.kind : undefined
    const base = {
      path,
      contents: "",
      mimeType: artifact.mime,
      size: artifact.bytes,
      binary: true,
      truncated: false,
      ...(media.width !== undefined && { width: media.width }),
      ...(media.height !== undefined && { height: media.height }),
    }
    if (artifact.mime === "text/html") return { ...base, previewUrl: await this.#page(artifact) }
    return { ...base, previewUrl: artifact.url, ...(kind && { media: kind }), ...(artifact.preview_url && { posterUrl: artifact.preview_url }) }
  }

  /** A page's text, fetched from the gateway on this origin, as a blob URL its sandboxed frame loads. */
  #page(artifact: RunArtifact): Promise<string> {
    let page = this.#pages.get(artifact.id)
    if (!page) {
      const name = new URL(artifact.url).pathname.split("/").pop() ?? "page.html"
      page = fetch(new URL(sharedArtifactPath(this.token, `${artifact.id}/${name}`), this.origin), { credentials: "same-origin" })
        .then(async (response) => {
          if (response.status === 410) {
            this.stopped = true
            throw new ShareStoppedError()
          }
          if (!response.ok) throw new Error(`The page wasn't read (${response.status})`)
          return URL.createObjectURL(new Blob([await response.text()], { type: "text/html" }))
        })
      page.catch(() => this.#pages.delete(artifact.id))
      this.#pages.set(artifact.id, page)
    }
    return page
  }

  /** Lets go of every page's blob: the share stopped, or the page is closing. */
  release(): void {
    for (const page of this.#pages.values()) void page.then((url) => URL.revokeObjectURL(url), () => undefined)
    this.#pages.clear()
  }
}
