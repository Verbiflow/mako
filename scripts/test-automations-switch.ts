import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scheduleOccurrence, switchStands, type AutomationSwitch, type CloudAutomation, type CloudClaim, type CloudRun, type StandingSwitch } from "@mako/protocol/automations-cloud"
import { USER_AUTOMATIONS, type AutomationDefinitionInput, type AutomationElsewhere } from "@mako/host/contracts/automations"
import { AutomationCloud, type AutomationCloudApi } from "@mako/host/workspaces/automation-cloud"
import { AutomationStore } from "@mako/host/workspaces/automation-store"
import { Automations, type AutomationLaunch, type GateOutcome } from "@mako/host/workspaces/automations"
import { UserAutomations } from "@mako/host/workspaces/user-automations"

/**
 * One switch per automation, for every device of the account: two hosts on one account, faked as the gateway's ledger
 * answers (one switch, one claim a slot). Off on one is off on both, a slot runs once, and what only one device has is
 * listed and switched from the other. `npm run test:automations`.
 */

const scratch = await mkdtemp(join(tmpdir(), "mako-automations-switch-"))
const KEY = "github.com/acme/app"
const SLOT = Date.parse("2026-12-17T06:00:00Z")
let passed = 0
async function test(name: string, run: () => Promise<void>) {
  await run()
  passed += 1
  console.log(`ok ${name}`)
}

/** The account: its switches, who registered what, and each slot's one holder. */
class Account {
  switches = new Map<string, StandingSwitch>()
  registered = new Map<string, Map<string, CloudAutomation>>()
  runs: CloudRun[] = []
  hosts: Host[] = []

  api(device: string, name: string): AutomationCloudApi {
    const at = (project: string, id: string) => `${project}\0${id}`
    return {
      deviceId: async () => device,
      switches: async () => [...this.switches.values()],
      setSwitch: async (decided: AutomationSwitch) => {
        const key = at(decided.project, decided.id)
        const was = this.switches.get(key)
        if (!switchStands(was, decided)) return was!
        const { here, device: _device, ...said } = decided
        const home = here && decided.on && (!was?.on || was.paused || decided.by === "kept") ? { id: device, name } : was?.home
        const stands: StandingSwitch = { ...said, ...(home && { home }) }
        this.switches.set(key, stands)
        if (!stands.on || stands.paused) this.registered.delete(key)
        return stands
      },
      register: async (automation) => {
        const key = at(automation.project, automation.id)
        const stands = this.switches.get(key)
        if (stands && (!stands.on || stands.paused)) return { conflict: "It's turned off for all your devices." }
        this.registered.set(key, (this.registered.get(key) ?? new Map()).set(device, automation))
        return { ok: true }
      },
      unregister: async (project, id) => void this.registered.get(at(project, id))?.delete(device),
      issues: async () => [],
      runs: async () => ({ runs: [], next: 0 }),
      claim: async ({ project, id, occurrence, cause }): Promise<CloudClaim> => {
        const key = at(project, id)
        if (!this.registered.get(key)?.has(device)) throw new Error("That automation isn't registered with the account")
        const held = this.runs.find((run) => run.project === project && run.automation === id && run.occurrence === occurrence)
        if (held) return held.place === device ? { ok: true, run: held } : { ok: false, run: held, why: "another-device" }
        const run: CloudRun = { seq: this.runs.length + 1, project, automation: id, occurrence, clientKey: `automation:${id}:${occurrence}`, fingerprint: "f", cause, status: "device", at: SLOT, place: device, placeName: name }
        this.runs.push(run)
        return { ok: true, run }
      },
      decline: async () => {},
      hook: async () => { throw new Error("no hooks here") },
    }
  }
}

interface Host {
  automations: Automations
  cloud: AutomationCloud
  store: AutomationStore
  starts: AutomationLaunch[]
  gates: string[]
  elsewhere(): AutomationElsewhere[]
  /** Whether the account answers this device, and whether it's signed in at all. */
  link: { up: boolean; signedIn: boolean }
  clock: { now: number }
}

