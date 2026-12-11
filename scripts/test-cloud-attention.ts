import assert from "node:assert/strict"
import { test } from "node:test"
import { ATTENDED_WITHIN_SECONDS, attendable, CloudAttention, noticeRoute } from "@mako/host/usage/cloud-attention"
import { bannersShow, focusFromAssertions, readMacBanners } from "@mako/host/usage/mac-banners"
import type { MacBanners } from "@mako/host/contracts/notifications"

const BANNERS_ON: MacBanners = { authorization: "authorized", alert: "enabled", alertStyle: "banner", focus: "off" }
const BANNERS_OFF: MacBanners = { authorization: "denied", alert: "disabled", alertStyle: "none", focus: "off" }

/** A Mac whose person comes and goes: what the account is told, once a minute while they're here and once when they've gone. */
test("a Mac says its person is at it while they are, once when they leave, and nothing while they're away or signed out", async () => {
  let idle: number | undefined = 5
  let signedIn = true
  const said: boolean[] = []
  const attention = new CloudAttention({ idle: async () => idle, say: async (attending) => void said.push(attending), signedIn: () => signedIn, log: () => undefined })
  await attention.look()
  await attention.look()
  assert.deepEqual(said, [true, true], "here: said each look, as the account forgets it after two minutes")
  idle = ATTENDED_WITHIN_SECONDS + 1
  await attention.look()
  await attention.look()
  assert.deepEqual(said, [true, true, false], "gone: said once")
  idle = undefined
  await attention.look()
  assert.deepEqual(said, [true, true, false], "unreadable: nothing")
  idle = 1
  signedIn = false
  await attention.look()
  assert.deepEqual(said, [true, true, false], "signed out: nothing")
})

test("a failure to say it is logged once, and the next look tries again", async () => {
  const lines: string[] = []
  let fail = true
  const said: boolean[] = []
  const attention = new CloudAttention({
    idle: async () => 1,
    say: async (attending) => {
      if (fail) throw new Error("offline")
      said.push(attending)
    },
    signedIn: () => true,
    log: (message) => void lines.push(message),
  })
  await attention.look()
  await attention.look()
  assert.equal(lines.filter((line) => line.startsWith("couldn't")).length, 1)
  fail = false
  await attention.look()
  assert.deepEqual(said, [true])
})

test("only a Mac with a screen says its person is at it: a screenless host's banners nobody sees", () => {
  assert.equal(attendable({ kind: "present" }, true), true)
  assert.equal(attendable({ kind: "absent" }, true), false, "a proof's host on the person's own Mac never holds their notices")
  assert.equal(attendable({ kind: "present" }, false), false, "a Linux desktop says nothing yet")
})

test("the minute is a host job: looked at once at the start, then on the job's schedule, and cancelled at a stop", async () => {
  const scheduled: Array<{ name: string; everyMs: number; firstAfterMs: number | undefined; run: () => void | Promise<void> }> = []
  let cancelled = 0
  const jobs = {
    every: (name: string, everyMs: number, run: () => void | Promise<void>, options: { firstAfterMs?: number } = {}) => {
      scheduled.push({ name, everyMs, firstAfterMs: options.firstAfterMs, run })
      return () => void cancelled++
    },
  }
  const said: boolean[] = []
  const attention = new CloudAttention({ idle: async () => 1, say: async (attending) => void said.push(attending), signedIn: () => true, log: () => undefined })
  attention.start(jobs)
  attention.start(jobs)
  assert.equal(scheduled.length, 1, "started twice, scheduled once")
  assert.equal(scheduled[0]?.everyMs, 60_000)
  assert.equal(scheduled[0]?.firstAfterMs, 0, "the first look is at the start")
  await scheduled[0]?.run()
  assert.deepEqual(said, [true])
  attention.stop()
  assert.equal(cancelled, 1)
})

/** Where an ask goes turns on whether the Mac's banners would show, not only on whether the person touched it. */
test("banners off: an ask goes to the phone even while the person is at the Mac", async () => {
  const said: boolean[] = []
  const lines: string[] = []
  let banners: MacBanners = BANNERS_OFF
  const attention = new CloudAttention({ idle: async () => 5, banners: async () => banners, say: async (attending) => void said.push(attending), signedIn: () => true, log: (message) => void lines.push(message) })
  assert.deepEqual(await attention.route(), { to: "phone", why: "banners-off", idleSeconds: 5, banners: BANNERS_OFF })
  await attention.look()
  assert.deepEqual(said, [], "never said present: the account holds nothing for this Mac, so the ask goes to the phone")
  assert.ok(lines.some((line) => line.includes("banners are off")), "the reason is in the host's log, never silent")
  banners = BANNERS_ON
  await attention.look()
  assert.deepEqual(said, [true], "banners back on and touched: the Mac is where the person is told")
  banners = BANNERS_OFF
  await attention.look()
  assert.deepEqual(said, [true, false], "turned off while here: the account hears at once that this Mac won't show it")
})

