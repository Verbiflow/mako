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

/** Narrow the roster to plausible pairs. A name can rule out work, never prove identity. */
function candidates(prepared: ReadonlySet<string>, selected: ReadonlySet<string>) {
  const locals = new Map<string, string>()
  const peers = new Map<string, { place: ProjectDevice; rows: string[]; priority: number }>()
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
    listed(place: ProjectDevice, id: string, live: boolean) {
      const path = projectPathKey(place.folder)
      const key = JSON.stringify([place.source.device, path])
      const other = byPath.get(path)
      if (other && other !== key) {
        ambiguous.add(other)
        ambiguous.add(key)
      }
      byPath.set(path, key)
      // A saved page may join a group but cannot confirm it. Prefer the prepared
      // Session, then a live answer. Keep a tie stable when the list reorders.
      const priority = place.offline ? 0 : prepared.has(place.source.conversation) ? 3 : live ? 2 : 1
      const held = peers.get(key)
      if (!held) {
        const name = JSON.stringify([place.source.device, candidateName(path)])
        if (names.has(name)) repeated.add(name)
        names.add(name)
        peers.set(key, { place, rows: [id], priority })
      } else {
        if (priority > held.priority || (priority === held.priority && selected.has(id))) {
          held.place = place
          held.priority = priority
        }
        held.rows.push(id)
      }
    },
    // An away owner's pair stays: it can't prove a link, but one it proved still files its rows (`check`).
    pairs() {
      const result: Connection[] = []
      for (const [key, item] of peers) {
        if (ambiguous.has(key)) continue
        const name = candidateName(item.place.folder)
        const local = repeated.has(JSON.stringify([item.place.source.device, name])) ? "" : locals.get(name) ?? ""
        result.push({ local, place: item.place, rows: item.rows })
      }
      return result
    },
  }
}

export type ProjectCandidates = ReturnType<typeof candidates>

