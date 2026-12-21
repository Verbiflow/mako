import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { mock, test, type TestContext } from "node:test"
import { formatRoutes } from "@mako/host/routes-cli"
import { RouteCountsSchema } from "@mako/host/contracts/route-counts"
import { RouteCounts, routeCountsPath } from "@mako/host/transport/route-counts"

/*
 * How long this device was on each route to the account's others and what went over it (`RouteCounts`): time that
 * passed asleep or while the other device was away counts for no route, and nothing is kept but numbers and IDs.
 */

const MINUTE = 60_000
const START = Date.parse("2026-12-20T10:00:00Z")
const frame = (kind: string, way: "sent" | "received", data: string, passive = false) => ({ kind, way, data, passive })

async function folder(t: TestContext) {
  const dataRoot = await mkdtemp(join(tmpdir(), "mako-route-counts-"))
  t.after(() => rm(dataRoot, { recursive: true, force: true }))
  return dataRoot
}

/** A clock and the counter's own minute ticks, moved together. `sleep` moves the clock alone, as a sleep does. */
function clock(t: TestContext) {
  mock.timers.enable({ apis: ["setInterval"] })
  t.after(() => mock.timers.reset())
  let now = START
  return {
    now: () => now,
    pass: (minutes: number) => {
      for (let i = 0; i < minutes; i++) {
        now += MINUTE
        mock.timers.tick(MINUTE)
      }
    },
    sleep: (ms: number) => void (now += ms),
  }
}

const minutes = (counts: RouteCounts) => Object.fromEntries(counts.reading().times.map((row) => [[row.device, row.route, row.why].filter(Boolean).join(" "), row.ms / MINUTE]))

test("time goes to the route each device was on, and to none while either end is away", async (t) => {
  const time = clock(t)
  const quiet = new Set<string>()
  const counts = new RouteCounts({ dataRoot: await folder(t), now: time.now, quiet: (device) => quiet.has(device) })
  const session = counts.session()
  time.pass(5)
  session.route("d-a", { via: "gateway", why: "unreachable", failures: 1 })
  time.pass(10)
  session.route("d-a", { via: "direct", kind: "lan", since: time.now() })
  session.route("d-b", { via: "gateway", why: "none", failures: 1 })
  // A cloud machine isn't one of the person's devices.
  session.route("m-cloud", { via: "gateway", why: "none", failures: 1 })
  time.pass(20)
  // The account says the other device is asleep: the gateway couldn't reach it either.
  quiet.add("b")
  time.pass(30)
  // This device sleeps for the night.
  time.sleep(8 * 60 * MINUTE)
  time.pass(5)
  session.route("d-a", { via: "gateway", why: "removed", failures: 0 })
  time.pass(5)
  assert.deepEqual(minutes(counts), { "a gateway unreachable": 10, "a lan": 54, "b gateway none": 20 }, "the minute that began before the sleep isn't counted")
  session.close()
  time.pass(5)
  assert.equal(minutes(counts)["b gateway none"], 20)
  await counts.close()
})

test("two sessions to one device are one pair, on the most direct route either has", async (t) => {
  const time = clock(t)
  const counts = new RouteCounts({ dataRoot: await folder(t), now: time.now })
  const first = counts.session()
  const second = counts.session()
  first.route("d-a", { via: "direct", kind: "tailnet", since: time.now() })
  second.route("d-a", { via: "gateway", why: "asking", failures: 0 })
  time.pass(3)
  second.route("d-a", { via: "direct", kind: "lan", since: time.now() })
  time.pass(4)
  second.close()
  // A route said after its session closed, as one draining may, keeps no time running.
  second.route("d-a", { via: "direct", kind: "lan", since: time.now() })
  time.pass(5)
  assert.deepEqual(minutes(counts), { "a tailnet": 8, "a lan": 4 })
  await counts.close()
})

