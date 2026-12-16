import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { machinePreferences, machinePreferencesPath } from "@mako/host/harnesses/machine-preferences"
import { applyPreferenceWrites, laterEdit, PreferenceWritesSchema, type Preferences, type PreferencesAnswer } from "@mako/protocol/preferences"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { declarePreferenceMethods, PreferenceStore } from "@mako/host/harnesses/preferences"
import { declareFinDefaultMethods, FinDefaultsStore } from "@mako/host/harnesses/fin-defaults"
import { readPreference, type AccountPreferences, type PreferenceValues } from "@mako/host/contracts/preferences"
import { CLOUD_SPEND_DEFAULT_CENTS, CLOUD_SPEND_MAX_CENTS } from "@mako/host/contracts/fin-tuning"
import type { JsonValue } from "@mako/host/contracts/json"

/**
 * The preferences that follow the account (`PreferenceStore`), against an account that settles writes as the gateway
 * does (`applyPreferenceWrites`): an edit in effect at once and sent, kept while the account can't be reached and sent
 * once; the account's events taken in order and a skipped one read whole; a first sync's offers settled by the newest
 * edit per preference, an offer of unknown time only filling; and the Fin settings read from the account, written to
 * it, mirrored into their file for an older Mako, and an older Mako's edit to that file sent as its edit.
 */

const roots: string[] = []
const scratch = () => {
  const root = mkdtempSync(join(tmpdir(), "mako-preferences-"))
  roots.push(root)
  return root
}
test.after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** The account's end, as the gateway keeps it: `reachable` false is a network that's down. */
function account(now = () => Date.now(), id = "ana") {
  let held: Preferences = {}
  let revision = 0
  const writes: Preferences[] = []
  const state = { reachable: true, reads: 0 }
  const answer = (): AccountPreferences => ({ account: id, preferences: { ...held }, revision })
  return {
    state,
    writes,
    held: () => held,
    revision: () => revision,
    end: {
      account: id, origin: "https://example.com", legacy: true,
      read: async () => {
        state.reads++
        if (!state.reachable) throw new Error("offline")
        return answer()
      },
      write: async (edits: Preferences) => {
        if (!state.reachable) throw new Error("offline")
        writes.push(edits)
        const applied = applyPreferenceWrites(held, edits, now())
        if (Object.keys(applied.changed).length) {
          held = applied.preferences
          revision += 1
        }
        return answer()
      },
    },
    /** Another device's edit, kept by the account, and the event it sends. */
    elsewhere(name: string, value: JsonValue, at: number) {
      const applied = applyPreferenceWrites(held, { [name]: { value, at, op: `elsewhere-${at}` } }, now())
      // Said here, not where its value is missed: an edit the account passes over was stamped no later than the one held.
      assert.ok(applied.changed[name], `${name}'s edit elsewhere at ${at} is later than the one the account holds (${held[name]?.at})`)
      held = applied.preferences
      revision += 1
      return { account: id, preferences: applied.changed, revision }
    },
  }
}

function store(root: string, cloud: ReturnType<typeof account> | undefined, announced: PreferenceValues[] = [], now?: () => number) {
  return new PreferenceStore({ file: join(root, "preferences.json"), account: cloud?.end, announce: (values) => announced.push(values), ...(now && { now }) })
}

/** Hold one snapshot so changes can arrive after the account answered but before the host heard it. */
function holdRead(cloud: ReturnType<typeof account>) {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const read = cloud.end.read
  cloud.end.read = async () => {
    cloud.end.read = read
    const result = await read()
    entered.resolve()
    await release.promise
    return result
  }
  return { entered: entered.promise, release: release.resolve }
}

test("an edit made later wins; one of unknown time only fills; a device's clock ahead is held to the account's", () => {
  assert.equal(laterEdit({ at: 2, op: "a" }, { at: 1, op: "z" }), true)
  assert.equal(laterEdit({ at: 1, op: "b" }, { at: 1, op: "a" }), true, "the same moment: by ID")
  assert.equal(laterEdit({ at: 0, op: "z" }, { at: 0, op: "a" }), false, "unknown time never replaces one held")
  assert.equal(laterEdit({ at: 0, op: "a" }, undefined), true, "but fills one the account holds nothing for")
  const { preferences, changed } = applyPreferenceWrites({ theme: { value: "dark", at: 100, op: "a" } }, { theme: { value: "light", at: 9_999, op: "b" } }, 200)
  assert.equal(preferences.theme?.at, 200, "a future edit is kept at the account's now")
  assert.deepEqual(Object.keys(changed), ["theme"])
  assert.deepEqual(applyPreferenceWrites(preferences, { theme: { value: "dark", at: 150, op: "c" } }, 300).changed, {}, "an older edit arriving late changes nothing")
  // An edit stamped just after the one held, by a device that saw it, follows it even at the moment the account holds.
  const after = applyPreferenceWrites({ theme: { value: "dark", at: 500, op: "z" } }, { theme: { value: "light", at: 501, op: "a" } }, 500)
  assert.equal(after.preferences.theme?.value, "light", "kept at the held edit's time + 1, not clamped back to a tie it could lose")
  assert.equal(after.preferences.theme?.at, 501)
})

