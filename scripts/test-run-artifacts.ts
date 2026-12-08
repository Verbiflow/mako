import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import type { Entry } from "@mako/sessions/entries"
import { ARTIFACT_DIFF_MAX_BYTES, ARTIFACT_FILE_MAX_BYTES, ARTIFACT_RUN_MAX_BYTES, type ArtifactKeep, type ArtifactManifest, type ArtifactRecordAnswer } from "@mako/protocol/run-artifacts"
import { Git } from "@mako/git"
import { TurnMedia } from "@mako/host/media/turn-media"
import { ARTIFACTS_WORK, diffText, RunArtifacts, turnOf, type ArtifactAccount, type ArtifactFile, type ReportedFile, type RunArtifactSources, type TurnWindow } from "@mako/host/media/run-artifacts"
import { branchDiff } from "@mako/host/media/branch-diff"
import { machineArtifactAccount } from "@mako/host/media/artifact-accounts"

/**
 * What a turn made, copied to the account as it ends (`run-artifacts.ts`), for a Thread that keeps them: the images a
 * call returned, the files a call wrote or showed as `TurnMedia` confirms them, the images an answer embeds, the files a
 * report names and the branch's diff; each file once by its hash; past a cap, named as skipped; a Fin's asked for with
 * its lead; a machine's work while they go up; a Thread that keeps nothing never read.
 */
const scratch = await mkdtemp(join(tmpdir(), "mako-run-artifacts-"))
after(() => rm(scratch, { recursive: true, force: true }))

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a9f70000000049454e44ae426082", "hex")
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

/** An account that keeps what it's sent, as the gateway does: each file once, a manifest's answer from what it holds. */
function fakeAccount(keep: ArtifactKeep, options: { failSends?: number } = {}) {
  const held = new Map<string, Buffer>()
  const asked: Array<{ thread: string; parent: string | undefined }> = []
  const manifests: ArtifactManifest[] = []
  let failSends = options.failSends ?? 0
  let used = keep.used
  const account: ArtifactAccount = {
    keep: async (thread, parent) => {
      asked.push({ thread, parent })
      return { ...keep, used }
    },
    send: async (file: ArtifactFile) => {
      if (failSends-- > 0) throw new Error("the network went away")
      if (held.has(file.sha256)) return
      const bytes = await readFile(file.path)
      assert.equal(sha(bytes), file.sha256, "the bytes sent are the ones the hash names")
      assert.equal(bytes.length, file.bytes)
      held.set(file.sha256, bytes)
    },
    record: async (manifest): Promise<ArtifactRecordAnswer> => {
      manifests.push(manifest)
      const missing = manifest.entries.filter((entry) => !held.has(entry.sha256)).map((entry) => entry.sha256)
      used = { bytes: used.bytes + manifest.entries.reduce((sum, entry) => sum + entry.bytes, 0), files: used.files + manifest.entries.length }
      return { keep: keep.keep, kept: manifest.entries.map((entry) => ({ id: `art_${entry.sha256.slice(0, 24)}`, sha256: entry.sha256 })), missing, skipped: manifest.skipped, used }
    },
  }
  return { account, held, asked, manifests }
}

type Turn = { entries: Entry[]; cwd?: string }

function sources(account: ArtifactAccount | undefined, turns: Map<string, Turn>, more: { reported?: ReportedFile[]; parent?: string; diff?: string } = {}): RunArtifactSources & { reads: number } {
  const counted = {
    reads: 0,
    account: () => account,
    thread: (conversation: string) => `t-${conversation}`,
    parent: () => more.parent,
    turn: async (conversation: string, window: TurnWindow) => {
      counted.reads++
      const turn = turns.get(conversation)
      return turn && turnOf(`t-${conversation}`, conversation, "codex", turn.entries, turn.cwd, window)
    },
    reported: () => more.reported ?? [],
    diff: async () => (more.diff ? { label: "Changes on fix (1 commit past main)", text: more.diff } : undefined),
  }
  return counted
}

const NOW = Date.now()
const prompt = (at = NOW - 60_000): Entry => ({ type: "user", id: "u1", requestId: "req-1", text: "Take a screenshot", at })

