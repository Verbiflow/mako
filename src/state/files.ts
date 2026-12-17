import { useEffect, useMemo, useSyncExternalStore } from "react"
import { getMako, hasBridge } from "@/lib/bridge"
import type { WorkspaceFile } from "@/lib/types"
import { workspaceFiles } from "./file-tree"
import { useTranscriptOwner } from "./transcript-owner"
import { useWorkspaceTransition } from "./workspace-transition"
import { useSession } from "@/state/session"

/**
 * The workspace file index, loaded lazily.
 *
 * Nothing needs this until the moment someone types `@`, and a large repo's
 * file list is the kind of payload that has no business being in the boot
 * path. It is fetched on first use and refreshed when the workspace moves.
 */

type FileIndex =
  | { kind: "loading"; files: WorkspaceFile[] }
  | { kind: "ready"; files: WorkspaceFile[] }
  | { kind: "failed"; files: WorkspaceFile[]; error: string }
const EMPTY_INDEX: FileIndex = { kind: "loading", files: [] }
let index: FileIndex = EMPTY_INDEX
let loadedFor: string | null = null
let loadGeneration = 0
let inFlightFor: string | null = null
const listeners = new Set<() => void>()

function publish() {
  for (const listener of listeners) listener()
}

function load(key: string) {
  if (inFlightFor === key || loadedFor === key || !hasBridge()) return
  const mine = ++loadGeneration
  inFlightFor = key
  void getMako()
    .listFiles()
    .then((next) => {
      if (mine !== loadGeneration) return
      index = { kind: "ready", files: next }
      loadedFor = key
      publish()
    })
    .catch((error) => {
      if (mine !== loadGeneration) return
      loadedFor = key
      index = {
        kind: "failed",
        files: [],
        error:
          error instanceof Error
            ? error.message
            : "Could not read project files",
      }
      publish()
    })
    .finally(() => {
      if (mine === loadGeneration) inFlightFor = null
    })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** `active` gates the fetch, so merely rendering the composer costs nothing. */
export function useWorkspaceFiles(active: boolean) {
  const cwd = useSession(state => state.meta?.cwd)
  const elsewhere = useSession(state => state.elsewhere)
  const opened = useSession(state => state.workspaceOwner)
  const current = useTranscriptOwner(elsewhere)
  const owner = elsewhere ? JSON.stringify([elsewhere, opened]) : undefined
  const ready = useWorkspaceTransition(state => state.kind === "ready") &&
    (!elsewhere || (!current.unavailable && opened === current.generation))
  const source = useMemo(() => ready && cwd ? workspaceFiles(cwd, owner) : undefined, [ready, cwd, owner])

  useEffect(() => {
    if (active && source) load(source.key)
  }, [active, source])

  const snapshot = () => (source && loadedFor === source.key ? index : EMPTY_INDEX)
  return { ...useSyncExternalStore(subscribe, snapshot, snapshot), source }
}
