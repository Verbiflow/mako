import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, open, readFile, realpath, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import type { Entry } from "@mako/sessions/entries"
import { ARTIFACT_DIFF_MAX_BYTES, ARTIFACT_FILE_MAX_BYTES, ARTIFACT_PART_BYTES, ARTIFACT_PART_SHA256_HEADER, ARTIFACT_RUN_MAX_BYTES, FOLDER_MIME, folderListing, type ArtifactKeep, type ArtifactUpload, type ArtifactManifest, type ArtifactRecordAnswer } from "@mako/protocol/run-artifacts"
import { Git } from "@mako/git"
import { TurnMedia } from "@mako/host/media/turn-media"
import { ARTIFACTS_WORK, diffText, RunArtifacts, turnOf, type ArtifactAccount, type ArtifactFile, type ReportedFile, type RunArtifactSources, type TurnWindow } from "@mako/host/media/run-artifacts"
import { branchDiff } from "@mako/host/media/branch-diff"
import { machineArtifactAccount, sendArtifactFile } from "@mako/host/media/artifact-accounts"
import type { ArtifactBlobBody } from "@mako/host/contracts/artifact-blobs"
import { measure, previewOf, turnChanges, unsavedPaths, type PosterTaker } from "@mako/host/media/artifact-files"
import { fileSpan } from "@mako/host/base/file-span"
import { sniffMime, kindOfMime } from "@mako/host/media/file-type"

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
      const missing = manifest.entries.flatMap<{ bytes: number; sha256: string }>((entry) => entry.files ?? [entry]).filter((file) => file.bytes && !held.has(file.sha256)).map((file) => file.sha256)
      if (missing.length) return { keep: keep.keep, kept: [], missing, skipped: [], used }
      manifests.push(manifest)
      used = { bytes: used.bytes + manifest.entries.reduce((sum, entry) => sum + entry.bytes, 0), files: used.files + manifest.entries.length }
      return { keep: keep.keep, kept: manifest.entries.map((entry) => ({ id: `art_${entry.sha256.slice(0, 24)}`, sha256: entry.sha256 })), missing, skipped: manifest.skipped, used }
    },
  }
  return { account, held, asked, manifests }
}

type Turn = { entries: Entry[]; cwd?: string }

function sources(account: ArtifactAccount | undefined, turns: Map<string, Turn>, more: { reported?: ReportedFile[]; parent?: string; diff?: string; git?: Git; scratchRoots?: string[] } = {}): RunArtifactSources & { reads: number } {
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
    ...(more.git && { unsaved: (cwd: string | undefined, paths: readonly string[]) => unsavedPaths(more.git!, cwd, paths) }),
    ...(more.scratchRoots && more.git && { changed: (cwd: string | undefined, startedAt: number) => turnChanges(more.git!, cwd, startedAt, more.scratchRoots!) }),
  }
  return counted
}

const NOW = Date.now()
const prompt = (at = NOW - 60_000): Entry => ({ type: "user", id: "u1", requestId: "req-1", text: "Take a screenshot", at })