let hosts = 0
interface HostOptions { machineHost?: boolean; open?: string[]; keys?: Record<string, string>; user?: UserAutomations; state?: string; gate?: GateOutcome }
function host(account: Account, name: string, options: HostOptions = {}): Host {
  hosts += 1
  const device = `00000000-0000-4000-8000-${name.toLowerCase().replace(/[^a-f0-9]/g, "").padStart(8, "0")}${String(hosts).padStart(4, "0")}`
  const store = new AutomationStore(join(scratch, options.state ?? `state-${hosts}`))
  const starts: AutomationLaunch[] = []
  const gates: string[] = []
  const clock = { now: SLOT - 3_600_000 }
  const link = { up: true, signedIn: true }
  const api = account.api(device, name)
  let cloud: AutomationCloud | undefined
  const automations = new Automations({
    machineHost: options.machineHost === true,
    store,
    scheduler: { start: () => () => {} },
    emit: () => {},
    openProjects: () => options.open ?? [],
    startThread: async (launch) => (starts.push(launch), {}),
    threadOf: () => ({ state: "working" }),
    stopThread: async () => {},
    runGate: async (project) => (gates.push(project), options.gate ?? { exit: 0, stdout: "", stderr: "" }),
    head: async () => undefined,
    tell: async () => {},
    asks: { raise: () => "ask", settle: () => {} },
    now: () => clock.now,
    claims: () => cloud?.claims,
    switches: () => cloud,
    ...(options.user && { user: options.user }),
  })
  cloud = new AutomationCloud({
    api: () => (link.up && link.signedIn ? api : undefined),
    signedIn: () => link.signedIn,
    automations,
    store,
    repository: async (project) => {
      const key = options.keys ? options.keys[project] : KEY
      return key ? { key, repository: { url: "https://github.com/acme/app" } } : undefined
    },
    device: async () => ({ id: device, name }),
    now: () => clock.now,
    retryMs: 3_600_000,
  })
  const made: Host = { automations, cloud, store, starts, gates, elsewhere: () => automations.elsewhere(), link, clock }
  account.hosts.push(made)
  return made
}

let folders = 0
async function project(definitions: AutomationDefinitionInput[]): Promise<string> {
  folders += 1
  const folder = join(scratch, `project-${folders}`)
  await mkdir(join(folder, ".mako"), { recursive: true })
  await writeFile(join(folder, ".mako", "automations.json"), JSON.stringify({ version: 2, automations: definitions }))
  return folder
}

/** One that only ever waits for its own device: what each device kept to itself before. */
const nightly: AutomationDefinitionInput = { id: "nightly", name: "Nightly triage", prompt: { objective: "Triage the open issues." }, triggers: [{ kind: "schedule", cron: "0 6 * * *", timezone: "UTC" }] }

const viewOf = async (each: Host, folder: string, id = "nightly") => (await each.automations.reading(folder)).automations.find((view) => view.definition.id === id)!
async function set(each: Host, folder: string, on: boolean, id = "nightly") {
  await each.automations.setEnabled(folder, id, on, (await viewOf(each, folder, id)).fingerprint)
  await each.cloud.sync()
}
async function slot(...all: Host[]) {
  for (const each of all) {
    each.clock.now = SLOT + 5_000
    await each.automations.tick(each.clock.now)
  }
}

await test("a per-device schedule shares the switch but runs each local slot once, even disconnected", async () => {
  const account = new Account()
  const daily: AutomationDefinitionInput = { ...nightly, execution: "per-device" }
  const a = await project([daily])
  const b = await project([daily])
  const studio = host(account, "Studio", { open: [a] })
  const laptop = host(account, "Laptop", { open: [b] })
  await set(studio, a, true)
  await laptop.cloud.sync()
  assert.equal((await viewOf(laptop, b)).standing, "on")
  assert.equal(account.registered.size, 0)
  const machine = host(account, "Machine", { open: [a], machineHost: true })
  await set(machine, a, true)
  laptop.link.up = false
  await slot(studio, laptop, machine)
  assert.equal(machine.starts.length, 0)
  await slot(laptop, studio)
  assert.deepEqual([studio.starts.length, laptop.starts.length, account.runs.length], [1, 1, 0])
  assert.ok([...studio.starts, ...laptop.starts].every(launch => launch.definition.start.place === "here"))
})

await test("turned on here, it's on there too, approved as it was here, and its slot runs once, where it was turned on", async () => {
  const account = new Account()
  const [a, b] = [await project([nightly]), await project([nightly])]
  const studio = host(account, "Studio", { open: [a] })
  const laptop = host(account, "Laptop", { open: [b] })
  await set(studio, a, true)
  await laptop.cloud.sync()
  const there = await viewOf(laptop, b)
  assert.equal(there.standing, "on", "on, and not waiting for a second approval of the same words")
  assert.deepEqual(there.local.switched?.home, { self: false, name: "Studio" })
  // The other device's clock reaches the slot first.
  await slot(laptop, studio)
  assert.deepEqual([laptop.starts.length, studio.starts.length], [0, 1])
  assert.equal(studio.starts[0]?.run.occurrence, scheduleOccurrence(SLOT))
})