test("an edit is in effect at once and sent; offline it's kept, and sent once the account can be reached", async () => {
  const cloud = account()
  const root = scratch()
  const announced: PreferenceValues[] = []
  const host = store(root, cloud, announced)
  await host.set("theme", "light")
  assert.equal(cloud.state.reads, 0, "the write already answered with every preference")
  assert.equal(host.value("theme"), "light")
  assert.equal(cloud.held().theme?.value, "light")
  assert.equal(announced.at(-1)?.theme, "light")
  cloud.state.reachable = false
  await host.set("fins.ceiling", 12)
  assert.equal(host.value("fins.ceiling"), 12, "in effect while offline")
  assert.equal(cloud.held()["fins.ceiling"], undefined)
  // A host started again reads what it kept: the edit still unsent.
  const again = store(root, cloud)
  assert.equal(again.value("fins.ceiling"), 12)
  cloud.state.reachable = true
  await again.sync()
  assert.equal(cloud.held()["fins.ceiling"]?.value, 12, "sent once it could be")
  const sent = cloud.writes.filter((each) => each["fins.ceiling"]).length
  await again.sync()
  assert.equal(cloud.writes.filter((each) => each["fins.ceiling"]).length, sent, "and not again")
})

test("restarting offline with a different account keeps the first account's pending edits for its return", async () => {
  const root = scratch()
  const a = account()
  const b = account(undefined, "bea")
  const first = store(root, a)
  await first.sync()
  a.state.reachable = false
  await first.set("theme", "light")
  const announced: PreferenceValues[] = []
  const second = store(root, b, announced)
  const initial = second.values()
  await second.sync()
  assert.deepEqual(b.writes, [])
  assert.deepEqual(initial, {})
  assert.deepEqual(announced.filter((values) => values.theme), [])
  assert.deepEqual(second.values(), {})
  await second.set("theme", "dark")
  const back = store(root, a)
  assert.equal(back.value("theme"), "light")
  a.state.reachable = true
  await back.sync()
  assert.equal(a.writes.length, 1)
  assert.equal(a.held().theme?.value, "light")
  assert.equal(second.value("theme"), "dark")
})

test("an offline first edit is owned before any answer, and a reconnect only retries a failed sync", async () => {
  const root = scratch()
  const a = account()
  a.state.reachable = false
  const host = store(root, a)
  await host.set("theme", "light")
  const b = account(undefined, "bea")
  host.bind(b.end)
  await host.sync()
  host.linked()
  await Promise.resolve()
  assert.equal(b.state.reads, 1)
  assert.deepEqual(b.writes, [])
  const again = store(root, a)
  assert.equal(again.value("theme"), "light")
  await again.sync()
  a.state.reachable = true
  again.linked()
  await again.syncForMove()
  assert.equal(a.writes.length, 1)
  assert.equal(a.state.reads, 1, "only the move requested a read")
})

test("reconnecting while an offline write is still failing repairs the write once", async () => {
  const a = account()
  const host = store(scratch(), a)
  const write = a.end.write
  const started = Promise.withResolvers<void>()
  const failure = Promise.withResolvers<never>()
  a.end.write = () => {
    started.resolve()
    return failure.promise
  }
  const setting = host.set("theme", "light")
  await started.promise
  host.linked()
  a.end.write = write
  failure.reject(new Error("offline"))
  await setting
  await host.syncForMove()
  assert.equal(a.writes.length, 1)
  assert.equal(a.state.reads, 1, "the move still reads after the retry")
})