test("a keeping Thread's turn: a returned screenshot, a written and an embedded image, a report's file and the diff, each sent once; a file past its cap named", async () => {
  const folder = await mkdtemp(join(scratch, "turn-"))
  const written = join(folder, "shot.png")
  await writeFile(written, PNG)
  const embedded = join(folder, "embedded.png")
  await writeFile(embedded, Buffer.concat([PNG, Buffer.from("embedded")]))
  const big = join(folder, "capture.mp4")
  await writeFile(big, "")
  await truncate(big, ARTIFACT_FILE_MAX_BYTES + 1)
  const report = join(folder, "junit.xml")
  await writeFile(report, "<testsuite tests=\"3\"/>")
  for (const path of [written, embedded, big, report]) await utimes(path, new Date(NOW - 30_000), new Date(NOW - 30_000))
  const inline = Buffer.concat([PNG, Buffer.from("inline")])
  const entries: Entry[] = [
    prompt(),
    { type: "tool", id: "c1", name: "browser_screenshot", status: "completed", at: NOW - 50_000, endedAt: NOW - 49_000, attachments: [{ type: "attachment", name: "screenshot.png", mimeType: "image/png", source: { kind: "inline", data: inline.toString("base64") } }] },
    { type: "tool", id: "c2", name: "write", status: "completed", at: NOW - 31_000, endedAt: NOW - 29_000, effects: [{ kind: "write", path: written }, { kind: "write", path: big }] },
    { type: "text", id: "t1", text: `Here it is: ![The settings page](${embedded})`, at: NOW - 20_000 },
  ]
  const { account, manifests, held, asked } = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } })
  const artifacts = new RunArtifacts({ sources: sources(account, new Map([["c-1", { entries, cwd: folder }]]), { reported: [{ path: report, kind: "test-run", label: "The test run" }], diff: "diff --git a/x b/x\n" }), media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out") })
  artifacts.turnEnded("c-1")
  assert.ok(artifacts.copying(), "a machine counts its copies as work until they're kept")
  assert.equal(ARTIFACTS_WORK.stoppable, false)
  await artifacts.settled()
  assert.equal(artifacts.copying(), false)
  assert.deepEqual(asked, [{ thread: "t-c-1", parent: undefined }])
  assert.equal(manifests.length, 1)
  const [manifest] = manifests
  assert.equal(manifest!.turn, "req-1", "a turn is named by the request it answered")
  const byLabel = (a: string[], b: string[]) => (a[1]! < b[1]! ? -1 : 1)
  assert.deepEqual(manifest!.entries.map((entry) => [entry.kind, entry.label, entry.mime]).sort(byLabel), [
    ["diff", "Changes on fix (1 commit past main)", "text/x-diff"],
    ["image", "The settings page", "image/png"],
    ["test-run", "The test run", "application/xml"],
    ["screenshot", "screenshot.png", "image/png"],
    ["image", "shot.png", "image/png"],
  ])
  assert.equal(manifest!.entries.length, 5)
  assert.ok(held.has(sha(inline)) && held.has(sha(PNG)), "the returned screenshot's bytes and the written file's")
  assert.deepEqual(manifest!.skipped, [{ label: "capture.mp4", why: "file-cap", bytes: ARTIFACT_FILE_MAX_BYTES + 1 }], "past its cap, named with its size, never dropped unsaid")

  // The same turn ending again (a retried end) sends nothing new: the account holds every file.
  const before = held.size
  artifacts.turnEnded("c-1")
  await artifacts.settled()
  assert.equal(held.size, before)
})

