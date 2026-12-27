import { existsSync, readdirSync } from "node:fs"
import { readFile, rm } from "node:fs/promises"
import { basename, dirname, join, sep } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { AGY_RUNS, agyFolder, agyMadeIn, agyMovedMetadata, agySubagentsFolder, agyWorkflowAgentsIn, type AgyListed, type AgyMove } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { z } from "zod"
import { errorMessage, type FailureBoundary } from "../../base/error-message.js"
import { withFileLock } from "../../base/file-lock.js"
import { hostLog, hostWarn } from "../../base/host-log.js"
import { absolutePath, insideOf, movedPath, windowsStyle, within } from "../../base/path-style.js"
import { clearStaged, publishFile } from "../../base/published-files.js"
import { realPath, sameFolder } from "../../base/real-folders.js"
import { ProviderFailureError } from "../../contracts/provider-failure.js"
import { privateDirectory } from "./links.js"

const Metadata = z.lazy(() => z.object({ data: z.instanceof(Uint8Array) }))
const Busy = z.lazy(() => z.object({ errcode: z.int().refine((code) => (code & 255) === 5) }))
const DatabaseError = z.lazy(() => z.object({ errcode: z.int() }))
/** No such table, a damaged database, and a file that isn't one. */
const Damaged = z.lazy(() => z.object({ errcode: z.int().refine((code) => [1, 11, 26].includes(code & 255)) }))
/** How long this waits for whoever else writes the conversation, such as a reader's checkpoint, and how often it looks. */
const BUSY_MS = 2_000
const BUSY_LOOK_MS = 50

/** A conversation, or what a move was writing in one, that reads as nothing agy or Mako wrote. */
class DamagedError extends Error {}

/** Whether `error` says the saved session is damaged, which no later try gets past, unlike a lock or a full disk. */
const damaged = ({ error }: FailureBoundary) => error instanceof DamagedError || Damaged.safeParse(error).success

/** What `read` makes of what a database or a file holds, which is damaged when it can't be read as what it was written as. */
function decoded<Value>(read: () => Value): Value {
  try {
    return read()
  } catch (error) {
    // The database's own error, such as a lock, says for itself what it is.
    if (DatabaseError.safeParse(error).success) throw error
    throw new DamagedError(errorMessage({ error }), { cause: error })
  }
}

type Database = ReturnType<NativeStores["open"]>
/** What a move writes in one conversation: its database, and its metadata before and after. */
type Rewrite = { path: string; was: Uint8Array; now: Uint8Array }

/**
 * Points the conversation at `path` at `cwd`, before agy opens it there. agy keeps the folder a conversation was made in
 * and, opened in another, lists both to its model as the workspaces "files relating to the user's requests should be
 * written in": a Thread moved into its worktree was told it could write in the checkout it left, and one from another
 * machine in a folder that isn't there. Builds before 1.6.4 ran its commands in the first folder too. With the folder
 * replaced in agy's own metadata (`agyMovedMetadata`), the model is told `cwd` alone, and agy's list of conversations,
 * which Mako's rail reads, has it under `cwd`. What the turns said and did stays as it happened.
 *
 * Its subagents and its workflows' agents are conversations of their own with that folder in their own metadata: one
 * the moved conversation sent a message worked on in the first folder. So each is moved with it.
 *
 * All of them move or none does. Every one is read before any is written, one that can't be read or written throws, and
 * what was written is put back, so the caller forks the conversation and agy never opens one that is half moved.
 * A move cut short by this process's end is put back as the conversation is next opened (`journalOf`). One host moves or
 * puts back at a time, whichever hosts share this home: a second would take the first one's move for one cut short.
 *
 * A damaged one is thrown as a session agy no longer has, since no later try gets past it: a Thread that must open in
 * `cwd`, as its worktree is gone, then goes on in a new session handed the whole conversation.
 *
 * A conversation already in `cwd` is only read, and so is one that names no folder: agy tells its model `cwd` for it.
 */
