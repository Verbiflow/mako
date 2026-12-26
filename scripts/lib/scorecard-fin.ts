import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createReadStream, mkdirSync, realpathSync, statSync, writeFileSync, type Stats } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { createServer as createNetServer } from "node:net"
import { DatabaseSync } from "node:sqlite"
import { basename, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { PortTaken } from "./scorecard-command.ts"

/**
 * The scorecard's `--fin` run: a Fin placed on the other device (`agents_start` with `place: device:<name>`), and
 * whether each side can open it. The owner's Apex places it on the watcher; then, on the owner, its index row must
 * name the watcher and the Fin's conversation, its desk must open the Fin's row to that conversation, and the host
 * must answer a snapshot of it; on the watcher, its desk must list the Fin as a Thread of its own and open it from under
 * its Apex's row, and its index row must keep its Apex as its parent. Then the owner writes to it and its desk follows
 * the reply, and with the owner's host stopped the watcher still opens it (`follows`). Nothing here asks a real model:
 * each device's Codex answers from the stand-in.
 */

/** A device as the driver asks it, as `scorecard-sync.ts` holds one. */
interface FinPeer {
  name: string
  ask: (op: string, args?: JsonObject) => Promise<JsonValue>
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The devices a run stopped before it ended: `--fin` stops the owner's partway, as a device that goes quiet. One that
 * ends then hasn't been lost to the run, and what its stop answered is what the run's cleanup counts, not a second
 * stop asked of a device that has gone (which would answer nothing and leave its host for the cleanup to end, whose
 * process id may be another's by then).
 */
export interface EarlyStops {
  /** Stops `name` through `asking`, the run's own stop of it, once: a second call answers what the first did. */
  stop(name: string, asking: () => Promise<JsonValue | null>): Promise<JsonValue | null>
  /** Whether the run stopped `name` itself: its ending is then not a loss. */
  stopped(name: string): boolean
  /** What `name`'s stop answered, once asked; none for a device the run didn't stop early. */
  answer(name: string): Promise<JsonValue | null> | undefined
}

export function earlyStops(): EarlyStops {
  const asked = new Map<string, Promise<JsonValue | null>>()
  return {
    stop(name, asking) {
      const answer = asked.get(name) ?? asking()
      asked.set(name, answer)
      return answer
    },
    stopped: (name) => asked.has(name),
    answer: (name) => asked.get(name),
  }
}

/**
 * A device's first host, as `--stop-owner-early` waits for it while its start goes on: or why there's none, once its
 * start has failed or finished without one, or `ms` have passed.
 */
export async function firstHost(device: { name: string; hosts: ReadonlySet<number> }, starting: Promise<unknown>, ms: number, sleep: (ms: number) => Promise<void>): Promise<number> {
  let over: string | undefined
  void starting.then(() => void (over = "its start finished without one"), (error: Error) => void (over = error.message))
  for (const deadline = Date.now() + ms; ; await sleep(100)) {
    const [host] = device.hosts
    if (host !== undefined) return host
    if (over !== undefined) throw new Error(`the ${device.name}'s device started no host: ${over}`)
    if (Date.now() >= deadline) throw new Error(`the ${device.name}'s device started no host within ${ms / 1_000} s`)
  }
}

// Each schema is made once here: one made in a function is made and compiled again on every call.
const IndexRowSchema = z.record(z.string(), z.union([z.string(), z.number(), z.null()]))
const ActedSchema = z.object({ error: z.string().optional() }).loose()
const ReadySchema = z.object({ pairings: z.array(z.object({ id: z.string(), ready: z.boolean().optional() }).loose()) }).loose()
const FinIndexSchema = z.object({ device: z.string().nullable(), conversation: z.string().nullable(), parent: z.string().nullable() }).loose().nullable()
const DeskSchema = z.object({
  roster: z.boolean(),
  opening: z.object({ kind: z.string(), key: z.string().optional() }).loose().nullable(),
  listed: z.array(z.object({ parent: z.string().nullable(), elsewhere: z.string().nullable() }).loose()),
}).loose()
const ItemsSchema = z.record(z.string(), z.string())

/** A device's Thread index row, read from its file as the host left it (read-only, beside the host's own connection). */
export function indexRow(dataRoot: string, thread: string): JsonValue {
  const db = new DatabaseSync(join(dataRoot, "thread-index.sqlite"), { readOnly: true })
  try {
    const row = db.prepare("SELECT thread, origin, device, parent, conversation, state FROM threads WHERE thread = ?").get(thread)
    return row ? IndexRowSchema.parse(row) : null
  } finally {
    db.close()
  }
}

/** What a desk's state says of a Fin: how its Apex's row opens it, and the conversations this window lists for its Thread. */
export async function deskOfFin(apex: string, child: string): Promise<JsonValue> {
  const { acpStore, threadChildren } = await import("../../src/state/acp-state.ts")
  const { finOpening } = await import("../../src/state/apex-fins.ts")
  const state = acpStore.get()
  const agent = threadChildren(state, apex).find((each) => each.child?.thread === child)
  const opening = agent ? finOpening(state, agent) : undefined
  const listed = Object.values(state.conversations).filter((held) => held.threadId === child).map((held) => ({
    key: held.key,
    parent: held.kind === "live" ? held.parent?.thread ?? null : null,
    elsewhere: held.kind === "live" ? held.elsewhere ?? null : null,
  }))
  return { roster: agent !== undefined, opening: opening ? { kind: opening.kind, ...(opening.kind === "conversation" && { key: opening.key }) } : null, listed }
}

/** Why a --fin run's options can't work, or nothing when they can: its Apex runs here, so its owner must too. */
export function finRefusal(options: { fin: boolean; owner: string }): string | undefined {
  if (options.fin && options.owner !== "local")
    return "--fin makes the Fin's project on this computer, where its Apex runs: run it with --owner local, and --remote naming the computer to place the Fin on"
  return undefined
}

/**
 * The cloud's address both `--fin` devices are told. Device trust signs it into every object it makes, and refuses one
 * that names another, so it's one for both. With a device on another computer it's the port that device's link is
 * forwarded to there, which the device here reaches its own link at too (`listenedHereToo`); with both here, the
 * cloud's own.
 */
export function finCloud(cloudUrl: string, remoteLinkPort: number | undefined): string {
  return remoteLinkPort === undefined ? cloudUrl : `http://127.0.0.1:${remoteLinkPort}`
}

/** A tunnel as `forwardPort` opens one: up once it's listening there, and ended with how. */
export interface Forwarded {
  up: Promise<void>
  child: { kill: () => boolean }
  ended: Promise<string>
}

/** Why a TCP listen here at `host` and `port` failed, or nothing when it didn't: what `heldHere` asks each address. */
export type ListensAt = (port: number, host: string) => Promise<NodeJS.ErrnoException | undefined>

/**
 * Whether a TCP listen here at `host` and `port` fails, and why: listened and closed at once. A listen at 0.0.0.0 or [::]
 * is on every address for that moment, so a Mac's firewall may ask once whether node accepts incoming connections (when
 * that node isn't Developer ID-signed, or signed software isn't allowed). Deny is fine: the listen still says whether
 * the port is held, and serves nothing.
 */
const bindsAt: ListensAt = (port, host) => {
  return new Promise((resolve) => {
    // It takes no connection while it's up: one that arrives is closed at once.
    const probe = createNetServer((socket) => socket.destroy())
    probe.maxConnections = 0
    probe.once("error", (error: NodeJS.ErrnoException) => resolve(error))
    probe.listen({ port, host, ipv6Only: host.includes(":") }, () => probe.close(() => resolve(undefined)))
  })
}

/**
 * Why `port` here is held where a loopback client would reach it, by any process of any user, or can't be told to be
 * free; nothing when it's free. A listen on 127.0.0.1 succeeds beside one at 0.0.0.0 or [::], so a listen alone doesn't
 * say it is; a listen at each fails with EADDRINUSE while anything holds it there, whoever owns it, with no tool to ask.
 * So does one at ::1, where a client refused at 127.0.0.1 tries next: a service there would meet the run's relay.
 */
export async function heldHere(port: number, listensAt: ListensAt = bindsAt): Promise<string | undefined> {
  for (const host of ["0.0.0.0", "::", "::1"] as const) {
    const at = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`
    const failed = await listensAt(port, host)
    // A computer without IPv6 has no [::] or ::1 for anything to hold.
    if (!failed || (host.includes(":") && (failed.code === "EAFNOSUPPORT" || failed.code === "EADDRNOTAVAIL"))) continue
    return failed.code === "EADDRINUSE" ? `something here already listens at ${at}` : `couldn't tell whether anything here listens at ${at}: ${failed.message}`
  }
  return undefined
}

/**
 * A tunnel that has the other computer listen on a port, and this computer on the same one (`listen`), so an address
 * there names what it does here: what `--fin`'s one cloud address and the Fin's project need. A port taken here, held at
 * any address (`heldHere`) or by a listen that fails, is given up for another as one taken there is (`forwardPort`,
 * `PortTaken`), and giving it up stops listening here too. One that can't be told to be free is given up the same way,
 * saying so.
 */
export function listenedHereToo(port: number, opened: Forwarded, listen: () => Promise<void>, close: () => void): Forwarded {
  const here = heldHere(port).then(async (held) => {
    if (held) throw new PortTaken(`port ${port} is taken on this computer: ${held}`, true)
    await listen().catch((error: Error) => {
      throw new PortTaken(`port ${port} is taken on this computer: ${error.message}`, true)
    })
  })
  // Both settle before `up` does, so a tunnel that fails first leaves no listener unawaited.
  const up = Promise.allSettled([opened.up, here]).then(([there, mine]) => {
    if (there.status === "rejected") throw there.reason
    if (mine.status === "rejected") throw mine.reason
  })
  return { up, ended: opened.ended, child: { kill: () => {
    close()
    return opened.child.kill()
  } } }
}

/** What the driver wires a remote device and the Fin's project with, given to the helpers below so a test can stand in. */
export interface Wiring {
  /** A port drawn there that the opened tunnel forwards, drawn again should it be taken (`remotePorts`). */
  forwardLink: <T extends Forwarded>(open: (port: number) => T) => Promise<{ port: number; tunnel: T }>
  /** Port forwards to the remote computer. */
  tunnel: (...forwards: string[]) => Forwarded
  /** Something to end with the run. */
  cleanup: (step: () => Promise<void>) => void
}

/** A relay here to a port here, as the driver's `link` is: listening, it answers the port it listens on. */
export interface Relay {
  listen(port: number): Promise<number>
  close(): void
}

/**
 * The cloud's address a device is told at sign-in. Under `--fin` both are told one (`finCloud`): with the watcher on
 * another computer (`--fin` keeps the owner here, `finRefusal`), the port its link is forwarded to there. Otherwise each
 * its own link's port, on its own computer.
 */
export function signInCloud(options: { fin: boolean; remote: boolean; cloudUrl: string; linkPorts: ReadonlyMap<string, number>; name: string; port: number }): string {
  const { fin, remote, cloudUrl, linkPorts, name, port } = options
  if (!fin) return `http://127.0.0.1:${linkPorts.get(name) ?? port}`
  if (!remote) return finCloud(cloudUrl, undefined)
  const there = linkPorts.get("watcher")
  if (there === undefined) throw new Error("the watcher's link isn't forwarded yet, so --fin's devices have no cloud address to share")
  return finCloud(cloudUrl, there)
}

/**
 * A remote device's link: a tunnel forwarding this computer's `localPort` to the device's `devicePort` there, and a port
 * drawn there to its link here at `port`. Under `--fin` the device here reaches its own link at that port too, through a
 * relay to `other`'s link (`listenedHereToo`), so both name the cloud by one address.
 */
export function linkThere(wiring: Wiring & { link: (name: string, upstreamPort: number) => Relay }, options: { fin: boolean; name: string; other: { name: string; port: number }; localPort: number; devicePort: number; port: number }): Promise<{ port: number; tunnel: Forwarded }> {
  const { fin, name, other, localPort, devicePort, port } = options
  const hereAt = fin ? wiring.link(`${other.name} at the ${name}'s port`, other.port) : undefined
  if (hereAt)
    wiring.cleanup(async () => {
      hereAt.close()
    })
  return wiring.forwardLink((linkPort) => {
    const opened = wiring.tunnel("-L", `${localPort}:127.0.0.1:${devicePort}`, "-R", `${linkPort}:127.0.0.1:${port}`)
    return hereAt ? listenedHereToo(linkPort, opened, async () => void (await hereAt.listen(linkPort)), () => hereAt.close()) : opened
  })
}

/**
 * Where the watcher clones the Fin's project from: with it on another computer, the bare repository in `root` served
 * here at a port free on both and forwarded there to the same port, so its address names it on both; else nowhere (it
 * clones the folder). `carrying` is how the run watches a tunnel it goes on through.
 */
export async function servedProject(wiring: Wiring & { carrying: (what: string, tunnel: Forwarded) => Promise<void> }, options: { remote: boolean; root: string }): Promise<string | undefined> {
  if (!options.remote) return undefined
  const files = fileServer(join(options.root, "fin-origin.git"))
  wiring.cleanup(async () => {
    files.close()
  })
  const forwarded = await wiring.forwardLink((at) => listenedHereToo(at, wiring.tunnel("-R", `${at}:127.0.0.1:${at}`), () => files.listen(at), files.close))
  await wiring.carrying("Fin's project's", forwarded.tunnel)
  return `http://127.0.0.1:${forwarded.port}`
}

/** A file's stat and its real path, or none where there's no such file. */
function where(path: string): { file: Stats; real: string } | undefined {
  try {
    const file = statSync(path, { throwIfNoEntry: false })
    return file && { file, real: realpathSync(path) }
  } catch {
    return undefined
  }
}

/** A read-only server of a folder's files, which Git's dumb HTTP clones a bare repository from. */
export interface FileServer {
  listen: (port: number) => Promise<void>
  close: () => void
}

/**
 * Serves `folder`'s files over HTTP on 127.0.0.1, to read, at `/<its name>/…`: a bare repository, its server info
 * written (`cloneable`), clones from `http://127.0.0.1:<port>/<its name>`. Nothing outside it is served, nor anything
 * reached through a link inside it.
 */
export function fileServer(folder: string): FileServer {
  const servers: Server[] = []
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    // A path that can't be read as one (`%ff` isn't text, `%00` no file name) is a bad request: thrown here, it would
    // end the run's process on either computer.
    let named: string[]
    try {
      named = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname).split("/").slice(1)
      if (named.some((part) => part.includes("\0"))) throw new Error("no file's name has a NUL in it")
    } catch {
      return void response.writeHead(400).end()
    }
    const [first, ...rest] = named
    const path = resolve(folder, ...rest)
    const inside = relative(folder, path)
    const at = first === basename(folder) && request.method === "GET" && !inside.startsWith("..") && !inside.startsWith(sep) ? where(path) : undefined
    // Where it is, read through no link: a file whose real place isn't the one it's named at went through one.
    const real = at && where(folder)?.real
    const file = at && real !== undefined && relative(real, at.real) === inside ? at.file : undefined
    if (!file?.isFile()) return void response.writeHead(404).end()
    response.writeHead(200, { "content-length": file.size })
    // A file gone between its stat and its read ends this answer, not the process.
    createReadStream(path).on("error", () => response.destroy()).pipe(response)
  }
  return {
    // A server listens once: each port tried is a server of its own, one given up closed with the rest.
    listen: (port) => new Promise<void>((done, fail) => {
      const server = createServer(handle)
      servers.push(server)
      server.once("error", fail).listen(port, "127.0.0.1", () => done())
    }),
    close: () => {
      for (const server of servers.splice(0)) server.close()
    },
  }
}

/**
 * A repository with an `origin` the other device can clone: the Fin's checkout there is its own clone of it. Both on
 * this computer, its bare repository's folder is its origin. One on another computer can't clone a folder here (Mako
 * refuses such a remote: `cloneableRemote`), so with `served` it's that address, where `fileServer` serves the folder.
 */
export function cloneable(root: string, served?: string): string {
  const bare = join(root, "fin-origin.git")
  const work = join(root, "fin-project")
  mkdirSync(work, { recursive: true })
  execFileSync("git", ["init", "-q", "--bare", bare])
  execFileSync("git", ["init", "-q", "-b", "main", work])
  writeFileSync(join(work, "README.md"), "A project a placed Fin clones.\n")
  const git = (...args: string[]) => execFileSync("git", ["-C", work, "-c", "user.name=Scorecard", "-c", "user.email=scorecard@example.com", ...args])
  git("add", ".")
  git("commit", "-q", "-m", "First")
  git("remote", "add", "origin", pathToFileURL(bare).href)
  git("push", "-q", "origin", "main")
  if (served) {
    // What Git's dumb HTTP reads to clone: the refs and packs it would otherwise ask a smart server for.
    execFileSync("git", ["-C", bare, "update-server-info"])
    git("remote", "set-url", "origin", `${served}/fin-origin.git`)
  }
  return work
}

const View = z.object({
  key: z.object({ listed: z.boolean() }).loose().optional(),
  pairings: z.array(z.object({ id: z.string(), role: z.string(), code: z.string().optional() }).loose()),
}).loose()

/**
 * The two devices made each other's trusted devices, as the person does in Settings › Devices: whichever started the
 * account's key list answers, the other asks to join and shows the code the first types. Both signed in at once with
 * an empty list, and each one's first reading tries to start it (`DeviceTrust`'s genesis): the account takes the first
 * and refuses the other as out of order, so either may be the one on the list. A call one desktop makes on another is
 * refused without this (`caller-key-unknown`), so a placed Fin starts only after it.
 */
async function pair(owner: FinPeer, watcher: FinPeer): Promise<string> {
  const act = async (it: FinPeer, change: JsonObject) => {
    const acted = ActedSchema.parse(await it.ask("call", { channel: "mako:device-trust-act", args: [change] }))
    if (acted.error) throw new Error(`${it.name} ${String(change.kind)}: ${acted.error}`)
  }
  const view = async (it: FinPeer) => View.parse(await it.ask("call", { channel: "mako:device-trust", args: [] }))
  const until = async <T>(what: string, found: () => Promise<T | undefined>): Promise<T> => {
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(250)) {
      const value = await found()
      if (value !== undefined) return value
    }
    throw new Error(`pairing: ${what} never came`)
  }
  const [trusted, joining] = await until("a key on the account's list", async () => {
    await Promise.all([act(owner, { kind: "refresh" }), act(watcher, { kind: "refresh" })])
    if ((await view(owner)).key?.listed) return [owner, watcher] as const
    if ((await view(watcher)).key?.listed) return [watcher, owner] as const
    return undefined
  })
  await act(joining, { kind: "pair-start" })
  const asking = await until(`${joining.name}'s ask on ${trusted.name}`, async () => {
    await act(trusted, { kind: "refresh" })
    return (await view(trusted)).pairings.find((each) => each.role === "trusted")
  })
  await act(trusted, { kind: "pair-answer", pairing: asking.id })
  const code = await until(`${joining.name}'s code`, async () => {
    await act(joining, { kind: "refresh" })
    return (await view(joining)).pairings.find((each) => each.role === "joining")?.code
  })
  // The joining device's reveal is the account's to carry: the trusted one reads it before it takes the code.
  await until(`${joining.name}'s reveal on ${trusted.name}`, async () => {
    await act(trusted, { kind: "refresh" })
    return ReadySchema.parse(await trusted.ask("call", { channel: "mako:device-trust", args: [] })).pairings.find((each) => each.id === asking.id && each.ready)
  })
  await act(trusted, { kind: "pair-confirm", pairing: asking.id, code })
  await until(`${joining.name}'s key on the list`, async () => {
    await act(joining, { kind: "refresh" })
    return (await view(joining)).key?.listed || undefined
  })
  await act(trusted, { kind: "refresh" })
  return trusted.name
}

