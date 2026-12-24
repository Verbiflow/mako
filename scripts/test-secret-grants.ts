import assert from "node:assert/strict"
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { Git } from "@mako/git"
import { borrowSealContext } from "@mako/protocol/borrow"
import { CheckoutBorrowing } from "@mako/host/workspaces/checkout-borrowing"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { aesSealer, fileSecrets, secretGrantId, type SecretKey } from "@mako/host/base/secrets"
import { GrantedSecrets, secretRef } from "@mako/host/base/secret-grants"
import { openedSecrets } from "@mako/host/base/host-secrets"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * The Mac's secret store as borrowing's vault on the device: records read in either format and written in the one
 * every build sharing the store reads, never rewritten by a read; every saved record a grant of the device's broker given when it was saved and
 * ended when it's replaced or deleted, and a Thread's harness taking a key only under a lease that the device's log
 * records by name and version, never by value.
 */

const root = testScratch("mako-secret-grants-")
const dataKey = randomBytes(32)
const key: SecretKey = { available: async () => true, key: async () => dataKey }
const store = fileSecrets(join(root, "secrets"), aesSealer(key))
const CANARY = `sk-canary-${randomUUID()}`
const SECOND = `sk-canary-${randomUUID()}`

// How a build before this one reads a record: format 1 only, under the store's own context. Whatever this build
// writes must open this way, for an older host sharing the store and for the app rolled back.
function olderRead(path: string): string {
  // SAFETY: the record is the store's own file; a field it lacks fails the assertions below.
  const file = JSON.parse(readFileSync(path, "utf8")) as { format: number; kind: string; name: string; version: string; sealed: string }
  assert.equal(file.format, 1, `${path} is in a format an older build can't read`)
  const [iv, tag, sealed] = file.sealed.split(".").map((part) => Buffer.from(part, "base64url"))
  const decipher = createDecipheriv("aes-256-gcm", dataKey, iv!)
  decipher.setAAD(Buffer.from(`mako-secret\0${file.kind}\0${file.name}\0${file.version}`))
  decipher.setAuthTag(tag!)
  return Buffer.concat([decipher.update(sealed!), decipher.final()]).toString("utf8")
}

// An older record opens, and reading it leaves it exactly as it was.
const version = randomUUID()
const iv = randomBytes(12)
const cipher = createCipheriv("aes-256-gcm", dataKey, iv)
cipher.setAAD(Buffer.from(`mako-secret\0saved-key\0older\0${version}`))
const data = Buffer.concat([cipher.update("older-value", "utf8"), cipher.final()])
mkdirSync(join(root, "secrets", "saved-key"), { recursive: true })
const olderPath = join(root, "secrets", "saved-key", "older.json")
writeFileSync(olderPath, JSON.stringify({ format: 1, sealer: "aes-256-gcm", kind: "saved-key", name: "older", version, savedAt: new Date().toISOString(), expiresAt: null, sealed: [iv, cipher.getAuthTag(), data].map((part) => part.toString("base64url")).join(".") }))
assert.equal((await store.read("saved-key", "older"))?.value, "older-value")
const olderBytes = readFileSync(olderPath, "utf8")
await store.list("saved-key")
await store.read("saved-key", "older")
assert.equal(readFileSync(olderPath, "utf8"), olderBytes, "a read never rewrites a record")
assert.equal(olderRead(olderPath), "older-value", "an older build still opens it")

// A record a later build wrote under borrowing's one seal (format 2) opens here.
const laterVersion = randomUUID()
const laterIv = randomBytes(12)
const laterCipher = createCipheriv("aes-256-gcm", dataKey, laterIv)
laterCipher.setAAD(Buffer.from(borrowSealContext("local", secretGrantId({ kind: "saved-key", name: "later", version: laterVersion }), laterVersion)))
const laterData = Buffer.concat([laterCipher.update("later-value", "utf8"), laterCipher.final()])
writeFileSync(join(root, "secrets", "saved-key", "later.json"), JSON.stringify({ format: 2, sealer: "aes-256-gcm", kind: "saved-key", name: "later", version: laterVersion, savedAt: new Date().toISOString(), expiresAt: null, sealed: [laterIv, laterCipher.getAuthTag(), laterData].map((part) => part.toString("base64url")).join(".") }))
assert.equal((await store.read("saved-key", "later"))?.value, "later-value", "a format 2 record opens")
await store.delete("saved-key", "later")

