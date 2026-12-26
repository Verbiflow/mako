/**
 * The owner pass a signed-in device runs when its desk is idle, as the core runs it (`openSessions`): a row a claim
 * from before left naming the Thread a moved Session's journal was in follows it to the Thread it came back in, so
 * that Thread is listed for the account. Without the core's call the store's heal (`followArrivedOwners`) never runs,
 * and the Thread stays off the account's list on every start.
 *
 *   npx tsx scripts/test-core-owner-pass.ts
 */
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { CloudAccountSchema } from "../packages/host/src/contracts/cloud-account.ts"
import { MoveIdSchema } from "../packages/host/src/contracts/thread-execution.ts"
import { unwatchedWork } from "../packages/host/src/base/event-loop.ts"
import { openSessions } from "../packages/host/src/core-sessions.ts"
import { JOURNAL_OWNERS_KEY } from "../packages/host/src/threads/journal-owners.ts"
import { ThreadStore } from "../packages/host/src/threads/store.ts"
import { HostMethods } from "../packages/host/src/transport/methods.ts"
import type { CloudAccount } from "../packages/host/src/usage/index.ts"

type Parts = Parameters<typeof openSessions>[0]

/** A part the pass never reads, as `openSessions` reads it: each read of it, and each call, another such part. */
interface StandInPart {
  (): StandInPart
  readonly [key: string]: StandInPart
}

/** A stand-in for such a part: any read of it answers with itself, and a call with another. */
function standInPart(): StandInPart {
  // SAFETY: the proxy answers every read with itself and every call with another stand-in, as `StandInPart` says.
  return new Proxy(function standIn() {}, {
    get: (_target, key, self) => {
      if (key === "then") return undefined
      if (key === Symbol.toPrimitive) return () => "stand-in"
      if (key === Symbol.iterator || key === Symbol.asyncIterator) return function* none() {}
      if (key === "toJSON") return () => null
      return self
    },
    apply: () => standInPart(),
    construct: () => ({}),
  }) as StandInPart
}
const standIn = standInPart()

/** `given` as the part it names, and a stand-in for whatever else of it is read. */
function partOf<T extends object>(given: Partial<T>): T {
  const known = new Map(Object.entries(given))
  // SAFETY: what the pass reads of the part is given; anything else read of it is a stand-in, as `standInPart` says.
  return new Proxy(given, {
    get: (_target, key) => (known.has(String(key)) ? known.get(String(key)) : standIn),
    set: (_target, key, value) => {
      known.set(String(key), value)
      return true
    },
  }) as T
}