const Snapshot = z.object({ threadId: z.string().optional(), sessionId: z.string().optional() }).loose()
const Started = z.object({ child: z.string().optional(), refused: z.string().optional(), why: z.string().optional() }).loose()

/**
 * Places a Fin from the owner's Apex (`conversation`) on the watcher, named `watcherName` on the account's list, then
 * waits up to `ms` for both sides to open it, and answers what each said, before and after: the run's report. The
 * owner's device goes quiet partway through `stopOwner`, the run's own stop of it, so the run doesn't count it lost.
 */
export async function placedFinProof(owner: FinPeer, watcher: FinPeer, conversation: string, watcherName: string, root: string, listed: () => readonly ListedSession[], linkUp: (device: string) => boolean | undefined, stopOwner: () => Promise<void>, served?: string, ms = 120_000): Promise<JsonObject> {
  const apex = Snapshot.parse(await owner.ask("call", { channel: "mako:live-snapshot", args: [conversation] }))
  if (!apex.threadId || !apex.sessionId) throw new Error("the owner's Apex has no Thread yet")
  const cwd = cloneable(root, served)
  const listStartedBy = await pair(owner, watcher)
  const started = Started.parse(await owner.ask("call", {
    channel: "mako:agents-start",
    args: [{ kind: "agent", session: apex.sessionId }, { brief: { objective: "Reply with the single word Ready." }, harness: "codex", name: "placed", place: `device:${watcherName}`, cwd, clientKey: `fin-${randomUUID()}` }],
  }))
  if (!started.child) throw new Error(`the placed start was refused: ${started.refused}: ${started.why}`)
  const child = started.child
  const placedAt = Date.now()
  const read = async () => {
    // The Fin's conversation is its device's to say: the watcher's own row of its Thread.
    const watcherIndex = await watcher.ask("indexRow", { thread: child })
    const finConversation = FinIndexSchema.parse(watcherIndex)?.conversation ?? null
    const snapshot = finConversation ? await owner.ask("call", { channel: "mako:live-snapshot", args: [finConversation] }).catch((error: Error) => ({ error: error.message })) : null
    const answered = Snapshot.safeParse(snapshot).data?.threadId === child
    return {
      ownerIndex: await owner.ask("indexRow", { thread: child }),
      ownerDesk: await owner.ask("finDesk", { apex: apex.threadId!, child }),
      ownerSnapshot: answered ? "answered" : snapshot,
      watcherIndex,
      watcherDesk: await watcher.ask("finDesk", { apex: apex.threadId!, child }),
      finConversation,
      // The account's rows of the Fin's Thread and of its Apex's, as every device reads them.
      accountRows: listed().filter((row) => row.thread === child || row.thread === apex.threadId).map((row) => ({
        thread: row.thread, conversation: row.conversation, device: row.runsOn.kind === "device" ? row.runsOn.deviceId : row.runsOn.kind, fins: row.fins?.map((fin) => fin.thread) ?? [],
      })),
    }
  }
  const opens = (seen: Awaited<ReturnType<typeof read>>) => {
    const ownerIndex = FinIndexSchema.parse(seen.ownerIndex)
    const ownerDesk = DeskSchema.parse(seen.ownerDesk)
    const watcherIndex = FinIndexSchema.parse(seen.watcherIndex)
    const watcherDesk = DeskSchema.parse(seen.watcherDesk)
    return {
      ownerIndexNamesIt: !!ownerIndex?.device && ownerIndex.conversation === seen.finConversation,
      ownerDeskOpensIt: ownerDesk.roster && ownerDesk.opening?.kind === "conversation" && ownerDesk.opening.key === seen.finConversation,
      ownerSnapshotAnswers: seen.ownerSnapshot === "answered",
      watcherIndexKeepsParent: watcherIndex?.parent === apex.threadId,
      // On its own device the Fin is a Thread of its own: its Apex's Thread isn't there (`listedUnderApex`).
      watcherListsItsOwn: watcherDesk.listed.length > 0 && watcherDesk.listed.every((each) => each.parent === null && each.elsewhere === null),
      // And its Apex's row there, from the owner's device, names it and opens it as itself, never read through the owner.
      watcherOpensItFromItsApex: watcherDesk.roster && watcherDesk.opening?.kind === "conversation" && watcherDesk.opening.key === seen.finConversation,
    }
  }
  const first = await read()
  let last = first
  let checks = opens(first)
  for (const deadline = Date.now() + ms; !Object.values(checks).every(Boolean) && Date.now() < deadline; await sleep(1_000)) {
    last = await read()
    checks = opens(last)
  }
  // What follows opening it is tried only once both sides open it; until then the run has failed already.
  const ownerDevice = listed().find((row) => row.thread === apex.threadId)?.runsOn
  const gone = () => ownerDevice?.kind === "device" && linkUp(ownerDevice.deviceId) === false
  const opened = Object.values(checks).every(Boolean) && last.finConversation ? await follows(owner, watcher, apex.threadId, child, last.finConversation, gone, stopOwner) : undefined
  const all = { ...checks, ...opened }
  return { child, apexThread: apex.threadId, listStartedBy, first, last, checks: all, ok: opened !== undefined && Object.values(all).every(Boolean), msFromPlacing: Date.now() - placedAt }
}