// Wrapped as the device's vault: the record saved before grants were kept gets one.
const secrets = new GrantedSecrets(store, join(root, "borrowing"))
await secrets.seed()
assert.deepEqual((await secrets.broker.grants()).map((grant) => grant.resource.ref), [secretRef("saved-key", "older")])

// Saving is the person's grant; a Thread's launch takes the key under a lease.
await secrets.write("saved-key", "connection/one", CANARY)
const thread = { thread: "thread-1", repository: "/work/shop" }
const lent = await secrets.lend("saved-key", "connection/one", thread, "the one connection's key for a launch", "launch-1")
assert.ok("lease" in lent, JSON.stringify(lent))
assert.equal(lent.record.value, CANARY)
assert.equal(lent.lease.delivery.secret, true)
const again = await secrets.lend("saved-key", "connection/one", thread, "the one connection's key for a launch", "launch-1")
assert.ok("lease" in again && again.lease.id === lent.lease.id, "one launch, one lease")

// The same need again while the state stands (each request a grant makes) is answered without changing it: no event,
// no write. A revoke by another host over the folder moves the state, and the next ask sees it.
{
  const stamp = await secrets.broker.stamp()
  const events = readFileSync(join(root, "borrowing", "events.jsonl"), "utf8")
  for (let each = 0; each < 5; each++) {
    const repeat = await secrets.lend("saved-key", "connection/one", thread, "the one connection's key for a launch", "launch-1")
    assert.ok("lease" in repeat && repeat.lease.id === lent.lease.id && repeat.record.value === CANARY)
  }
  assert.equal(await secrets.broker.stamp(), stamp, "a repeat leaves the state as it was")
  assert.equal(readFileSync(join(root, "borrowing", "events.jsonl"), "utf8"), events, "a repeat logs nothing")
  await secrets.write("saved-key", "connection/held", CANARY)
  const kept = await secrets.lend("saved-key", "connection/held", thread, "a kept lease", "held-1")
  assert.ok("lease" in kept)
  assert.ok("lease" in await secrets.lend("saved-key", "connection/held", thread, "a kept lease", "held-1"))
  const other = new GrantedSecrets(store, join(root, "borrowing"))
  await other.broker.revoke(kept.lease.grant, { kind: "person", account: other.broker.account })
  const ended = await secrets.lend("saved-key", "connection/held", thread, "a kept lease", "held-1")
  assert.ok("refusal" in ended && ended.refusal.refused === "revoked", "another host's revoke ends a kept lease at once")
  await secrets.delete("saved-key", "connection/held")
}

// A launch's leases are released as its grant closes (`releaseLent`), by its correlation alone: another launch of the
// same Thread and value, open at once, keeps its lease, and its kept lease still answers. The released one, kept in
// memory before, answers no more.
{
  await secrets.write("saved-key", "connection/shared", CANARY)
  const lendAs = (correlation: string) => secrets.lend("saved-key", "connection/shared", thread, "a launch's key", correlation)
  const closing = await lendAs("grant-a:server:value")
  const staying = await lendAs("grant-b:server:value")
  assert.ok("lease" in closing && "lease" in staying && closing.lease.id !== staying.lease.id)
  assert.ok("lease" in await lendAs("grant-a:server:value"), "kept in memory")
  await secrets.releaseLent(thread.thread, "grant-a:")
  assert.equal((await secrets.broker.lease(closing.lease.id))?.ended, "released", "the closed grant's lease is released")
  assert.equal((await secrets.broker.lease(staying.lease.id))?.ended, undefined, "another live launch's lease of the same value stays")
  await secrets.releaseLent("another-thread", "grant-b:")
  assert.equal((await secrets.broker.lease(staying.lease.id))?.ended, undefined, "another Thread's release never reaches it")
  const after = await lendAs("grant-b:server:value")
  assert.ok("lease" in after && after.lease.id === staying.lease.id && after.record.value === CANARY, "and it goes on under the lease it had")
  const released = await lendAs("grant-a:server:value")
  assert.ok("refusal" in released, "a released lease isn't answered from memory")
  const logged: string[] = []
  for await (const event of secrets.broker.events()) if (event.lease === closing.lease.id) logged.push(event.event)
  assert.deepEqual(logged, ["granted", "released"])
  await secrets.releaseLent(thread.thread, "grant-b:")
  assert.equal((await secrets.broker.lease(staying.lease.id))?.ended, "released")
  await secrets.delete("saved-key", "connection/shared")
}