await test("turned off from either device, it's off on both, even one that was away, and nothing runs", async () => {
  const account = new Account()
  const [a, b] = [await project([nightly]), await project([nightly])]
  const studio = host(account, "Studio", { open: [a] })
  const laptop = host(account, "Laptop", { open: [b] })
  await set(studio, a, true)
  await laptop.cloud.sync()
  await set(laptop, b, false)
  // Studio hasn't heard yet when its slot comes: the account refuses it.
  assert.equal((await viewOf(studio, a)).local.enabled, true)
  await slot(studio)
  assert.equal(studio.starts.length, 0)
  await studio.cloud.sync()
  assert.equal((await viewOf(studio, a)).standing, "off")
})

await test("turned off while the account can't be reached: off here now, said as waiting, and everywhere once it's back", async () => {
  const account = new Account()
  const [a, b] = [await project([nightly]), await project([nightly])]
  const studio = host(account, "Studio", { open: [a] })
  const laptop = host(account, "Laptop", { open: [b] })
  await set(studio, a, true)
  await laptop.cloud.sync()
  laptop.link.up = false
  await set(laptop, b, false)
  const waiting = await viewOf(laptop, b)
  assert.equal(waiting.local.enabled, false)
  assert.equal(waiting.local.switched?.waiting, true)
  laptop.link.up = true
  await laptop.cloud.sync()
  await studio.cloud.sync()
  assert.equal((await viewOf(laptop, b)).local.switched?.waiting, undefined)
  assert.equal((await viewOf(studio, a)).local.enabled, false)
})

await test("a gate runs only on the device that runs it, never on the one that only shows it", async () => {
  const account = new Account()
  const gated = { ...nightly, gate: { command: "true" } }
  const [a, b] = [await project([gated]), await project([gated])]
  const studio = host(account, "Studio", { open: [a], gate: { exit: 1, stdout: "", stderr: "" } })
  const laptop = host(account, "Laptop", { open: [b], gate: { exit: 1, stdout: "", stderr: "" } })
  await set(studio, a, true)
  await laptop.cloud.sync()
  await slot(laptop, studio)
  assert.deepEqual([laptop.gates.length, studio.gates.length], [0, 1])
  assert.equal((await viewOf(laptop, b)).lastRun, undefined)
})

await test("a folder with no GitHub repository is listed on the other device by name, and turned off from there", async () => {
  const account = new Account()
  const a = await project([nightly])
  const studio = host(account, "Studio", { open: [a], keys: {} })
  const laptop = host(account, "Laptop")
  await set(studio, a, true)
  await laptop.cloud.sync()
  const [listed] = (await laptop.automations.read()).elsewhere ?? []
  assert.ok(listed)
  assert.deepEqual([listed.name, listed.on, listed.home], ["Nightly triage", true, "Studio"])
  assert.equal(listed.key.includes(a), false, "its path stays on its device")
  assert.deepEqual((await laptop.automations.setElsewhereEnabled(listed.key, listed.id, false)).map((each) => each.on), [false])
  await studio.cloud.sync()
  assert.equal((await viewOf(studio, a)).local.enabled, false)
  // And on again from there: it still runs where it lives.
  await laptop.automations.setElsewhereEnabled(listed.key, listed.id, true)
  await studio.cloud.sync()
  await slot(studio)
  assert.equal(studio.starts.length, 1)
})

await test("before they shared a switch, one had it on and the other off: it stays on and runs once; a new device's default can't undo an off", async () => {
  const account = new Account()
  const own = async (name: string) => {
    const folder = join(scratch, `own-${name}`)
    await mkdir(folder, { recursive: true })
    return new UserAutomations(folder, { timezone: () => "UTC" })
  }
  const studio = host(account, "Studio", { user: await own("studio") })
  const laptop = host(account, "Laptop", { user: await own("laptop") })
  // As an older Mako left them: no word of a shared switch.
  const before = async (each: Host, on: boolean) => {
    await each.automations.reading(USER_AUTOMATIONS)
    const { switched: _switched, ...local } = each.store.local(USER_AUTOMATIONS, "loose-ends")
    each.store.setLocal(USER_AUTOMATIONS, "loose-ends", { ...local, enabled: on })
  }
  await before(studio, true)
  await before(laptop, false)
  await laptop.cloud.sync()
  await studio.cloud.sync()
  await laptop.cloud.sync()
  assert.equal((await viewOf(laptop, USER_AUTOMATIONS, "loose-ends")).local.enabled, true)
  assert.equal((await viewOf(laptop, USER_AUTOMATIONS, "loose-ends")).local.switched?.home?.self, false)
  await set(laptop, USER_AUTOMATIONS, false, "loose-ends")
  await studio.cloud.sync()
  const fresh = host(account, "Desk", { user: await own("desk") })
  await fresh.automations.reading(USER_AUTOMATIONS)
  await fresh.cloud.sync()
  for (const each of [studio, laptop, fresh]) assert.equal((await viewOf(each, USER_AUTOMATIONS, "loose-ends")).local.enabled, false)
})

