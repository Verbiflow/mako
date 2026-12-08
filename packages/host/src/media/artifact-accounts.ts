import { createReadStream } from "node:fs"
import { artifactKeepQuery, ArtifactKeepSchema, ArtifactRecordAnswerSchema, machineArtifactBlobPath, machineArtifactsPath, type ArtifactKeep, type ArtifactManifest, type ArtifactRecordAnswer } from "@mako/protocol/run-artifacts"
import { hostFetch } from "../base/host-stopping.js"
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
      const path = (linked: MachineArtifactLink) => machineArtifactBlobPath(linked.machine, file.sha256)
      const held = await call("HEAD", path)
      if (held.status === 200) return
      if (held.status !== 404) throw await failed(held, "a file's hash")
      const body = createReadStream(file.path)
      const put = await call("PUT", path, { body, headers: { "content-type": "application/octet-stream", "content-length": String(file.bytes) }, ms: CALL_MS + Math.ceil(file.bytes / BYTES_PER_MS) })
      if (!put.ok) throw await failed(put, "a file's bytes")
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
  sendArtifact?(file: ArtifactFile): Promise<void>
  recordArtifacts?(manifest: ArtifactManifest): Promise<ArtifactRecordAnswer>
}

/** A device's artifacts, while its account's link is heard: signed out or offline, a turn's stay where it left them. */
export function deviceArtifactAccount(cloud: () => DeviceArtifactCloud | undefined): () => ArtifactAccount | undefined {
  return () => {
    const account = cloud()
    const { artifactKeep, sendArtifact, recordArtifacts } = account ?? {}
    if (!account?.accountHeard?.() || !artifactKeep || !sendArtifact || !recordArtifacts) return undefined
    return { keep: (thread, parent) => artifactKeep(thread, parent), send: (file) => sendArtifact(file), record: (manifest) => recordArtifacts(manifest) }
  }
}