test("an old file stays with its recorded account, while signed-out settings and other origins stay separate", async () => {
  const root = scratch()
  const file = join(root, "preferences.json")
  const edit = { value: "light", at: 2, op: "offline" }
  const old = { version: 1, account: "ana", revision: 0, held: {}, unsent: { theme: edit }, offered: ["theme"] }
  writeFileSync(file, JSON.stringify(old))
  const b = account(undefined, "bea")
  const host = store(root, b)
  await host.sync()
  assert.deepEqual(host.values(), {})
  assert.deepEqual(b.writes, [])
  host.bind(undefined)
  assert.deepEqual(host.values(), {})
  await host.set("theme", "dark")
  assert.equal(store(root, undefined).value("theme"), "dark")
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), old)
  const a = account()
  host.bind({ ...a.end, origin: "https://other.example.com", legacy: false })
  assert.deepEqual(host.values(), {})
  host.bind(a.end)
  assert.equal(host.value("theme"), "light")
  await host.sync()
  assert.deepEqual(a.writes, [{ theme: edit }])
  assert.deepEqual(JSON.parse(readFileSync(host.file(), "utf8")).offered, ["theme"])
  host.bind(undefined)
  assert.equal(host.value("theme"), "dark")
  host.bind(b.end)
  assert.deepEqual(host.values(), {})
  const local = scratch()
  writeFileSync(join(local, "preferences.json"), JSON.stringify({ version: 1, unsent: { theme: edit } }))
  assert.equal(store(local, undefined).value("theme"), "light")
  assert.deepEqual(store(local, b).values(), {})
})

test("late writes, queued checks and updates from a previous sign-in cannot change the next account", async () => {
  const root = scratch()
  const a = account()
  const b = account(undefined, "bea")
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const host = store(root, undefined)
  host.bind({ ...a.end, write: async (edits) => {
    entered.resolve()
    await release.promise
    return a.end.write(edits)
  } })
  const bound = host.bound()!
  const pending = host.setAndConfirm("theme", "light")
  await entered.promise
  const move = host.syncForMove()
  host.change("fins.ceiling", 12)
  host.bind(b.end)
  await host.sync()
  assert.throws(() => bound().change("mcp.list", {}), /account changed/)
  host.heard(a.elsewhere("fins.ceiling", 19, 3), false)
  release.resolve()
  assert.equal(await pending, false)
  await assert.rejects(move, /account changed/)
  assert.deepEqual(host.values(), {})
  assert.deepEqual(b.writes, [])
  assert.equal(b.state.reads, 1)
  host.bind({ ...a.end })
  assert.equal(host.value("fins.ceiling"), 12)
  await host.sync()
  assert.equal(a.held()["fins.ceiling"]?.value, 12)
})

test("a profile's Fin mirror cannot fill another account's empty model choices or role rules", async () => {
  const root = scratch()
  const file = join(root, "fin-defaults.json")
  const a = account()
  const b = account(undefined, "bea")
  const host = store(root, a)
  const first = new FinDefaultsStore(file, host)
  first.choose("codex", { model: "one" })
  first.saveRoleRules("forFins", "First account")
  first.mirror()
  await host.sync()
  const other = store(root, b)
  const second = new FinDefaultsStore(file, other)
  second.offerFromFile()
  second.mirror()
  await other.sync()
  assert.deepEqual(second.reading().chosen, {})
  assert.equal(second.reading().policy.forFins, undefined)
  assert.deepEqual(b.writes, [])
  assert.equal(first.reading().chosen.codex?.model, "one")

  // Even identical host choices must supersede a pending window edit on a change of owner.
  other.bind(undefined)
  let readings = 0
  second.mirror(() => readings++)
  second.mirror(() => readings++)
  assert.equal(readings, 1, "one new reading for the signed-out window")
})

test("a desktop edit arriving after an account switch cannot reach the next owner", async () => {
  const root = scratch()
  const b = account(undefined, "bea")
  const host = store(root, account())
  const scope = host.owner
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  declarePreferenceMethods(methods, host)
  declareFinDefaultMethods(methods, new FinDefaultsStore(join(root, "fin-defaults.json"), host))
  host.bind(b.end)
  await assert.rejects(methods.invoke("mako:preference-set", ["cloud.dailySpendCents", 3550, scope]), /account changed/)
  await assert.rejects(methods.invoke("mako:fin-role-rules-save", ["forFins", "Old draft", scope]), /account changed/)
  await assert.rejects(methods.invoke("mako:fin-ceiling-set", [5, scope]), /account changed/)
  await assert.rejects(methods.invoke("mako:fin-default-choose", ["codex", null, scope]), /account changed/)
  await assert.rejects(methods.invoke("mako:fin-policy-save", [{ rules: [] }, scope]), /account changed/)
  await assert.rejects(methods.invoke("mako:fin-on-run-out", ["wait", scope]), /account changed/)
  await host.sync()
  assert.deepEqual(host.values(), {})
  assert.deepEqual(b.writes, [])
  await methods.invoke("mako:fin-ceiling-set", [5, host.owner])
  await host.sync()
  assert.equal(b.held()["fins.ceiling"]?.value, 5)
  host.bind(undefined)
  await assert.rejects(methods.invoke("mako:preference-set", ["cloud.dailySpendCents", 3550, scope]), /account changed/)
  assert.deepEqual(host.values(), {})
})

