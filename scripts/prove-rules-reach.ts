import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { accountRulesPath, AccountRulesAnswerSchema, AccountRulesWritesSchema, type AccountRules, type AccountRulesAnswer, type ProjectKey } from "@mako/protocol/account-rules"
import { applyPreferenceWrites } from "@mako/protocol/preferences"
import { accessModeId } from "@mako/host/contracts/access"
import { RulesAccount, type PersonRules } from "@mako/host/tools/rules-account"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * The person's rules reach every harness's model while lessons stay available on demand, on Mako's own
 * pinned builds (`docs/pinned-harness-builds.md`), and an edit and a Forget made on another Mac reach the next turn.
 *
 * For each harness: a host of this checkout's build in a scratch home, its harness pointed at the scripted model (no
 * account, nothing leaves this machine), and a project that is a clone of a GitHub repository, so its rules are the
 * account's for that repository (`projectKey`). "Another Mac" saves the person's rules everywhere, theirs in this project,
 * the project's own and a lesson, and its account follow (`RulesAccount`) sends them to an account that answers
 * `GET`/`PATCH /v1/accounts/<id>/rules` as `@mako/protocol/account-rules` says (staging's answers are proven by
 * `prove-rules-account.ts`). This Mac's follow, the code its host runs every ten minutes, takes them into the host's
 * `rule-layers.json`; the host isn't signed in, so its own follow takes nothing. A Thread's first request to the model
 * must carry only the three rules. Then the other Mac changes the project's rules and forgets the lesson; after this Mac's next
 * follow, the Thread's next request carries the new rules and doesn't say the lesson again.
 *
 * Cursor's model sits behind Cursor's service, so it has no sealed run here, as in `harness:layer`.
 *
 *   npx tsgo -b packages/sessions packages/host && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-rules-reach.ts --out <file> [--harnesses claude,codex,…] [--keep]
 *
 * `MAKO_PROOF_BUILDS=<a kept .mako/harness-builds>` reuses Mako's copies from an earlier run.
 */
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const { values } = parseArgs({ options: { out: { type: "string" }, harnesses: { type: "string", default: HARNESSES.join(",") }, keep: { type: "boolean", default: false } } })
assert.ok(values.out, "Pass --out <file> for the evidence")
const out = resolve(values.out)
const harnesses = values.harnesses.split(",").filter(Boolean)
for (const harness of harnesses) assert.ok(HARNESSES.includes(harness), `${harness} has no sealed run here`)

const pinned = await pinnedProof(harnesses)
const ACCOUNT = "acct-rules-reach"
const REPOSITORY = "https://github.com/acme/rules-reach.git"
const PROJECT: ProjectKey = "github.com/acme/rules-reach"
/** What the other Mac saves: each a token no harness's own words could hold, as each wire writes JSON. */
const SAID = {
  you: "Answer every person in plain words, token RR-YOU-41.",
  youInProject: "In this project prefer small pull requests, token RR-YOUPROJ-52.",
  shared: "This project runs npm test before any pull request, token RR-SHARED-63.",
  lesson: "Tag a release before publishing it, token RR-LESSON-74.",
  sharedAfter: "This project runs the full check before any pull request, token RR-SHARED2-85.",
} as const
/** The mode each harness's Thread starts in: its own id where its modes are its own (Claude Code's, Devin's), else Mako's full access. */
const MODES = new Map([["claude", "bypassPermissions"], ["devin", "bypass"]])
const token = (text: string) => /RR-[A-Z0-9]+-\d+/.exec(text)![0]

/** The account's rules, as its route keeps them: each entry the later edit, a revision that moves with each change. */
async function accountStandIn() {
  let held: AccountRules = {}
  let revision = 0
  const body = async (request: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    return Buffer.concat(chunks).toString("utf8")
  }
  const server = createServer((request, response) => void (async () => {
    const answer = (status: number, value: AccountRulesAnswer | { error: string }) => {
      response.writeHead(status, { "content-type": "application/json" })
      response.end(JSON.stringify(value))
    }
    if (new URL(request.url ?? "/", "http://account").pathname !== accountRulesPath(ACCOUNT)) return answer(404, { error: "not found" })
    if (request.method === "PATCH") {
      const writes = AccountRulesWritesSchema.safeParse(JSON.parse(await body(request)))
      if (!writes.success) return answer(400, { error: writes.error.message })
      const applied = applyPreferenceWrites(held, writes.data.rules, Date.now())
      held = applied.preferences
      if (Object.keys(applied.changed).length) revision++
    } else if (request.method !== "GET") return answer(405, { error: "GET or PATCH" })
    answer(200, { rules: held, revision })
  })())
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  // SAFETY: a server listening on a TCP port reports its address as an AddressInfo.
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const call = async (method: "GET" | "PATCH", rules?: AccountRules) => {
    const response = await fetch(new URL(accountRulesPath(ACCOUNT), url), { method, headers: { "content-type": "application/json" }, ...(rules && { body: JSON.stringify({ rules }) }) })
    if (!response.ok) throw new Error(`${method} rules: ${response.status}`)
    return AccountRulesAnswerSchema.parse(await response.json())
  }
  return { store: { read: () => call("GET"), write: (rules: AccountRules) => call("PATCH", rules) }, close: () => new Promise<void>((done) => server.close(() => done())) }
}