// Replacing the value ends the lease on the old one and its grant; the next launch takes the new one.
await secrets.write("saved-key", "connection/one", SECOND)
assert.equal((await secrets.broker.lease(lent.lease.id))?.ended, "revoked")
const stale = await secrets.lend("saved-key", "connection/one", thread, "the one connection's key for a launch", "launch-1")
assert.ok("refusal" in stale && stale.refusal.refused === "revoked", "the old launch's lease isn't handed out again")
const next = await secrets.lend("saved-key", "connection/one", thread, "the one connection's key for a launch", "launch-2")
assert.ok("lease" in next && next.record.value === SECOND && next.lease.version !== lent.lease.version)

// The device's grants keep to it: a Thread on a cloud machine is refused, typed.
const away = await secrets.broker.borrow({ kind: "credential", ref: secretRef("saved-key", "connection/one"), for: { account: "local", repository: "/work/shop", thread: "cloud", place: { kind: "machine", machine: "m-1" } }, why: "a cloud Thread", correlationId: "away" })
assert.ok("refusal" in away && away.refusal.refused === "out-of-scope")

// Deleting ends every grant of it; a launch after that is refused.
await secrets.delete("saved-key", "connection/one")
const gone = await secrets.lend("saved-key", "connection/one", thread, "the one connection's key for a launch", "launch-3")
assert.ok("refusal" in gone && gone.refusal.refused === "revoked")
assert.ok(!(await secrets.broker.grants()).some((grant) => grant.resource.ref === secretRef("saved-key", "connection/one")))

// The device's log and state name what was lent and when, never a value; and the grants outlive the host.
const disk = readFileSync(join(root, "borrowing", "events.jsonl"), "utf8") + readFileSync(join(root, "borrowing", "state.json"), "utf8")
for (const value of [CANARY, SECOND, "older-value"]) assert.ok(!disk.includes(value), "no value on the broker's disk")
assert.ok(disk.includes('"event":"granted"') && disk.includes('"event":"revoked"'))
const reopened = new GrantedSecrets(store, join(root, "borrowing"))
assert.deepEqual((await reopened.broker.grants()).map((grant) => grant.resource.ref), [secretRef("saved-key", "older")])


// Every record this build wrote opens for an older build: the store can be shared with one, or rolled back to one.
for (const file of readdirSync(join(root, "secrets", "saved-key"), { recursive: true }).map(String).filter((name) => name.endsWith(".json")))
  olderRead(join(root, "secrets", "saved-key", file))
await store.write("saved-key", "rolling", "rolling-value")
assert.equal(olderRead(join(root, "secrets", "saved-key", "rolling.json")), "rolling-value", "a new record is written as an older build reads it")