test("the cloud spend ceiling follows the account in cents, whole and within bounds, cleared back to Mako's $20", async () => {
  assert.equal(readPreference("cloud.dailySpendCents", 2_500), 2_500)
  assert.equal(readPreference("cloud.dailySpendCents", 0), 0, "nothing a day: the person's choice to keep the cloud from spending")
  for (const value of [-1, 12.5, CLOUD_SPEND_MAX_CENTS + 1, "20"]) assert.equal(readPreference("cloud.dailySpendCents", value), undefined, String(value))
  assert.equal(CLOUD_SPEND_DEFAULT_CENTS, 2_000, "the gateway's default plan reads the same default (identity/default-plan.ts)")
  const cloud = account()
  const host = store(scratch(), cloud)
  await host.set("cloud.dailySpendCents", 5_000)
  assert.equal(cloud.held()["cloud.dailySpendCents"]?.value, 5_000, "the account has it, and reads it at its next cloud start")
  await host.set("cloud.dailySpendCents", null)
  assert.equal(cloud.held()["cloud.dailySpendCents"]?.value, null, "cleared: the account's default again")
})

test("a replay after a gap shares one queued read, even as another read finishes", async () => {
  const cloud = account(() => 1000)
  const host = store(scratch(), cloud)
  await host.sync()
  host.heard(cloud.elsewhere("theme", "dark", 1), false)
  assert.equal(host.value("theme"), "dark")
  cloud.elsewhere("harnessOrder", ["codex", "claude"], 2)
  const pending = holdRead(cloud)
  host.heard(cloud.elsewhere("theme", "light", 3), false)
  await pending.entered
  for (let i = 4; i <= 100; i++) host.heard(cloud.elsewhere("fins.ceiling", i, i), false)
  pending.release()
  await host.syncForMove()
  assert.equal(cloud.state.reads, 4, "initial read, gap repair, one queued refresh and the move's own check")
  assert.equal(host.value("fins.ceiling"), 100)
  assert.equal(host.value("theme"), "light")
  assert.deepEqual(host.value("harnessOrder"), ["codex", "claude"])
  host.heard({ account: "ana", preferences: { theme: { value: "dark", at: 1, op: "old" } }, revision: 1 }, false)
  assert.equal(host.value("theme"), "light", "an event from before changes nothing")
})

test("a first sync settles each preference by its newest edit: this Mac's older choice yields, its newer one wins", async () => {
  const cloud = account()
  const t = Date.now()
  cloud.elsewhere("theme", "light", t - 1_000)
  cloud.elsewhere("fins.ceiling", 20, t - 50_000)
  const host = store(scratch(), cloud)
  host.offer("theme", "dark", t - 60_000)
  host.offer("fins.ceiling", 8, t - 10_000)
  host.offer("fins.forFins", "Keep PRs small", 0)
  await host.sync()
  assert.equal(host.value("theme"), "light", "chosen elsewhere later: the account's stays")
  assert.equal(host.value("fins.ceiling"), 8, "chosen here later: this Mac's wins")
  assert.equal(host.value("fins.forFins"), "Keep PRs small", "unknown time fills what the account held nothing for")
  host.offer("theme", "dark", Date.now())
  await host.sync()
  assert.equal(host.value("theme"), "light", "each preference is offered once")
})