await test("paused after failures here, it's paused there too, and turning it on there resumes both", async () => {
  const account = new Account()
  const [a, b] = [await project([nightly]), await project([nightly])]
  const studio = host(account, "Studio", { open: [a] })
  const laptop = host(account, "Laptop", { open: [b] })
  await set(studio, a, true)
  await laptop.cloud.sync()
  const local = studio.store.local(a, "nightly")
  studio.store.setLocal(a, "nightly", { ...local, failures: 2 })
  await studio.automations.recordCloud({ occurrence: "x", automation: "nightly", project: a, clientKey: "automation:nightly:x", cause: { kind: "schedule", at: SLOT }, status: "failed", at: SLOT, cloud: { seq: 1 } })
  await studio.cloud.sync()
  await laptop.cloud.sync()
  assert.equal((await viewOf(laptop, b)).standing, "paused")
  await set(laptop, b, true)
  await studio.cloud.sync()
  assert.equal((await viewOf(studio, a)).standing, "on")
})

await test("two checkouts of one project on a device are one automation: it runs in one of them", async () => {
  const account = new Account()
  const [main, copy] = [await project([nightly]), await project([nightly])]
  const studio = host(account, "Studio", { open: [main, copy] })
  await set(studio, main, true)
  assert.equal((await viewOf(studio, copy)).local.enabled, true)
  await slot(studio)
  assert.deepEqual(studio.starts.map((each) => each.project), [main])
  await set(studio, copy, false)
  assert.equal((await viewOf(studio, main)).local.enabled, false)
})

await test("deleted on one device, it's off on the other and listed nowhere else", async () => {
  const account = new Account()
  const [a, b] = [await project([nightly]), await project([nightly])]
  const studio = host(account, "Studio", { open: [a] })
  const laptop = host(account, "Laptop", { open: [b] })
  const phone = host(account, "Phone")
  await set(studio, a, true)
  await laptop.cloud.sync()
  await studio.automations.remove(a, "nightly")
  await studio.cloud.sync()
  await laptop.cloud.sync()
  await phone.cloud.sync()
  assert.equal((await viewOf(laptop, b)).local.enabled, false)
  assert.deepEqual(phone.elsewhere(), [])
  assert.deepEqual(studio.elsewhere(), [])
})

await test("turned off, it stays in the list of a project no window has open, to turn on again", async () => {
  const account = new Account()
  const a = await project([nightly])
  const studio = host(account, "Studio", { open: [] })
  await set(studio, a, true)
  await set(studio, a, false)
  const listed = (await studio.automations.read()).projects.find((each) => each.project === a)
  assert.deepEqual(listed?.automations.map((each) => each.standing), ["off"])
  assert.equal(studio.automations.projects().includes(a), false, "listed, not ticked")
})

await test("signed out, or with an account from before the switch, each device keeps its own and runs it here", async () => {
  const account = new Account()
  const a = await project([nightly])
  const studio = host(account, "Studio", { open: [a] })
  await set(studio, a, true)
  studio.link.signedIn = false
  await slot(studio)
  assert.equal(studio.starts.length, 1, "no account hands it out, so it goes on here")
  const older = new Account()
  const b = await project([nightly])
  const laptop = host(older, "Laptop", { open: [b] })
  const api = older.api("d", "Laptop")
  const cloud = new AutomationCloud({ api: () => ({ ...api, switches: async () => undefined }), automations: laptop.automations, store: laptop.store, repository: async () => ({ key: KEY }), retryMs: 3_600_000 })
  await laptop.automations.setEnabled(b, "nightly", true, (await viewOf(laptop, b)).fingerprint)
  await cloud.sync()
  assert.equal(older.registered.size, 0)
  await slot(laptop)
  assert.equal(laptop.starts.length, 1)
})

await rm(scratch, { recursive: true, force: true })
console.log(`${passed} automation switch tests passed`)