test("a report pins its bytes through collection, retry and cleanup even when other records name the path", async () => {
  const root = await mkdtemp(join(scratch, "reports-"))
  const file = join(root, "report.png")
  const changed = join(root, "changed.png")
  const link = join(root, "link.png")
  const parent = join(root, "linked")
  const directory = join(root, "replaced")
  const later = Buffer.alloc(PNG.length, 7)
  await writeFile(file, PNG)
  await writeFile(changed, later)
  await symlink(file, link)
  await symlink(root, parent, "dir")
  await mkdir(directory)
  await writeFile(join(directory, "child"), later)
  const reported = [file, changed, link, join(parent, "report.png"), directory, join(root, "missing")].map((path): ReportedFile =>
    ({ path, kind: "file", label: path, sha256: sha(PNG) }))
  reported.push({ path: changed, kind: "file" })
  const entries: Entry[] = [prompt(), { type: "text", id: "answer", text: `![also here](${changed})`, at: Date.now() }]
  const { account, manifests, held } = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } })
  const { send, record } = account
  const sent: string[] = []
  account.send = async (item) => {
    sent.push(item.path)
    await writeFile(file, later)
    await send(item)
  }
  account.record = async (manifest) => {
    if (sent.length === 1) held.clear()
    return record(manifest)
  }
  const media = new TurnMedia(join(root, "media"))
  try {
    const inputs = sources(account, new Map([["reports", { entries }]]), { reported })
    const artifacts = new RunArtifacts({ sources: { ...inputs, changed: async () => [changed] }, media, scratch: join(root, "out") })
    artifacts.turnEnded("reports")
    await artifacts.settled()
    assert.equal(sent.length, 2)
    assert.equal(sent[0], sent[1])
    assert.notEqual(sent[0], file)
    await assert.rejects(readFile(sent[0]!), { code: "ENOENT" })
    assert.deepEqual([...held.values()], [PNG])
    assert.deepEqual(manifests[0]?.entries.map(({ label, sha256 }) => [label, sha256]), [[file, sha(PNG)]])
    assert.deepEqual(manifests[0]?.skipped.map(({ label, why }) => [label, why]), [
      [changed, "refused"], [link, "unreadable"], [join(parent, "report.png"), "unreadable"],
      [directory, "refused"], [join(root, "missing"), "unreadable"],
    ])
  } finally {
    media.close()
  }
})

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
    ["code", "Changes on fix (1 commit past main)", "text/x-diff"],
    ["image", "The settings page", "image/png"],
    ["data", "The test run", "application/xml"],
    ["image", "screenshot.png", "image/png"],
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