test("Fin settings follow the account: read from it, written to it, mirrored into their file, and an older Mako's edit there sent", async () => {
  const cloud = account()
  // Another Mac chose the rules a while ago; this Mac's file was written a moment ago by a session start (`use`).
  cloud.elsewhere("fins.forFins", "Ask before deleting", Date.now() - 86_400_000)
  const root = scratch()
  const file = join(root, "fin-defaults.json")
  writeFileSync(file, `${JSON.stringify({ version: 1, chosen: { codex: { model: "gpt-5" } }, used: { claude: { model: "sonnet" } }, policy: { rules: [], forFins: "Small PRs" }, limit: 4, ceiling: 30 })}\n`)
  const announced: PreferenceValues[] = []
  const preferences = store(root, cloud, announced)
  const fins = new FinDefaultsStore(file, preferences)
  fins.offerFromFile()
  // Every Fin setting offered at once, in one write and one announcement: a write each held a new host's start 80 ms.
  assert.deepEqual(JSON.parse(readFileSync(preferences.file(), "utf8")).offered.sort(), ["fins.ceiling", "fins.chosen", "fins.forApexes", "fins.forFins", "fins.forLeads", "fins.moveOnLimit", "fins.rules", "limits.onRunOut"])
  assert.equal(announced.length, 1, "the offers are announced together")
  await preferences.sync()
  assert.deepEqual(cloud.held()["fins.chosen"]?.value, { codex: { model: "gpt-5" } }, "the file's choices fill what the account held nothing for")
  assert.equal(cloud.held()["fins.chosen"]?.at, 0, "offered at an unknown time: the file's time says nothing of when they were chosen")
  assert.equal(cloud.held()["fins.forFins"]?.value, "Ask before deleting", "never replacing a choice the account holds, however fresh the file")
  assert.equal(cloud.held()["fins.ceiling"]?.value, 30)

  // Another device chose a ceiling later: in effect here, and the file mirrors it.
  preferences.heard(cloud.elsewhere("fins.ceiling", 16, Date.now()), false)
  fins.mirror()
  assert.equal(fins.reading().ceiling, 16)
  assert.equal(JSON.parse(readFileSync(file, "utf8")).ceiling, 16, "the file says what's in effect, for an older Mako")
  assert.equal(fins.reading().limit, 4, "this device's own number stays its own")
  assert.equal(cloud.held().limit, undefined)

  // A change here goes to the account, not the file first.
  fins.saveRoleRules("forApexes", "Ask before merging")
  await preferences.sync()
  assert.equal(cloud.held()["fins.forApexes"]?.value, "Ask before merging")
  fins.mirror()
  assert.equal(JSON.parse(readFileSync(file, "utf8")).policy.forApexes, "Ask before merging")

  // An older Mako sharing the file changes the ceiling there: its edit, at the file's time, goes to the account.
  const stored = JSON.parse(readFileSync(file, "utf8"))
  writeFileSync(file, `${JSON.stringify({ ...stored, ceiling: 40 })}\n`)
  const later = Date.now() + 5
  utimesSync(file, later / 1000, later / 1000)
  fins.mirror()
  await preferences.sync()
  assert.equal(cloud.held()["fins.ceiling"]?.value, 40, "taken as the older Mako's edit")
  assert.equal(fins.reading().ceiling, 40)
})

test("when a plan runs out: one choice on the account, with the switch older builds read written beside it", async () => {
  const cloud = account()
  const root = scratch()
  const file = join(root, "fin-defaults.json")
  // An older build had the switch off in this Mac's file: the person chose that, so it's offered and reads as ask.
  writeFileSync(file, `${JSON.stringify({ version: 1, chosen: {}, used: {}, policy: { rules: [] }, moveOnLimit: false })}\n`)
  const preferences = store(root, cloud)
  const fins = new FinDefaultsStore(file, preferences)
  fins.offerFromFile()
  await preferences.sync()
  assert.equal(cloud.held()["fins.moveOnLimit"]?.value, false)
  assert.deepEqual([fins.reading().onRunOut, fins.reading().onRunOutChosen], ["ask", true], "off before the choice existed: ask, and the question isn't asked")

  fins.chooseRunOut("wait")
  await preferences.sync()
  assert.equal(cloud.held()["limits.onRunOut"]?.value, "wait")
  assert.equal(cloud.held()["fins.moveOnLimit"]?.value, false, "an older build on another Mac holds its Fins too")
  // An older web client may still send continue: Mako never moves work by itself, so it's ask, held for older builds too.
  fins.chooseRunOut("continue")
  await preferences.sync()
  assert.equal(cloud.held()["limits.onRunOut"]?.value, "ask")
  assert.equal(cloud.held()["fins.moveOnLimit"]?.value, false, "an older build on another Mac holds its work too")
  fins.mirror()
  assert.equal(JSON.parse(readFileSync(file, "utf8")).onRunOut, "ask", "mirrored for a host sharing the file")
  assert.equal(JSON.parse(readFileSync(file, "utf8")).moveOnLimit, false)

  // An older build on another Mac turns its switch back on: this host reads ask, and puts the switch off again.
  preferences.heard(cloud.elsewhere("fins.moveOnLimit", null, Date.now()), false)
  assert.equal(fins.reading().onRunOut, "ask")
  fins.retireContinue()
  await preferences.sync()
  assert.equal(cloud.held()["fins.moveOnLimit"]?.value, false, "retired again")
})