test("a Thread that keeps nothing: asked once, its history never read, and not asked again while the answer is fresh", async () => {
  const { account, asked, manifests } = fakeAccount({ keep: false, used: { bytes: 0, files: 0 } })
  const turns = new Map([["c-2", { entries: [prompt()] }]])
  const read = sources(account, turns)
  const artifacts = new RunArtifacts({ sources: read, media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out") })
  artifacts.turnEnded("c-2")
  await artifacts.settled()
  artifacts.turnEnded("c-2")
  await artifacts.settled()
  assert.equal(asked.length, 1)
  assert.equal(read.reads, 0, "its history is never read")
  assert.equal(manifests.length, 0)
  // Signed out (no account): nothing is asked or read.
  const none = sources(undefined, turns)
  new RunArtifacts({ sources: none, media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out") }).turnEnded("c-2")
  assert.equal(none.reads, 0)
})

test("a Fin asks naming the Thread that started it, so its artifacts belong to its lead's run", async () => {
  const { account, asked } = fakeAccount({ keep: true, by: "lead", lead: "t-lead", used: { bytes: 0, files: 0 } })
  const artifacts = new RunArtifacts({ sources: sources(account, new Map([["fin", { entries: [prompt()] }]]), { parent: "t-lead" }), media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out") })
  artifacts.turnEnded("fin")
  await artifacts.settled()
  assert.deepEqual(asked, [{ thread: "t-fin", parent: "t-lead" }])
})

test("two turns that end before the first one's copy runs (a Fin's, then the report Mako asks of it): each copied once, under its own turn", async () => {
  const folder = await mkdtemp(join(scratch, "fin-"))
  const shot = join(folder, "fin-shot.png")
  await writeFile(shot, Buffer.concat([PNG, Buffer.from("fin")]))
  await utimes(shot, new Date(NOW - 45_000), new Date(NOW - 45_000))
  const entries: Entry[] = [
    prompt(),
    { type: "tool", id: "c1", name: "write", status: "completed", at: NOW - 50_000, endedAt: NOW - 40_000, effects: [{ kind: "write", path: shot }] },
    { type: "text", id: "t1", text: "FINSHOT", at: NOW - 35_000 },
    { type: "user", id: "u2", requestId: "req-2", text: "Report what you did", at: NOW - 20_000 },
    { type: "text", id: "t2", text: "Done: the screenshot is saved.", at: NOW - 10_000 },
  ]
  const { account, manifests } = fakeAccount({ keep: true, by: "lead", lead: "t-lead", used: { bytes: 0, files: 0 } })
  let now = NOW - 30_000
  const artifacts = new RunArtifacts({ sources: sources(account, new Map([["fin", { entries }]])), media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out"), now: () => now })
  artifacts.turnEnded("fin")
  now = NOW
  artifacts.turnEnded("fin")
  await artifacts.settled()
  assert.deepEqual(manifests.map((manifest) => [manifest.turn, manifest.entries.map((entry) => entry.label)]), [["req-1", ["fin-shot.png"]]], "the screenshot under the turn that made it; the report's turn made nothing")
  assert.deepEqual(turnOf("t", "c", "codex", entries, undefined, { after: "req-1", endedAt: NOW })?.turn, "req-2")
  assert.equal(turnOf("t", "c", "codex", entries, undefined, { endedAt: NOW - 70_000 }), undefined, "no turn had ended by then")
})

test("a cloud machine asks for its own Thread by its credential, and names only the Fins it runs, whose answer names them as the account does", async () => {
  const asked: string[] = []
  const fetching: typeof fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input)
    asked.push(`${url.pathname}${url.search}`)
    return new Response(JSON.stringify({ thread: url.searchParams.get("thread") ?? "t-account-name", keep: true, by: "api", used: { bytes: 0, files: 0 } }))
  }
  const own = (thread: string) => thread === "t-local-root"
  const account = machineArtifactAccount(() => ({ gatewayUrl: "http://gateway.test", machine: "m-1", credential: "c" }), own, fetching)()!
  assert.equal((await account.keep("t-local-root", undefined)).thread, "t-account-name", "its own Thread, as the account names it")
  await account.keep("t-fin", "t-local-root")
  await account.keep("t-fin-of-fin", "t-fin")
  assert.deepEqual(asked, ["/v1/machines/m-1/artifacts", "/v1/machines/m-1/artifacts?thread=t-fin", "/v1/machines/m-1/artifacts?thread=t-fin-of-fin&parent=t-fin"])
})

test("a run near its cap: what doesn't fit is named run-cap; a send that fails is tried again", async () => {
  const folder = await mkdtemp(join(scratch, "cap-"))
  const one = join(folder, "one.png")
  await writeFile(one, PNG)
  await utimes(one, new Date(NOW - 30_000), new Date(NOW - 30_000))
  const entries: Entry[] = [prompt(), { type: "tool", id: "c1", name: "write", status: "completed", at: NOW - 31_000, endedAt: NOW - 29_000, effects: [{ kind: "write", path: one }] }]
  const full = fakeAccount({ keep: true, by: "api", used: { bytes: ARTIFACT_RUN_MAX_BYTES - 10, files: 3 } })
  const capped = new RunArtifacts({ sources: sources(full.account, new Map([["c-3", { entries }]])), media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out") })
  capped.turnEnded("c-3")
  await capped.settled()
  assert.deepEqual(full.manifests[0]?.skipped, [{ label: "one.png", why: "run-cap", bytes: PNG.length }])
  assert.equal(full.manifests[0]?.entries.length, 0)

  const flaky = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } }, { failSends: 1 })
  const waits: number[] = []
  const retried = new RunArtifacts({ sources: sources(flaky.account, new Map([["c-4", { entries }]])), media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out"), wait: async (ms) => void waits.push(ms) })
  retried.turnEnded("c-4")
  await retried.settled()
  assert.deepEqual(waits, [2_000])
  assert.equal(flaky.manifests.length, 1)
  assert.equal(flaky.held.size, 1)
})

test("a diff past its limit is cut on a line, saying so", () => {
  const line = `${"x".repeat(99)}\n`
  const text = diffText(line.repeat(Math.ceil(ARTIFACT_DIFF_MAX_BYTES / line.length) + 10)).toString()
  assert.ok(Buffer.byteLength(text) <= ARTIFACT_DIFF_MAX_BYTES)
  assert.match(text, /x\n… the rest of the diff is past its limit/)
  assert.equal(diffText("small\n").toString(), "small\n")
})

test("a branch's diff: only a branch with commits of its own past the default branch", async () => {
  const repo = await mkdtemp(join(scratch, "repo-"))
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" } })
  sh("init", "-q", "-b", "main")
  await writeFile(join(repo, "a.txt"), "one\n")
  sh("add", ".")
  sh("commit", "-qm", "one")
  const git = new Git()
  assert.equal(await branchDiff(git, repo), undefined, "on the default branch")
  sh("checkout", "-qb", "fix")
  assert.equal(await branchDiff(git, repo), undefined, "a branch with nothing of its own")
  await writeFile(join(repo, "a.txt"), "two\n")
  sh("commit", "-qam", "two")
  const diff = await branchDiff(git, repo)
  assert.equal(diff?.label, "Changes on fix (1 commit past main)")
  assert.match(diff?.text ?? "", /a\.txt \| 2 \+-/)
  assert.match(diff?.text ?? "", /^-one$/m)
  assert.match(diff?.text ?? "", /^\+two$/m)
})