test("a Thread shared after its turns ran: what its earlier turns made is copied from its first turn, and a turn under way is left to its own end", async () => {
  const folder = await mkdtemp(join(scratch, "shared-"))
  const first = join(folder, "first.png")
  await writeFile(first, Buffer.concat([PNG, Buffer.from("first")]))
  const second = join(folder, "second.png")
  await writeFile(second, Buffer.concat([PNG, Buffer.from("second")]))
  const third = join(folder, "third.png")
  await writeFile(third, Buffer.concat([PNG, Buffer.from("third")]))
  for (const path of [first, second, third]) await utimes(path, new Date(NOW - 45_000), new Date(NOW - 45_000))
  const entries: Entry[] = [
    { type: "user", id: "u1", requestId: "req-1", text: "Draw one", at: NOW - 60_000 },
    { type: "tool", id: "c1", name: "write", status: "completed", at: NOW - 50_000, endedAt: NOW - 40_000, effects: [{ kind: "write", path: first }] },
    { type: "user", id: "u2", requestId: "req-2", text: "And another", at: NOW - 30_000 },
    { type: "tool", id: "c2", name: "write", status: "completed", at: NOW - 50_000, endedAt: NOW - 40_000, effects: [{ kind: "write", path: second }] },
    { type: "user", id: "u3", requestId: "req-3", text: "One more", at: NOW - 10_000 },
    { type: "tool", id: "c3", name: "write", status: "completed", at: NOW - 50_000, endedAt: NOW - 40_000, effects: [{ kind: "write", path: third }] },
  ]
  const { account, manifests, asked } = fakeAccount({ keep: true, by: "person", used: { bytes: 0, files: 0 } })
  let working = true
  const artifacts = new RunArtifacts({ sources: { ...sources(account, new Map([["shared", { entries, cwd: folder }]])), atWork: () => working }, media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out") })
  artifacts.keepEarlier("shared")
  await artifacts.settled()
  assert.equal(asked.length, 1, "the account is asked again, not taken from an answer kept before the share")
  assert.deepEqual(manifests.map((manifest) => [manifest.turn, manifest.entries.map((entry) => entry.label).sort()]), [["req-2", ["first.png", "second.png"]]], "every turn before the one under way, from the first")
  working = false
  artifacts.turnEnded("shared")
  await artifacts.settled()
  assert.deepEqual(manifests.slice(1).map((manifest) => [manifest.turn, manifest.entries.map((entry) => entry.label)]), [["req-3", ["third.png"]]], "the turn under way is copied at its own end, once")
  assert.equal(turnOf("t", "c", "codex", entries, undefined, { endedAt: NOW, fromStart: true, after: "req-1" })?.turn, "req-3", "after a copied turn, only what came since")
  assert.equal(turnOf("t", "c", "codex", entries.slice(0, 2), undefined, { endedAt: NOW, fromStart: true, beforeLast: true }), undefined, "a first turn under way has nothing before it")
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

const gitIn = (repo: string) => (...args: string[]) => execFileSync("git", args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@example.com" } })

test("a file's type is read from its bytes and its name, never the agent's word", () => {
  const PDF = Buffer.from("%PDF-1.7\n%\xe2\xe3\n1 0 obj", "latin1")
  const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom\0\0\x02\0isomiso2", "latin1")])
  const cases: Array<[Buffer, string, string, string]> = [
    [PNG, "x.png", "image/png", "image"],
    [PDF, "report.png", "application/pdf", "document"],
    [MP4, "rec.mp4", "video/mp4", "video"],
    [MP4, "rec.m4a", "audio/mp4", "audio"],
    [Buffer.from("PK\x03\x04rest", "latin1"), "slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "document"],
    [Buffer.from("PK\x03\x04rest", "latin1"), "out.zip", "application/zip", "archive"],
    [Buffer.from("glTF\x02\0\0\0", "latin1"), "chair.glb", "model/gltf-binary", "model"],
    [Buffer.from("PAR1\0\0", "latin1"), "rows.parquet", "application/vnd.apache.parquet", "data"],
    [Buffer.from("a,b\n1,2\n"), "rows.csv", "text/csv", "data"],
    [Buffer.from('{"cells":[]}'), "nb.ipynb", "application/x-ipynb+json", "code"],
    [Buffer.from("<!doctype html><p>hi"), "page", "text/html", "document"],
    [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "logo", "image/svg+xml", "image"],
    [Buffer.from("fn main() {}\n"), "main.rs", "text/x-rust", "code"],
    [Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]), "tool", "application/x-elf", "other"],
    [Buffer.from([0, 1, 2, 3, 0, 9]), "blob.png", "application/octet-stream", "other"],
  ]
  for (const [head, name, mime, kind] of cases) {
    assert.equal(sniffMime(head, name), mime, name)
    assert.equal(kindOfMime(mime, name), kind, `${name}'s kind`)
  }
})

test("any file a turn wrote that its save won't carry: in /tmp, outside the repository, an ignored folder as one artifact; not what Git keeps", async () => {
  const repo = await mkdtemp(join(scratch, "any-"))
  const sh = gitIn(repo)
  sh("init", "-q", "-b", "main")
  await writeFile(join(repo, ".gitignore"), "out/\n")
  await writeFile(join(repo, "kept.txt"), "one\n")
  sh("add", ".")
  sh("commit", "-qm", "one")
  const outside = await mkdtemp(join(scratch, "tmp-"))
  const pdf = join(outside, "report.pdf")
  await writeFile(pdf, "%PDF-1.4\n1 0 obj\n")
  await mkdir(join(repo, "out", "deep"), { recursive: true })
  await writeFile(join(repo, "out", "rows.csv"), "a,b\n1,2\n")
  await writeFile(join(repo, "out", "deep", "plot.png"), PNG)
  await writeFile(join(repo, "out", "empty.txt"), "")
  await writeFile(join(repo, "kept.txt"), "two\n")
  await writeFile(join(repo, "small-new.txt"), "untracked, carried by the save\n")
  const entries: Entry[] = [
    prompt(),
    { type: "tool", id: "c1", name: "bash", status: "completed", at: NOW - 40_000, endedAt: NOW - 39_000, effects: [{ kind: "command", command: "mkdir -p out", cwd: repo, named: [join(repo, "out")] }] },
    { type: "tool", id: "c2", name: "write", status: "completed", at: NOW - 31_000, endedAt: NOW - 29_000, effects: [{ kind: "write", path: pdf }, { kind: "write", path: join(repo, "out", "rows.csv") }, { kind: "modify", path: join(repo, "kept.txt") }, { kind: "create", path: join(repo, "small-new.txt") }] },
  ]
  const { account, manifests, held } = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } })
  const artifacts = new RunArtifacts({ sources: sources(account, new Map([["c-any", { entries, cwd: repo }]]), { git: new Git() }), media: new TurnMedia(join(scratch, "media")), scratch: join(scratch, "out-any") })
  artifacts.turnEnded("c-any")
  await artifacts.settled()
  const entriesOf = manifests[0]!.entries
  const byLabel = new Map(entriesOf.map((entry) => [entry.label, entry]))
  assert.deepEqual([...byLabel.keys()].sort(), ["out", "report.pdf"])
  assert.equal(byLabel.get("report.pdf")?.mime, "application/pdf")
  assert.equal(byLabel.get("report.pdf")?.kind, "document")
  assert.ok(!byLabel.has("kept.txt") && !byLabel.has("small-new.txt"), "what the save carries isn't copied")
  const folder = entriesOf.find((entry) => entry.mime === FOLDER_MIME)
  assert.ok(folder, "the ignored folder is one artifact")
  assert.equal(folder.label, "out")
  assert.deepEqual(folder.files?.map((file) => [file.path, file.mime]), [["deep/plot.png", "image/png"], ["empty.txt", "text/plain"], ["rows.csv", "text/csv"]], "its files, by path, an empty one listed too")
  assert.equal(folder.kind, "other", "a folder of several kinds")
  assert.equal(folder.sha256, createHash("sha256").update(folderListing(folder.files!)).digest("hex"))
  assert.equal(folder.bytes, PNG.length + 8)
  assert.ok(held.has(sha(PNG)) && held.has(sha(Buffer.from("a,b\n1,2\n"))), "each of its files' bytes sent")
  assert.ok(!entriesOf.some((entry) => entry.label === "rows.csv"), "a file inside a named folder goes with it")
})

test("what a shell left, named by no call, is read from the disk: untracked and ignored files the turn changed, and its scratch folder's; never hidden, rebuilt, tracked, old or a tool's own", async () => {
  const repo = await mkdtemp(join(scratch, "changes-"))
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" })
  git("init", "-q")
  await writeFile(join(repo, ".gitignore"), "build/\nnode_modules/\n.env\n")
  await writeFile(join(repo, "tracked.txt"), "one\n")
  await writeFile(join(repo, "old.txt"), "from before the turn\n")
  git("add", ".gitignore", "tracked.txt")
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init")
  const tmp = await mkdtemp(join(scratch, "tmp-"))
  await mkdir(join(tmp, "opencode-1000"), { recursive: true })
  await writeFile(join(tmp, "stale.log"), "old")
  // A file's change time can't be set back: what was there before the turn was made before it began, past the slack.
  await new Promise((done) => setTimeout(done, 2_500))
  const began = Date.now()
  await mkdir(join(repo, "out"), { recursive: true })
  await mkdir(join(repo, "build", "assets"), { recursive: true })
  await mkdir(join(repo, "node_modules", "x"), { recursive: true })
  // The turn: one shell command (named by no effect) writes these.
  await writeFile(join(repo, "out", "chart.png"), PNG)
  await writeFile(join(repo, "build", "assets", "app.js"), "console.log(1)\n")
  await writeFile(join(repo, "node_modules", "x", "index.js"), "x\n")
  await writeFile(join(repo, ".env"), "SECRET=1\n")
  await writeFile(join(repo, "tracked.txt"), "two\n")
  await writeFile(join(tmp, "capture.mp4"), Buffer.from("not really a video"))
  await writeFile(join(tmp, "opencode-1000", "state.json"), "{}")
  const real = await realpath(repo)
  const changes = await turnChanges(new Git(), repo, began, [tmp])
  assert.deepEqual(changes.map((path) => path.replace(real, "<repo>").replace(tmp, "<tmp>")).sort(), ["<repo>/build", "<repo>/out/chart.png", "<tmp>/capture.mp4"])

  // And a turn's copy keeps them, with what it showed through \`show\` though its call's record names nothing (code mode).
  const shownFile = join(tmp, "shown.png")
  await writeFile(shownFile, Buffer.concat([PNG, Buffer.from("shown")]))
  const media = new TurnMedia(join(scratch, "media-shows"))
  await media.show(shownFile, { conversation: "c-shell", caption: "The chart, shown from code" })
  const entries: Entry[] = [prompt(began), { type: "tool", id: "c1", name: "execute", status: "completed", at: began + 10, endedAt: began + 20, output: "done" }]
  const { account, manifests } = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } })
  const artifacts = new RunArtifacts({ sources: sources(account, new Map([["c-shell", { entries, cwd: repo }]]), { git: new Git(), scratchRoots: [tmp] }), media, scratch: join(scratch, "out-shell") })
  artifacts.turnEnded("c-shell")
  await artifacts.settled()
  const labels = manifests[0]!.entries.map((entry) => entry.label).sort()
  assert.deepEqual(labels, ["The chart, shown from code", "build", "capture.mp4", "chart.png"])
  assert.equal(manifests[0]!.entries.find((entry) => entry.label === "chart.png")?.kind, "image")
})