test("an account that still says continue, or nothing, reads ask, and is written so older builds stop moving work too", async () => {
  for (const before of ["continue", undefined] as const) {
    const cloud = account()
    const root = scratch()
    const file = join(root, "fin-defaults.json")
    writeFileSync(file, `${JSON.stringify({ version: 1, chosen: {}, used: {}, policy: { rules: [] }, ...(before && { onRunOut: before }) })}\n`)
    const preferences = store(root, cloud)
    const fins = new FinDefaultsStore(file, preferences)
    fins.offerFromFile()
    await preferences.sync()
    assert.equal(fins.reading().onRunOut, "ask", `${before ?? "unset"} reads ask`)
    fins.retireContinue()
    await preferences.sync()
    assert.equal(cloud.held()["limits.onRunOut"]?.value, "ask")
    assert.equal(cloud.held()["fins.moveOnLimit"]?.value, false)
    const at = preferences.editedAt("limits.onRunOut")!
    // Written as an edit just after the one it replaces, never as now: a later choice elsewhere still wins.
    assert.ok(at < Date.now() - 1_000, "not the person's own edit of now")
    fins.retireContinue()
    assert.equal(preferences.editedAt("limits.onRunOut"), at, "done once")
  }
  // Wait stays wait.
  const cloud = account()
  const root = scratch()
  const file = join(root, "fin-defaults.json")
  writeFileSync(file, `${JSON.stringify({ version: 1, chosen: {}, used: {}, policy: { rules: [] }, onRunOut: "wait", moveOnLimit: false })}\n`)
  const preferences = store(root, cloud)
  const fins = new FinDefaultsStore(file, preferences)
  fins.offerFromFile()
  fins.retireContinue()
  await preferences.sync()
  assert.equal(fins.reading().onRunOut, "wait")
})

test("two hosts of one user (the app and a profile) sharing the files: each reads the other's mirror as a mirror, never as an edit", async () => {
  const cloud = account()
  const root = scratch()
  const file = join(root, "fin-defaults.json")
  writeFileSync(file, `${JSON.stringify({ version: 1, chosen: {}, used: {}, policy: { rules: [] }, ceiling: 20 })}\n`)
  const appPreferences = store(root, cloud)
  const profilePreferences = store(root, cloud)
  const app = new FinDefaultsStore(file, appPreferences)
  const profile = new FinDefaultsStore(file, profilePreferences)
  app.offerFromFile()
  await appPreferences.sync()
  app.mirror()
  profile.mirror()
  // Another Mac sets the ceiling; the app's host hears it first, writes preferences.json and mirrors the file.
  appPreferences.heard(cloud.elsewhere("fins.ceiling", 12, Date.now()), false)
  app.mirror()
  // The profile's host mirrors next: the file matches what a mirror wrote, so nothing is taken as an edit.
  const writes = cloud.writes.length
  profile.mirror()
  await profilePreferences.sync()
  assert.equal(cloud.writes.length, writes, "no edit sent")
  assert.equal(cloud.held()["fins.ceiling"]?.value, 12)
  assert.equal(JSON.parse(readFileSync(file, "utf8")).ceiling, 12, "and the file stays on what's in effect")
  assert.equal(profile.reading().ceiling, 12)
  // An older Mako that changes the ceiling keeps the mirror's mark as it found it: that one is an edit.
  const stored = JSON.parse(readFileSync(file, "utf8"))
  writeFileSync(file, `${JSON.stringify({ ...stored, ceiling: 48 })}\n`)
  const later = Date.now() + 5
  utimesSync(file, later / 1000, later / 1000)
  profile.mirror()
  await profilePreferences.sync()
  assert.equal(cloud.held()["fins.ceiling"]?.value, 48)
})

test("an edit made after seeing a value wins over it, even on a device whose clock is behind", async () => {
  const cloud = account()
  const ahead = Date.now()
  cloud.elsewhere("theme", "light", ahead)
  // This device's clock is ten minutes behind the device that made the theme light.
  const behind = store(scratch(), cloud, [], () => ahead - 600_000)
  await behind.sync()
  assert.equal(behind.value("theme"), "light")
  await behind.set("theme", "dark")
  assert.equal(cloud.held().theme?.value, "dark", "stamped just after what it saw, so the account keeps it")
  assert.equal(behind.value("theme"), "dark")
})

