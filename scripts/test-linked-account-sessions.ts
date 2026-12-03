import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { homePlace, SAVED_HISTORY_READERS, SessionCatalog } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { throughLinks, underRoots } from "@mako/sessions/linked-paths"

/**
 * A session running under one of a harness's accounts names its file through that account's own folder, whose session
 * store is a link to the harness's one (`~/.mako/accounts/claude/work/projects` → `~/.claude/projects`, Codex's
 * `sessions` likewise): the catalog lists it, holds it, sends it, restores it and pages it by that path as by the one
 * it lists it at. Before, a Thread pinned to `work` couldn't move to the cloud: "No session is listed at
 * …/.mako/accounts/claude/work/projects/…". On a Claude Code transcript and a Codex rollout in a fixture home whose
 * account folders link the harnesses' stores, as Mako makes them.
 */

/** A line of a native session's file, as its harness writes one: only what this fixture's lines hold. */
type CodexPayload = { id: string; cwd: string; cli_version: string } | { type: "message"; role: "user" | "assistant"; content: Array<{ type: "input_text" | "output_text"; text: string }> }
type NativeLine = { type: string; timestamp: string; sessionId?: string; version?: string; cwd?: string; uuid?: string; parentUuid?: string; message?: { role: "user"; content: string } | { role: "assistant"; content: Array<{ type: "text"; text: string }> }; payload?: CodexPayload }
const line = (value: NativeLine) => `${JSON.stringify(value)}\n`
const root = await mkdtemp(join(tmpdir(), "mako-linked-accounts-"))
try {
  const home = join(root, "home")
  const claudeId = "4f6c1d2e-0000-4000-8000-0000000000aa"
  const project = join(home, ".claude", "projects", "-work")
  await mkdir(project, { recursive: true })
  const claudePath = join(project, `${claudeId}.jsonl`)
  await writeFile(claudePath,
    line({ type: "user", sessionId: claudeId, version: "2.1.295", cwd: home, uuid: "u1", timestamp: "2026-12-03T02:10:00.000Z", message: { role: "user", content: "Remember HERON." } }) +
    line({ type: "assistant", sessionId: claudeId, version: "2.1.295", cwd: home, uuid: "a1", parentUuid: "u1", timestamp: "2026-12-03T02:10:01.000Z", message: { role: "assistant", content: [{ type: "text", text: "OK" }] } }))
  const codexId = "01a0e74f-b716-77a2-8b46-0000000000bb"
  const dated = join(home, ".codex", "sessions", "2026", "12", "03")
  await mkdir(dated, { recursive: true })
  const codexPath = join(dated, `rollout-2026-12-03T02-10-00-${codexId}.jsonl`)
  const stamp = (type: string, payload: CodexPayload) => line({ timestamp: "2026-12-03T02:10:00.000Z", type, payload })
  await writeFile(codexPath, stamp("session_meta", { id: codexId, cwd: home, cli_version: "0.163.0" }) +
    stamp("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Remember EGRET." }] }) +
    stamp("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] }))
  for (const path of [claudePath, codexPath]) await utimes(path, new Date("2026-12-03T02:10:00Z"), new Date("2026-12-03T02:10:00Z"))

  // The accounts' own folders, each linking its harness's session store, as Mako links them (`shareEntries`).
  const claudeAccount = join(home, ".mako", "accounts", "claude", "work")
  const codexAccount = join(home, ".mako", "accounts", "codex", "work")
  await mkdir(claudeAccount, { recursive: true })
  await mkdir(codexAccount, { recursive: true })
  await symlink(join(home, ".claude", "projects"), join(claudeAccount, "projects"))
  await symlink(join(home, ".codex", "sessions"), join(codexAccount, "sessions"))
  // What each session says its path is, running under `work`.
  const claudeAsNamed = join(claudeAccount, "projects", "-work", `${claudeId}.jsonl`)
  const codexAsNamed = join(codexAccount, "sessions", "2026", "12", "03", `rollout-2026-12-03T02-10-00-${codexId}.jsonl`)

  // The links read through, under the root by its own name though the temporary folder is itself a link on macOS.
  assert.equal(underRoots(claudeAsNamed, [join(home, ".claude", "projects")]), claudePath)
  assert.equal(underRoots(codexAsNamed, [join(home, ".codex", "sessions")]), codexPath)
  assert.equal(underRoots(join(home, "elsewhere", "x.jsonl"), [join(home, ".claude", "projects")]), undefined, "a path under no root")
  assert.equal(throughLinks(join(claudeAccount, "projects", "-gone", "y.jsonl")), join(throughLinks(join(home, ".claude", "projects")), "-gone", "y.jsonl"), "a file not there is named after the folders that are")

  const stores = new NativeStores(false)
  const catalog = new SessionCatalog(SAVED_HISTORY_READERS.map((reader) => reader(stores, homePlace(home))), {
    recordsPath: join(root, "records"), recordsHome: home, cachePath: join(root, "cache.json"),
    readBack: { readers: SAVED_HISTORY_READERS, stores },
  })
  await catalog.scan()
  for (const [listed, named, word] of [[claudePath, claudeAsNamed, "HERON"], [codexPath, codexAsNamed, "EGRET"]] as const) {
    assert.ok(catalog.list().some((ref) => ref.path === listed), `${listed} is listed under its harness's root`)
    assert.ok(!catalog.list().some((ref) => ref.path === named), "and only there: one session, one row")
    const opened = await catalog.open(named, false)
    assert.equal(opened?.ref.path, listed, `${named} opens as the session listed at ${listed}`)
    assert.equal(catalog.stampOf(named), catalog.stampOf(listed), "its stamp is the listed one's")
    const page = await catalog.page(named, undefined, 10)
    assert.ok(page && JSON.stringify(page.entries).includes(word), "a page of it reads the session")
    assert.equal(await catalog.hold(named), true, "the record store takes it by the account's path")
    // A move sends it by the path its binding names. Here the link goes nowhere, so the push fails on the network,
    // never on finding the session.
    const sent = await catalog.sendRecords({ id: "d-1/records", base: "http://127.0.0.1:9/v1/devices/d-1/records", authorization: "Bearer none" }, [named]).then(() => undefined, (error: Error) => error)
    assert.ok(!(sent?.message ?? "").includes("No session is listed"), `a move finds it: ${sent?.message}`)
  }

  // Its harness deletes it: restored from Mako's records by the account's path, where the harness keeps it.
  await rm(claudePath)
  await catalog.scan({ emitChanges: true })
  const restored = await catalog.restoreKept(claudeAsNamed)
  assert.equal(restored.kind, "restored", `restored: ${JSON.stringify(restored)}`)
  assert.equal(restored.kind === "restored" && restored.path, claudePath, "written where the harness's store keeps it")
  assert.deepEqual(await catalog.restoreKept(claudeAsNamed), { kind: "present", path: claudePath }, "asked again by the account's path, nothing is written")
  await catalog.stop()
  console.log("Linked account sessions: a Claude Code transcript and a Codex rollout named through an account's linked store are opened, paged, held, sent and restored as the sessions the catalog lists")
} finally {
  await rm(root, { recursive: true, force: true })
}