test("a Fin here shares its lead's folder and /tmp, and the run lists each file once: what a turn named is its Thread's, what only the disk shows is the Fin's", async () => {
  const repo = await mkdtemp(join(scratch, "tree-"))
  execFileSync("git", ["-C", repo, "init", "-q"], { stdio: "ignore" })
  const tmp = await mkdtemp(join(scratch, "tree-tmp-"))
  await new Promise((done) => setTimeout(done, 2_500))
  const began = Date.now()
  const leadShot = join(tmp, "lead.png")
  const both = join(tmp, "both.png")
  await writeFile(leadShot, Buffer.concat([PNG, Buffer.from("lead")]))
  await writeFile(both, Buffer.concat([PNG, Buffer.from("both")]))
  // The Fin's turn, from a script: nothing names these.
  await writeFile(join(tmp, "fin.png"), Buffer.concat([PNG, Buffer.from("fin")]))
  await writeFile(join(repo, "fin.csv"), "a,b\n1,2\n")
  const lead: Entry[] = [prompt(began), { type: "tool", id: "l1", name: "write", status: "completed", at: began + 10, endedAt: began + 20, effects: [{ kind: "write", path: leadShot }, { kind: "write", path: both }] }]
  const fin: Entry[] = [prompt(began + 5), { type: "tool", id: "f1", name: "write", status: "completed", at: began + 30, endedAt: began + 40, effects: [{ kind: "write", path: both }] }]
  const listed = async (order: string[]) => {
    const { account, manifests } = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } })
    const git = new Git()
    const turns = new Map([["c-lead", lead], ["c-fin", fin]])
    const read: RunArtifactSources = {
      account: () => account,
      thread: (conversation) => (conversation === "c-lead" ? "t-lead" : "t-fin"),
      parent: (thread) => (thread === "t-fin" ? "t-lead" : undefined),
      turn: async (conversation, window) => turnOf(conversation === "c-lead" ? "t-lead" : "t-fin", conversation, "opencode", turns.get(conversation)!, repo, window),
      reported: () => [],
      diff: async () => undefined,
      unsaved: (cwd, paths) => unsavedPaths(git, cwd, paths),
      changed: (cwd, startedAt) => turnChanges(git, cwd, startedAt, [tmp]),
      finsHere: (thread) => (thread === "t-lead" ? [{ thread: "t-fin", createdAt: began + 1, reads: [repo, tmp] }] : []),
      namedBy: async (thread) => (thread === "t-lead" ? [leadShot, both] : []),
    }
    const artifacts = new RunArtifacts({ sources: read, media: new TurnMedia(join(scratch, `media-tree-${order[0]}`)), scratch: join(scratch, `out-tree-${order[0]}`) })
    for (const conversation of order) {
      artifacts.turnEnded(conversation)
      await artifacts.settled()
    }
    const by = (thread: string) => manifests.filter((manifest) => manifest.thread === thread).flatMap((manifest) => manifest.entries.map((entry) => entry.label)).sort()
    return { lead: by("t-lead"), fin: by("t-fin") }
  }
  // Either turn's copy first: the lead's named file the lead's, the script's files the Fin's, each once.
  const leadFirst = await listed(["c-lead", "c-fin"])
  assert.deepEqual(leadFirst, { lead: ["both.png", "lead.png"], fin: ["fin.csv", "fin.png"] }, "a file both turns named stays the first copy's")
  const finFirst = await listed(["c-fin", "c-lead"])
  assert.deepEqual(finFirst, { lead: ["lead.png"], fin: ["both.png", "fin.csv", "fin.png"] })
})

