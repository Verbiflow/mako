import { windowsDevicePath } from "@mako/host/contracts/local-folder"
import { looksLikePersonalRuns } from "@mako/host/contracts/chat-folders"
import { projectPathKey } from "@mako/host/contracts/worktree-paths"
import { journalId } from "@mako/host/contracts/placed-view"
import { getMako, hasBridge } from "@/lib/bridge"
import { workspaceName } from "@/lib/format"
import { createHook, createStore } from "./store"
import type { ProjectDevice } from "./synced-project"

interface Connection {
  local: string
  place: ProjectDevice
  rows: string[]
}

const empty = { rows: new Map<string, string>(), paths: new Map<string, string>(), projects: new Map<string, Connection[]>() }
export const projectLinks = createStore(empty)
export const useProjectLinks = createHook(projectLinks)

function publish(confirmed: Connection[]) {
  if (!confirmed.length) {
    projectLinks.set(empty)
    return
  }
  const rows = new Map<string, string>()
  const paths = new Map<string, string>()
  const projects = new Map<string, Connection[]>()
  for (const item of confirmed) {
    const local = projectPathKey(item.local)
    for (const id of item.rows) rows.set(id, local)
    paths.set(projectPathKey(item.place.folder), local)
    const held = projects.get(local)
    if (held) held.push(item)
    else projects.set(local, [item])
  }
  projectLinks.set({ rows, paths, projects })
}

// A regular project called Automations must not make the two personal folders ambiguous.
const candidateName = (path: string) => looksLikePersonalRuns(path) ? "Mako/Chats/Automations" : workspaceName(path).toLowerCase()

/** Narrow the idle pass to plausible pairs. A name can rule out work, never prove identity. */
function candidates(prepared: ReadonlySet<string>) {
  const locals = new Map<string, string>()
  const peers = new Map<string, { place: ProjectDevice; rows: string[] }>()
  const ambiguous = new Set<string>()
  const byPath = new Map<string, string>()
  const names = new Set<string>()
  const repeated = new Set<string>()
  return {
    local(path: string) {
      const name = candidateName(path)
      const held = locals.get(name)
      if (held === undefined) locals.set(name, path)
      else if (projectPathKey(held) !== projectPathKey(path)) locals.set(name, "")
      else if (windowsDevicePath(held) && !windowsDevicePath(path)) locals.set(name, path)
    },
    listed(place: ProjectDevice, id: string) {
      const path = projectPathKey(place.folder)
      const key = JSON.stringify([place.source.device, path])
      const other = byPath.get(path)
      if (other && other !== key) {
        ambiguous.add(other)
        ambiguous.add(key)
      }
      byPath.set(path, key)
      const held = peers.get(key)
      if (!held) {
        const name = JSON.stringify([place.source.device, candidateName(path)])
        if (names.has(name)) repeated.add(name)
        names.add(name)
        peers.set(key, { place, rows: [id] })
      } else {
        // The listing identifies the project even when this window holds a
        // saved page or a refusal. Only a live sibling can confirm the link.
        if (!place.offline && (held.place.offline || prepared.has(place.source.conversation))) held.place = place
        held.rows.push(id)
      }
    },
    pairs() {
      const result: Connection[] = []
      for (const [key, item] of peers) {
        if (ambiguous.has(key) || item.place.offline) continue
        const name = candidateName(item.place.folder)
        const local = repeated.has(JSON.stringify([item.place.source.device, name])) ? "" : locals.get(name) ?? ""
        result.push({ local, ...item })
      }
      return result
    },
  }
}

export type ProjectCandidates = ReturnType<typeof candidates>

/** One read at a time, once per stable placement. No network work on render or clicks. */
export function checkProjectLinks() {
  let epoch = 0
  let active: Connection[] = []
  let previous = ""
  const prepared = new Set<string>()
  const answers = new Map<string, Promise<string | null>>()
  const address = ({ local, place }: Connection) => JSON.stringify([local, place.folder, place.source])
  const clear = () => {
    ++epoch
    previous = ""
    active = []
    prepared.clear()
    answers.clear()
    publish([])
  }
  return {
    clear,
    candidates: () => candidates(prepared),
    recheck(conversation?: string) {
      epoch++
      previous = ""
      if (!conversation) answers.clear()
      else {
        // A project change names the journal. Invalidate each matching view and recheck its own source.
        for (const pair of active) if (pair.rows.some(id => journalId(id) === conversation)) {
          answers.delete(address(pair))
          prepared.delete(pair.place.source.conversation)
        }
        prepared.add(conversation)
      }
    },
    current: (test: (place: ProjectDevice) => boolean) => active.every(item => test(item.place)),
    async check(device: string, pairs: Connection[]) {
      if (!hasBridge() || !getMako().projectLink || !pairs.length) return clear()
      // Retain at most one preference per active project, scoped to this enrollment.
      if (prepared.size) {
        const keep = pairs.map(pair => pair.place.source.conversation).filter(id => prepared.has(id))
        prepared.clear()
        for (const id of keep) prepared.add(id)
      }
      const stamp = JSON.stringify([device, pairs])
      if (stamp === previous) return
      previous = stamp
      active = pairs
      const mine = ++epoch
      const keys = pairs.map(address)
      const keep = new Set(keys)
      for (const key of answers.keys()) if (!keep.has(key)) answers.delete(key)
      // A receipt can point to a folder with a different name, or no local Thread yet.
      const scope = { account: pairs[0]!.place.source.account, device, roots: pairs.map(({ place }) => ({ device: place.source.device, folder: place.folder })) }
      const hints = new Set(await getMako().projectHints?.(scope).catch(() => []))
      if (epoch !== mine) return
      const confirmed: Connection[] = []
      for (const [index, pair] of pairs.entries()) {
        const key = keys[index]!
        const { folder, source } = pair.place
        if (!pair.local && !hints.has(index) && !/[\\/]\.mako[\\/]projects[\\/]/i.test(folder)) continue
        const read = answers.get(key) ?? getMako().projectLink({ folder, source }, pair.local).catch(() => null)
        answers.set(key, read)
        const linked = await read
        if (epoch !== mine) return
        if (linked) confirmed.push({ ...pair, local: linked })
      }
      publish(confirmed)
    },
  }
}