test("two Macs on one account: a change on one is in effect on the other once it hears, and neither writes over the other", async () => {
  const cloud = account()
  const a = store(scratch(), cloud)
  const b = store(scratch(), cloud)
  await Promise.all([a.sync(), b.sync()])
  await a.set("theme", "light")
  const event = { account: "ana", preferences: { theme: cloud.held().theme! }, revision: cloud.revision() }
  b.heard(event, false)
  assert.equal(b.value("theme"), "light")
  await b.set("harnessOrder", ["claude", "codex"])
  await a.sync()
  assert.deepEqual(a.value("harnessOrder"), ["claude", "codex"])
  assert.equal(a.value("theme"), "light")
})

test("a second Mac takes the keyboard's chords and each harness's model defaults from the account", async () => {
  const cloud = account()
  const first = store(scratch(), cloud)
  const chords = { "workspace.generate-commit": "mod+alt+g" }
  const defaults = { codex: { source: "saved" as const, settings: { model: "gpt-test", options: { reasoning: "high" } } } }
  await first.set("keybindings", chords)
  await first.set("models.defaults", defaults)
  const second = store(scratch(), cloud)
  await second.sync()
  assert.deepEqual(second.value("keybindings"), chords)
  assert.deepEqual(second.value("models.defaults"), defaults)
  // A value this build can't read (a newer Mako's shape) reads as none, never as an error.
  cloud.elsewhere("keybindings", { "a.command": 42 }, Date.now() + 1)
  const third = store(scratch(), cloud)
  await third.sync()
  assert.equal(third.value("keybindings"), undefined)
})

test("a cloud machine reads its person's preferences through its gateway link, writes only their look, and its Fins hear the person's Fin rules", async () => {
  const machine = "m-00000000000000c3"
  let answer: PreferencesAnswer = { preferences: { "fins.forFins": { value: "Run the tests you touch.", at: 5, op: "o-1" }, "fins.forApexes": { value: "Ask before four Fins.", at: 6, op: "o-2" } }, revision: 4 }
  const heard: Array<{ method: string; path: string; authorization?: string; names?: string[] }> = []
  let gone = false
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const writes = chunks.length ? PreferenceWritesSchema.parse(JSON.parse(Buffer.concat(chunks).toString())).preferences : undefined
    heard.push({ method: request.method ?? "", path: request.url ?? "", ...request.headers.authorization && { authorization: request.headers.authorization }, ...writes && { names: Object.keys(writes) } })
    if (gone) return void response.writeHead(404).end()
    // The account keeps a machine's write of the look, as `PATCH /v1/preferences` keeps a device's.
    if (writes) answer = { preferences: applyPreferenceWrites(answer.preferences, writes, Date.now()).preferences, revision: answer.revision + 1 }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    // SAFETY: a server listening on a TCP port answers its address as an AddressInfo.
    const { port } = server.address() as AddressInfo
    let link: { gatewayUrl: string; machine: string; credential: string } | null = null
    assert.equal(machinePreferences(() => link), undefined, "unlinked, it has no account to read, as a Mac signed out")
    link = { gatewayUrl: `http://127.0.0.1:${port}`, machine, credential: "mmc_test" }
    const root = scratch()
    const preferences = new PreferenceStore({ file: join(root, "preferences.json"), account: machinePreferences(() => link), announce: () => {} })
    preferences.change("theme", "dark")
    await preferences.sync()
    assert.deepEqual(heard.map(({ method, path, authorization }) => [method, path, authorization]), [["GET", machinePreferencesPath(machine), "Bearer mmc_test"]], "a local edit and sync share one read on the machine's credential")
    assert.equal(preferences.value("fins.forFins"), "Run the tests you touch.")
    assert.equal(preferences.value("theme"), "dark", "an edit on the machine stays the machine's")
    // The look is the one thing a machine writes: an agent in a cloud Thread sets it, and the account keeps it.
    heard.length = 0
    await preferences.set("appearance", { theme: "Abyss", by: { thread: "t-cloud", title: "Calmer", previous: null } })
    assert.deepEqual(heard, [{ method: "PATCH", path: machinePreferencesPath(machine), authorization: "Bearer mmc_test", names: ["appearance"] }], "only the look goes up, with no follow-up read")
    assert.equal(readPreference("appearance", answer.preferences.appearance?.value)?.theme, "Abyss", "the account keeps it")
    const fins = new FinDefaultsStore(join(root, "fin-defaults.json"), preferences)
    assert.deepEqual([fins.reading().policy.forFins, fins.reading().policy.forApexes], ["Run the tests you touch.", "Ask before four Fins."], "what its Fins and Apexes read")
    gone = true
    await preferences.sync()
    assert.equal(preferences.value("fins.forFins"), "Run the tests you touch.", "a cloud from before, with no such route, leaves what was read")
  } finally {
    server.close()
  }
})