test("a big file goes up in parts, each checked, the parts the account holds skipped, memory never holding it whole", async () => {
  const big = join(scratch, "big.bin")
  const handle = await open(big, "w")
  const block = Buffer.alloc(1024 * 1024)
  for (let mb = 0; mb < 70; mb++) {
    block.fill(mb)
    await handle.write(block)
  }
  await handle.close()
  const measured = await measure(big)
  assert.equal(measured.parts?.length, 3)
  assert.equal(measured.sha256, createHash("sha256").update(await readFile(big)).digest("hex"))
  const partSha = async (n: number) => {
    const bytes = (await readFile(big)).subarray((n - 1) * ARTIFACT_PART_BYTES, n * ARTIFACT_PART_BYTES)
    return createHash("sha256").update(bytes).digest("hex")
  }
  assert.deepEqual(measured.parts, [await partSha(1), await partSha(2), await partSha(3)])
  const sent: string[] = []
  const answer = (status: number, upload?: ArtifactUpload) => ({ status, ok: status < 300, text: async () => JSON.stringify(upload ?? {}) })
  let completes = 0
  await sendArtifactFile({ path: big, mime: "application/octet-stream", ...measured, parts: measured.parts! }, async (method, path, body?: ArtifactBlobBody) => {
    sent.push(`${method} ${path}${body && "start" in body ? ` ${body.start}+${body.bytes} ${body.headers?.[ARTIFACT_PART_SHA256_HEADER]?.slice(0, 8) ?? ""}` : ""}`)
    if (method === "HEAD") return answer(404)
    if (path === "/uploads") return answer(200, { upload: "u1", part_bytes: ARTIFACT_PART_BYTES, parts: [1] })
    if (method === "POST") return ++completes === 1 ? answer(409, { upload: "u1", part_bytes: ARTIFACT_PART_BYTES, parts: [1, 3] }) : answer(201)
    return answer(200)
  })
  const P = ARTIFACT_PART_BYTES
  assert.deepEqual(sent, [
    "HEAD ",
    "POST /uploads",
    `PUT /uploads/u1/2 ${P}+${P} ${(await partSha(2)).slice(0, 8)}`,
    `PUT /uploads/u1/3 ${2 * P}+${70 * 1024 * 1024 - 2 * P} ${(await partSha(3)).slice(0, 8)}`,
    "POST /uploads/u1",
    `PUT /uploads/u1/2 ${P}+${P} ${(await partSha(2)).slice(0, 8)}`,
    "POST /uploads/u1",
  ], "the held part is skipped, a part the account lost sent once more")
  // A part's body is the file's span, read only as it's taken.
  const read = createHash("sha256")
  for await (const chunk of fileSpan(big, P, P)) read.update(chunk)
  assert.equal(read.digest("hex"), await partSha(2))
  await rm(big)
})

