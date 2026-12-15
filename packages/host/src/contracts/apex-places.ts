import { z } from "zod"
import type { JsonValue } from "./json.js"

/**
 * Where the person put their Apexes in the rail's Apexes (`rail.apexes`, a preference that follows the account): the
 * folders they made, in their order, each with its Apexes by Thread; the Apexes at the top level they placed by hand;
 * and how each list is ordered. An Apex in no folder stands at the top level. Under Manual, an Apex never placed (a
 * new one) stands above those placed; under Updated, the one the person worked last first; under Created, the newest
 * first. Folders stand above the Apexes at the top level, in the person's order, whatever the sort.
 */
export const APEX_SORTS = ["manual", "updated", "created"] as const
export type ApexSort = (typeof APEX_SORTS)[number]

/** How many folders, and Thread ids in one list, the account keeps: the whole value stays well under its 16 KiB. */
export const APEX_FOLDERS_MAX = 40
const LIST_MAX = 400
/** The JSON a value may take when it's written: the account takes 16 KiB, and the folder names need their room too. */
const VALUE_BYTES = 15_000

const ThreadIdSchema = z.string().min(1).max(64)
const ThreadListSchema = z.lazy(() => z.array(ThreadIdSchema).max(LIST_MAX))

export const ApexFolderSchema = z.lazy(() => z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  /** Folded in the rail: its header alone. */
  folded: z.boolean().optional(),
  /** Its Apexes, by Thread, in the person's order. */
  apexes: ThreadListSchema,
}))
export type ApexFolder = z.infer<typeof ApexFolderSchema>

export const ApexPlacesSchema = z.lazy(() => z.object({
  sort: z.enum(APEX_SORTS),
  folders: z.array(ApexFolderSchema).max(APEX_FOLDERS_MAX),
  /** The top level's Apexes placed by hand, by Thread, first first. */
  loose: ThreadListSchema,
}))
export type ApexPlaces = z.infer<typeof ApexPlacesSchema>

/** Before the person chooses anything: no folders, and the Apexes in the order they were last worked. */
export const NO_APEX_PLACES: ApexPlaces = { sort: "updated", folders: [], loose: [] }

/**
 * A value kept before (or by a build that wrote it differently) read field by field: what can't be read is the
 * default, a folder that can't be read is dropped, and an Apex named twice stays where it was named first.
 */
const LooseObjectSchema = z.lazy(() => z.record(z.string(), z.unknown()).catch({}))
const LooseSortSchema = z.enum(APEX_SORTS).catch(NO_APEX_PLACES.sort)
const LooseListSchema = z.lazy(() => z.array(z.unknown()).catch([]))
const LooseThreadsSchema = ThreadListSchema.catch([])

export function readApexPlaces(value: JsonValue | undefined): ApexPlaces {
  const object = LooseObjectSchema.parse(value)
  const sort = LooseSortSchema.parse(object.sort)
  const folders = LooseListSchema.parse(object.folders).flatMap((entry) => {
    const parsed = ApexFolderSchema.safeParse(entry)
    return parsed.success ? [parsed.data] : []
  })
  const loose = LooseThreadsSchema.parse(object.loose)
  return deduplicated({ sort, folders: folders.slice(0, APEX_FOLDERS_MAX), loose })
}

function deduplicated(places: ApexPlaces): ApexPlaces {
  const seen = new Set<string>()
  const keep = (thread: string) => {
    if (seen.has(thread)) return false
    seen.add(thread)
    return true
  }
  const ids = new Set<string>()
  const folders: ApexFolder[] = []
  for (const folder of places.folders) {
    if (ids.has(folder.id)) continue
    ids.add(folder.id)
    folders.push({ ...folder, apexes: folder.apexes.filter(keep) })
  }
  return { ...places, folders, loose: places.loose.filter(keep) }
}

/**
 * `places` as the account can keep it: at most 16 KiB of JSON. The top level's hand-placed Apexes go first, from its
 * end (one of them is then new again, at the top under Manual), then each folder's last.
 */
export function fittedApexPlaces(places: ApexPlaces): ApexPlaces {
  const bytes = (value: ApexPlaces) => new TextEncoder().encode(JSON.stringify(value)).byteLength
  let fitted = deduplicated({ ...places, folders: places.folders.slice(0, APEX_FOLDERS_MAX).map((folder) => ({ ...folder, apexes: folder.apexes.slice(0, LIST_MAX) })), loose: places.loose.slice(0, LIST_MAX) })
  while (bytes(fitted) > VALUE_BYTES && fitted.loose.length) fitted = { ...fitted, loose: fitted.loose.slice(0, -Math.max(1, Math.ceil(fitted.loose.length / 8))) }
  while (bytes(fitted) > VALUE_BYTES && fitted.folders.some((folder) => folder.apexes.length)) {
    const longest = fitted.folders.reduce((most, folder) => (folder.apexes.length > most.apexes.length ? folder : most))
    fitted = { ...fitted, folders: fitted.folders.map((folder) => (folder === longest ? { ...folder, apexes: folder.apexes.slice(0, -1) } : folder)) }
  }
  return fitted
}

