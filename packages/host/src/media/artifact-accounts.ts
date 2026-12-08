import { createReadStream } from "node:fs"
import {
  ARTIFACT_PART_BYTES, ARTIFACT_PART_SHA256_HEADER, artifactKeepQuery, ArtifactKeepSchema, artifactPartPath, artifactParts, ArtifactRecordAnswerSchema, artifactUploadPath, ArtifactUploadSchema,
  machineArtifactBlobPath, machineArtifactsPath, type ArtifactKeep, type ArtifactManifest, type ArtifactRecordAnswer, type ArtifactUpload,
} from "@mako/protocol/run-artifacts"
import { hostFetch } from "../base/host-stopping.js"
import type { ArtifactBlobAnswer, ArtifactBlobRequest } from "../contracts/artifact-blobs.js"
import type { ArtifactAccount, ArtifactFile } from "./run-artifacts.js"

/** Where a cloud machine reaches the account, and as whom: its machine's link. */
export type MachineArtifactLink = { gatewayUrl: string; machine: string; credential: string }

/** How long a call waits for the account's answer; a file's upload gets this plus its bytes at a slow link's pace. */
const CALL_MS = 30_000
const BYTES_PER_MS = 256

/**
 * A cloud machine's artifacts, on its own credential as its link holds it now (`machineArtifactsPath`): for its Thread
 * alone, which the account reads from the credential, never from what's sent. Undefined until the machine is linked.
 */