test("a host restarted carries on with the turns it hadn't copied", async () => {
  const folder = await mkdtemp(join(scratch, "restart-"))
  const one = join(folder, "one.png")
  await writeFile(one, PNG)
  await utimes(one, new Date(NOW - 30_000), new Date(NOW - 30_000))
  const entries: Entry[] = [prompt(), { type: "tool", id: "c1", name: "write", status: "completed", at: NOW - 31_000, endedAt: NOW - 29_000, effects: [{ kind: "write", path: one }] }]
  const out = join(scratch, "out-restart")
  await mkdir(join(out, "left-by-a-crash"), { recursive: true })
  await writeFile(join(out, "queue.json"), JSON.stringify({ queue: [{ conversation: "c-r", endedAt: NOW }], copied: {} }))
  const { account, manifests } = fakeAccount({ keep: true, by: "api", used: { bytes: 0, files: 0 } })
  const artifacts = new RunArtifacts({ sources: sources(account, new Map([["c-r", { entries }]])), media: new TurnMedia(join(scratch, "media")), scratch: out })
  await artifacts.restore()
  await artifacts.settled()
  assert.equal(manifests.length, 1)
  assert.equal(manifests[0]!.entries[0]!.label, "one.png")
  // SAFETY: the host wrote this file in the test above, with its claims as [key, Thread] pairs.
  const { claims, ...left } = JSON.parse(await readFile(join(out, "queue.json"), "utf8")) as { claims: Array<[string, string]> }
  assert.deepEqual(left, { queue: [], copied: { "c-r": "req-1" } }, "nothing left to copy, and the turn copied once")
  assert.ok(claims.length === 1 && claims[0]![1] === "t-c-r", "and which Thread listed its file, kept for the host after this one")
  await assert.rejects(readFile(join(out, "left-by-a-crash")), "a crashed copy's scratch is gone")
})