/** The other Mac: its rule file in memory, its clone of the project at a path of its own. */
function otherMac(store: Awaited<ReturnType<typeof accountStandIn>>["store"], root: string) {
  const folder = "/Volumes/other-mac/rules-reach"
  const file: PersonRules = { folders: {}, memories: [] }
  const follow = new RulesAccount({
    store,
    rules: { read: () => structuredClone(file), change: (change) => void change(file), folders: () => [folder] },
    projectOf: async (each) => (each === folder ? PROJECT : undefined),
    file: join(root, "other-mac-rules-account.json"),
  })
  return { folder, file, follow }
}

/** `rule-layers.json` as the host keeps it (`Apexes`): read whole, written whole by rename, unknown fields kept. */
const LayersSchema = z.looseObject({ version: z.literal(1), you: z.string().optional(), youAt: z.number().optional(), folders: z.record(z.string(), z.looseObject({ you: z.string().optional(), shared: z.string().optional(), youAt: z.number().optional(), sharedAt: z.number().optional() })), memories: z.array(z.unknown()) })
function hostRules(store: Awaited<ReturnType<typeof accountStandIn>>["store"], userRoot: string, project: string, root: string) {
  const path = join(userRoot, "rule-layers.json")
  const read = (): PersonRules => existsSync(path) ? LayersSchema.parse(JSON.parse(readFileSync(path, "utf8"))) : { folders: {}, memories: [] }
  return new RulesAccount({
    store,
    rules: {
      read,
      change: (change) => {
        const file = { version: 1, ...read() }
        if (!change(file)) return
        mkdirSync(userRoot, { recursive: true })
        writeFileSync(`${path}.next`, `${JSON.stringify(file, null, 2)}\n`)
        renameSync(`${path}.next`, path)
      },
      folders: () => [project],
    },
    // As the host reads a folder's project: its GitHub remote, and where in the repository the folder is.
    projectOf: async (folder) => {
      const remote = execFileSync("git", ["-C", folder, "remote", "get-url", "origin"], { encoding: "utf8" }).trim()
      return remote === REPOSITORY ? PROJECT : undefined
    },
    file: join(root, "this-mac-rules-account.json"),
  })
}

const RequestSchema = z.object({ status: z.string() }).loose()
const SnapshotSchema = z.object({ requests: z.array(RequestSchema).default([]) }).loose()
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Evidence {
  harness: string
  version: string
  executable: string
  /** What the harness's processes ran from, as `ps` saw them under this proof: Mako's copy, or the proof fails. */
  ran: string[]
  first: { you: boolean; youInProject: boolean; shared: boolean; lessonOmitted: boolean }
  /** `historyResent`: the request carried the first turn too, as Anthropic's and Gemini's wires do. */
  next: { sharedAfter: boolean; lessonNotSaidAgain: boolean; historyResent: boolean }
  ok: boolean
  error?: string
}
const evidence: Evidence[] = []