// The device's checkout broker over the same folder is the same broker: a revoke made through one stands after the
// other writes, and a fresh one doesn't lend what was revoked.
{
  const folder = join(root, "borrowing-composed")
  const vault = new GrantedSecrets(store, folder)
  await vault.write("saved-key", "connection/two", CANARY)
  const checkouts = CheckoutBorrowing.open(new Git(), folder)
  await checkouts.seed()
  const grant = (await vault.broker.grants()).find((held) => held.resource.ref === secretRef("saved-key", "connection/two"))!
  await vault.broker.revoke(grant.id, { kind: "person", account: "local" })
  await checkouts.borrowing.tick()
  await checkouts.seed()
  const fresh = new GrantedSecrets(store, folder)
  assert.ok(!(await fresh.broker.grants()).some((held) => held.id === grant.id), "the revoked grant stays revoked")
  const refused = await fresh.lend("saved-key", "connection/two", { thread: "t-c", repository: "/work/shop" }, "a launch", "composed-1")
  assert.ok("refusal" in refused && refused.refusal.refused === "revoked", JSON.stringify(refused))

  // Another host process revokes a grant this one holds open; this one's next lend is refused.
  await vault.write("saved-key", "connection/three", SECOND)
  const third = (await vault.broker.grants()).find((held) => held.resource.ref === secretRef("saved-key", "connection/three"))!
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { LocalBorrowing } = await import("@mako/host/base/local-borrowing")
    const other = new LocalBorrowing({ folder: ${JSON.stringify(folder)}, device: "this-device", account: "local", sources: {} })
    await other.revoke(${JSON.stringify(third.id)}, { kind: "person", account: "local" })
  `], { cwd: process.cwd(), stdio: "inherit" })
  const after = await vault.lend("saved-key", "connection/three", { thread: "t-c", repository: "/work/shop" }, "a launch", "composed-2")
  assert.ok("refusal" in after && after.refusal.refused === "revoked", "a revoke from another host stands")
}

// The saved keys keep a folder of their own, beside the device's shared one an older build still lends them in: a lend
// here neither reads nor writes the shared state, and a replaced value or a closed grant made here reaches the older
// build's leases there too, each in that folder's log.
{
  const shared = join(root, "borrowing-shared"), own = join(root, "secret-borrowing")
  const older = new GrantedSecrets(store, shared)
  const apart = new GrantedSecrets(store, own, {}, shared)
  await apart.write("saved-key", "apart/one", CANARY)
  const olderLent = await older.lend("saved-key", "apart/one", { thread: "t-older" }, "an older build's launch", "older-1")
  assert.ok("lease" in olderLent, JSON.stringify(olderLent))
  const sharedState = readFileSync(join(shared, "state.json"), "utf8")
  const lent = await apart.lend("saved-key", "apart/one", { thread: "t-apart" }, "this build's launch", "apart-1")
  assert.ok("lease" in lent && lent.record.value === CANARY)
  assert.equal(readFileSync(join(shared, "state.json"), "utf8"), sharedState, "a lend here leaves the shared state as it was")
  assert.deepEqual((await apart.broker.leases({ borrower: { thread: "t-apart" } })).map((lease) => lease.id), [lent.lease.id])
  assert.ok(!(await older.broker.leases()).some((lease) => lease.id === lent.lease.id), "lent in the saved keys' own folder alone")

  await apart.write("saved-key", "apart/one", SECOND)
  assert.equal((await apart.broker.lease(lent.lease.id))?.ended, "revoked", "a replaced value ends this build's lease")
  assert.equal((await older.broker.lease(olderLent.lease.id))?.ended, "revoked", "and the older build's, in the shared folder")
  const sharedLog: string[] = []
  for await (const event of older.broker.events()) if (event.lease === olderLent.lease.id) sharedLog.push(event.event)
  assert.deepEqual(sharedLog, ["granted", "revoked"], "the shared folder's log says so")

  // A grant closing here releases the older build's leases of its own need, and no other's.
  await older.write("mcp-secret", "apart/key", CANARY)
  const closing = await older.lend("mcp-secret", "apart/key", { thread: "t-older" }, "an older build's server", "mcp-proxy:closing:apart:Key")
  const staying = await older.lend("mcp-secret", "apart/key", { thread: "t-older" }, "an older build's other server", "mcp-proxy:staying:apart:Key")
  assert.ok("lease" in closing && "lease" in staying)
  await apart.releaseLent("t-older", "mcp-proxy:closing:")
  assert.equal((await older.broker.lease(closing.lease.id))?.ended, "released", "an older build's lease of the closed grant is released")
  assert.equal((await older.broker.lease(staying.lease.id))?.ended, undefined, "another grant's stays")
  await Promise.all([older.close(), apart.close()])
}

// A lease lasts a day, and a launch can go on longer (a server on Mako's list asks for its value on every request): the
// next day's lease is lent, under a correlation of its own, and a host started since finds it again. A revoke, or a
// record whose own time has passed, still refuses.
{
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  try {
    const folder = join(root, "borrowing-days")
    const days = new GrantedSecrets(store, folder)
    await days.write("mcp-secret", "remote/x-api-key", CANARY)
    const need = () => days.lend("mcp-secret", "remote/x-api-key", { thread: "t-day" }, "a long launch's server", "mcp-proxy:long:remote:X-Api-Key")
    const first = await need()
    assert.ok("lease" in first)
    now += 23 * 60 * 60_000
    const sameDay = await need()
    assert.ok("lease" in sameDay && sameDay.lease.id === first.lease.id, "within its day, the one lease")
    now += 2 * 60 * 60_000
    const nextDay = await need()
    assert.ok("lease" in nextDay && nextDay.record.value === CANARY, `a launch past its lease's day still has its value: ${JSON.stringify("refusal" in nextDay ? nextDay.refusal : "")}`)
    assert.notEqual(nextDay.lease.id, first.lease.id)
    assert.equal((await days.broker.lease(first.lease.id))?.ended, "expired", "the first day's lease ended as expired")
    const again = await need()
    assert.ok("lease" in again && again.lease.id === nextDay.lease.id, "the next day's lease, again")
    const restarted = new GrantedSecrets(store, folder)
    const found = await restarted.lend("mcp-secret", "remote/x-api-key", { thread: "t-day" }, "a long launch's server", "mcp-proxy:long:remote:X-Api-Key")
    assert.ok("lease" in found && found.lease.id === nextDay.lease.id, "a host started since finds the current day's lease")
    now += 25 * 60 * 60_000
    const third = await need()
    assert.ok("lease" in third && third.lease.id !== nextDay.lease.id, "and a third day's")
    const granted: string[] = []
    for await (const event of days.broker.events()) if (event.event === "granted" && event.borrower?.thread === "t-day") granted.push(event.lease ?? "")
    assert.deepEqual(granted, [first.lease.id, nextDay.lease.id, third.lease.id], "one lease a day, each in the log")
    await days.write("mcp-secret", "remote/x-api-key", SECOND)
    const replaced = await need()
    assert.ok("refusal" in replaced && replaced.refusal.refused === "revoked", "a replaced value still ends the launch's lease")
    await days.write("mcp-secret", "remote/lapsing", CANARY, { expiresAt: new Date(now + 60 * 60_000).toISOString() })
    const lapsing = () => days.lend("mcp-secret", "remote/lapsing", { thread: "t-day" }, "a value that lapses", "mcp-proxy:long:remote:Lapsing")
    assert.ok("lease" in await lapsing())
    now += 2 * 60 * 60_000
    const lapsed = await lapsing()
    assert.ok("refusal" in lapsed && lapsed.refusal.refused === "expired", "a record past its own time isn't lent another day")
    // Its grant closing releases the day's lease it's on, as the first day's.
    const closing = () => days.lend("mcp-secret", "remote/x-api-key", { thread: "t-day" }, "a long launch's server", "mcp-proxy:closing:remote:X-Api-Key")
    assert.ok("lease" in await closing())
    now += 25 * 60 * 60_000
    const onDay = await closing()
    assert.ok("lease" in onDay)
    await days.releaseLent("t-day", "mcp-proxy:closing:")
    assert.equal((await days.broker.lease(onDay.lease.id))?.ended, "released", "a closed grant's next day's lease is released")
  } finally {
    Date.now = realNow
  }
}

