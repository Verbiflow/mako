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
import { shellCall } from "./scripted-harness-env.ts"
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
 * 2. it's weighed for the second device as an open Thread's place picker weighs it (`mako:thread-move-check`), then
 *    moves there (`mako:thread-move` with `to: {device}`), which clones the repository itself; there
 *    its worktree holds the same three changes at the same commit, and its next turn's model hears the first turn's
 *    words: the transcript arrived;
 * 3. a turn on the second device, sent from the Mac's client as the person at the Mac sends one, edits again and commits;
 * 4. it moves back from the Mac's picker: the Mac weighs and asks the move of the device that runs it, which takes it
 *    back to the Mac (`CloudConversations` relays both), and the Mac's worktree has both devices' work; a turn there
 *    runs on the Mac and hears every earlier turn;
 * 5. a Thread started on the second device from the Mac's client (`mako:live-start` with `device`), and one from the
 *    web app: the proof prints `WEB {"device","repository","word","prompt"}` and waits for the second device's model to
 *    hear the word, which whoever drives the proof sends from the web app's New, the second device chosen;
 * 6. a Thread on Codex, which the second device lacks: the picker's check says so with its fix, the move is refused
 *    before anything is released, and once Codex is installed there through the account (`mako:device-harness-install`)
 *    the check says it isn't signed in there, with Sign in; the sign-in is asked from the Mac (`mako:device-sign-in`),
 *    the device runs Codex's own sign-in and its page comes back to the Mac. The person finishing that page at OpenAI
 *    is the one thing stood in for: the proof cancels it and writes the key sign-in Codex's `login --with-api-key`
 *    would, on the device, which reads Codex again. Then the check says ready, the move goes and a turn runs there;
 *    on Auto, a turn's command there runs in Codex's own sandbox (its workspace written, its home not), and Codex
 *    warns of nothing (bubblewrap missing, or no user namespaces for it); with the web app, the phone then switches that Thread to OpenCode from its composer's chip, and its next turn runs
 *    on OpenCode there (`SWITCHWEB`);
 * 7. an Apex with a Fin at work on the second device moves there with its tree carried, and the Fin's report wakes it
 *    where it runs now;
 * 8. an agent's own `thread_move` to the second device by its name, on full access, and the Thread's next turn runs
 *    there;
 * 9. a project folder of two repositories (`--repository` and `--second`): a Thread in its own worktrees of both edits
 *    each, moves to the second device, which clones the whole project and mirrors the folder, a turn there edits both
 *    again, and it comes back with both devices' work in each repository;
 * 10. with the web app, Move to… on the phone: the proof prints `MOVEWEB {"device","title","thread","word"}` for a
 *    Thread on the Mac and waits for it to arrive on the second device, which whoever drives it chooses in the phone's
 *    Move to…;
 * 11. with `--account cloud`, a cloud Thread straight to the second device: a Thread moved from the Mac to the cloud is
 *    taken by the second device (`mako:thread-return` there), which never ran it, and its next turn runs there.
 *
 * Every word a turn is asked for is one only this run knows, so where each turn ran is plain: each device's model hears
 * only its own device's turns. The report (`report.json`: each step with its time and what it found) and both hosts'
 * logs go to `--out`. Both devices leave the account at the end, their hosts stop, and the root is removed unless
 * `--keep`.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-device-moves.ts --cloud https://… --out <folder> \
 *     [--image <device image>] [--root <empty folder>] [--repository https://github.com/octocat/Hello-World] \
 *     [--second https://github.com/octocat/Spoon-Knife] [--account cloud|free] [--relay-port <ignored>] [--keep]
 *
 * It prints `JOIN {"device","url","code"}` for each device, `STEP …` lines, then with the web app `WEB …`, `MOVEWEB …`
 * and on a Linux machine `SWITCHWEB {"device","title","thread","harness","prompt","word"}`, then `DONE {"ok",…}`.
 */
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    out: { type: "string" },
    cloud: { type: "string" },
    image: { type: "string" },
    repository: { type: "string", default: "https://github.com/octocat/Hello-World" },
    // The project folder's second repository, beside `--repository`.
    second: { type: "string", default: "https://github.com/octocat/Spoon-Knife" },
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
/** The project folder's repositories, by their folder names there. */
const REPOS = { first: repoName(values.repository), second: repoName(values.second) }
function repoName(url: string): string {
  return new URL(url).pathname.split("/").at(-1)?.replace(/\.git$/, "") ?? "project"
}
const say = (word: string, value?: JsonValue) => console.log(value === undefined ? word : `${word} ${JSON.stringify(value)}`)

// Letters alone: the scripted models hear "single word X" for X in capitals.
const tag = Array.from({ length: 5 }, () => String.fromCharCode(65 + randomInt(26))).join("")
const W = (name: string) => `${name}${tag}`
const WORDS = {
  first: W("ALPHA"), linux: W("BRAVO"), home: W("CHARLIE"), startedThere: W("DELTA"), web: W("ECHO"), codex: W("FOXTROT"),
  apex: W("GOLF"), fin: W("HOTEL"), agent: W("INDIA"), afterAgent: W("JULIET"), codexThere: W("KILO"),
  duo: W("MIKE"), duoThere: W("NOVEMBER"), duoHome: W("OSCAR"), moveWeb: W("PAPA"), moveWebThere: W("QUEBEC"),
  switchWeb: W("ROMEO"), cloud: W("SIERRA"), cloudThere: W("TANGO"), sandbox: W("UNIFORM"),
}
const ONE_WORD = /[Rr]eply with the single word ([A-Za-z0-9]+)\./g
/** A turn that edits the checkout: `EDITS <word>` asks for the three kinds of change a move must carry. */
const EDITS = /Make the device proof's edits for ([A-Za-z0-9]+)\./g
/** A turn in a project folder of two repositories: `DUO <word>` asks for a change in each, one of them committed. */
const DUO = /Make the project proof's edits for ([A-Za-z0-9]+)\./g
/** A Codex turn that checks its own sandbox: one command that writes in its workspace and tries its home (`sandboxCheck`). */
const SANDBOX = /Run the device proof's sandbox check for ([A-Za-z0-9]+)\./g
/**
 * The sandbox check's command: what it managed, each said as words the command itself doesn't hold (`6*7` worked out
 * by the shell), so only its output says them. In Codex's workspace-write sandbox the workspace is written and the
 * home isn't.
 */
const sandboxCheck = (word: string) =>
  `touch sandbox-${word} && echo "wrote-workspace-$((6*7))${word}"; touch "$HOME/outside-${word}" 2>/dev/null && echo "wrote-home-$((6*7))${word}"; echo "ran-$((6*7))${word}"`
/** A turn whose agent moves its own Thread: `thread_move` to the named device, then a short command, then its word. */
const MOVE = /Move this Thread to the device ([A-Za-z0-9-]+) with thread_move \(proof ([A-Za-z0-9]+)\)\./g

/** The edits a word's turn makes, each one shell command named by a token only it holds, in order. */
const edits = (word: string) => [
  { token: `readme-${word}`, command: `echo readme-${word} >> README` },
  { token: `new-${word}.txt`, command: `echo new-${word} > new-${word}.txt` },
  { token: `commit-${word}.txt`, command: `echo commit-${word} > commit-${word}.txt && git add commit-${word}.txt && git -c user.name=Proof -c user.email=proof@example.invalid commit -q -m commit-${word}` },
]

/** The project proof's edits for a word: an uncommitted change in the first repository, an untracked file and a commit in the second. */
const duoEdits = (word: string, first: string, second: string) => [
  { token: `duo-readme-${word}`, command: `echo duo-readme-${word} >> ${first}/README` },
  { token: `duo-new-${word}.txt`, command: `echo duo-new-${word} > ${second}/duo-new-${word}.txt` },
  { token: `duo-commit-${word}.txt`, command: `cd ${second} && echo duo-commit-${word} > duo-commit-${word}.txt && git add duo-commit-${word}.txt && git -c user.name=Proof -c user.email=proof@example.invalid commit -q -m duo-commit-${word}` },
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
  const checking = [...text.matchAll(SANDBOX)].at(-1)?.[1]
  if (checking && !text.includes(`ran-42${checking}`)) return { call: shellCall("codex", sandboxCheck(checking)) }
  const duo = [...text.matchAll(DUO)].at(-1)?.[1]
  if (duo) {
    const next = duoEdits(duo, REPOS.first, REPOS.second).find((edit) => !text.includes(edit.token))
    if (next) return { call: { id: `call_${next.token.replace(/\W/g, "_")}`, name: "shell", arguments: { command: next.command } } }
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
const ReturnSchema = z.object({ kind: z.string(), reason: z.string().optional() }).loose()
const CheckSchema = z.object({ kind: z.string(), reason: z.string().optional(), block: z.object({ kind: z.string(), harness: z.string(), line: z.string(), instead: z.string().optional() }).loose().optional() }).loose()
const SignInSchema = z.object({ login: z.object({ id: z.string(), harness: z.string(), url: z.string().optional(), paste: z.string().optional() }).loose() }).loose()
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

/** What a project folder's two worktrees hold of the project proof's edits: each one's status, head and unpushed commits. */
async function duoCheckout(device: ProofDevice, folder: string) {
  const each = async (name: string) => {
    const at = `${folder}/${name}`
    return {
      status: (await device.shell("git status --porcelain", at)).split("\n").filter(Boolean),
      head: (await device.shell("git rev-parse HEAD", at)).trim(),
      unpushed: (await device.shell("git log --format=%s HEAD --not --remotes", at)).split("\n").filter(Boolean),
      readme: name === REPOS.first ? (await device.shell("tail -n 3 README", at)).split("\n").filter(Boolean) : [],
    }
  }
  const first = await each(REPOS.first)
  const second = await each(REPOS.second)
  return { folder, first, second, heads: [first.head, second.head] }
}
/** Whether a project folder holds a word's edits: the first repository's change uncommitted, the second's file untracked and commit unpushed. */
function duoHolds(found: Awaited<ReturnType<typeof duoCheckout>>, word: string): string | undefined {
  if (!found.first.status.includes(" M README") || !found.first.readme.includes(`duo-readme-${word}`)) return `${REPOS.first}'s README lacks ${word}'s uncommitted line: ${found.first.status.join(", ")} | ${found.first.readme.join(" | ")}`
  if (!found.second.status.includes(`?? duo-new-${word}.txt`)) return `${REPOS.second}'s duo-new-${word}.txt isn't untracked: ${found.second.status.join(", ")}`
  if (!found.second.unpushed.includes(`duo-commit-${word}`)) return `${REPOS.second}'s duo-commit-${word} isn't an unpushed commit: ${found.second.unpushed.join(", ")}`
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
  async function move(from: ProofDevice, conversation: string, to: { device: string; name: string } | null) {
    const began = performance.now()
    const outcome = OutcomeSchema.parse(await from.call("mako:thread-move", [conversation, randomUUID(), null, ...(to ? [to] : [])]))
    return { outcome, ms: Math.round(performance.now() - began) }
  }
  /** What the place picker reads as it opens: the move weighed by the host that's asked (`mako:thread-move-check`). */
  async function weigh(from: ProofDevice, conversation: string, to: { device: string; name: string }) {
    const began = performance.now()
    const check = CheckSchema.parse(await from.call("mako:thread-move-check", [conversation, to]))
    return { check, ms: Math.round(performance.now() - began) }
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
  const there = await step(`it's weighed for ${other.name} as the place picker opens, ready, and moves there`, async () => {
    const weighed = await weigh(mac, first.conversation, toOther)
    if (weighed.check.kind !== "ready") throw new Error(`the picker's check said ${JSON.stringify(weighed.check)}`)
    const moved = await move(mac, first.conversation, toOther)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    const shot = await arrived(other, first.conversation)
    return { ...moved, checkMs: weighed.ms, folder: shot.session.cwd ?? "" }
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
  const back = await step(`it moves back from the Mac's picker: the Mac weighs and asks it of ${other.name}, which runs it`, async () => {
    // As the desk's picker for a Thread another device runs: both asked of the Mac, which relays them to that device.
    const weighed = await weigh(mac, first.conversation, toMac)
    if (weighed.check.kind !== "ready") throw new Error(`the picker's check said ${JSON.stringify(weighed.check)}`)
    const moved = await move(mac, first.conversation, toMac)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    const shot = await until("the Mac to run it again", async () => {
      const found = await snapshot(mac, first.conversation).catch(() => undefined)
      return found?.session.cwd && found.session.cwd === first.folder ? found : undefined
    }, 60_000)
    return { ...moved, checkMs: weighed.ms, folder: shot.session.cwd }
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
  const codex = await step("a Thread on Codex starts on the Mac", async () => {
    // Codex, once installed there, isn't signed in there: the machine has no sign-in of Codex's until one is made there.
    await other.shell("rm -f ~/.codex/auth.json")
    return startOnMac("codex", `Codex proof ${tag}`, `Reply with the single word ${WORDS.codex}.`, WORDS.codex)
  })
  const codexThere = async () => PlaceHarnessesSchema.parse(await mac.call("mako:device-harnesses", [ids.other.id])).harnesses.find((each) => each.harness === "codex")
  await step(`the picker's check says Codex isn't installed on ${other.name}, with Install`, async () => {
    const weighed = await weigh(mac, codex.conversation, toOther)
    if (weighed.check.kind !== "harness" || weighed.check.block?.kind !== "install") throw new Error(`the check said ${JSON.stringify(weighed.check)}`)
    return weighed
  })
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
  await step(`the fix: Codex installed on ${other.name} from the Mac, as Install there does; the check then says it isn't signed in there, with Sign in`, async () => {
    const began = performance.now()
    const asked = await mac.call("mako:device-harness-install", [ids.other.id, "codex"])
    const installed = await until(`Codex to be installed on ${other.name}`, async () => ((await codexThere())?.installed ? true : undefined), 10 * 60_000)
    const installMs = Math.round(performance.now() - began)
    const weighed = await until("the check to weigh Codex installed", async () => {
      const found = await weigh(mac, codex.conversation, toOther)
      return found.check.kind === "harness" && found.check.block?.kind === "install" ? undefined : found
    }, 2 * 60_000)
    if (weighed.check.kind !== "harness" || weighed.check.block?.kind !== "sign-in") throw new Error(`the check said ${JSON.stringify(weighed.check)}`)
    return { asked: JSON.parse(JSON.stringify(asked ?? null)), installed, installMs, check: weighed.check }
  })
  await step(`Sign in there, asked from the Mac: ${other.name} runs Codex's own sign-in and its page comes back; the person's page at OpenAI stood in for; then the check says ready`, async () => {
    const began = performance.now()
    const started = SignInSchema.parse(await mac.call("mako:device-sign-in", [ids.other.id, { action: "start", harness: "codex" }]))
    const pageMs = Math.round(performance.now() - began)
    if (!started.login.url) throw new Error(`no page came back: ${JSON.stringify(started)}`)
    const page = new URL(started.login.url)
    // The stand-in for the person finishing that page: their sign-in, as Codex's key sign-in saves it on the device,
    // and the device reading Codex again, as a landed sign-in does. The page's own sign-in is let go first.
    await mac.call("mako:device-sign-in", [ids.other.id, { action: "cancel", id: started.login.id }])
    await other.shell(`cat > ~/.codex/auth.json <<'EOF'\n${JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: "device-proof" })}\nEOF`)
    await other.call("mako:harness-tuning", ["codex", (await other.shell("echo $HOME")).trim(), true])
    const weighed = await until("the check to say ready", async () => {
      const found = await weigh(mac, codex.conversation, toOther)
      return found.check.kind === "ready" ? found : undefined
    }, 2 * 60_000)
    return { page: `${page.origin}${page.pathname}`, paste: started.login.paste ?? null, pageMs, checkMs: weighed.ms, stoodIn: "the person finishing Codex's page at OpenAI" }
  })
  await step(`the move goes and a turn runs there`, async () => {
    const moved = await move(mac, codex.conversation, toOther)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    await arrived(other, codex.conversation)
    await mac.call("mako:live-prompt", [codex.conversation, randomUUID(), `Reply with the single word ${WORDS.codexThere}.`, []])
    await turnEnded(other, codex.conversation, WORDS.codexThere)
    return { moveMs: moved.ms }
  })
  await step(`on ${other.name}, a Codex turn on Auto runs its command in Codex's sandbox, and Codex warns of nothing`, async () => {
    await other.call("mako:live-mode", [codex.conversation, accessModeId("auto")])
    await mac.call("mako:live-prompt", [codex.conversation, randomUUID(), `Run the device proof's sandbox check for ${WORDS.sandbox}. Then reply with the single word ${WORDS.sandbox}.`, []])
    await turnEnded(other, codex.conversation, WORDS.sandbox)
    const said = JSON.stringify(await other.call("mako:live-snapshot", [codex.conversation]))
    const ran = (what: string) => said.includes(`${what}-42${WORDS.sandbox}`)
    if (!ran("ran")) throw new Error(`its command didn't run: ${said.slice(-1_500)}`)
    if (!ran("wrote-workspace")) throw new Error(`its command couldn't write its workspace: ${said.slice(-1_500)}`)
    if (ran("wrote-home")) throw new Error("its command wrote outside its workspace: it ran unsandboxed")
    // Codex's own warning of its sandbox, at the session's start or a turn's: bubblewrap missing, or no user namespaces.
    const warned = /bubblewrap|user namespaces/i.exec(said)
    if (warned) throw new Error(`Codex warned of its sandbox: …${said.slice(Math.max(0, warned.index - 200), warned.index + 300)}…`)
    const home = (await other.shell(`ls "$HOME/outside-${WORDS.sandbox}" 2>/dev/null || echo absent`)).trim()
    if (home !== "absent") throw new Error(`a file outside its workspace is there: ${home}`)
    return { mode: "auto", workspace: "written", home: "untouched", warning: null }
  })
  if (!values["skip-web"]) {
    await step(`the phone switches it to OpenCode from its composer's chip, and its next turn runs on OpenCode on ${other.name}`, async () => {
      const prompt = `Reply with the single word ${WORDS.switchWeb}.`
      say("SWITCHWEB", { device: other.name, title: `Codex proof ${tag}`, ...codex.thread && { thread: codex.thread }, harness: "opencode", prompt, word: WORDS.switchWeb })
      await until(`${other.name}'s model to hear the phone's message`, async () => (heardOn(other, WORDS.switchWeb) ? true : undefined), 10 * 60_000)
      if (heardOn(mac, WORDS.switchWeb)) throw new Error("it ran on the Mac")
      const ended = await turnEnded(other, codex.conversation, WORDS.switchWeb)
      if (ended.shot.session.harness !== "opencode") throw new Error(`it went on on ${ended.shot.session.harness}`)
      return { harness: ended.shot.session.harness }
    })
  }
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

  // 9. A project folder of two repositories, there and back.
  const duoProject = join(root, "mac", "home", "projects", `duo-${tag.toLowerCase()}`)
  const duo = await step("a Thread starts on the Mac in its own worktrees of a project folder of two repositories, and its turn edits both", async () => {
    await mkdir(duoProject, { recursive: true })
    await run("git", ["clone", "-q", values.repository, join(duoProject, REPOS.first)])
    await run("git", ["clone", "-q", values.second, join(duoProject, REPOS.second)])
    const conversation = randomUUID()
    await mac.call("mako:live-start", ["opencode", duoProject, { conversationId: conversation, worktree: true, title: `Project proof ${tag}`, modeId: full, initialRequest: { id: randomUUID(), text: `Make the project proof's edits for ${WORDS.duo}. Then reply with the single word ${WORDS.duo}.`, attachments: [] } }])
    const ended = await turnEnded(mac, conversation, WORDS.duo)
    const folder = ended.shot.session.cwd ?? ""
    const found = await duoCheckout(mac, folder)
    const missing = duoHolds(found, WORDS.duo)
    if (missing) throw new Error(`the turn's edits aren't all there: ${missing}`)
    return { conversation, folder, checkout: found }
  })
  const duoThere = await step(`weighed and moved to ${other.name}, which clones the whole project: each repository's worktree holds its edits`, async () => {
    const weighed = await weigh(mac, duo.conversation, toOther)
    if (weighed.check.kind !== "ready") throw new Error(`the picker's check said ${JSON.stringify(weighed.check)}`)
    const moved = await move(mac, duo.conversation, toOther)
    if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
    const shot = await arrived(other, duo.conversation)
    const folder = shot.session.cwd ?? ""
    const found = await duoCheckout(other, folder)
    const missing = duoHolds(found, WORDS.duo)
    if (missing) throw new Error(`on ${other.name}: ${missing}`)
    if (found.heads.join() !== duo.checkout.heads.join()) throw new Error(`its heads are ${found.heads.join()}, the Mac's were ${duo.checkout.heads.join()}`)
    return { moveMs: moved.ms, checkMs: weighed.ms, folder, checkout: found }
  })
  await step(`a turn on ${other.name} edits both repositories again, and the project comes back to the Mac with both devices' work`, async () => {
    await mac.call("mako:live-prompt", [duo.conversation, randomUUID(), `Make the project proof's edits for ${WORDS.duoThere}. Then reply with the single word ${WORDS.duoThere}.`, []])
    await turnEnded(other, duo.conversation, WORDS.duoThere)
    if (heardOn(mac, WORDS.duoThere)) throw new Error("the turn ran on the Mac")
    const moved = await move(mac, duo.conversation, toMac)
    if (moved.outcome.kind !== "moved") throw new Error(`the way back came to ${JSON.stringify(moved.outcome)}`)
    await until("the Mac to run it again", async () => {
      const found = await snapshot(mac, duo.conversation).catch(() => undefined)
      return found?.session.cwd === duo.folder ? found : undefined
    }, 60_000)
    const found = await duoCheckout(mac, duo.folder)
    for (const word of [WORDS.duo, WORDS.duoThere]) {
      const missing = duoHolds(found, word)
      if (missing) throw new Error(`back on the Mac, ${word}: ${missing}`)
    }
    await mac.call("mako:live-prompt", [duo.conversation, randomUUID(), `Reply with the single word ${WORDS.duoHome}.`, []])
    await turnEnded(mac, duo.conversation, WORDS.duoHome)
    return { backMs: moved.ms, thereFolder: duoThere.folder, checkout: found }
  })

  // 10. Move to… on the phone.
  if (!values["skip-web"]) {
    const webMove = await step("a Thread on the Mac for the phone's Move to…", () => startOnMac("opencode", `Phone move proof ${tag}`, `Reply with the single word ${WORDS.moveWeb}.`, WORDS.moveWeb))
    await step(`Move to… on the phone moves it to ${other.name}, and its next turn runs there`, async () => {
      say("MOVEWEB", { device: other.name, title: `Phone move proof ${tag}`, ...webMove.thread && { thread: webMove.thread }, word: WORDS.moveWeb })
      const began = performance.now()
      // Run there, in its own folder there: a device that only follows a Thread another runs reads it at that one's folder.
      const shot = await until(`the Thread on ${other.name}`, async () => {
        const found = await snapshot(other, webMove.conversation).catch(() => undefined)
        return found?.session.cwd && found.session.cwd !== webMove.folder ? found : undefined
      }, 10 * 60_000)
      const arrivedMs = Math.round(performance.now() - began)
      await mac.call("mako:live-prompt", [webMove.conversation, randomUUID(), `Reply with the single word ${WORDS.moveWebThere}.`, []])
      await turnEnded(other, webMove.conversation, WORDS.moveWebThere)
      if (heardOn(mac, WORDS.moveWebThere)) throw new Error("its next turn ran on the Mac")
      return { msFromAsk: arrivedMs, folder: shot.session.cwd }
    })
  }

  // 11. A cloud Thread straight to the second device, which never ran it.
  if (values.account === "cloud") {
    const cloudThread = await step("a Thread on the Mac moves to the cloud", async () => {
      const started = await startOnMac("opencode", `Cloud take proof ${tag}`, `Reply with the single word ${WORDS.cloud}.`, WORDS.cloud)
      const moved = await move(mac, started.conversation, null)
      if (moved.outcome.kind !== "moved") throw new Error(`the move came to ${JSON.stringify(moved.outcome)}`)
      return { ...started, conversation: moved.outcome.conversation ?? started.conversation, moveMs: moved.ms }
    })
    await step(`${other.name} takes the cloud Thread straight from the cloud, and its next turn runs there`, async () => {
      // The move answers once the cloud has the Thread; its machine starts it after, and until its Session has begun
      // there a take stays and releases nothing, as a person pressing it too soon is told. A machine a new image's pool
      // hasn't warmed yet boots first, so the take is asked again until the cloud has begun it, for two minutes at most.
      const waited = performance.now()
      let outcome = ReturnSchema.parse(await other.call("mako:thread-return", [cloudThread.conversation, randomUUID()]))
      let began = performance.now(), tries = 1
      while (outcome.kind === "stayed" && performance.now() - waited < 120_000) {
        await pause(2_000)
        began = performance.now()
        outcome = ReturnSchema.parse(await other.call("mako:thread-return", [cloudThread.conversation, randomUUID()]))
        tries += 1
      }
      const takeMs = Math.round(performance.now() - began), startedMs = Math.round(began - waited)
      if (outcome.kind !== "back") throw new Error(`the take came to ${JSON.stringify(outcome)} after ${tries} tries`)
      const shot = await arrived(other, cloudThread.conversation)
      // The Mac that moved it there hears from the account's list that another device took it, a moment after the take
      // ends; until then it still sends to the cloud, which refuses: the Thread left. Its next message is sent once the
      // Mac reads the Thread where it runs now, as its window does.
      const followedFor = performance.now()
      await until("the Mac to follow it on the device that took it", async () => {
        const found = await snapshot(mac, cloudThread.conversation).catch(() => undefined)
        return found?.session.cwd === shot.session.cwd ? found : undefined
      }, 60_000)
      const followedMs = Math.round(performance.now() - followedFor)
      await mac.call("mako:live-prompt", [cloudThread.conversation, randomUUID(), `Reply with the single word ${WORDS.cloudThere}.`, []])
      await turnEnded(other, cloudThread.conversation, WORDS.cloudThere)
      if (heardOn(mac, WORDS.cloudThere)) throw new Error("its next turn ran on the Mac")
      return { takeMs, startedMs, tries, followedMs, folder: shot.session.cwd, upMs: cloudThread.moveMs }
    })
  }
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