for (const harness of harnesses) {
  const folder = mkdtempSync(join(tmpdir(), `mako-rules-reach-${harness}-`))
  const account = await accountStandIn()
  const heard: string[] = []
  const reply = (text: string) => {
    heard.push(text)
    return { text: "OK." }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "Rules proof" })
  const build = pinned.builds[harness]!
  const row: Evidence = { harness, version: build.version, executable: build.executable, ran: [], first: { you: false, youInProject: false, shared: false, lessonOmitted: false }, next: { sharedAfter: false, lessonNotSaidAgain: false, historyResent: false }, ok: false }
  let host: ReturnType<typeof startBenchHost> | undefined
  const watch = pinned.watch()
  try {
    const home = seedScratchHome(folder, {})
    Object.assign(home.env, { PATH: process.env.PATH, ...pinned.env })
    const project = join(folder, "project")
    await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, `rules-reach-${harness}`)
    assertScratchEnvironment(home.env, `prove-rules-reach ${harness}`)
    mkdirSync(project, { recursive: true })
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env, encoding: "utf8" })
    git("init", "-q", "-b", "main")
    git("remote", "add", "origin", REPOSITORY)
    writeFileSync(join(project, "README.md"), "A proof's project.\n")
    git("add", "-A")
    git("-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "Start")

    // The other Mac saves the person's rules and a lesson, and its follow sends them to the account.
    const other = otherMac(account.store, folder)
    const now = Date.now()
    other.file.you = SAID.you
    other.file.youAt = now
    other.file.folders[other.folder] = { you: SAID.youInProject, youAt: now, shared: SAID.shared, sharedAt: now }
    other.file.memories.push({ id: `rules-reach-${harness}`, scope: "folder", folder: other.folder, topic: "Releases", lesson: SAID.lesson, savedAt: now, confirmedAt: now })
    await other.follow.follow()

    // This Mac's follow takes them into the host's own file: an isolated host's user root is its data root.
    const dataRoot = join(folder, "data")
    const thisMac = hostRules(account.store, dataRoot, project, folder)
    assert.ok((await thisMac.follow()) >= 4, "this Mac takes the person's three layers and the lesson")

    host = startBenchHost({ dataRoot, env: home.env })
    await benchHostReady(host)
    const client = randomUUID()
    const call = (channel: string, ...args: unknown[]) => invokeRuntime(host!.socket, client, channel, args, 1, { timeoutMs: 300_000 })
    const conversationId = randomUUID()
    const settled = async (mark: string) => {
      for (const deadline = Date.now() + 240_000; ; await pause(500)) {
        const requests = SnapshotSchema.parse(await call("mako:live-snapshot", conversationId)).requests
        const asked = heard.findLast((text) => text.includes(mark))
        if (asked && requests.length && requests.every((request) => request.status !== "dispatching" && request.status !== "queued" && request.status !== "running")) return asked
        if (Date.now() > deadline) throw new Error(`${harness}'s turn ${mark} didn't reach the model and settle: ${JSON.stringify(requests.slice(-2))}; host: ${host!.said()}`)
      }
    }
    await call("mako:open-tab", { cwd: project })
    await call("mako:live-start", harness, project, { conversationId, modeId: MODES.get(harness) ?? accessModeId("full"), title: "Rules proof", initialRequest: { id: randomUUID(), text: `Say OK. RR-TURN-1-${harness}`, attachments: [] } })
    const first = await settled(`RR-TURN-1-${harness}`)
    row.first = { you: first.includes(token(SAID.you)), youInProject: first.includes(token(SAID.youInProject)), shared: first.includes(token(SAID.shared)), lessonOmitted: !first.includes(token(SAID.lesson)) }

    // The other Mac changes the project's rules and forgets the lesson; this Mac's next follow takes both.
    other.file.folders[other.folder] = { ...other.file.folders[other.folder], shared: SAID.sharedAfter, sharedAt: Date.now() }
    other.file.removedMemories = [`rules-reach-${harness}`]
    other.file.memories.splice(0)
    await other.follow.follow()
    assert.ok((await thisMac.follow()) >= 2, "this Mac takes the edit and the Forget")
    await call("mako:live-prompt", conversationId, randomUUID(), `Say OK. RR-TURN-2-${harness}`, [])
    const next = await settled(`RR-TURN-2-${harness}`)
    // Mako's note goes ahead of the person's words, so what follows the first turn's words is this turn's alone: a wire
    // that sends the history again carries the first note before them; one that chains its turns, none of it.
    const after = next.lastIndexOf(`RR-TURN-1-${harness}`)
    const thisTurn = after === -1 ? next : next.slice(after)
    row.next = { sharedAfter: thisTurn.includes(token(SAID.sharedAfter)), lessonNotSaidAgain: !thisTurn.includes(token(SAID.lesson)), historyResent: after !== -1 }
    await call("mako:live-close", conversationId).catch(() => undefined)
    row.ran = pinned.assertRanPinned(harness, await watch.stop())
    row.ok = Object.values(row.first).every(Boolean) && row.next.sharedAfter && row.next.lessonNotSaidAgain
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error)
  } finally {
    await watch.stop()
    if (host) {
      host.child.kill("SIGTERM")
      await pause(1_500)
      if (host.child.exitCode === null) host.child.kill("SIGKILL")
    }
    await model.close()
    await account.close()
    if (!values.keep) rmSync(folder, { recursive: true, force: true })
  }
  evidence.push(row)
}

const report = { proof: "account rules reach each harness while lessons stay outside standing instructions", builds: pinned.folder, cursor: "no sealed run: its model is behind Cursor's service", harnesses: evidence }
mkdirSync(resolve(out, ".."), { recursive: true })
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
for (const row of evidence)
  console.log(`${row.ok ? "PASS" : "FAIL"} ${row.harness} ${row.version} ran ${row.ran.join(", ") || "nothing seen"}: first ${JSON.stringify(row.first)} next ${JSON.stringify(row.next)}${row.error ? ` error ${row.error}` : ""}`)
if (!values.keep) await pinned.remove()
process.exit(evidence.length === harnesses.length && evidence.every((row) => row.ok) ? 0 : 1)