/** Check each stable placement once. No network work on render or clicks. */
export function checkProjectLinks() {
  let epoch = 0
  let active: Connection[] = []
  const shown = new Map<string, Connection>()
  let hintRead: { key: string; result: Promise<number[]> } | undefined
  let previous = ""
  const prepared = new Set<string>()
  const answers = new Map<string, { hint: string; read: Promise<string | null>; verified?: string }>()
  const address = ({ place }: Connection) => JSON.stringify([place.folder, place.source])
  const heading = ({ local, place }: Connection) => JSON.stringify([local, place.folder, place.source.device])
  // Batch simultaneous results. Always read the current roster here, so a
  // withdrawal between two replies also takes effect before publication.
  let queued = false
  const update = () => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      publish(active.flatMap(pair => shown.get(heading(pair)) ?? []))
    })
  }
  const clear = () => {
    ++epoch
    previous = ""
    active = []
    prepared.clear()
    answers.clear()
    hintRead = undefined
    shown.clear()
    publish([])
  }
  return {
    clear,
    candidates: () => candidates(prepared, new Set(active.map(({ place }) => place.view ?? place.source.conversation))),
    recheck(conversation?: string) {
      epoch++
      hintRead = undefined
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
    retain(test: (place: ProjectDevice) => boolean) {
      // One placement leaving must revoke its own proof immediately, without
      // repeating unrelated refusals or forgetting other prepared Sessions.
      const kept = active.filter(pair => {
        if (test(pair.place)) return true
        answers.delete(address(pair))
        prepared.delete(pair.place.source.conversation)
        return false
      })
      if (kept.length !== active.length) {
        active = kept
        previous = ""
        ++epoch
      }
      // A live sibling can supersede a catalog row. Its predecessor's proof
      // counts only while that exact placement remains available.
      const before = shown.size
      for (const [key, pair] of shown) if (!test(pair.place)) shown.delete(key)
      if (before !== shown.size) publish([...shown.values()])
    },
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
      const keep = new Map(answers.size ? pairs.map(pair => [address(pair), pair.local]) : [])
      for (const [key, answer] of answers) {
        const hint = keep.get(key)
        if (hint === undefined || (answer.hint && answer.hint !== hint)) answers.delete(key)
      }
      // Only an unmatched root needs a receipt hint. A managed peer can name
      // our original checkout and a matched local candidate already needs proof.
      // An away owner answers nothing, so nothing is asked of it. What it proved before it went still files its rows
      // here, so its Threads stay under this device's heading while it's away; starting one there waits for it
      // (`availableProject`).
      const away = pairs.filter(pair => pair.place.offline)
      for (const pair of away) {
        const group = heading(pair)
        const answer = answers.get(address(pair))
        if (answer?.verified && answer.hint === pair.local) {
          const result = { ...pair, local: answer.verified }
          if (JSON.stringify(shown.get(group)) === JSON.stringify(result)) continue
          shown.set(group, result)
          update()
        } else if (shown.delete(group)) update()
      }
      const ready = pairs.filter(pair => pair.local && !pair.place.offline)
      const unknown: Connection[] = []
      for (const pair of pairs) if (!pair.local && !pair.place.offline) {
        if (/[\\/]\.mako[\\/]projects[\\/]/i.test(pair.place.folder)) ready.push(pair)
        else unknown.push(pair)
      }
      const hints = async () => {
        if (!unknown.length || !getMako().projectHints) return []
        const roots = unknown.map(({ place }) => ({ device: place.source.device, folder: place.folder }))
        const scope = { account: pairs[0]!.place.source.account, device, roots }
        const key = JSON.stringify(scope)
        if (hintRead?.key === key) return hintRead.result
        const result = getMako().projectHints(scope).catch(() => [])
        hintRead = { key, result }
        const indices = await result
        if (hintRead?.result === result) hintRead = undefined
        return indices
      }
      const present = new Set(pairs.map(heading))
      for (const [key, proof] of shown) if (!present.has(key)) {
        shown.delete(key)
        // A saved checkout may be confirmed before the local Thread catalog
        // arrives. Keep that heading when the catalog adds exactly its root.
        const source = address(proof)
        if (keep.get(source) === proof.local && answers.get(source)?.verified === proof.local) shown.set(heading(proof), proof)
        else update()
      }
      const compare = async (pair: Connection) => {
        const key = address(pair)
        const { folder, source } = pair.place
        let answer = answers.get(key)
        if (answer && answer.hint !== pair.local) {
          // Only the empty hint can acquire a candidate. Join an outstanding
          // comparison, but never transfer its proof to a different checkout.
          const verified = await answer.read
          if (epoch !== mine) return
          if (verified === pair.local) answer.hint = pair.local
          else answer = undefined
        }
        if (!answer) {
          answer = { hint: pair.local, read: getMako().projectLink({ folder, source }, pair.local).catch(() => null) }
          answers.set(key, answer)
        }
        const linked = await answer.read
        if (epoch !== mine) return
        const group = heading(pair)
        if (linked) {
          answer.verified = linked
          const held = shown.get(group)
          const result = { ...pair, local: linked }
          if (held && JSON.stringify(held) === JSON.stringify(result)) return
          shown.set(group, result)
          update()
        } else if (shown.delete(group)) update()
      }
      // Two independent checks can progress even when one owner is slow.
      // Start visible pairs before managed roots and the receipt-only tail.
      const hinted = hints().then(indices => {
        if (epoch !== mine) return
        const matched = new Set(indices)
        for (const [index, pair] of unknown.entries()) {
          if (matched.has(index)) ready.push(pair)
          else if (shown.delete(heading(pair))) update()
        }
      })
      let next = 0
      const worker = async () => {
        while (epoch === mine) {
          if (next === ready.length) await hinted
          if (epoch !== mine || next === ready.length) return
          await compare(ready[next++]!)
        }
      }
      await Promise.all([worker(), worker()])
    },
  }
}