test("a video's preview is taken by Mako's video helper first, at most 640 on its longer side; a helper that fails falls through", async () => {
  const folder = await mkdtemp(join(scratch, "preview-"))
  const video = join(folder, "clip.mp4")
  await writeFile(video, "not a video")
  const asked: Array<{ video: string; side: number }> = []
  const helper: PosterTaker = async (path, output, side) => {
    asked.push({ video: path, side })
    await writeFile(output, PNG)
    return true
  }
  const made = await previewOf(video, "video/mp4", join(folder, "out"), helper)
  assert.deepEqual(asked, [{ video, side: 640 }])
  assert.ok(made?.endsWith(".jpg"), "the helper's frame is the preview")
  assert.deepEqual(await readFile(made!), PNG)

  let tried = 0
  const fails: PosterTaker = async () => {
    tried++
    throw new Error("no helper here")
  }
  const empty: PosterTaker = async () => {
    tried++
    return true
  }
  const text = join(folder, "notes.txt")
  await writeFile(text, "hello")
  assert.equal(await previewOf(text, "text/plain", join(folder, "out"), fails), undefined, "only a video or a PDF has a preview")
  assert.equal(tried, 0, "and a file that isn't a video never starts the helper")
  // On a Mac no Chromium is tried after FFmpeg, so a video nothing reads has no preview, and quickly.
  if (process.platform === "darwin") {
    assert.equal(await previewOf(video, "video/mp4", join(folder, "fails"), fails), undefined, "a helper that throws fails nothing")
    assert.equal(await previewOf(video, "video/mp4", join(folder, "empty"), empty), undefined, "nor one that says it wrote a frame it didn't")
    assert.equal(tried, 2)
  }
})

