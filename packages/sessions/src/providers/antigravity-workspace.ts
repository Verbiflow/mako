import { fileURLToPath } from "node:url"
import { keptPath } from "@mako/protocol/attribution"
import { WIRE, WireReader } from "../proto-wire.js"

/*
 * The folders agy keeps a conversation's workspace as, in its own metadata (`trajectory_metadata_blob`, agy 1.5.22 to
 * 1.6.4): each folder an entry of field 1, its URI (1.1), its Git root's (1.2), its repository (1.3) and its branch
 * (1.4), and each URI again in field 7. The folder the conversation was made in is the first of each; the rest are
 * folders added to it (`--add-dir`). agy lists them all to its model as the workspaces to write files in, whether or not
 * they are on this machine. It writes this once, as the conversation is made, and only reads it after (1.5.28 to 1.6.4).
 */
const WORKSPACE = 1
const FOLDER = 7
const URI = 1
const GIT_ROOT = 2
const BRANCH = 4
/*
 * A subagent's metadata holds the configuration it was started with as well (4.7, and again in 10), which names its
 * folders for its runs: each as a URI, and in what it may read there (`read_file(/work/app)`, whose list 1.5.22 kept in
 * 42.2 and 1.6.4 in 42.3).
 */
const CONFIGURATION = [[4, 7], [10]]
const RUN_FOLDER = CONFIGURATION.map((at) => [...at, 18, 3, 12])
const RUN_READS = CONFIGURATION.flatMap((at) => [[11], [18, 3]].flatMap((run) => [2, 3].map((list) => [...at, ...run, 1, 13, 42, list, 1])))
/**
 * Mako's own field, which agy skips: around a folder's field, where it stood, while the folder isn't one to list on this
 * machine. A Thread that goes to the cloud and back so finds the folders added to it where they are.
 */
const SET_ASIDE = 27_719

/**
 * A folder's path from agy's URI for it, as the system that wrote it spells it (`keptPath`); undefined when it names
 * none. Two folders are compared by this, never by their URIs: agy writes `(`, `!` and `~` in one as Node doesn't.
 */
export function agyFolder(uri: string): string | undefined {
  try {
    const { hostname, pathname } = new URL(uri)
    return keptPath(fileURLToPath(uri, { windows: hostname !== "" || /^\/[a-z](?::|%3a)/i.test(pathname) }))
  } catch {
    return undefined
  }
}

type Field = { number: number; raw: Uint8Array; value?: Uint8Array }

/** A message's fields in order, each with the bytes it was written in. */
function fieldsOf(bytes: Uint8Array): Field[] {
  const reader = new WireReader(bytes)
  const fields: Field[] = []
  while (reader.pos < reader.len) {
    const start = reader.pos
    const [number, type] = reader.tag()
    const value = type === WIRE.delimited ? reader.bytes() : undefined
    if (!value) reader.skip(type, number)
    fields.push({ number, raw: bytes.subarray(start, reader.pos), ...value && { value } })
  }
  return fields
}

/** A length-delimited field as the wire has it. */
function delimited(number: number, value: Uint8Array): Uint8Array {
  const head: number[] = []
  for (let each of [(number << 3) | WIRE.delimited, value.length]) {
    for (; each > 0x7f; each >>>= 7) head.push((each & 0x7f) | 0x80)
    head.push(each)
  }
  return Buffer.concat([Uint8Array.from(head), value])
}

const words = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes)
const uriOf = (entry: Uint8Array) => words(fieldsOf(entry).find(({ number }) => number === URI)?.value)

/** The URI a field of the metadata names a folder by, if it names one. */
function folderIn({ number, value }: Field): string | undefined {
  if (value === undefined) return undefined
  return (number === FOLDER ? words(value) : number === WORKSPACE ? uriOf(value) : "") || undefined
}