const root = mkdtempSync(join(tmpdir(), "mako-core-owner-pass-"))
let clock = Date.parse("2026-12-01T09:00:00.000Z")
const now = () => clock++
const origin = "https://example.com"
const account = "account"
// The account's key as the core makes it (`publicationOwner`).
const owner = JSON.stringify([origin, account])
try {
  const storeAt = (name: string, oneConversation: boolean) => {
    const path = join(root, `${name}.sqlite`)
    return { path, store: new ThreadStore(path, { now, realPath: (file: string) => file, oneConversation }) }
  }
  const launch = (store: ThreadStore) => {
    const native = randomUUID()
    const conversation = randomUUID()
    const placed = store.registerJournal({ conversationId: conversation, createdAt: clock++, harness: "claude", bindings: [{ provider: "claude", nativeId: native, path: `/natives/${native}.jsonl` }] }, store.person())
    return { ...placed, conversation }
  }
  const ownRow = (path: string, placed: ReturnType<typeof launch>) => {
    const db = new DatabaseSync(path)
    db.prepare("INSERT INTO journal_accounts VALUES (?, ?, ?, ?)").run(placed.conversation, placed.session, placed.thread, owner)
    db.close()
  }
  const here = storeAt("here", true)
  const source = storeAt("source", false)
  // Thread B's one Session, the account's here, leaves for the source, and comes back inside Thread A, which began there
  // as the account's. It's claimed with no account read, as a build from before the claim followed rows did.
  const away = launch(here.store)
  ownRow(here.path, away)
  const leaving = MoveIdSchema.parse(randomUUID())
  here.store.beginMove({ move: leaving, thread: away.thread, target: source.store.self, actor: here.store.person() })
  const left = here.store.release({ operationId: randomUUID(), move: leaving, actor: here.store.person() }).sessions[0]!
  const joined = launch(source.store)
  ownRow(source.path, joined)
  const move = MoveIdSchema.parse(randomUUID())
  source.store.beginMove({ move, thread: joined.thread, target: here.store.self, actor: source.store.person() })
  const back = source.store.release({ operationId: randomUUID(), move, actor: source.store.person() })
  const handoff = { ...back, sessions: [...back.sessions, { ...left, position: back.sessions.length, generation: left.generation + 2 }] }
  here.store.claim({ operationId: randomUUID(), handoff, actor: here.store.person() })
  ownRow(here.path, joined)
  const listed = () => here.store.publication(owner).sessions
  assert.ok(!listed().has(away.session) && !listed().has(joined.session), "before the pass the Thread it came back in isn't listed")

  // Signed in to the account since an hour ago, on this device.
  const enrolled = new Date(clock - 60 * 60_000).toISOString()
  const device = { id: randomUUID(), kind: "desktop", name: "Desk", platform: "darwin", appVersion: null, enrolledBy: "browser", createdAt: enrolled, lastSeenAt: enrolled }
  const signedInTo = (id: string, enrolledAs = device) => CloudAccountSchema.parse({
    cloud: "example.com",
    state: { status: "signed-in", connection: "connected", kept: "memory", account: { id, name: "Someone", email: "someone@example.com", image: null, entitlements: [] }, device: enrolledAs },
  })
  const view = signedInTo(account)
  let accountNow = account
  let viewNow = view
  const cloud = partOf<CloudAccount>({ cloudOrigin: () => origin, accountId: () => accountNow, sessionAccount: () => viewNow, sessionEnrollment: () => undefined })
  const turns = async (count: number) => {
    for (let at = 0; at < count; at++) await new Promise((resolve) => setImmediate(resolve))
  }
  /** A signed-in host's Sessions on `store`, and the first time its desk is idle. */
  const open = (store: ThreadStore, beforeIdle?: () => Promise<void>) => {
    const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    let idle = () => {}
    const idled = new Promise<void>((resolve) => { idle = resolve })
    const real: Partial<Parts> = {
      methods,
      fixtureDesk: false,
      config: partOf<Parts["config"]>({ machineAgentFd: undefined }),
      environment: partOf<Parts["environment"]>({ dataRoot: root, userRoot: join(root, "user") }),
      threads: partOf<Parts["threads"]>({ store }),
      late: partOf<Parts["late"]>({ cloud, conversations: undefined, sessions: undefined, lifecycle: undefined, cloudConversations: undefined, movers: undefined }),
      shell: partOf<Parts["shell"]>({
        foreground: partOf<Parts["shell"]["foreground"]>({ busy: true, idle: async () => {
          await beforeIdle?.()
          idle()
        } }),
        owner: partOf<Parts["shell"]["owner"]>({ workers: undefined }),
        reportMachineSessions: undefined,
      }),
    }
    const given = new Map(Object.entries(real))
    // SAFETY: every part the pass doesn't read is a stand-in that answers whatever `openSessions` reads of it as it starts.
    const parts = new Proxy(real, { get: (_target, key) => (given.has(String(key)) ? given.get(String(key)) : standIn), has: () => true }) as Parts
    return { publication: openSessions(parts).publication, idled }
  }
  /** A signed-in start on `store`, up to the end of its first idle pass. */
  const startOn = async (store: ThreadStore) => {
    const opened = open(store)
    opened.publication()
    await opened.idled
    await turns(5)
  }
  /** The accounts the core asks `store` to own launches for, in order. */
  const owning = (store: ThreadStore) => {
    const owners: string[] = []
    const own = store.ownLaunches.bind(store)
    store.ownLaunches = (proof, options) => {
      owners.push(proof.owner)
      return own(proof, options)
    }
    return owners
  }
  await startOn(here.store)
  assert.ok(listed().has(away.session) && listed().has(joined.session), "the core's pass points the account's row at where the journal is, and the Thread is listed whole")

  // Rows it can't follow this time are followed at the next start; the launches are owned in the same pass all the same.
  const failing = storeAt("failing", true)
  failing.store.followArrivedOwners = async () => { throw new Error("the store is busy") }
  await startOn(failing.store)
  const looked = new DatabaseSync(failing.path, { readOnly: true })
  assert.ok(looked.prepare("SELECT 1 FROM store_meta WHERE key = ?").get(JOURNAL_OWNERS_KEY), "the launches were looked at though following rows failed")
  looked.close()
  failing.store.close()

  // Signed out while rows are followed: nothing is owned for the account it was signed in to, though no newer sign-in
  // was asked for. Signed in again (it only blinked), the next ask owns its launches.
  const blinking = storeAt("blinking", true)
  const blinked = owning(blinking.store)
  const blink = open(blinking.store)
  let blinks = 0
  blinking.store.followArrivedOwners = async () => {
    if (blinks++ === 0) viewNow = CloudAccountSchema.parse({ cloud: "example.com", state: { status: "signed-out" } })
    await turns(1)
    return 0
  }
  blink.publication()
  await blink.idled
  await turns(5)
  assert.deepEqual(blinked, [], "nothing is owned for an account signed out of while rows were followed")
  viewNow = view
  blink.publication()
  await turns(10)
  assert.deepEqual(blinked, [owner], "signed in again, its launches are owned at the next ask")
  blinking.store.close()

  // Signed out while the desk is busy, before rows are followed: nothing for it then, and signed in again with the same
  // enrollment (the proof only blinked), the next ask follows its rows and owns its launches.
  const waited = storeAt("waited", true)
  const waitedFor = owning(waited.store)
  let followedFor = 0
  waited.store.followArrivedOwners = async () => {
    followedFor++
    return 0
  }
  let signedOutOnce = false
  const busy = open(waited.store, async () => {
    if (signedOutOnce) return
    signedOutOnce = true
    viewNow = CloudAccountSchema.parse({ cloud: "example.com", state: { status: "signed-out" } })
    await turns(1)
  })
  busy.publication()
  await busy.idled
  await turns(5)
  assert.deepEqual([waitedFor, followedFor], [[], 0], "nothing is followed or owned for an account signed out of while the desk was busy")
  viewNow = view
  busy.publication()
  await turns(10)
  assert.deepEqual([waitedFor, followedFor], [[owner], 1], "signed in again, the next ask follows its rows and owns its launches")
  waited.store.close()

  // Signed in to the same account again while rows are followed: the device is enrolled anew, a sign-in of its own that
  // owns its launches, and the earlier one, whose proof reaches back to its older enrollment, owns nothing after it.
  const reenrolled = storeAt("re-enrolled", true)
  const provenSince: number[] = []
  const ownReenrolled = reenrolled.store.ownLaunches.bind(reenrolled.store)
  reenrolled.store.ownLaunches = (proof, options) => {
    provenSince.push(proof.enrolledAt)
    return ownReenrolled(proof, options)
  }
  const signedInAgain = open(reenrolled.store)
  const anew = new Date(clock).toISOString()
  let reenrolls = 0
  reenrolled.store.followArrivedOwners = async () => {
    if (reenrolls++ === 0) {
      viewNow = signedInTo(account, { ...device, id: randomUUID(), createdAt: anew, lastSeenAt: anew })
      signedInAgain.publication()
      await turns(3)
    }
    return 0
  }
  signedInAgain.publication()
  await signedInAgain.idled
  await turns(10)
  assert.deepEqual(provenSince, [Date.parse(anew)], "only the sign-in enrolled anew owns launches")
  viewNow = view
  reenrolled.store.close()

  // Another account signed in to while rows are followed has its own pass: the earlier one owns nothing after it.
  const switching = storeAt("switching", true)
  const switched = owning(switching.store)
  const opened = open(switching.store)
  let follows = 0
  switching.store.followArrivedOwners = async () => {
    if (follows++ === 0) {
      accountNow = "account-2"
      viewNow = signedInTo(accountNow)
      opened.publication()
      await turns(3)
    }
    return 0
  }
  opened.publication()
  await opened.idled
  await turns(10)
  assert.deepEqual(switched, [JSON.stringify([origin, "account-2"])], "only the account signed in to now has its launches owned")
  opened.publication()
  await turns(10)
  assert.deepEqual(switched, [JSON.stringify([origin, "account-2"])], "and the earlier pass ending didn't make the one signed in to now look again")
  accountNow = account
  viewNow = view
  switching.store.close()
  for (const each of [here, source]) each.store.close()
  console.log("core owner pass: at the first idle pass of a signed-in start, a row a claim from before left behind follows its journal and the Thread it came back in is listed; a pass that fails to follow rows still owns launches, one signed out of meanwhile owns nothing until it's signed in again, and one another sign-in has overtaken doesn't")
} finally {
  rmSync(root, { recursive: true, force: true })
}
process.exit(0)