export async function moveAgyConversation(path: string, cwd: string): Promise<void> {
  try {
    await clearStaged(journalOf(path))
    if (!existsSync(journalOf(path)) && !await toMove(path, cwd)) return
    await withFileLock(await lockOf(path), async () => {
      await putBack(path)
      const found = await toMove(path, cwd)
      if (!found) return
      const move = moving(found.first, cwd)
      const rewrites = [...await subagentsOf(path), { path, metadata: found.metadata }]
        .map(({ path: each, metadata: was }): Rewrite => ({ path: each, was, now: decoded(() => agyMovedMetadata(was, move)) }))
        .filter(({ was, now }) => !Buffer.from(was).equals(now))
      await writeAll(path, rewrites)
      hostLog("antigravity", "a conversation goes on in another folder", { path, conversations: rewrites.length })
    })
  } catch (error) {
    const lost = damaged({ error })
    hostWarn("antigravity", "a conversation stays in the folder it was made in", { path, damaged: lost, error: errorMessage({ error }) })
    const words = `Antigravity's saved session couldn't be moved to ${cwd}: ${errorMessage({ error })}`
    throw lost ? new ProviderFailureError(words, { kind: "session-lost", source: "native-error" }, { cause: error }) : new Error(words, { cause: error })
  }
}

/** The conversation's metadata and the folder it was made in, when that isn't `cwd`; undefined when there's nothing to move. */
async function toMove(path: string, cwd: string): Promise<{ metadata: Uint8Array; first: string } | undefined> {
  const metadata = await reading(path, metadataIn)
  const made = metadata && decoded(() => agyMadeIn(metadata))
  const first = made && agyFolder(made)
  return !metadata || !first || sameFolder(first, cwd) ? undefined : { metadata, first }
}

/** The lock a move is made under, in Mako's own folder beside agy's, so none is left among agy's files. */
async function lockOf(path: string): Promise<string> {
  const runs = join(dirname(dirname(dirname(path))), AGY_RUNS)
  await privateDirectory(runs)
  await privateDirectory(join(runs, ".moves"))
  return join(runs, ".moves", "lock")
}

/** `path` without the `/private` macOS may write a temporary folder with, whichever machine reads it. */
const plain = (path: string) => path.replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, "")

/** Where `path` is once `first` has become `cwd`; undefined when it's neither `first` nor in it, however either is spelled. */
function movedTo(path: string, first: string, cwd: string): string | undefined {
  // Only a path of this system's is one its file system can resolve.
  const resolves = [first, path].every((each) => windowsStyle(each) === (sep === "\\"))
  for (const spelled of resolves ? [plain, realPath] : [plain])
    if (within(spelled(first), spelled(path))) return movedPath(spelled(first), cwd, spelled(path))
  return undefined
}

/** What moving from `first` to `cwd` makes of each folder and permission a conversation names (`AgyMove`). */
function moving(first: string, cwd: string): AgyMove {
  return {
    folders(listed) {
      const each = listed.map(({ uri, aside }) => {
        const folder = agyFolder(uri)
        return { uri, aside, folder, moved: folder && movedTo(folder, first, cwd) }
      })
      const moves = each.some(({ aside, moved }) => !aside && moved === cwd)
      const all = each.map(({ uri, aside, folder, moved }): AgyListed => {
        if (!folder) return { uri, aside }
        if (moved === cwd && !aside) return { uri: pathToFileURL(cwd).href, aside: false }
        // One inside the first folder is at the same place in `cwd`.
        if (moved !== undefined && moved !== cwd) return { uri: pathToFileURL(moved).href, aside: !existsSync(moved) }
        // An added folder stays as it is. `cwd`, added before, is listed in the first folder's place until the next move.
        return { uri, aside: !existsSync(folder) || (moves && sameFolder(folder, cwd)) }
      })
      // With none of its folders here a subagent has nowhere to work: one whose folder the move left keeps it.
      const places = all.some(({ aside }) => !aside) ? all : all.map((moved, index): AgyListed => {
        const { uri, aside, folder } = each[index]!
        return { uri: folder && existsSync(folder) ? uri : moved.uri, aside }
      })
      // The first folder's other spelling (`/tmp` beside `/private/tmp`) is the same one: the new folder is listed once.
      return places.map((place, index) => place.uri !== listed[index]!.uri && places.findIndex(({ uri }) => uri === place.uri) < index ? undefined : place)
    },
    gitRoot(root, from, to) {
      const [rootFolder, fromFolder, toFolder] = [root, from, to].map(agyFolder)
      if (!rootFolder || !fromFolder || !toFolder || !within(rootFolder, fromFolder)) return undefined
      const below = insideOf(rootFolder, fromFolder)
      const tail = below && (windowsStyle(toFolder) ? `\\${below.replaceAll("/", "\\")}` : `/${below}`)
      return toFolder.endsWith(tail) ? pathToFileURL(toFolder.slice(0, toFolder.length - tail.length)).href : undefined
    },
    read(permission) {
      const [, call = "", path = "", end = ""] = /^(\w+\()(.*)(\))$/s.exec(permission) ?? []
      const moved = absolutePath(path) ? movedTo(path, first, cwd) : undefined
      // What the move left where it was is read there.
      return moved === undefined || (existsSync(path) && !existsSync(moved)) ? permission : call + moved + end
    },
  }
}