/** The URI of the folder a conversation was made in, as its metadata has it. */
export function agyMadeIn(metadata: Uint8Array): string | undefined {
  return fieldsOf(metadata).map(folderIn).find(Boolean)
}

/** A folder a message lists, by its URI, and whether it's set aside. */
export interface AgyListed { uri: string; aside: boolean }

/** What a move makes of the folders a conversation's metadata names. */
export interface AgyMove {
  /** What each folder of one list goes on as, in its order; undefined for one the list has already. */
  folders(listed: readonly AgyListed[]): readonly (AgyListed | undefined)[]
  /** The Git root of a folder that was `from` and is now `to`, each a URI; undefined where it can't be told. */
  gitRoot(root: string, from: string, to: string): string | undefined
  /** A permission to read, such as `read_file(/work/app)`. */
  read(permission: string): string
}

/** A value of a list, and whether it's set aside. */
type Listed = { value: Uint8Array; aside: boolean }
/** A list's values after a change, in its order; undefined for one that goes. */
type Change = (values: readonly Listed[]) => readonly (Listed | undefined)[]

/** `bytes` with the values at each of `paths`, one message's at a time, as `change` gives them. */
function changedAt(bytes: Uint8Array, paths: readonly (readonly number[])[], change: Change): Uint8Array {
  const fields = fieldsOf(bytes).map((field) => {
    const inside = field.number === SET_ASIDE && field.value ? fieldsOf(field.value)[0] : undefined
    const { number, value } = inside ?? field
    return { number, value, raw: field.raw, aside: inside !== undefined, below: paths.filter((path) => path[0] === number).map((path) => path.slice(1)) }
  })
  const listed = fields.flatMap(({ value, aside, below }, index) => value && below.some((path) => !path.length) ? [{ value, aside, index }] : [])
  const changed = new Map(change(listed).map((value, each) => [listed[each]!.index, value]))
  return Buffer.concat(fields.flatMap(({ number, value, raw, below }, index) => {
    if (!value || !below.length) return [raw]
    if (!changed.has(index)) return [delimited(number, changedAt(value, below, change))]
    const now = changed.get(index)
    if (!now) return []
    const field = delimited(number, now.value)
    return [now.aside ? delimited(SET_ASIDE, field) : field]
  }))
}

/** `entry`, a folder's, now `to`: its Git root as the move has it, and no branch, which may be another there. */
function movedEntry(entry: Uint8Array, to: string, gitRoot: AgyMove["gitRoot"]): Uint8Array {
  const from = uriOf(entry)
  if (from === to) return entry
  return Buffer.concat(fieldsOf(entry).flatMap(({ number, raw, value }) => {
    if (number === URI) return [delimited(URI, Buffer.from(to))]
    if (number === BRANCH) return []
    if (number !== GIT_ROOT) return [raw]
    const root = gitRoot(words(value), from, to)
    return root === undefined ? [] : [delimited(GIT_ROOT, Buffer.from(root))]
  }))
}

/** A conversation's metadata with each folder it names as `move` has it; every other byte as agy wrote it. */
export function agyMovedMetadata(metadata: Uint8Array, move: AgyMove): Uint8Array {
  const listed = (uriIn: (value: Uint8Array) => string, write: (value: Uint8Array, uri: string) => Uint8Array): Change => (values) => {
    const places = move.folders(values.map(({ value, aside }) => ({ uri: uriIn(value), aside })))
    return values.map(({ value }, index) => { const place = places[index]; return place && { value: write(value, place.uri), aside: place.aside } })
  }
  const uris = listed(words, (_value, uri) => Buffer.from(uri))
  return changedAt(changedAt(changedAt(metadata, [[WORKSPACE]], listed(uriOf, (entry, uri) => movedEntry(entry, uri, move.gitRoot))),
    [[FOLDER], ...RUN_FOLDER], uris), RUN_READS, (values) => values.map(({ value, aside }) => ({ value: Buffer.from(move.read(words(value))), aside })))
}
