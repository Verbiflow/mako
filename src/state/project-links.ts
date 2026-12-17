import { worktreePathKey } from "@mako/host/contracts/worktree-paths"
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
    const local = worktreePathKey(item.local)
    for (const id of item.rows) rows.set(id, local)
    paths.set(worktreePathKey(item.place.folder), local)
    const held = projects.get(local)
    if (held) held.push(item)
    else projects.set(local, [item])
  }
  projectLinks.set({ rows, paths, projects })
}

const leaf = (path: string) => workspaceName(path).toLowerCase()

/** Narrow the idle pass to plausible pairs. A name can rule out work, never prove identity. */
export function candidates() {
  const locals = new Map<string, string>()
  const peers = new Map<string, { place: ProjectDevice; rows: string[] }>()
  const ambiguous = new Set<string>()
  const byPath = new Map<string, string>()
  return {
    local(path: string) {
      const name = leaf(path)
      const held = locals.get(name)
      if (held === undefined) locals.set(name, path)
      else if (worktreePathKey(held) !== worktreePathKey(path)) locals.set(name, "")
    },
    listed(place: ProjectDevice, id: string) {
      const path = worktreePathKey(place.folder)
      const key = JSON.stringify([place.source.device, leaf(path)])
      const other = byPath.get(path)
      if (other && other !== key) {
        ambiguous.add(other)
        ambiguous.add(key)
      }
      byPath.set(path, key)
      const held = peers.get(key)
      if (!held) peers.set(key, { place, rows: [id] })
      else if (worktreePathKey(held.place.folder) !== path) ambiguous.add(key)
      else {
        if (held.place.offline && !place.offline) held.place = place
        held.rows.push(id)
      }
    },
    pairs() {
      const result: Connection[] = []
      for (const [key, item] of peers) {
        const local = locals.get(leaf(item.place.folder))
        if (!local || ambiguous.has(key) || item.place.offline || worktreePathKey(local) === worktreePathKey(item.place.folder)) continue
        result.push({ local, ...item })
      }
      return result
    },
  }
}

/** One read at a time, once per stable placement. No network work on render or clicks. */
export function checkProjectLinks() {
  let epoch = 0
  let active: Connection[] = []
  let previous = ""
  const answers = new Map<string, Promise<boolean>>()
  const clear = () => {
    ++epoch
    previous = ""
    active = []
    answers.clear()
    publish([])
  }
  return {
    clear,
    recheck() {
      previous = ""
      answers.clear()
    },
    current: (test: (place: ProjectDevice) => boolean) => active.every(item => test(item.place)),
    async check(device: string, pairs: Connection[]) {
      if (!hasBridge() || !getMako().projectLink || !pairs.length) return clear()
      const stamp = JSON.stringify([device, pairs])
      if (stamp === previous) return
      previous = stamp
      active = pairs
      const mine = ++epoch
      const keys = pairs.map(({ local, place }) => JSON.stringify([device, local, place.folder, place.source]))
      const keep = new Set(keys)
      for (const key of answers.keys()) if (!keep.has(key)) answers.delete(key)
      const confirmed: Connection[] = []
      for (const [index, pair] of pairs.entries()) {
        const key = keys[index]!
        const { folder, source } = pair.place
        const read = answers.get(key) ?? getMako().projectLink({ folder, source }, pair.local).catch(() => false)
        answers.set(key, read)
        const linked = await read
        if (epoch !== mine) return
        if (linked) confirmed.push(pair)
      }
      publish(confirmed)
    },
  }
}