/** A conversation another started, and its metadata. */
type Started = { path: string; metadata: Uint8Array }

/**
 * The conversations the one at `path` started, and those they did: its subagents, from the records agy keeps beside
 * them, and its workflows' agents, from what each `run_workflow` answered. One agy no longer has is left out; one whose
 * folder can't be read throws, since where it would work isn't known.
 */
async function subagentsOf(path: string, seen = new Set([path])): Promise<Started[]> {
  const records = agySubagentsFolder(dirname(dirname(path)), basename(path, ".db"))
  const started = [
    ...(existsSync(records) ? readdirSync(records) : []).filter((name) => name.endsWith(".json")).map((name) => basename(name, ".json")),
    ...(await reading(path, (db) => decoded(() => agyWorkflowAgentsIn(db)))).map(({ nativeId }) => nativeId),
  ]
  const found: Started[] = []
  for (const id of started) {
    const child = join(dirname(path), `${id}.db`)
    if (seen.has(child) || !existsSync(child)) continue
    seen.add(child)
    const metadata = await reading(child, metadataIn)
    if (!metadata) throw new DamagedError(`The subagent ${id} doesn't say which folder it works in.`)
    found.push({ path: child, metadata }, ...await subagentsOf(child, seen))
  }
  return found
}

/** A conversation's metadata; undefined when it has none. */
function metadataIn(db: Database): Uint8Array | undefined {
  return Metadata.safeParse(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get()).data?.data
}

/** What `read` finds in the database at `path`. */
const reading = <Value>(path: string, read: (db: Database) => Value) => once(() => new NativeStores(false).open(path), read)

/** `use` of the database `open` gives, asked again while another writer has it, never holding the host's event loop. */
async function once<Value>(open: () => Database, use: (db: Database) => Value): Promise<Value> {
  for (const until = Date.now() + BUSY_MS; ; await delay(BUSY_LOOK_MS)) {
    let db: Database | undefined
    try {
      db = open()
      return use(db)
    } catch (error) {
      if (!Busy.safeParse(error).success || Date.now() > until) throw error
    } finally {
      db?.close()
    }
  }
}

/** Puts `to` in the conversation at `path` in place of `from`; false when it holds something else. */
const replace = (path: string, from: Uint8Array, to: Uint8Array) => once(() => new NativeStores(false).openForWriting(path),
  (db) => db.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main' AND data = ?").run(to, from).changes === 1)

/**
 * What a move of the conversation at `path` is writing, kept beside it until every one is written: each database's name,
 * and its metadata before and after. What finds one there finds a move cut short, and puts it back.
 */
const journalOf = (path: string) => `${path}.mako-move`
const Journal = z.lazy(() => z.array(z.object({ name: z.string(), was: z.base64(), now: z.base64() })))

async function writeAll(path: string, rewrites: readonly Rewrite[]): Promise<void> {
  await publishFile(journalOf(path), JSON.stringify(rewrites.map((each) => ({ name: basename(each.path), was: Buffer.from(each.was).toString("base64"), now: Buffer.from(each.now).toString("base64") }))), { mode: 0o600, foreignFolder: true })
  try {
    for (const { path: each, was, now } of rewrites)
      if (!await replace(each, was, now)) throw new Error(`${basename(each)} changed while it was moved.`)
  } catch (error) {
    await putBack(path)
    throw error
  }
  await rm(journalOf(path), { force: true })
}

/** Puts back what a move of the conversation at `path` wrote, if one was cut short. */
async function putBack(path: string): Promise<void> {
  const journal = journalOf(path)
  if (!existsSync(journal)) return
  const text = await readFile(journal, "utf8")
  for (const { name, was, now } of decoded(() => Journal.parse(JSON.parse(text)))) {
    const written = join(dirname(path), basename(name))
    if (!existsSync(written)) continue
    try {
      await replace(written, Buffer.from(now, "base64"), Buffer.from(was, "base64"))
    } catch (error) {
      // One damaged since holds nothing to put back, and mustn't keep the others from opening.
      if (!damaged({ error })) throw error
      hostWarn("antigravity", "a conversation a move wrote is damaged", { path: written, error: errorMessage({ error }) })
    }
  }
  await rm(journal, { force: true })
}