// The host's own store hands the domains a facade over the store it opens (`openedSecrets`): its lending must reach
// through it, or every Thread's value would be read without a lease (model connections' keys, MCP servers' values).
{
  const granted = new GrantedSecrets(store, join(root, "borrowing-facade"))
  const facade = openedSecrets(() => granted)
  await facade.write("mcp-secret", "linear/linear_api_key", CANARY)
  assert.ok(facade.lend, "the facade lends")
  const lent = await facade.lend("mcp-secret", "linear/linear_api_key", { thread: "t-f" }, "linear's key on Mako's list", "facade-1")
  assert.ok("lease" in lent && lent.record.value === CANARY, JSON.stringify("refusal" in lent ? lent.refusal : "lent"))
  assert.deepEqual((await granted.broker.leases({ borrower: { thread: "t-f" } })).map((lease) => lease.id), [lent.lease.id], "under a lease the device's broker holds")
  // Its releasing too: a grant's leases released through the facade end, as through the store.
  assert.ok(facade.releaseLent, "the facade releases")
  await facade.releaseLent("t-f", "facade-")
  assert.equal((await granted.broker.lease(lent.lease.id))?.ended, "released", "a lease released through the facade ends")
}

console.log("secret grants: the host store's facade lends under the device's grant, older records read and never rewritten, format 2 read, every write readable by an older build, the checkout broker and another host over the same folder never undo a revoke, the saved keys' own folder lends without the shared one and reaches an older build's leases there, records saved earlier granted, a launch's key lent under a lease, one launch one lease, a closed launch's leases released and only its own, a launch past its lease's day lent the next day's, a replaced value ends its lease, the device's grants keep to it, deleting ends its grants, no value in the broker's log or state, grants kept across hosts")