test("only the selected shown page version travels, including imported styles, after the source is gone", async () => {
  const root = await mkdtemp(join(scratch, "bundle-"))
  const source = join(root, "source")
  const page = join(source, "report.html")
  const css = join(source, "styles", "color.css")
  await mkdir(join(source, "styles"), { recursive: true })
  await writeFile(page, '<link href="styles/main.css">')
  await writeFile(join(source, "styles", "main.css"), '@import "color.css";')
  await writeFile(join(source, "private.txt"), "never send")
  const conversation = "page"
  let at = NOW
  const media = new TurnMedia(join(root, "media"), () => at++)
  const keep = { keep: true, used: { bytes: 0, files: 0 } }
  const { account, manifests, held } = fakeAccount(keep)
  const artifacts = new RunArtifacts({ media, sources: sources(account, new Map([[conversation, { entries: [prompt()] }]])), scratch: join(root, "out") })
  try {
    await writeFile(css, "body{color:red}")
    const first = await media.show(page, { conversation })
    await writeFile(css, "body{color:blue}")
    const second = await media.show(page, { conversation })
    assert.equal(first.digest, second.digest)
    assert.ok(first.pageDigest && second.pageDigest && first.pageDigest !== second.pageDigest)
    await rm(source, { recursive: true })
    const review = await artifacts.pageBundle(conversation, first.pageDigest, "review")
    assert.ok(review.kind === "review")
    assert.deepEqual(review.files, ["report.html", "styles/color.css", "styles/main.css"])
    assert.equal(held.size, 0)
    assert.equal((await artifacts.pageBundle("other", first.pageDigest, "save")).kind, "unavailable")
    keep.keep = false
    assert.equal((await artifacts.pageBundle(conversation, first.pageDigest, "save")).kind, "off")
    keep.keep = true
    assert.equal(held.size, 0)
    const ordinary = fakeAccount(keep)
    const normal = new RunArtifacts({ media, sources: sources(ordinary.account, new Map([[conversation, { entries: [prompt()] }]])), scratch: join(root, "normal") })
    normal.turnEnded(conversation)
    await normal.settled()
    assert.deepEqual([...ordinary.held.keys()], [first.digest], "turn end still takes just the HTML")
    const start = performance.now()
    for (const digest of [first.pageDigest, first.pageDigest, second.pageDigest]) {
      assert.equal((await artifacts.pageBundle(conversation, digest, "save")).kind, "saved")
    }
    const entries = manifests.map((manifest) => manifest.entries[0]!)
    assert.equal(entries[0]!.sha256, entries[1]!.sha256)
    assert.notEqual(entries[0]!.sha256, entries[2]!.sha256)
    assert.equal(held.size, 4)
    assert.equal(entries[0]!.mime, FOLDER_MIME)
    assert.deepEqual(entries[0]!.files?.map(({ mime }) => mime), ["text/html", "application/octet-stream", "application/octet-stream"])
    assert.equal(entries[0]!.sha256, sha(Buffer.from(folderListing(entries[0]!.files!))))
    assert.ok(!JSON.stringify(manifests).includes(root))
    console.log("Three saves", performance.now() - start, "ms, unique bytes", [...held.values()].reduce((n, b) => n + b.length, 0))
    await writeFile(join(first.file, "..", "styles", "color.css"), "body{color:tan}")
    await rm(join(second.file, "..", "styles", "color.css"))
    for (const digest of [first.pageDigest, second.pageDigest]) assert.equal((await artifacts.pageBundle(conversation, digest, "save")).kind, "unavailable")
    assert.equal(manifests.length, 3)
    await rm(join(root, "media", "pages"), { recursive: true })
    const other = join(root, "other")
    for (const file of entries[0]!.files!) {
      const path = join(other, file.path)
      await mkdir(join(path, ".."), { recursive: true })
      await writeFile(path, held.get(file.sha256)!)
    }
    const restored = new TurnMedia(join(root, "restored"))
    try {
      assert.equal((await restored.show(join(other, "report.html"))).pageDigest, first.pageDigest)
    } finally {
      restored.close()
    }
  } finally {
    media.close()
  }
})

test("two linked HTML pages with the same members keep distinct entry points", async () => {
  const root = await mkdtemp(join(scratch, "linked-"))
  const media = new TurnMedia(join(root, "media"))
  const conversation = "linked"
  const { account, manifests, held } = fakeAccount({ keep: true, used: { bytes: 0, files: 0 } })
  const artifacts = new RunArtifacts({ media, sources: sources(account, new Map([[conversation, { entries: [prompt()] }]])), scratch: join(root, "out") })
  try {
    await writeFile(join(root, "a.html"), '<a href="b.html">B</a>')
    await writeFile(join(root, "b.html"), '<a href="a.html">A</a>')
    for (const name of ["a.html", "b.html"]) {
      const page = await media.show(join(root, name), { conversation })
      assert.ok(page.pageDigest)
      assert.equal((await artifacts.pageBundle(conversation, page.pageDigest, "save")).kind, "saved")
      const entry = manifests.at(-1)!.entries[0]!
      assert.equal(entry.files?.find((member) => member.mime === "text/html")?.path, name)
    }
    assert.equal(held.size, 2)
    assert.notEqual(manifests[0]!.entries[0]!.sha256, manifests[1]!.entries[0]!.sha256)
  } finally {
    media.close()
  }
})