/**
 * Once both open it: the owner's desk opens the Fin's conversation and writes to it, as the person does from under its
 * Apex; its reply must reach that desk, which follows its turns, and the watcher's. Then the owner's host stops, as a
 * device that goes quiet: the watcher's desk must still open the Fin, as itself, from under its Apex's row.
 */
async function follows(owner: FinPeer, watcher: FinPeer, apex: string, child: string, conversation: string, gone: () => boolean, stopOwner: () => Promise<void>): Promise<Record<string, boolean>> {
  await owner.ask("open", { conversation })
  // The stand-in model answers `CARD-text-<n>` with its markers (`mktext<n>w<i>`): the desk draws them as `text<n>`.
  await owner.ask("call", { channel: "mako:live-prompt", args: [conversation, randomUUID(), "CARD-text-91 from the Apex's device", []] })
  const drawn = async (it: FinPeer) => ItemsSchema.parse(await it.ask("items", { conversation }))["text91"] !== undefined
  let ownerDeskFollowsIt = false
  for (const deadline = Date.now() + 60_000; !ownerDeskFollowsIt && Date.now() < deadline; await sleep(500)) ownerDeskFollowsIt = await drawn(owner)
  const there = JSON.stringify(await watcher.ask("call", { channel: "mako:live-snapshot", args: [conversation] }))
  const watcherRanTheMessage = there.includes("CARD-text-91") && there.includes("mktext91w1")
  await stopOwner()
  // Read once the account has seen the owner's link close, so the watcher answers with its Apex's device gone.
  for (const deadline = Date.now() + 30_000; !gone() && Date.now() < deadline; await sleep(250));
  if (!gone()) return { ownerDeskFollowsIt, watcherRanTheMessage, ownerLinkClosed: false, watcherOpensItWithItsApexGone: false }
  const quiet = DeskSchema.parse(await watcher.ask("finDesk", { apex, child }))
  const watcherOpensItWithItsApexGone = quiet.opening?.kind === "conversation" && quiet.opening.key === conversation
  // The same checks either way: a report says each, true or false, so two runs read alike.
  return { ownerDeskFollowsIt, watcherRanTheMessage, ownerLinkClosed: true, watcherOpensItWithItsApexGone }
}