test("move readiness needs a fresh account answer and a failed check does not poison the next one", async () => {
  const cloud = account()
  const preferences = store(scratch(), cloud)
  await preferences.syncForMove()
  cloud.state.reachable = false
  await assert.rejects(preferences.syncForMove(), /offline/)
  await preferences.sync()
  cloud.state.reachable = true
  await preferences.syncForMove()
  await assert.rejects(store(scratch(), undefined).syncForMove(), /didn’t answer/)
})

test("a late preferences read cannot replace the account that took over during a move", async () => {
  const entered = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<AccountPreferences>()
  const preferences = new PreferenceStore({
    file: join(scratch(), "preferences.json"),
    account: { account: "old", origin: "https://example.com", read: async () => { entered.resolve(); return reply.promise }, write: async () => undefined },
    announce: () => {},
  })
  const checking = preferences.syncForMove()
  await entered.promise
  preferences.bind(account(undefined, "new").end)
  reply.resolve({ account: "old", revision: 5, preferences: {} })
  await assert.rejects(checking, /account changed/)
})

test("an edit made during a move check cannot be mistaken for a confirmed MCP list", async () => {
  const cloud = account()
  const pending = holdRead(cloud)
  const preferences = store(scratch(), cloud)
  const checking = preferences.syncForMove()
  await pending.entered
  preferences.change("mcp.list", {})
  pending.release()
  await assert.rejects(checking, /definitions changed/)
  await preferences.syncForMove()
})

test("two desktops retain independent rail choices through offline edits and an account switch", async () => {
  const shared = account()
  const other = account(undefined, "other")
  const mac = store(scratch(), shared)
  const windows = store(scratch(), shared)
  const thread = "20000000-0000-4000-8000-000000000001"
  const project = thread + ".20000000-0000-4000-8000-000000000002"
  const apexes = { sort: "manual" as const, folders: [{ id: "first", name: "Launch", apexes: [thread], folded: true }], loose: [] }
  mac.change("rail.grouping", "project")
  mac.change("rail.apexes", apexes)
  mac.change("rail.projectSlots", [project, ":"])
  mac.change("rail.pins", [thread])
  await mac.sync()
  await windows.sync()
  assert.deepEqual(windows.values(), mac.values())
  assert.equal(shared.writes.length, 1, "a second desktop offers no defaults")
  shared.state.reachable = false
  windows.change("rail.density", "compact")
  assert.equal(windows.value("rail.density"), "compact", "the local view never waits for the account")
  await windows.sync()
  windows.bind(other.end)
  await windows.sync()
  assert.deepEqual(windows.values(), {})
  assert.deepEqual(other.writes, [], "an offline edit stays with its owner")
  await windows.set("rail.grouping", "recent")
  windows.bind(shared.end)
  assert.equal(windows.value("rail.density"), "compact")
  assert.equal(windows.value("rail.grouping"), "project")
  shared.state.reachable = true
  await mac.set("rail.sortBy", "name")
  await windows.sync()
  await mac.sync()
  assert.deepEqual(windows.values(), mac.values())
  assert.deepEqual(windows.values(), {
    "rail.density": "compact", "rail.sortBy": "name", "rail.grouping": "project",
    "rail.pins": [thread], "rail.projectSlots": [project, ":"], "rail.apexes": apexes,
  })
  assert.deepEqual(Object.keys(shared.writes.at(-1)!), ["rail.density"])
  assert.deepEqual(Object.keys(other.held()), ["rail.grouping"])
})

test("clearing portable placements never restores an old path order", async () => {
  const root = scratch()
  const host = store(root, undefined)
  await host.set("rail.projectOrder", ["/project", ":"])
  await host.set("rail.projectSlots", null)
  assert.equal(store(root, undefined).values()["rail.projectOrder"], undefined)
})