test("banners on and the Mac touched recently: the ask stays on the Mac", async () => {
  const said: boolean[] = []
  const attention = new CloudAttention({ idle: async () => 30, banners: async () => BANNERS_ON, say: async (attending) => void said.push(attending), signedIn: () => true, log: () => undefined })
  assert.deepEqual(await attention.route(), { to: "mac", why: "touched", idleSeconds: 30, banners: BANNERS_ON })
  await attention.look()
  assert.deepEqual(said, [true])
})

test("a Focus holds Mako's banners: the ask goes to the phone, and says the Focus is why", () => {
  const focused = { ...BANNERS_ON, focus: "on" as const }
  assert.equal(bannersShow(focused), false)
  assert.deepEqual(noticeRoute({ signedIn: true, idle: 3, banners: focused }), { to: "phone", why: "focus", idleSeconds: 3, banners: focused })
})

test("each route and its reason", () => {
  assert.equal(noticeRoute({ signedIn: false, idle: 3, banners: BANNERS_ON }).why, "signed-out", "no account: only this Mac")
  assert.equal(noticeRoute({ signedIn: false, idle: 3, banners: BANNERS_ON }).to, "mac-only")
  assert.equal(noticeRoute({ signedIn: true, idle: ATTENDED_WITHIN_SECONDS, banners: BANNERS_ON }).why, "away")
  assert.equal(noticeRoute({ signedIn: true, idle: undefined, banners: BANNERS_ON }).why, "away", "an idle time that can't be read is nobody here")
  assert.deepEqual(noticeRoute({ signedIn: true, idle: 3, banners: undefined }), { to: "mac", why: "touched", idleSeconds: 3 }, "unknown banners (a checkout) count as showing, as before Mako could read them")
  assert.equal(bannersShow({ ...BANNERS_ON, alertStyle: "none" }), false, "alert style None shows nothing")
  assert.equal(bannersShow({ ...BANNERS_ON, alert: "disabled" }), false)
  assert.equal(bannersShow({ ...BANNERS_ON, authorization: "not-determined" }), false, "not asked yet: the next ask may show nothing")
  assert.equal(bannersShow({ ...BANNERS_ON, authorization: "provisional" }), true)
  assert.equal(bannersShow({ ...BANNERS_ON, authorization: "timeout" }), undefined)
})

test("the Focus in force is read from macOS's assertions, and anything unexpected reads unknown", () => {
  const assertions = (records: unknown[]) => JSON.stringify({ data: [{ storeAssertionRecords: records, storeInvalidationRecords: [] }], header: { version: 1, timestamp: 0 } })
  assert.equal(focusFromAssertions(assertions([{ assertionDetails: { assertionDetailsModeIdentifier: "com.apple.donotdisturb.mode.default" } }])), "on")
  assert.equal(focusFromAssertions(assertions([])), "off")
  assert.equal(focusFromAssertions(JSON.stringify({ data: [{ storeInvalidationRecords: [] }] })), "off", "no assertion records at all: no Focus")
  assert.equal(focusFromAssertions("{}"), "unknown")
  assert.equal(focusFromAssertions("not json"), "unknown")
})

test("a packaged Mac app reads its helper and the Focus; a checkout has no helper and knows nothing", { skip: process.platform !== "darwin" }, async () => {
  const app = { packaged: true, appRoot: "/Applications/Mako.app/Contents/Resources/app.asar" }
  const asked: string[] = []
  const readers = {
    exists: async (path: string) => (asked.push(path), true),
    helper: async () => '{"authorization":"authorized","alert":"enabled","alertStyle":"banner"}\n',
    focus: async () => JSON.stringify({ data: [{ storeAssertionRecords: [{}] }] }),
  }
  assert.deepEqual(await readMacBanners(app, readers), { authorization: "authorized", alert: "enabled", alertStyle: "banner", focus: "on" })
  assert.deepEqual(asked, ["/Applications/Mako.app/Contents/MacOS/mako-notification-status"])
  assert.equal(await readMacBanners({ packaged: false, appRoot: "/Users/someone/mako" }, readers), undefined)
  assert.deepEqual(await readMacBanners(app, { ...readers, focus: async () => Promise.reject(new Error("not permitted")) }), { authorization: "authorized", alert: "enabled", alertStyle: "banner", focus: "unknown" }, "an unreadable Focus is unknown, not off")
  assert.equal(await readMacBanners(app, { ...readers, helper: async () => Promise.reject(new Error("exit 134")) }), undefined)
})
