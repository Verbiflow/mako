import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import type { ThreadRef } from "../format.js"
import type { RecordStore } from "../record-store.js"
import type { RestoreInput } from "../record-restore.js"
import { STREAMS_ROOT } from "../record-streams.js"
import { restoreGate } from "../record-writers.js"
import { NativeStores } from "../read-only-sqlite.js"
import type { CursorProvider } from "./cursor.js"
import { coolCursorSdkAgent, warmCursorSdkAgent } from "./cursor-sdk-cold.js"
import { cursorSdkDirectoryName } from "./cursor-sdk-index.js"
import { cursorSdkStateRoot, cursorSdkStorePath } from "./cursor-sdk-paths.js"

type Source = Pick<RestoreInput, "harness" | "nativeId" | "installed"> & {
  store: RecordStore
  current(): boolean
}

export type CursorRetirement = Source & { refs: readonly ThreadRef[]; capture: number; fingerprint: string; beforeMs: number }
export type CursorReturn = Source & { path: string }

type Transfer = { retire: CursorRetirement } | { warm: CursorReturn }

// RecordStore serializes reconstruction but releases its turn before comparison. Bound private
// disk space and worker heaps to one agent per provider when several opens arrive together.
const transfers = new WeakMap<CursorProvider, Promise<void>>()
export function transferCursorAgent(provider: CursorProvider, stores: NativeStores, stateRoot: string, request: Transfer): Promise<boolean> {
  const previous = transfers.get(provider) ?? Promise.resolve()
  const result = previous.then(() => transferNow(provider, stores, stateRoot, request))
  transfers.set(provider, result.then(() => undefined, () => undefined))
  return result
}

/**
 * The catalog pins the verified account recovery and every binding. Reconstruct from the pinned records
 * in a private home, then compare the result with the SDK itself. A masked or partial capture cannot pass.
 */
async function transferNow(provider: CursorProvider, stores: NativeStores, stateRoot: string, request: Transfer): Promise<boolean> {
  const retirement = "retire" in request ? request.retire : undefined
  const proof = "warm" in request ? request.warm : request.retire
  const { harness, nativeId, store, installed } = proof
  const path = cursorSdkStorePath(stateRoot, nativeId)
  if (stores.strict || harness !== provider.harness || !nativeId || !proof.current()) return false
  if ("warm" in request && request.warm.path !== path) return false
  if (retirement) {
    const [ref] = retirement.refs
    if (retirement.refs.length !== 1 || !ref || ref.path !== path || ref.harness !== harness || ref.nativeId !== nativeId ||
      ref.childOf || ref.parentNativeId || ref.active || ref.locked || ref.copyOnly || ref.archived || ref.nativeArchived || ref.resumeUnavailable ||
      (ref.identity && ref.identity !== nativeId) || !ref.updatedAt || !(Date.parse(ref.updatedAt) < retirement.beforeMs)) return false
  }

  const verify = () => {
    const paths = store.pathsOf(harness, nativeId)
    const owner = store.sessionAt(path)
    return restoreGate(store.writers(harness, nativeId), installed).kind === "same-or-newer" &&
      store.captured(harness, nativeId) && paths.length === 1 && paths[0] === path && owner?.harness === harness && owner.nativeId === nativeId &&
      !store.parentAt(path) && !store.childPaths(harness, nativeId).length &&
      (!retirement || (retirement.capture > 0 && store.captureHead(harness, nativeId).capture === retirement.capture &&
        store.heldStamp(harness, nativeId) === retirement.fingerprint)) && proof.current() === true
  }
  if (!verify()) return false
  const home = await mkdtemp(join(store.folder, ".cursor-recovery-"))
  try {
    const recoveredRoot = cursorSdkStateRoot(home)
    const report = await store.restore({
      harness, nativeId, home, installed, stores: new NativeStores(true, home), held: () => !verify(),
      roots: [
        { name: "cursor-sdk", path: recoveredRoot },
        { name: "cursor", path: join(home, ".cursor") },
        { name: STREAMS_ROOT, path: join(home, STREAMS_ROOT) },
      ],
    })
    // Mako's own streams stay outside the SDK. No other native files or child databases may travel here.
    const checkpoint = `cursor-sdk:agents/${cursorSdkDirectoryName(nativeId)}/store.db`
    if (!report.written || report.diverged.length || report.kept.length || report.outdated || report.fork || report.deferred?.length ||
      report.actions.some((action) => !action.path.startsWith(`${STREAMS_ROOT}:`)) ||
      report.rows.some((row) => row.path !== "cursor-sdk:index.db" && row.path !== checkpoint)) return false
    const input = { stateRoot, stores, agentId: nativeId, path, recoveredRoot, verify }
    if (retirement) {
      const result = await coolCursorSdkAgent({
        ...input,
        beforeMs: retirement.beforeMs,
        records: () => {
          provider.storeWritten()
          return provider.records(path)
        },
      })
      return result.outcome === "removed"
    }
    const result = await warmCursorSdkAgent(input)
    if (result.outcome !== "restored" && result.outcome !== "present") return false
    provider.storeWritten()
    return true
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}
