import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { open, stat } from "node:fs/promises"
import { compareNativeCheckpoint, type ProviderBinding, type ResumeVerdict } from "../contracts/conversation-control.js"
import type { MakoProcesses, ProviderActivityResult, ProviderProcessProbe } from "../threads/index.js"

const TAIL_BYTES = 64 * 1024
const LEGACY_DIGEST = /^[0-9a-f]{64}$/

/**
 * Identity plus the record's last 64 KB. A native store only grows, so any
 * append moves the size and the stamp; the tail digest catches a same-size
 * rewrite inside one clock tick. Hashing whole records once took ten seconds
 * for a 3.7 GB Codex session on every thread click.
 */
export async function nativeCheckpoint(
  path: string,
  previous?: string
): Promise<string | undefined> {
  if (previous && LEGACY_DIGEST.test(previous)) return legacyDigest(path)
  try {
    const handle = await open(path, "r")
    try {
      const before = await handle.stat({ bigint: true })
      if (!before.isFile()) return undefined
      const length = Number(before.size < BigInt(TAIL_BYTES) ? before.size : BigInt(TAIL_BYTES))
      const tail = Buffer.alloc(length)
      await handle.read(tail, 0, length, Number(before.size) - length)
      const after = await handle.stat({ bigint: true })
      if (before.size !== after.size || before.mtimeNs !== after.mtimeNs) return undefined
      const digest = createHash("sha256").update(tail).digest("hex").slice(0, 32)
      return `v2:${before.size}:${before.mtimeNs}:${before.ctimeNs}:${before.ino}:${digest}`
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}

/** Bindings saved before v2 hold a whole-record digest; only those pay for one. */
async function legacyDigest(path: string): Promise<string | undefined> {
  try {
    const before = await stat(path)
    if (!before.isFile()) return undefined
    const hash = createHash("sha256")
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    const after = await stat(path)
    if (
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      before.ino !== after.ino
    )
      return undefined
    return hash.digest("hex")
  } catch {
    return undefined
  }
}

/** Native record evidence; adapters interpret stores, shared policy compares history. */
export type NativeResumeRecord =
  | { kind: "available"; checkpoint: string }
  | { kind: "unavailable"; reason: string }

export type NativeResumeReader = (binding: ProviderBinding) => Promise<NativeResumeRecord>

/** Where a native record stands now, compared in the form of the checkpoint it was saved with (`previous`). */
export type NativeCheckpoint = (path: string, previous?: string) => Promise<string | undefined>

function fileReader(checkpoint: NativeCheckpoint): NativeResumeReader {
  return async (binding) => {
    const current = binding.path ? await checkpoint(binding.path, binding.checkpoint) : undefined
    return current === undefined
      ? { kind: "unavailable", reason: "The native record is missing or changed while it was being read." }
      : { kind: "available", checkpoint: current }
  }
}
const readNativeFile = fileReader(nativeCheckpoint)

/**
 * Native facts only. A copy reads a source without claiming its executor. `unchecked`: whether another program has the
 * session open couldn't be told (the probe's reason), which is no evidence that one has.
 */
export type NativeResumeEvidence =
  | { kind: "available"; checkpoint: string; strategy: "same-session" | "copy"; unchecked?: OwnershipUnchecked }
  | Exclude<ResumeVerdict, { kind: "resumable" }>

/** Why an ownership probe gave no answer: it has none for this harness, or the one it ran said it couldn't tell. */
export type OwnershipUnchecked = "no-probe" | Extract<ProviderActivityResult, { kind: "unavailable" }>["reason"]

export function assessResumeEvidence(binding: ProviderBinding, evidence: NativeResumeEvidence): ResumeVerdict {
  return evidence.kind === "available"
    ? { kind: "resumable", record: compareNativeCheckpoint(binding.checkpoint, evidence.checkpoint) }
    : evidence
}

/**
 * The resume evidence of a harness whose sessions are regular files. A
 * harness that writes its own bookkeeping into a session after the
 * conversation stops passes a `checkpoint` that leaves it out.
 */
export function fileResumeEvidence(probe: ProviderProcessProbe, checkpoint: NativeCheckpoint = nativeCheckpoint) {
  const read = checkpoint === nativeCheckpoint ? readNativeFile : fileReader(checkpoint)
  return {
    checkpoint,
    inspect: (binding: ProviderBinding, mako?: MakoProcesses) => inspectNativeSession(binding, probe, read, mako),
  }
}

/** Shared ownership and history policy, with regular-file reading as the legacy default. */
export async function resumeVerdict(
  binding: ProviderBinding,
  probe: ProviderProcessProbe | undefined,
  readRecord: NativeResumeReader = readNativeFile
): Promise<ResumeVerdict> {
  return assessResumeEvidence(binding, await inspectNativeSession(binding, probe, readRecord))
}

/**
 * Adapters supply store reading and ownership evidence; no history policy.
 *
 * Only a holder seen holds: a probe that can't answer (none for this harness, lsof or the Windows helper failing, a
 * timeout, an inventory it can't complete) is no evidence that another program has the session, and the record goes
 * on. Where a harness refuses a second writer itself, that refusal is what keeps two apart (`SessionBusyError`). Every
 * other answer that couldn't tell once held a message on the long backoff: 36 messages on one Mac, 4.7 minutes at the
 * median and 41 at worst, and every Codex resume on one Windows PC.
 */
export async function inspectNativeSession(
  binding: ProviderBinding,
  probe: ProviderProcessProbe | undefined,
  readRecord: NativeResumeReader,
  mako?: MakoProcesses
): Promise<NativeResumeEvidence> {
  if (!binding.nativeId)
    return { kind: "unavailable", reason: "The saved binding has no native session ID." }
  if (!binding.path)
    return { kind: "unavailable", reason: "The native session source has not been located." }
  let unchecked: OwnershipUnchecked | undefined = "no-probe"
  if (probe) {
    const limit = AbortSignal.timeout(probe.timeoutMs ?? 6_000)
    const activity = await probe
      .probe(limit, { nativeId: binding.nativeId, path: binding.path, ...mako && { mako } })
      .catch(() => ({ kind: "unavailable" as const, reason: limit.aborted ? "timeout" as const : "failed" as const }))
    if (activity.kind === "available") {
      const holder = activity.sessions.find((session) => session.nativeId === binding.nativeId || session.path === binding.path)
      if (holder) return { kind: "held", by: holder.detail ?? `another ${binding.provider} process` }
      unchecked = undefined
    } else unchecked = activity.reason
  }
  const record = await readRecord(binding)
  if (record.kind === "unavailable") return record
  return { kind: "available", checkpoint: record.checkpoint, strategy: "same-session", ...unchecked && { unchecked } }
}