export function machineArtifactAccount(link: () => MachineArtifactLink | null, own: (thread: string) => boolean, fetching: typeof fetch = hostFetch): () => ArtifactAccount | undefined {
  const call = async (method: string, path: (linked: MachineArtifactLink) => string, init: { body?: string | NodeJS.ReadableStream; headers?: Record<string, string>; ms?: number } = {}): Promise<Response> => {
    const linked = link()
    if (!linked) throw new Error("this machine isn't linked to Mako's cloud")
    const request: RequestInit = { method, headers: { authorization: `Bearer ${linked.credential}`, accept: "application/json", ...init.headers }, signal: AbortSignal.timeout(init.ms ?? CALL_MS) }
    // A file's bytes go as they're read (Node's fetch takes a stream, half duplex); JSON as text.
    if (init.body !== undefined) Object.assign(request, { body: init.body, duplex: "half" })
    return fetching(new URL(path(linked), linked.gatewayUrl), request)
  }
  const failed = async (response: Response, what: string) => new Error(`Mako's cloud answered ${response.status} to ${what}: ${(await response.text().catch(() => "")).slice(0, 300)}`)
  const account: ArtifactAccount = {
    async keep(thread, parent): Promise<ArtifactKeep> {
      // Its own Thread, named by its credential (its host's ID for it isn't the account's), or a Fin it runs for it,
      // which the account takes only within its tree.
      const named = own(thread) ? undefined : thread
      const lead = parent === undefined || own(parent) ? undefined : parent
      const response = await call("GET", (linked) => `${machineArtifactsPath(linked.machine)}${artifactKeepQuery(named, lead)}`)
      // A gateway from before artifacts keeps none.
      if (response.status === 404) return { keep: false, used: { bytes: 0, files: 0 } }
      if (!response.ok) throw await failed(response, "whether its Thread keeps artifacts")
      return ArtifactKeepSchema.parse(await response.json())
    },
    async send(file: ArtifactFile): Promise<void> {
      await sendArtifactFile(file, async (method, path, body) => {
        const at = (linked: MachineArtifactLink) => `${machineArtifactBlobPath(linked.machine, file.sha256)}${path}`
        if (!body) return call(method, at)
        if ("json" in body) return call(method, at, { body: JSON.stringify(body.json), headers: { "content-type": "application/json" } })
        const stream = createReadStream(body.file, { start: body.start, end: body.start + body.bytes - 1 })
        return call(method, at, { body: stream, headers: { "content-type": "application/octet-stream", "content-length": String(body.bytes), ...body.headers }, ms: CALL_MS + Math.ceil(body.bytes / BYTES_PER_MS) })
      })
    },
    async record(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer> {
      const response = await call("POST", (linked) => machineArtifactsPath(linked.machine), { body: JSON.stringify(manifest), headers: { "content-type": "application/json" } })
      if (!response.ok) throw await failed(response, "a turn's manifest")
      return ArtifactRecordAnswerSchema.parse(await response.json())
    },
  }
  return () => (link() ? account : undefined)
}

/** What a device's artifacts go through: its Mako account, on its own connection token. */
export type DeviceArtifactCloud = {
  accountHeard?(): boolean
  artifactKeep?(thread: string, parent: string | undefined): Promise<ArtifactKeep>
  /** One request on a file's blob path, on the device's token (`ArtifactBlobRequest`), its file's SHA-256 first. */
  artifactBlob?(sha256: string, ...request: Parameters<ArtifactBlobRequest>): ReturnType<ArtifactBlobRequest>
  recordArtifacts?(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer>
}

/** A device's artifacts, while its account's link is heard: signed out or offline, a turn's stay where it left them. */
export function deviceArtifactAccount(cloud: () => DeviceArtifactCloud | undefined): () => ArtifactAccount | undefined {
  return () => {
    const account = cloud()
    const { artifactKeep, artifactBlob, recordArtifacts } = account ?? {}
    if (!account?.accountHeard?.() || !artifactKeep || !artifactBlob || !recordArtifacts) return undefined
    return {
      keep: (thread, parent) => artifactKeep(thread, parent),
      send: (file) => sendArtifactFile(file, (method, path, body) => artifactBlob(file.sha256, method, path, body)),
      record: (manifest) => recordArtifacts(manifest),
    }
  }
}

/**
 * One file's bytes to the account, by its hash, as a machine and a device both send them: nothing when it's held; whole
 * up to `ARTIFACT_PART_BYTES`; else in parts, each read from the file as it's sent and checked by its SHA-256, the
 * parts the account holds already (an upload a host before a restart, or a machine before a pause, began) skipped.
 */
export async function sendArtifactFile(file: ArtifactFile, request: ArtifactBlobRequest): Promise<void> {
  const failed = async (answer: ArtifactBlobAnswer, what: string) => new Error(`Mako's cloud answered ${answer.status} to ${what}: ${(await answer.text().catch(() => "")).slice(0, 300)}`)
  const held = await request("HEAD", "")
  if (held.status === 200) return
  if (held.status !== 404) throw await failed(held, "a file's hash")
  if (file.bytes <= ARTIFACT_PART_BYTES || !file.parts) {
    const put = await request("PUT", "", { file: file.path, start: 0, bytes: file.bytes })
    if (!put.ok) throw await failed(put, "a file's bytes")
    return
  }
  const parts = file.parts
  if (parts.length !== artifactParts(file.bytes)) throw new Error("a file's parts weren't measured whole")
  // 204: held after all. 201: begun. 200: the upload under way, with the parts it holds.
  const begin = async (): Promise<ArtifactUpload | undefined> => {
    const started = await request("POST", artifactUploadPath(""), { json: { bytes: file.bytes } })
    if (started.status === 204) return undefined
    if (!started.ok) throw await failed(started, "an upload in parts")
    return ArtifactUploadSchema.parse(JSON.parse(await started.text()))
  }
  let upload = await begin()
  // Once more from the start when the account let the upload go (404), or lost a part (409): then it's a failure.
  for (let round = 0; upload; round++) {
    const have = new Set(upload.parts)
    let gone = false
    for (let part = 1; part <= parts.length && !gone; part++) {
      if (have.has(part)) continue
      const start = (part - 1) * ARTIFACT_PART_BYTES
      const sent = await request("PUT", artifactPartPath("", upload.upload, part), { file: file.path, start, bytes: Math.min(ARTIFACT_PART_BYTES, file.bytes - start), headers: { [ARTIFACT_PART_SHA256_HEADER]: parts[part - 1]! } })
      if (sent.status === 404 && round === 0) gone = true
      else if (!sent.ok) throw await failed(sent, `part ${part} of ${parts.length}`)
    }
    if (gone) {
      upload = await begin()
      continue
    }
    const done = await request("POST", `${artifactUploadPath("")}/${encodeURIComponent(upload.upload)}`)
    if (done.ok) return
    if (round > 0 || (done.status !== 409 && done.status !== 404)) throw await failed(done, "an upload's end")
    upload = done.status === 409 ? ArtifactUploadSchema.parse(JSON.parse(await done.text())) : await begin()
  }
}
