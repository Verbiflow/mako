import { projectLinks } from "./project-links"
import { projectListFits } from "@mako/host/contracts/rail-choices"
import { prefsStore, setPref } from "@/state/prefs"
import { currentProjects, projectHeading } from "@/state/rail-projects"
import { createHook, createStore } from "@/state/store"

/**
 * Local placements for folders without corroboration, and the old `rail.projectOrder` until the first portable drag.
 * A folder holds the place it was dropped at. Unplaced projects fill the open slots (`UNPLACED`) and every
 * place after the end in the order they were last worked in (`rail-ranks`).
 *
 * A list with no `UNPLACED` in it is from before places were kept one project at a time, when a drag placed every
 * project shown: it's read as it was written, those projects first in its order, and the next drag keeps only the
 * project dragged. A build from before reads a list with `UNPLACED` as the placed projects first, and passes the
 * rest over as folders it doesn't list.
 */
export const projectOrderStore = createStore<{ order: readonly string[] }>({ order: [] })
export const useProjectOrder = createHook(projectOrderStore)

/** What the host says the account holds; none keeps the order as worked in. */
export function applyProjectOrder(order: readonly string[] | undefined): void {
  const next = order ?? []
  const held = projectOrderStore.get().order
  if (held.length === next.length && held.every((key, index) => key === next[index])) return
  projectOrderStore.set({ order: next })
}

/** A place nobody chose. No folder's key: a key is a folder's path, or `~`. */
export const UNPLACED = ":"

/** Reserve the desktop's local placements. Fill its other positions from the account in order. */
export function combinedOrder(local: readonly string[], portable: readonly string[], linked: ReadonlyMap<string, string> = projectLinks.get().rows): readonly string[] {
  if (linked.size) local = local.map(projectHeading)
  if (!local.length) return portable
  if (!portable.length) return local
  const shared = new Set(portable)
  let index = 0
  const order = local.map((key) => key === UNPLACED || shared.has(key) ? portable[index++] ?? UNPLACED : key)
  return order.concat(portable.slice(index))
}

/** The projects the person placed themselves, one at a time; none in a list from before places were kept that way. */
export function placedByHand(order: readonly string[]): ReadonlySet<string> {
  return new Set(order.includes(UNPLACED) ? order.filter((key) => key !== UNPLACED) : [])
}

/**
 * `folders` with each project the person placed at its place, and the rest in the order `folders` already has (the
 * order the projects were last worked in) filling the places nobody chose and every place after. Projects placed by
 * hand that aren't listed now are passed over, and keep their place for when they are.
 */
export function orderByHand<T extends { key: string }>(folders: readonly T[], order: readonly string[]): T[] {
  if (!order.length) return [...folders]
  const named = new Set(order)
  const placed = new Map<string, T>()
  for (const folder of folders) if (named.has(folder.key)) placed.set(folder.key, folder)
  const ordered: T[] = []
  let next = 0
  /** The next project never placed, as `folders` has them. */
  const unplaced = (): T | undefined => {
    while (next < folders.length && placed.has(folders[next]!.key)) next += 1
    return folders[next++]
  }
  for (const key of order) {
    const folder = key === UNPLACED ? unplaced() : placed.get(key)
    if (folder && (key === UNPLACED || named.delete(key))) ordered.push(folder)
  }
  for (let folder = unplaced(); folder; folder = unplaced()) ordered.push(folder)
  return ordered
}

/**
 * Moves `key` to stand before `before` (or last, with none) among `shown`, the projects as the rail lists them now,
 * and keeps the place it lands at as the person's: of the projects shown, only this one and those placed one at a
 * time before it hold a place, so the others go on ordering as they are worked in. Projects placed earlier but not
 * shown retain their slots in the portable list. A list from before (every project shown placed at each drag)
 * can't say which projects the person moved, so only this one is kept from it.
 */
export function placeProject(key: string, before: string | null, shown: readonly string[]): readonly string[] {
  const list = shown.filter((each) => each !== key)
  const at = before === null ? -1 : list.indexOf(before)
  list.splice(at < 0 ? list.length : at, 0, key)
  const projects = currentProjects()
  const slots = prefsStore.get().railProjectSlots
  const earlier = projects.order(slots)
  const local = projectOrderStore.get().order
  const placed = placedByHand(combinedOrder(local, earlier))
  const places = list.map((each) => (each === key || placed.has(each) ? each : UNPLACED))
  while (places.at(-1) === UNPLACED) places.pop()
  const visible = new Set(list)
  const unseen = [...placed].filter((each) => !visible.has(each))
  const order = [...places, ...unseen].slice(0, 399).concat(UNPLACED)

  // Only the dragged folder may acquire a portable identity. Never promote an earlier path choice.
  const previous = new Map(earlier.map((folder, index) => [folder, slots[index]!]))
  const evidence = projects.evidence(key)
  let portable = false
  if (evidence) {
    const moved = places.flatMap((folder) => {
      if (folder === key) return evidence
      if (folder === UNPLACED) return UNPLACED
      return previous.get(folder) ?? []
    })
    // Preserve every unresolved or filtered slot at its original position.
    const next: string[] = []
    let index = 0
    for (const [at, folder] of earlier.entries()) {
      if (folder !== UNPLACED && !visible.has(folder)) next.push(slots[at]!)
      else next.push(moved[index++] ?? UNPLACED)
    }
    next.push(...moved.slice(index))
    while (next.at(-1) === UNPLACED) next.pop()
    next.push(UNPLACED)
    portable = projectListFits(next)
    if (portable) setPref("railProjectSlots", next)
  }

  const here = order.map((folder) => (folder === key ? portable : previous.has(folder)) ? UNPLACED : folder)
  while (here.at(-1) === UNPLACED) here.pop()
  if (here.length) here.push(UNPLACED)
  setPref("localProjectOrder", here)
  applyProjectOrder(here)
  return order
}
