import "./lib/scratch-git.mjs"
import { execFile } from "node:child_process"
import { randomInt, randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"
import { z } from "zod"
import { accessModeId } from "@mako/host/contracts/access"
import { PlaceHarnessesSchema } from "@mako/host/contracts/place-harnesses"
import type { JsonValue } from "@mako/host/contracts/json"
import { containerDevice, localDevice, pause, until, type DeviceSetup, type ProofDevice } from "./lib/proof-devices.ts"
import type { ScriptedReply } from "./scripted-model.ts"

/**
 * A Thread moving between two of the person's devices, live against a deployed cloud (docs/device-network.md): two
 * hosts of this checkout's build joined to one account, each on a scratch home with no sign-in of the person's, their
 * OpenCode and Codex answered by a scripted model on this computer. The first device, "the Mac", is a host here;
 * the second is a Linux machine with `--image` (a container of the device image, which `prove-device-moves-linux.ts`
 * builds) or another host here without it. Whoever drives it confirms each device's code, as the person would.
 *
 * Then, each step timed:
 * 1. a Thread starts on the Mac in its own worktree of `--repository`, and its turn edits the checkout: a tracked file
 *    changed and left uncommitted, an untracked file, and a commit the remote doesn't have;
 * 2. it moves to the second device (`mako:thread-move` with `to: {device}`), which clones the repository itself; there
 *    its worktree holds the same three changes at the same commit, and its next turn's model hears the first turn's
 *    words: the transcript arrived;
 * 3. a turn on the second device, sent from the Mac's client as the person at the Mac sends one, edits again and commits;
 * 4. the second device moves it back to the Mac, asked on that device's own host, and the Mac's worktree has both
 *    devices' work; a turn there runs on the Mac and hears every earlier turn;
 * 5. a Thread started on the second device from the Mac's client (`mako:live-start` with `device`), and one from the
 *    web app: the proof prints `WEB {"device","repository","word","prompt"}` and waits for the second device's model to
 *    hear the word, which whoever drives the proof sends from the web app's New, the second device chosen;
 * 6. a Thread on Codex, which the second device lacks, is refused with the fix (installing it there) before
 *    anything is released, and moves once the fix is applied through the account (`mako:harness-install` on that
 *    device), as the picker's Install there does;
 * 7. an Apex with a Fin at work on the second device moves there with its tree carried, and the Fin's report wakes it
 *    where it runs now;
 * 8. an agent's own `thread_move` to the second device by its name, on full access, and the Thread's next turn runs
 *    there.
 *
 * Every word a turn is asked for is one only this run knows, so where each turn ran is plain: each device's model hears
 * only its own device's turns. The report (`report.json`: each step with its time and what it found) and both hosts'
 * logs go to `--out`. Both devices leave the account at the end, their hosts stop, and the root is removed unless
 * `--keep`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-device-moves.ts --cloud https://… --out <folder> \
 *     [--image <device image>] [--root <empty folder>] [--repository https://github.com/octocat/Hello-World] \
 *     [--account cloud|free] [--relay-port <ignored>] [--keep]
 *
 * It prints `JOIN {"device","url","code"}` for each device, `STEP …` lines, one `WEB …`, then `DONE {"ok",…}`.
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    image: { type: "string" },
    repository: { type: "string", default: "https://github.com/octocat/Hello-World" },
    account: { type: "string", default: "cloud" },
    // Taken as the placed Fins proof takes it, so one driver runs either; this proof reaches the cloud directly.
    "relay-port": { type: "string" },
    "skip-web": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
  },
})
if (!values.out || !values.cloud) throw new Error("--out and --cloud are required")
const cloud = new URL(values.cloud)
if (cloud.protocol !== "https:") throw new Error("--cloud is a deployed gateway, on https")
const out = resolve(values.out)
await mkdir(out, { recursive: true })
// Under the home, never /tmp: a Thread's worktree outside a home folder is one no other device would take.
const root = values.root ? resolve(values.root) : await mkdtemp(join(homedir(), "Library", "Caches", "mako-device-moves-"))
if ((await readdir(root).catch(() => [])).length) throw new Error(`${root} isn't empty: give the proof a folder of its own`)
await mkdir(root, { recursive: true })
const run = promisify(execFile)
const say = (word: string, value?: JsonValue) => console.log(value === undefined ? word : `${word} ${JSON.stringify(value)}`)

// Letters alone: the scripted models hear "single word X" for X in capitals.
const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("")
const W = (name: string) => `${name}${tag}`
const WORDS = {
  first: W("ALPHA"), linux: W("BRAVO"), home: W("CHARLIE"), startedThere: W("DELTA"), web: W("ECHO"), codex: W("FOXTROT"),
  apex: W("GOLF"), fin: W("HOTEL"), agent: W("INDIA"), afterAgent: W("JULIET"), codexThere: W("KILO"),
}
const ONE_WORD = /Reply with the single word ([A-Za-z0-9]+)\./g
/** A turn that edits the checkout: `EDITS <word>` asks for the three kinds of change a move must carry. */
const EDITS = /Make the device proof's edits for ([A-Za-z0-9]+)\./g
/** A turn whose agent moves its own Thread: `thread_move` to the named device, then a short command, then its word. */
const MOVE = /Move this Thread to the device ([A-Za-z0-9-]+) with thread_move \(proof ([A-Za-z0-9]+)\)\./g

/** The edits a word's turn makes, each one shell command named by a token only it holds, in order. */
const edits = (word: string) => [
  { token: `readme-${word}`, command: `echo readme-${word} >> README` },
  { token: `new-${word}.txt`, command: `echo new-${word} > new-${word}.txt` },
  { token: `commit-${word}.txt`, command: `echo commit-${word} > commit-${word}.txt && git add commit-${word}.txt && git -c user.name=Proof -c user.email=proof@example.invalid commit -q -m commit-${word}` },
]

/** A gate the Fin's model waits at, so it's at work when its Apex moves. */
let releaseFin: () => void = () => {}
const finGate = new Promise<void>((done) => {
  releaseFin = done
})

/** What both devices' models answer, by what the turn asked: each device notes what it heard. */
async function reply(text: string): Promise<ScriptedReply> {
  const moving = [...text.matchAll(MOVE)].at(-1)
  if (moving) {
    const [, device, token] = moving
    const key = `thread-move-key-${token}`
    // OpenCode keeps MCP tools in Code Mode, so the agent's call goes through its `execute`.
    if (!text.includes(key)) return { call: { id: `call_move_${token}`, name: "execute", arguments: { code: `return await tools.mako.thread_move(${JSON.stringify({ to: "device", device, clientKey: key })})` } } }
    if (!text.includes(`slept-${token}`)) return { call: { id: `call_sleep_${token}`, name: "shell", arguments: { command: `sleep 8; echo slept-${token}` } } }
  }
  const editing = [...text.matchAll(EDITS)].at(-1)?.[1]
  if (editing) {
    const next = edits(editing).find((edit) => !text.includes(edit.token))
    if (next) return { call: { id: `call_${next.token.replace(/\W/g, "_")}`, name: "shell", arguments: { command: next.command } } }
  }
  const word = [...text.matchAll(ONE_WORD)].at(-1)?.[1]
  if (!word) return { text: "OK" }
  if (word === WORDS.fin) await finGate
  return { text: word }
}

const DetailSchema = z.json()
type Detail = z.infer<typeof DetailSchema>
type Step = { name: string; at: string; ms: number; ok: boolean; detail?: Detail; problem?: string }
const steps: Step[] = []
/** One step of the proof, timed; `describe` says what of its value the report keeps, all of it when absent. */
async function step<T>(name: string, work: () => Promise<T>, describe?: (value: T) => Detail): Promise<T> {
  const record: Step = { name, at: new Date().toISOString(), ms: 0, ok: false }
  steps.push(record)
  const began = performance.now()
  try {
    const value = await work()
    record.ok = true
    record.detail = DetailSchema.parse(JSON.parse(JSON.stringify(describe ? describe(value) : value ?? null)))
    return value
  } catch (error) {
    record.problem = error instanceof Error ? error.message : String(error)
    throw error
  } finally {
    record.ms = Math.round(performance.now() - began)
    say("STEP", { name, ok: record.ok, ms: record.ms, ...(record.problem && { problem: record.problem.slice(0, 2_000) }) })
  }
}

const AccountSchema = z.object({ state: z.object({ status: z.string(), connection: z.string().optional(), device: z.object({ id: z.string(), name: z.string() }).loose().optional(), account: z.object({ entitlements: z.array(z.string()) }).loose().optional() }).loose() }).loose()
const DevicesSchema = z.object({ devices: z.array(z.object({ id: z.string(), name: z.string(), kind: z.string(), platform: z.string() }).loose()) }).loose()
const SnapshotSchema = z.object({
  session: z.object({ cwd: z.string().nullish(), harness: z.string().optional(), status: z.string().optional() }).loose(),
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  requests: z.array(z.object({ id: z.string(), status: z.string(), text: z.string().optional(), error: z.string().optional(), digest: z.object({ notices: z.array(z.object({ id: z.string() }).loose()) }).loose().optional() }).loose()).default([]),
}).loose()
type Snapshot = z.infer<typeof SnapshotSchema>
const OutcomeSchema = z.object({ kind: z.string(), reason: z.string().optional(), device: z.object({ id: z.string(), name: z.string().optional() }).loose().optional(), conversation: z.string().optional() }).loose()
const StartedSchema = z.object({ child: z.string().optional(), name: z.string(), state: z.string(), place: z.string().optional(), refused: z.string().optional(), why: z.string().optional() }).loose()
const ListedSchema = z.object({ children: z.array(z.object({ child: z.string(), name: z.string(), place: z.string().optional(), state: z.object({ kind: z.string() }).loose() }).loose()) }).loose()

const snapshot = async (device: ProofDevice, conversation: string): Promise<Snapshot> => SnapshotSchema.parse(await device.call("mako:live-snapshot", [conversation]))
/** The turn that asked for `word` on `device`, once it ended; a failed one throws with what it said. */
async function turnEnded(device: ProofDevice, conversation: string, word: string, ms = 4 * 60_000) {
  return until(`${word}'s turn on ${device.name}`, async () => {
    const shot = await snapshot(device, conversation).catch(() => undefined)
    const request = shot?.requests.findLast((entry) => entry.text?.includes(word))
    if (request?.status === "failed") throw new Error(`${word}'s turn failed on ${device.name}: ${request.error ?? JSON.stringify(request).slice(0, 600)}`)
    return request?.status === "completed" && shot ? { request: request.id, shot } : undefined
  }, ms)
}
/** Whether `device`'s model heard `word` asked for, and how many requests did. */
const heardOn = (device: ProofDevice, word: string) => device.heard.filter((text) => text.includes(`single word ${word}.`) || text.includes(`edits for ${word}.`)).length

/** What a worktree holds of the device proof's edits: its status, its last commits, and which are on no remote. */
async function checkout(device: ProofDevice, folder: string) {
  const status = (await device.shell("git status --porcelain", folder)).split("\n").filter(Boolean)
  const head = (await device.shell("git rev-parse HEAD", folder)).trim()
  const branch = (await device.shell("git rev-parse --abbrev-ref HEAD", folder)).trim()
  const unpushed = (await device.shell("git log --format=%s HEAD --not --remotes", folder)).split("\n").filter(Boolean)
  const readme = (await device.shell("tail -n 3 README", folder)).split("\n").filter(Boolean)
  return { folder, branch, head, status, unpushed, readme }
}
/** Whether a checkout holds a word's three edits: the change uncommitted, the new file untracked, the commit unpushed. */
function holds(found: Awaited<ReturnType<typeof checkout>>, word: string, committed: "unpushed" | "absent" = "unpushed"): string | undefined {
  if (!found.status.includes(" M README")) return `README isn't changed and uncommitted: ${found.status.join(", ")}`
  if (!found.readme.includes(`readme-${word}`)) return `README lacks ${word}'s line: ${found.readme.join(" | ")}`
  if (!found.status.includes(`?? new-${word}.txt`)) return `new-${word}.txt isn't untracked: ${found.status.join(", ")}`
  if (committed === "unpushed" && !found.unpushed.includes(`commit-${word}`)) return `commit-${word} isn't an unpushed commit: ${found.unpushed.join(", ")}`
  return undefined
}

const devices: ProofDevice[] = []
let ok = false
type Report = { run: string; cloud: string; image: string | null; repository: string; words: typeof WORDS; steps: Step[]; problem?: string; ok?: boolean }
const report: Report = { run: tag, cloud: cloud.origin, image: values.image ?? null, repository: values.repository, words: WORDS, steps }
const setup: DeviceSetup = { cloud: cloud.origin, out, reply, aside: "Device moves proof", say }
try {
  const names = { mac: `proof-mac-${tag.toLowerCase()}`, other: values.image ? `proof-linux-${tag.toLowerCase()}` : `proof-other-${tag.toLowerCase()}` }
  const mac = await step("the Mac joins and its host starts", () => localDevice(setup, { root, key: "mac", name: names.mac, reach: cloud.origin, harnesses: ["opencode", "codex"], keep: values.keep }), (made) => ({ name: made.name }))
  devices.push(mac)
  const other = await step(values.image ? "the Linux machine, a container of the device image, joins and its host starts" : "the second device joins and its host starts", () => values.image
    ? containerDevice(setup, { name: names.other, image: values.image, tag })
    : localDevice(setup, { root, key: "other", name: names.other, reach: cloud.origin, harnesses: ["opencode"], keep: values.keep }), (made) => ({ name: made.name, kind: made.kind }))
  devices.push(other)

  const linked = (device: ProofDevice) => until(`${device.name}'s link`, async () => {
    const account = AccountSchema.parse(await device.call("mako:cloud-account", []))
    return account.state.status === "signed-in" && account.state.connection === "connected" && account.state.device ? account.state.device : undefined
  })
  const ids = await step("both devices are connected, and the account lists them", async () => {
    const macDevice = await linked(mac)
    const otherDevice = await linked(other)
    const listed = DevicesSchema.parse(await mac.call("mako:cloud-devices", [])).devices
    const there = listed.find((device) => device.id === otherDevice.id)
    if (!there) throw new Error(`the Mac's list lacks ${other.name}: ${listed.map((device) => device.name).join(", ")}`)
    const system = other.kind === "container" ? (await other.shell("uname -srm")).trim() : "darwin"
    return { mac: macDevice, other: { ...otherDevice, kind: there.kind, platform: there.platform, system }, listed: listed.map(({ id, name, kind, platform }) => ({ id, name, kind, platform })) }
  })
  const toOther = { device: ids.other.id, name: other.name }
  const toMac = { device: ids.mac.id, name: mac.name }

  const project = join(root, "mac", "home", "projects", new URL(values.repository).pathname.split("/").at(-1) ?? "project")
  await step("the project is cloned on the Mac only", async () => {
    await mkdir(join(root, "mac", "home", "projects"), { recursive: true })
    await run("git", ["clone", "-q", values.repository, project])
    return { project }
  })
  const full = accessModeId("full")
  /** A Thread started on the Mac in its own worktree, on `harness`, its first turn `text`. */
  async function startOnMac(harness: string, title: string, text: string, word: string) {
    const conversation = randomUUID()
    // Full access where the turn runs tools on its own; a turn that only answers takes its harness's own default.
    await mac.call("mako:live-start", [harness, project, { conversationId: conversation, worktree: true, title, ...(harness === "opencode" && { modeId: full }), initialRequest: { id: randomUUID(), text, attachments: [] } }])
    const ended = await turnEnded(mac, conversation, word)
    const folder = ended.shot.session.cwd ?? ""
    if (!/\/worktrees\//.test(folder)) throw new Error(`the Thread isn't in a worktree of its own: ${folder}`)
    return { conversation, folder, thread: ended.shot.threadId, session: ended.shot.sessionId }
  }
  /** A move asked of `from`'s host, as the person's client asks it, and its outcome. */
  async function move(from: ProofDevice, conversation: string, to: { device: string; name: string }) {
    const began = performance.now()
    const outcome = OutcomeSchema.parse(await from.call("mako:thread-move", [conversation, randomUUID(), null, to]))
    return { outcome, ms: Math.round(performance.now() - began) }
  }
  /** Where a moved conversation runs on `device`: its snapshot there, once that device has it. */
  const arrived = (device: ProofDevice, conversation: string) => until(`the conversation on ${device.name}`, async () => {
    const shot = await snapshot(device, conversation).catch(() => undefined)
    return shot?.session.cwd ? shot : undefined
  }, 60_000)

  // 1. A Thread on the Mac whose turn edits its checkout three ways.
  const first = await step("a Thread starts on the Mac in its own worktree, and its turn edits the checkout", async () => {
    const started = await startOnMac("opencode", `Device moves proof ${tag}`, `Make the device proof's edits for ${WORDS.first}. Then reply with the single word ${WORDS.first}.`, WORDS.first)
    const found = await checkout(mac, started.folder)
    const missing = holds(found, WORDS.first)
    if (missing) throw new Error(`the turn's edits aren't all there: ${missing}`)
    return { ...started, checkout: found, heardOnMac: heardOn(mac, WORDS.first), heardOnOther: heardOn(other, WORDS.first) }
  })

  // 2. To the second device, and what arrived there.
  const there = await step(`it moves to ${other.name}`, async () => {
    const moved = await move(mac, first.conversation, toOther)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    const shot = await arrived(other, first.conversation)
    return { ...moved, folder: shot.session.cwd ?? "" }
  })
  await step(`on ${other.name}: the worktree holds the uncommitted change, the untracked file and the unpushed commit, at the Mac's commit`, async () => {
    const found = await checkout(other, there.folder)
    const missing = holds(found, WORDS.first)
    if (missing) throw new Error(missing)
    if (found.head !== first.checkout.head) throw new Error(`its head is ${found.head}, the Mac's was ${first.checkout.head}`)
    const macSays = await snapshot(mac, first.conversation).catch((error: Error) => ({ error: error.message }))
    return { checkout: found, macFollows: "session" in macSays ? { cwd: macSays.session.cwd, status: macSays.session.status } : macSays }
  })

  // 3. A turn there, sent from the Mac's client.
  await step(`a turn on ${other.name}, sent from the Mac, hears the first turn and edits again`, async () => {
    const before = other.heard.length
    await mac.call("mako:live-prompt", [first.conversation, randomUUID(), `Make the device proof's edits for ${WORDS.linux}. Then reply with the single word ${WORDS.linux}.`, []])
    await turnEnded(other, first.conversation, WORDS.linux)
    const heard = other.heard.slice(before)
    if (!heard.length) throw new Error(`${other.name}'s model heard nothing`)
    if (heardOn(mac, WORDS.linux)) throw new Error("the turn ran on the Mac")
    if (!heard[0]!.includes(WORDS.first)) throw new Error(`${other.name}'s model wasn't sent the first turn: the transcript didn't arrive`)
    const found = await checkout(other, there.folder)
    if (!found.unpushed.includes(`commit-${WORDS.linux}`) || !found.status.includes(`?? new-${WORDS.linux}.txt`)) throw new Error(`the turn's edits aren't there: ${JSON.stringify(found)}`)
    return { requests: heard.length, transcript: `the first request held ${WORDS.first}`, checkout: found }
  })

  // 4. Back to the Mac, asked on the second device's own host.
  const back = await step(`${other.name} moves it back to the Mac`, async () => {
    const moved = await move(other, first.conversation, toMac)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    const shot = await until("the Mac to run it again", async () => {
      const found = await snapshot(mac, first.conversation).catch(() => undefined)
      return found?.session.cwd && found.session.cwd === first.folder ? found : undefined
    }, 60_000)
    return { ...moved, folder: shot.session.cwd }
  })
  await step("on the Mac: its worktree has both devices' work, and its next turn runs there with every earlier turn", async () => {
    const found = await checkout(mac, first.folder)
    for (const word of [WORDS.first, WORDS.linux]) {
      if (!found.unpushed.includes(`commit-${word}`)) throw new Error(`commit-${word} isn't there: ${found.unpushed.join(", ")}`)
      if (!found.status.includes(`?? new-${word}.txt`)) throw new Error(`new-${word}.txt isn't there untracked: ${found.status.join(", ")}`)
      if (!found.readme.includes(`readme-${word}`)) throw new Error(`README lacks ${word}'s line: ${found.readme.join(" | ")}`)
    }
    const before = mac.heard.length
    await mac.call("mako:live-prompt", [first.conversation, randomUUID(), `Reply with the single word ${WORDS.home}.`, []])
    await turnEnded(mac, first.conversation, WORDS.home)
    const heard = mac.heard.slice(before)
    if (heardOn(other, WORDS.home)) throw new Error(`the turn ran on ${other.name}`)
    if (!heard[0]?.includes(WORDS.first) || !heard[0].includes(WORDS.linux)) throw new Error("the Mac's model wasn't sent both earlier turns")
    return { folder: back.folder, checkout: found }
  })

  // 5. New Threads on the second device, from the Mac's client and from the web app.
  await step(`a new Thread starts on ${other.name} from the Mac's client`, async () => {
    const conversation = randomUUID()
    const began = performance.now()
    await mac.call("mako:live-start", ["opencode", project, { conversationId: conversation, title: `Started there ${tag}`, modeId: full, device: ids.other.id, initialRequest: { id: randomUUID(), text: `Reply with the single word ${WORDS.startedThere}.`, attachments: [] } }])
    await until(`${other.name}'s model to hear it`, async () => (heardOn(other, WORDS.startedThere) ? true : undefined))
    const firstWord = Math.round(performance.now() - began)
    if (heardOn(mac, WORDS.startedThere)) throw new Error("it ran on the Mac")
    const shot = await arrived(other, conversation)
    return { msToFirstWord: firstWord, folder: shot.session.cwd }
  })
  if (!values["skip-web"]) {
    await step(`a new Thread starts on ${other.name} from the web app's New`, async () => {
      const prompt = `Reply with the single word ${WORDS.web}.`
      say("WEB", { device: other.name, repository: values.repository, word: WORDS.web, prompt })
      await until(`${other.name}'s model to hear the web app's Thread`, async () => (heardOn(other, WORDS.web) ? true : undefined), 10 * 60_000)
      if (heardOn(mac, WORDS.web)) throw new Error("it ran on the Mac")
      return { heardOnOther: heardOn(other, WORDS.web) }
    })
  }

  // 6. A harness the second device lacks: refused before anything is released, with the fix, then moved once it's applied.
  // Only a Linux machine lacks one for sure: a host on this computer fetches Mako's copy of each harness the person has
  // installed here (`fetchOwnCopies`), Codex among them, by itself.
  if (other.kind === "container") {
  const codex = await step("a Thread on Codex starts on the Mac", () => startOnMac("codex", `Codex proof ${tag}`, `Reply with the single word ${WORDS.codex}.`, WORDS.codex))
  const codexThere = async () => PlaceHarnessesSchema.parse(await mac.call("mako:device-harnesses", [ids.other.id])).harnesses.find((each) => each.harness === "codex")
  await step(`its move to ${other.name}, which lacks Codex, is refused before anything is released, and the device's own word offers Install there`, async () => {
    const moved = await move(mac, codex.conversation, toOther)
    if (moved.outcome.kind !== "kept-here") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    if (!/isn't installed there/.test(moved.outcome.reason ?? "") || !moved.outcome.reason?.includes(other.name)) throw new Error(`the refusal says ${moved.outcome.reason}`)
    const after = await snapshot(mac, codex.conversation)
    if (after.session.cwd !== codex.folder) throw new Error(`the Mac no longer runs it: ${JSON.stringify(after.session)}`)
    // What the desk's refusal reads for its one action (`weighDeviceFix`): the device's harnesses, as a start there weighs them.
    const there = await codexThere()
    if (!there || there.installed || !there.installable) throw new Error(`${other.name} says of Codex: ${JSON.stringify(there)}`)
    return { ...moved, there }
  })
  await step(`the fix: Codex installed on ${other.name} from the Mac, as Install on ${other.name} does, then the move goes and a turn runs there`, async () => {
    const began = performance.now()
    const asked = await mac.call("mako:device-harness-install", [ids.other.id, "codex"])
    const installed = await until(`Codex to be installed on ${other.name}`, async () => ((await codexThere())?.installed ? true : undefined), 10 * 60_000)
    const installMs = Math.round(performance.now() - began)
    const moved = await move(mac, codex.conversation, toOther)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    await arrived(other, codex.conversation)
    await mac.call("mako:live-prompt", [codex.conversation, randomUUID(), `Reply with the single word ${WORDS.codexThere}.`, []])
    await turnEnded(other, codex.conversation, WORDS.codexThere)
    return { asked: JSON.parse(JSON.stringify(asked ?? null)), installed, installMs, moveMs: moved.ms }
  })
  }

  // 7. An Apex with a Fin at work on the second device moves there, its tree carried.
  const apex = await step("an Apex starts on the Mac", () => startOnMac("opencode", `Apex proof ${tag}`, `Reply with the single word ${WORDS.apex}.`, WORDS.apex))
  const caller = { kind: "agent", session: apex.session ?? "" }
  const fin = await step(`it starts a Fin on ${other.name}, held at its model`, async () => {
    const answer = StartedSchema.parse(await mac.call("mako:agents-start", [caller, { brief: { objective: `Reply with the single word ${WORDS.fin}.` }, harness: "opencode", name: "carried", place: `device:${other.name}`, clientKey: `fin-${tag}` }]))
    if (answer.refused || !answer.child) throw new Error(`the start was refused: ${answer.refused}: ${answer.why}`)
    await until("the Fin's turn to reach its model", async () => (heardOn(other, WORDS.fin) ? true : undefined))
    return answer
  })
  await step(`the Apex moves to ${other.name} with its Fin at work, its tree carried, and the Fin's report wakes it there`, async () => {
    const strip = ListedSchema.parse(await mac.call("mako:agents-list", [caller, {}])).children.find((each) => each.child === fin.child)
    if (strip?.state.kind === "ended") throw new Error("the Fin ended before its Apex moved")
    const moved = await move(mac, apex.conversation, toOther)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    await arrived(other, apex.conversation)
    releaseFin()
    const woken = await until("the Apex's wake on its new device", async () => {
      const shot = await snapshot(other, apex.conversation).catch(() => undefined)
      return shot?.requests.find((request) => request.status === "completed" && request.digest?.notices.some((notice) => notice.id.includes(fin.child!)))
    }, 5 * 60_000)
    const listedThere = ListedSchema.parse(await other.call("mako:agents-list", [{ kind: "agent", session: apex.session ?? "" }, {}])).children.find((each) => each.child === fin.child)
    return { moveMs: moved.ms, finState: strip?.state.kind, wake: woken.id, listedThere: listedThere ?? null }
  })

  // 8. An agent's own thread_move to the second device by its name.
  const agent = await step("a Thread on the Mac, on full access", () => startOnMac("opencode", `Agent move proof ${tag}`, `Reply with the single word ${WORDS.agent}.`, WORDS.agent))
  await step(`its agent moves it to ${other.name} with thread_move, and its next turn runs there`, async () => {
    const began = performance.now()
    await mac.call("mako:live-prompt", [agent.conversation, randomUUID(), `Move this Thread to the device ${other.name} with thread_move (proof ${tag}). Then reply with the single word ${WORDS.afterAgent}.`, []])
    const shot = await arrived(other, agent.conversation).catch(async (error: Error) => {
      throw new Error(`${error.message}; the Mac says ${JSON.stringify((await snapshot(mac, agent.conversation)).requests.slice(-1))}`)
    })
    const movedMs = Math.round(performance.now() - began)
    const where = heardOn(other, WORDS.afterAgent) ? other.name : heardOn(mac, WORDS.afterAgent) ? mac.name : "nowhere yet"
    await pause(1_000)
    const next = W("LIMA")
    await mac.call("mako:live-prompt", [agent.conversation, randomUUID(), `Reply with the single word ${next}.`, []])
    await turnEnded(other, agent.conversation, next)
    if (heardOn(mac, next)) throw new Error("its next turn ran on the Mac")
    return { msToArrive: movedMs, folder: shot.session.cwd, movingTurnEndedOn: where }
  })
  ok = true
} catch (error) {
  report.problem = error instanceof Error ? error.message : String(error)
} finally {
  report.ok = ok
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2))
  for (const device of devices.reverse()) await device.stop().catch((error: Error) => say("STEP", { name: `stop ${device.name}`, ok: false, problem: error.message }))
  if (!values.keep) await rm(root, { recursive: true, force: true })
  say("DONE", { ok, report: join(out, "report.json"), steps: steps.length, failed: steps.filter((each) => !each.ok).map((each) => each.name) })
  process.exit(ok ? 0 : 1)
}