/** What the rail knows of an Apex to order it: its Thread, and when the person last worked it and when it began. */
export interface ApexPlaceRow {
  thread: string
  /** When it was last worked, as an ISO time; "" for never. */
  at: string
  /** When its Thread began, in milliseconds; NaN when unknown. */
  created: number
}

export interface ArrangedApexes<Row> {
  folders: { folder: ApexFolder; rows: Row[] }[]
  loose: Row[]
}

/** `rows` in the order `sort` gives them, `listed` the order placed by hand for Manual. */
function ordered<Row extends ApexPlaceRow>(rows: readonly Row[], sort: ApexSort, listed: readonly string[]): Row[] {
  const byUpdated = (left: Row, right: Row) => right.at.localeCompare(left.at) || left.thread.localeCompare(right.thread)
  const byCreated = (left: Row, right: Row) => (Number.isNaN(right.created) ? -Infinity : right.created) - (Number.isNaN(left.created) ? -Infinity : left.created) || byUpdated(left, right)
  if (sort === "updated") return [...rows].sort(byUpdated)
  if (sort === "created") return [...rows].sort(byCreated)
  const place = new Map(listed.map((thread, index) => [thread, index]))
  const unplaced = rows.filter((row) => !place.has(row.thread)).sort(byCreated)
  const placed = rows.filter((row) => place.has(row.thread)).sort((left, right) => place.get(left.thread)! - place.get(right.thread)!)
  return [...unplaced, ...placed]
}

/**
 * The pinned Apexes, which stand as tiles above the folders in the order they were pinned (`pinned`, newest first), and
 * the rest, which the folders and the top level list. Only an Apex the person made, with a catalog row to draw, is a
 * tile; a Thread filed in a folder, or a conversation's row, stays in its list.
 */
export function apexTiles<Row extends { key: string; made: boolean; tileRef?: unknown }>(rows: readonly Row[], pinned: readonly string[]) {
  const at = new Map(pinned.map((path, index) => [path, index]))
  const tiles = rows.filter((each) => each.made && each.tileRef && at.has(each.key)).sort((left, right) => at.get(left.key)! - at.get(right.key)!)
  return { tiles, listed: tiles.length ? rows.filter((each) => !tiles.includes(each)) : rows }
}

/**
 * What Promote folder to Apex moves into the new Apex as its Fins: the folder's Threads that aren't Apexes (`byThread`
 * holds those). None, for a folder of Apexes alone, and nothing is offered.
 */
export function folderThreadsToPromote<Entry>(threads: readonly string[], byThread: Readonly<Record<string, Entry | undefined>>): string[] {
  return threads.filter((thread) => thread && !byThread[thread])
}

/** The Apexes shown, in their folders and at the top level, each list as `places.sort` orders it. */
export function arrangeApexes<Row extends ApexPlaceRow>(rows: readonly Row[], places: ApexPlaces): ArrangedApexes<Row> {
  const folderOf = new Map<string, string>()
  for (const folder of places.folders) for (const thread of folder.apexes) if (!folderOf.has(thread)) folderOf.set(thread, folder.id)
  const inFolder = new Map<string, Row[]>()
  const loose: Row[] = []
  for (const row of rows) {
    const folder = folderOf.get(row.thread)
    if (folder === undefined) loose.push(row)
    else {
      const inside = inFolder.get(folder)
      if (inside) inside.push(row)
      else inFolder.set(folder, [row])
    }
  }
  return {
    folders: places.folders.map((folder) => ({ folder, rows: ordered(inFolder.get(folder.id) ?? [], places.sort, folder.apexes) })),
    loose: ordered(loose, places.sort, places.loose),
  }
}

/** Each list of Apexes as the rail draws it, by Thread, under its folder's id and `""` for the top level. */
export type ShownApexLists = Readonly<Record<string, readonly string[]>>

/** Where a dragged Apex lands: a folder or the top level (`null`), before an Apex there or at its end (`null`). */
export interface ApexLanding {
  folder: string | null
  before: string | null
}

/** Manual already draws the saved order with new Apexes above it. Keep filtered and pinned rows in place. */
function asShown(listed: readonly string[], shown: readonly string[]): string[] {
  const placed = new Set(listed)
  return [...shown.filter((thread) => !placed.has(thread)), ...listed]
}

