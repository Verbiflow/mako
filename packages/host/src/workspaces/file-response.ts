import { fileContentType } from "./file-media.js"
import { fitPage } from "../base/file-policy.js"
import { createReadStream } from "node:fs"
import { open, readFile, stat } from "node:fs/promises"
import { Readable } from "node:stream"

/** The largest page fitted to its frame; a larger one is served as it is and scrolls inside it. */
const FITTED_PAGE_LIMIT = 16 * 1024 * 1024

/** The whole file at `path`, as a fetch of its file URL answers; a missing file or a folder throws. */
export async function localFile(path: string, signal?: AbortSignal): Promise<Response> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error(`Not a file: ${path}`)
  // SAFETY: `Readable.toWeb` returns the runtime's own ReadableStream; only
  // the typings differ when DOM and Node declarations are both loaded.
  const body = Readable.toWeb(createReadStream(path, { signal })) as ReadableStream<Uint8Array>
  return new Response(body, { headers: { "content-length": String(info.size) } })
}

/**
 * Serve requested bytes from the authorized file; the source answers the
 * whole file. A page also reports its height to the frame showing it; what
 * it may do there is the route's `filePolicyHeaders`. `cacheable`: the URL
 * names this version of the file, so the renderer may keep what it loaded
 * instead of asking again on every mount. `crossOrigin`: an asset of a
 * sandboxed page, whose opaque origin needs CORS to load its fonts and
 * module scripts; its URL is the capability. `fitted`: a page its owning
 * host already fitted, kept as it came.
 */
export async function fileResponse(
  source: Response,
  path: string,
  request: Request,
  options: { cacheable?: boolean; crossOrigin?: boolean; fitted?: boolean } = {}
): Promise<Response> {
  const headers = new Headers(source.headers)
  let mime: string | undefined
  const prefixFile = await open(path, "r")
  try {
    const prefix = Buffer.alloc(4096)
    const { bytesRead } = await prefixFile.read(prefix, 0, prefix.length, 0)
    mime = await fileContentType(path, prefix.subarray(0, bytesRead))
  } finally {
    await prefixFile.close()
  }
  typedHeaders(headers, mime, options)
  if (mime === "text/html" && !options.fitted && Number(headers.get("content-length")) <= FITTED_PAGE_LIMIT) {
    await source.body?.cancel()
    const page = fitPage(await readFile(path))
    headers.set("content-length", String(page.length))
    headers.delete("accept-ranges")
    return new Response(new Uint8Array(page), { status: 200, headers })
  }
  const range = request.headers.get("range")
  if (!range)
    return new Response(source.body, { status: source.status, headers })
  await source.body?.cancel()
  const file = await open(path, "r")
  try {
    const { size } = await file.stat()
    const part = byteRange(range, size)
    if (!part) {
      await file.close()
      return unsatisfiable(size)
    }
    const { start, end } = part
    headers.set("content-range", `bytes ${start}-${end}/${size}`)
    headers.set("content-length", String(end - start + 1))
    const stream = file.createReadStream({
      start,
      end,
      autoClose: true,
      signal: request.signal,
    })
    // SAFETY: `Readable.toWeb` returns the runtime's own ReadableStream; only
    // the typings differ when DOM and Node declarations are both loaded.
    const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>
    return new Response(body, { status: 206, headers })
  } catch (error) {
    await file.close()
    throw error
  }
}

/** The headers a served file's type and route give it, whichever of its bytes go. */
export function typedHeaders(headers: Headers, mime: string | undefined, options: { cacheable?: boolean; crossOrigin?: boolean }): void {
  if (mime) headers.set("content-type", mime)
  headers.set("accept-ranges", "bytes")
  if (options.cacheable && !/^(?:video|audio)\//.test(mime ?? "")) headers.set("cache-control", "private, max-age=3600")
  if (options.crossOrigin) headers.set("access-control-allow-origin", "*")
}

/** The bytes a single `range` header asks of a file of `size` bytes, first and last; undefined for none it can have. */
export function byteRange(range: string, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!match || (!match[1] && !match[2])) return undefined
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return undefined
  return { start, end }
}

/** The answer to a range no byte of the file is in. */
export function unsatisfiable(size: number): Response {
  return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" } })
}