test("bytes are counted by kind, background reads apart, and hold nothing the messages said", async (t) => {
  const time = clock(t)
  const dataRoot = await folder(t)
  const counts = new RouteCounts({ dataRoot, now: time.now })
  const session = counts.session()
  session.carried("d-a", "lan", frame("host.live-read", "sent", "secret ask", true))
  session.carried("d-a", "lan", frame("host.live-read", "received", "界".repeat(100), true))
  session.carried("d-a", "lan", frame("host.live-read", "received", "opened by hand"))
  session.carried("d-a", "gateway", frame("live", "received", "a word"))
  session.carried("m-cloud", "gateway", frame("live", "received", "not a device"))
  await counts.close()
  const text = await readFile(routeCountsPath(dataRoot), "utf8")
  const day = "2026-12-20"
  assert.deepEqual(RouteCountsSchema.parse(JSON.parse(text)).carried, [
    { day, device: "a", route: "lan", kind: "live-read", passive: true, frames: 2, sent: 10, received: 300 },
    { day, device: "a", route: "lan", kind: "live-read", passive: false, frames: 1, sent: 0, received: 14 },
    { day, device: "a", route: "gateway", kind: "live", passive: false, frames: 1, sent: 0, received: 6 },
  ])
  assert.doesNotMatch(text, /secret|界|word|hand/)
})

test("a restart adds to what was kept, two weeks are kept, and a damaged file starts again", async (t) => {
  const time = clock(t)
  const dataRoot = await folder(t)
  const run = async (work: (counts: RouteCounts) => void) => {
    const counts = new RouteCounts({ dataRoot, now: time.now })
    work(counts)
    await counts.close()
    return RouteCountsSchema.parse(JSON.parse(await readFile(routeCountsPath(dataRoot), "utf8")))
  }
  const hour = (counts: RouteCounts) => {
    counts.session().route("d-a", { via: "direct", kind: "lan", since: time.now() })
    counts.session().carried("d-a", "lan", frame("host.boot", "sent", "12345"))
    time.pass(60)
  }
  await run(hour)
  const twice = await run(hour)
  assert.deepEqual(twice.times, [{ day: "2026-12-20", device: "a", route: "lan", ms: 120 * MINUTE }])
  assert.deepEqual(twice.carried.map((row) => [row.frames, row.sent]), [[2, 10]])
  time.sleep(13 * 24 * 60 * MINUTE)
  assert.deepEqual((await run(hour)).times.map((row) => row.day).sort(), ["2026-12-20", "2027-01-02"])
  time.sleep(24 * 60 * MINUTE)
  assert.deepEqual((await run(hour)).times.map((row) => row.day).sort(), ["2027-01-02", "2027-01-03"])
  await writeFile(routeCountsPath(dataRoot), "{ not json")
  assert.deepEqual((await run(hour)).times.map((row) => row.day).sort(), ["2027-01-03"])
})

test("a running host writes every few minutes, and holds no timer while it reaches no device", async (t) => {
  const time = clock(t)
  const dataRoot = await folder(t)
  const counts = new RouteCounts({ dataRoot, now: time.now })
  const timers = t.mock.method(globalThis, "setInterval")
  const session = counts.session()
  session.carried("d-a", "gateway", frame("live", "received", "x"))
  assert.equal(timers.mock.callCount(), 0)
  session.route("d-a", { via: "direct", kind: "lan", since: time.now() })
  time.pass(5)
  await counts.save()
  assert.equal(RouteCountsSchema.parse(JSON.parse(await readFile(routeCountsPath(dataRoot), "utf8"))).times[0]?.ms, 5 * MINUTE)
  assert.equal(timers.mock.callCount(), 1)
  await counts.close()
})

test("the command's words show each device's time and what carried the most", () => {
  const day = "2026-12-20"
  const text = formatRoutes({
    at: "2026-12-20T12:00:00.000Z",
    times: [{ day, device: "a", route: "lan", ms: 90 * MINUTE }, { day, device: "a", route: "gateway", why: "unreachable", ms: 30 * MINUTE }],
    carried: [
      { day, device: "a", route: "lan", kind: "live-read", passive: true, frames: 12, sent: 900, received: 2_500_000 },
      { day, device: "a", route: "gateway", kind: "live", passive: false, frames: 3, sent: 0, received: 1_500 },
    ],
  })
  assert.equal(text, [
    "Device a",
    "  Time on",
    "  lan                   1 h 30 min  75%",
    "  gateway, unreachable      30 min  25%",
    "  Carried                      sent  received  messages",
    "  lan, all                    900 B    2.5 MB",
    "  gateway, all                  0 B    1.5 kB",
    "  lan  live-read, background  900 B    2.5 MB        12",
    "  gateway  live                 0 B    1.5 kB         3",
    "",
    "Counted to 2026-12-20T12:00:00.000Z",
  ].join("\n"))
})