/**
 * `thread` moved to `landing`. `shown` is each list as the rail draws it now, by folder id and `""` for the top level.
 * Under Manual the list it lands in is kept as shown with it at its place, so what the person sees is what stays;
 * under Updated or Created only the folder it's in changes, and the sort places it.
 */
export function placeApex(places: ApexPlaces, thread: string, landing: ApexLanding, shown: ShownApexLists): ApexPlaces {
  const without = (list: readonly string[]) => list.filter((each) => each !== thread)
  const insert = (list: readonly string[]) => {
    const next = without(list)
    const at = landing.before === null ? -1 : next.indexOf(landing.before)
    next.splice(at < 0 ? (places.sort === "manual" ? next.length : 0) : at, 0, thread)
    return next
  }
  const manual = places.sort === "manual"
  const target = landing.folder ?? ""
  const listOf = (key: string, listed: readonly string[]) => (manual ? asShown(listed, without(shown[key] ?? [])) : listed)
  const folders = places.folders.map((folder) => (folder.id === target ? { ...folder, apexes: insert(listOf(folder.id, folder.apexes)) } : { ...folder, apexes: without(folder.apexes) }))
  const loose = target === "" ? (manual ? insert(listOf("", places.loose)) : without(places.loose)) : without(places.loose)
  return fittedApexPlaces({ ...places, folders, loose })
}

/**
 * The sort changed to `sort`. Back to Manual, the order the person dragged to is as they left it; the first time,
 * with none placed at the top level, that list is kept as it's drawn now (`shown`, as `placeApex` takes it), so the
 * choice moves nothing there. A folder's Apexes keep their order in it, the one last moved in first.
 */
export function sortApexes(places: ApexPlaces, sort: ApexSort, shown: ShownApexLists): ApexPlaces {
  if (sort !== "manual" || places.sort === "manual" || places.loose.length) return { ...places, sort }
  return fittedApexPlaces({ ...places, sort, loose: [...(shown[""] ?? [])] })
}

/** A name no folder has yet: "New folder", then "New folder 2" and on. */
export function freshFolderName(places: ApexPlaces, name = "New folder"): string {
  const taken = new Set(places.folders.map((folder) => folder.name))
  if (!taken.has(name)) return name
  let count = 2
  while (taken.has(`${name} ${count}`)) count += 1
  return `${name} ${count}`
}

/** A new folder `id` named `name`, first among the folders. */
export function addApexFolder(places: ApexPlaces, id: string, name: string): ApexPlaces {
  if (places.folders.length >= APEX_FOLDERS_MAX) return places
  return fittedApexPlaces({ ...places, folders: [{ id, name: name.trim().slice(0, 80) || freshFolderName(places), apexes: [] }, ...places.folders] })
}

export function renameApexFolder(places: ApexPlaces, id: string, name: string): ApexPlaces {
  const trimmed = name.trim().slice(0, 80)
  if (!trimmed) return places
  return { ...places, folders: places.folders.map((folder) => (folder.id === id ? { ...folder, name: trimmed } : folder)) }
}

/** The folder gone, and its Apexes back at the top level, first, in its order. */
export function deleteApexFolder(places: ApexPlaces, id: string): ApexPlaces {
  const gone = places.folders.find((folder) => folder.id === id)
  if (!gone) return places
  return fittedApexPlaces({ ...places, folders: places.folders.filter((folder) => folder !== gone), loose: [...gone.apexes, ...places.loose] })
}

/**
 * Promote folder to Apex: the folder gone, and the Apex made from it first at the top level. Its Threads are that
 * Apex's Fins now, so they're listed under it rather than placed.
 */
export function promoteFolder(places: ApexPlaces, id: string, apex: string): ApexPlaces {
  if (!places.folders.some((folder) => folder.id === id)) return places
  return fittedApexPlaces({ ...places, folders: places.folders.filter((folder) => folder.id !== id), loose: [apex, ...places.loose.filter((thread) => thread !== apex)] })
}

export function foldApexFolder(places: ApexPlaces, id: string, folded: boolean): ApexPlaces {
  return {
    ...places,
    folders: places.folders.map((folder) => {
      if (folder.id !== id) return folder
      return folded ? { ...folder, folded } : { id: folder.id, name: folder.name, apexes: folder.apexes }
    }),
  }
}

/** The folder one place up (-1) or down (1) among the folders. */
export function moveApexFolder(places: ApexPlaces, id: string, by: -1 | 1): ApexPlaces {
  const at = places.folders.findIndex((folder) => folder.id === id)
  const to = at + by
  if (at < 0 || to < 0 || to >= places.folders.length) return places
  const folders = [...places.folders]
  const [moved] = folders.splice(at, 1)
  folders.splice(to, 0, moved!)
  return { ...places, folders }
}
