import { stat } from "node:fs/promises"
import type { AgentHost } from "./agent-host.js"
import { fileIdentity, verifyFilePreview } from "./file-previews.js"
import { fileResponse, localFile } from "./file-response.js"
import { renditionKind, type MediaRenditions } from "./media-renditions.js"
import type { OwnedFiles } from "./owned-files.js"
import { workspacePreviewPath } from "./preview-path.js"

/**
 * The two ways the host reads a `mako-file://` URL, kept apart on purpose:
 *
 * - `readSignedFile` serves only a file whose signed URL this host issued (`mako-file://asset/…`, `file-previews.ts`).
 *   It is what reaches the account's other devices and cloud machines through the gateway (`PortRelay`).
 * - `readWindowFile` serves that, and also a path in the window's open workspace (`mako-file://workspace/…`), with
 *   absolute paths allowed: the desktop window and the browser gateways on this Mac's socket, which already act as the
 *   person on it. Never hand it to the gateway: anything that can reach it can read any file the person can. For the
 *   same reason a signed URL it reads doesn't expire: only a changed file or another host's URL is refused.
 */

/**
 * A signed file, or a smaller picture of it (`?rendition=poster|thumbnail|inline`), or one another host signed that this one
 * serves for it (`owned`); anything else is not found. `ageless`: only for `readWindowFile` (`verifyFilePreview`).
 */
export async function readSignedFile(request: Request, renditions: MediaRenditions, owned?: OwnedFiles, options: { ageless?: boolean } = {}): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 })
  const grant = await verifyFilePreview(request.url, Date.now(), options)
  if (grant.kind === "refused") return new Response(`Refused: ${grant.reason}`, { status: 403 })
  if (grant.kind === "invalid") return new Response("Not found", { status: 404 })
  if (grant.kind === "owned") return owned ? owned.serve(grant, request) : new Response("Not found", { status: 404 })
  // A thumbnail that can't be made is the file itself.
  const kind = renditionKind(new URL(request.url).searchParams.get("rendition"))
  if (grant.entry && kind) {
    const info = await stat(grant.path)
    const made = await renditions.rendition(grant.path, fileIdentity(info), kind)
    if (made) return fileResponse(await localFile(made, request.signal), made, request, { cacheable: true })
    if (kind === "poster") return new Response("No poster", { status: 404 })
  }
  return fileResponse(await localFile(grant.path, request.signal), grant.path, request, { cacheable: true, crossOrigin: !grant.entry })
}

/** What the desktop window reads: a signed file, or else a path its open workspace resolves. Never the gateway's. */
export async function readWindowFile(request: Request, withHost: <T>(run: (host: Pick<AgentHost, "resolvePath">) => T | Promise<T>) => Promise<T>, renditions: MediaRenditions, owned?: OwnedFiles): Promise<Response> {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 })
  const path = workspacePreviewPath(request.url)
  // It could ask for the path itself, so a URL it was handed is honoured however long ago that was.
  if (!path) return readSignedFile(request, renditions, owned, { ageless: true })
  try {
    return await withHost(async (host) => {
      const absolute = await host.resolvePath(path)
      return fileResponse(await localFile(absolute, request.signal), absolute, request)
    })
  } catch {
    return new Response("Not found", { status: 404 })
  }
}
