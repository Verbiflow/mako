import { hostFetch } from "../base/host-fetch.js"
import { FileGrantSchema, FileOrigins, type FileGrant } from "../contracts/file-origins.js"
import type { FileOwner } from "../workspaces/index.js"
import { runtimeFile } from "../transport/index.js"
import { localWords } from "@mako/protocol/computer-words"

const SIGNED_FILES = "mako-file://asset/"

interface OwnerFilesOptions {
  /** The gateway's address, while this Mac is signed in to a cloud. */
  gateway(): URL | undefined
  /** A connection token, asked for each new address, so a renewed one is used at once. */
  token(): Promise<string | undefined>
  fetch?: typeof fetch
}

/**
 * Fetches a file another host signed from that host, as it serves it: a cloud Thread's machine or another device
 * through the address the gateway gives this person for its signed files (`POST /v1/previews` with `files`, which the
 * web client reads them from too), and another host on this Mac from its socket. The owner checks its own signature.
 */
export class OwnerFiles {
  readonly #options: OwnerFilesOptions
  readonly #addresses = new FileOrigins()

  constructor(options: OwnerFilesOptions) {
    this.#options = options
  }

  async fetch(owner: FileOwner, url: string, init: { signal: AbortSignal; range?: string; viewer?: string }): Promise<Response> {
    if (!url.startsWith(SIGNED_FILES)) throw new Error("Only a signed file is fetched from its owner")
    const headers = new Headers(init.range ? { range: init.range } : {})
    if (owner.kind === "socket") return runtimeFile(owner.socket, new Request(url, { headers, signal: init.signal }))
    const key = JSON.stringify([init.viewer, keyOf(owner)])
    const pending = this.#addresses.get(key, () => this.#ask(owner))
    const origin = await pending
    const fetchFile = this.#options.fetch ?? hostFetch
    const answer = await fetchFile(`${origin}file/asset/${url.slice(SIGNED_FILES.length)}`, { headers, signal: init.signal })
    // An ended address can return an uncached error page. A missing file returns plain text.
    // Only the next independent read should ask again, even if the new address has the same URL.
    const ended = answer.status === 404 && answer.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() === "text/html" &&
      answer.headers.get("cache-control")?.split(",").some(value => value.trim().toLowerCase() === "no-store")
    if (!init.signal.aborted && (ended || answer.status === 401 || answer.status === 403 || answer.status === 410))
      this.#addresses.forget(key, pending)
    return answer
  }

  async #ask(owner: Exclude<FileOwner, { kind: "socket" }>): Promise<FileGrant> {
    const gateway = this.#options.gateway()
    const token = await this.#options.token()
    if (!gateway || !token) throw new Error(localWords("This Mac isn't signed in to Mako, so another computer's files can't be reached"))
    const body = owner.kind === "thread" ? { threadId: owner.threadId, files: true } : { deviceId: owner.deviceId, files: true }
    const fetchFile = this.#options.fetch ?? hostFetch
    const answer = await fetchFile(new URL("/v1/previews", gateway), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    })
    if (!answer.ok) throw new Error(`The gateway gave no address for its files (${answer.status})`)
    return FileGrantSchema.parse(await answer.json())
  }
}

const keyOf = (owner: Exclude<FileOwner, { kind: "socket" }>) => (owner.kind === "thread" ? `t:${owner.threadId}` : `d:${owner.deviceId}`)
