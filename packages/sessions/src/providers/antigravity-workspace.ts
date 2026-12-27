import { fileURLToPath } from "node:url"
import { WIRE, WireReader } from "../proto-wire.js"

/*
 * The folders agy keeps a conversation's workspace as, in its own metadata (`trajectory_metadata_blob`, agy 1.5.22 to
 * 1.6.4): each folder an entry of field 1, its URI (1.1), its Git root's (1.2), its repository (1.3) and its branch
 * (1.4), and each URI again in field 7. The folder the conversation was made in is the first of each; the rest are
 * folders added to it (`--add-dir`). agy lists them all to its model as the workspaces to write files in.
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

/** A folder's path from agy's URI for it, as the system that wrote it spells it; undefined when it names none. */
export function agyFolder(uri: string): string | undefined {
  try {
    const { hostname, pathname } = new URL(uri)
    return fileURLToPath(uri, { windows: hostname !== "" || /^\/[a-z](?::|%3a)/i.test(pathname) })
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

/** `entry`, a folder's, for `to`: its Git root the folder as far above `to` as it was above `from`, and no branch, which may be another there. */
function movedEntry(entry: Uint8Array, from: string, to: string): Uint8Array {
  return Buffer.concat(fieldsOf(entry).flatMap(({ number, raw, value }) => {
    if (number === URI) return [delimited(URI, Buffer.from(to))]
    if (number === BRANCH) return []
    if (number !== GIT_ROOT) return [raw]
    const root = words(value)
    const below = from.startsWith(root) ? from.slice(root.length) : undefined
    return below !== undefined && to.endsWith(below) ? [delimited(GIT_ROOT, Buffer.from(to.slice(0, to.length - below.length)))] : []
  }))
}

/** The URI a field of the metadata names a folder by, if it names one. */
function folderIn({ number, value }: Field): string | undefined {
  if (value === undefined) return undefined
  return (number === FOLDER ? words(value) : number === WORKSPACE ? uriOf(value) : "") || undefined
}

/** The URI of the folder a conversation was made in, as its metadata has it. */
export function agyMadeIn(metadata: Uint8Array): string | undefined {
  return fieldsOf(metadata).map(folderIn).find(Boolean)
}

/** `bytes` with each value at one of `paths`, field by field, as `change` gives it, or gone where that gives none. */
function changedAt(bytes: Uint8Array, paths: readonly (readonly number[])[], change: (value: Uint8Array) => Uint8Array | undefined): Uint8Array {
  return Buffer.concat(fieldsOf(bytes).flatMap(({ number, raw, value }) => {
    const below = paths.filter((path) => path[0] === number).map((path) => path.slice(1))
    if (!value || !below.length) return [raw]
    const changed = below.some((path) => !path.length) ? change(value) : changedAt(value, below, change)
    return changed ? [delimited(number, changed)] : []
  }))
}

/**
 * A conversation's metadata with the folder `to` in place of `from`, both URIs, and each path its configuration names
 * as `moved` gives it. Of the other folders it lists, those `keeps` accepts stay as agy wrote them.
 */
export function agyMovedMetadata(metadata: Uint8Array, from: string, to: string, { keeps, moved }: { keeps(uri: string): boolean; moved(text: string): string }): Uint8Array {
  const place = (uri: string) => uri === from ? to : keeps(uri) ? uri : undefined
  const folder = (value: Uint8Array) => { const uri = place(words(value)); return uri === undefined ? undefined : Buffer.from(uri) }
  const listed = changedAt(changedAt(metadata, [[FOLDER]], folder), [[WORKSPACE]], (entry) => {
    const uri = uriOf(entry)
    return uri === from ? movedEntry(entry, from, to) : place(uri) === undefined ? undefined : entry
  })
  return changedAt(changedAt(listed, RUN_FOLDER, folder), RUN_READS, (value) => Buffer.from(moved(words(value))))
}
