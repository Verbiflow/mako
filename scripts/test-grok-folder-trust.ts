import "./lib/scratch-git.mjs"
// Mako's reading of Grok's folder trust (`GROK_FOLDER_TRUST`), against real repositories and worktrees in a scratch
// home: what it asks about, what a grant writes, and that a trust Grok honours (a worktree of a trusted repository, a
// Fin's folder of several repositories of a trusted project) asks nothing.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse as parseToml } from "smol-toml"
import { GROK_FOLDER_TRUST, GROK_TRUST_TITLE } from "@mako/host/harnesses/grok/folder-trust"
import { grokTrustsProject } from "@mako/host/harnesses/grok/permission-policy"
import { acpAnswer } from "@mako/host/harnesses/acp-decoder"
import { folderTrustStep } from "@mako/host/harnesses/folder-trust-step"
import type { ProjectTrust } from "@mako/host/harnesses/host"
import { removeScratch } from "./lib/scratch-processes.mjs"

const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-grok-folder-trust-")))
try {
  const home = join(root, "home")
  const grok = join(home, ".grok")
  mkdirSync(grok, { recursive: true })
  const env = { HOME: home }
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" })
  const repository = (path: string) => {
    mkdirSync(path, { recursive: true })
    git(path, "init", "-q")
    writeFileSync(join(path, "AGENTS.md"), "rules\n")
    git(path, "add", ".")
    git(path, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "t")
  }
  const project = join(root, "work", "app")
  repository(project)
  mkdirSync(join(project, "sub"))

  // A first start in an untrusted repository asks, from a subfolder too, about the repository's root.
  const first = GROK_FOLDER_TRUST.standing(join(project, "sub"), env)
  assert.equal(first.kind, "untrusted")
  assert.ok(first.kind === "untrusted")
  assert.deepEqual(first.folders, [project])
  assert.equal(first.ask.request.title, GROK_TRUST_TITLE)
  assert.ok(first.ask.request.detail?.includes("this conversation starts once you answer"), "the card says nothing runs until it's answered")
  assert.ok(GROK_FOLDER_TRUST.granted(acpAnswer(first.ask, { kind: "choice", optionId: "trust" })))
  assert.ok(!GROK_FOLDER_TRUST.granted(acpAnswer(first.ask, { kind: "choice", optionId: "reject" })))
  assert.ok(!GROK_FOLDER_TRUST.granted(acpAnswer(first.ask, { kind: "choice", optionId: null })), "a card closed unanswered trusts nothing")

  // On a cloud machine the card says where its settings run and that the answer is kept for every cloud Thread of it.
  const cloud = GROK_FOLDER_TRUST.standing(join(project, "sub"), env, "cloud")
  assert.ok(cloud.kind === "untrusted" && cloud.ask.request.detail?.includes("its cloud machine") && cloud.ask.request.detail.includes("the next one asks again"), "a cloud card names its machine and what a decline means")
  // The person hasn't trusted it yet, whatever it holds: what a Mac sends the account (`ProjectTrust`).
  assert.equal(GROK_FOLDER_TRUST.trusts(join(project, "sub"), env), false)

  // What a new session's trust comes to, by where it starts and what the person's account keeps (`ProjectTrust`).
  const account = (cloud: boolean, trusted: boolean | undefined): ProjectTrust & { asked: string[] } => {
    const asked: string[] = []
    return { cloud, asked, trusted: async (_folder, harness) => (asked.push(harness), trusted), keep: () => undefined }
  }
  const step = (kept: ProjectTrust | undefined, unattended: boolean) => folderTrustStep(GROK_FOLDER_TRUST, { cwd: join(project, "sub"), env, harness: "grok", unattended, ...kept && { kept } })
  assert.deepEqual(await step(undefined, true), { kind: "none" }, "a host nobody answers, with no account, asks nothing")
  const carried = account(true, true)
  assert.deepEqual(await step(carried, true), { kind: "grant", folders: [project], from: "account" }, "a cloud machine takes the trust the person gave on any device")
  assert.deepEqual(carried.asked, ["grok"])
  const unknown = await step(account(true, undefined), true)
  assert.ok(unknown.kind === "ask" && unknown.ask.request.detail?.includes("its cloud machine"), "never trusted, a cloud machine asks the person on their devices")
  const declined = await step(account(true, false), true)
  assert.equal(declined.kind, "ask", "a decline isn't kept: the next cloud Thread asks again")
  const mac = await step(account(false, undefined), false)
  assert.ok(mac.kind === "ask" && !mac.ask.request.detail?.includes("cloud machine"), "a Mac asks in its own words")

  // A grant keeps what Grok wrote, and writes the folder as Grok does.
  writeFileSync(join(grok, "trusted_folders.toml"), `[folders."/elsewhere"]\ntrusted = true\nnote = "kept"\n`)
  await GROK_FOLDER_TRUST.grant(first.folders, env)
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(readFileSync(join(grok, "trusted_folders.toml"), "utf8")))), { folders: { "/elsewhere": { trusted: true, note: "kept" }, [project]: { trusted: true } } })
  assert.equal(GROK_FOLDER_TRUST.standing(join(project, "sub"), env).kind, "trusted")
  assert.equal(GROK_FOLDER_TRUST.trusts(join(project, "sub"), env), true, "trusted, the folder is the person's trust to keep in the account")
  assert.deepEqual(await step(account(true, undefined), true), { kind: "none" }, "a folder Grok trusts asks nothing and reads nothing")
  assert.ok(grokTrustsProject({ cwd: project, home, grokHome: grok }))

  // A Fin's worktree of it, which Grok trusts by its main checkout (grok inspect on 1.0.100), asks nothing.
  const worktree = join(home, ".mako", "worktrees", "app-1", "fin")
  git(project, "worktree", "add", "-q", "-b", "fin", worktree)
  assert.equal(GROK_FOLDER_TRUST.standing(worktree, env).kind, "trusted")
  assert.ok(grokTrustsProject({ cwd: worktree, home, grokHome: grok }), "Grok applies a trusted repository's settings in its worktrees, so Mako reads them too")

  // An untrusted repository's worktree asks about, and grants, its main checkout, which covers every worktree of it.
  const other = join(root, "work", "other")
  repository(other)
  const otherWorktree = join(home, ".mako", "worktrees", "other-1", "fin")
  git(other, "worktree", "add", "-q", "-b", "fin", otherWorktree)
  const asked = GROK_FOLDER_TRUST.standing(otherWorktree, env)
  assert.ok(asked.kind === "untrusted")
  assert.deepEqual(asked.folders, [other])

  // A Fin's folder of several repositories, each a worktree of a repository in one project folder.
  const folder = join(root, "multi")
  repository(join(folder, "one"))
  repository(join(folder, "two"))
  const copy = join(home, ".mako", "worktrees", "multi-1", "fin")
  mkdirSync(copy, { recursive: true })
  git(join(folder, "one"), "worktree", "add", "-q", "-b", "fin", join(copy, "one"))
  git(join(folder, "two"), "worktree", "add", "-q", "-b", "fin", join(copy, "two"))
  assert.equal(GROK_FOLDER_TRUST.standing(copy, env).kind, "trusted", "a folder with nothing of its own Grok would skip asks nothing, as Grok asks nothing")
  // The project folder's own instructions, which Mako carries into a Fin's copy of it.
  writeFileSync(join(folder, "AGENTS.md"), "project rules\n")
  writeFileSync(join(copy, "AGENTS.md"), "project rules\n")
  const untrustedCopy = GROK_FOLDER_TRUST.standing(copy, env)
  assert.ok(untrustedCopy.kind === "untrusted")
  assert.deepEqual(untrustedCopy.folders, [folder, copy], "trusting it trusts the project folder too, so the next Fin's copy asks nothing")
  assert.ok(untrustedCopy.ask.request.detail?.includes("multi's own instructions") || untrustedCopy.ask.request.detail?.includes(folder))
  await GROK_FOLDER_TRUST.grant([folder], env)
  const inherited = GROK_FOLDER_TRUST.standing(copy, env)
  assert.deepEqual(inherited, { kind: "inherited", folders: [copy] }, "a copy of a trusted project folder is granted without asking")
  await GROK_FOLDER_TRUST.grant(inherited.kind === "inherited" ? inherited.folders : [], env)
  assert.equal(GROK_FOLDER_TRUST.standing(copy, env).kind, "trusted")

  // A plain folder is asked about by itself.
  const plain = join(root, "plain")
  mkdirSync(plain)
  assert.equal(GROK_FOLDER_TRUST.standing(plain, env).kind, "trusted", "an empty folder asks nothing")
  writeFileSync(join(plain, ".mcp.json"), "{}")
  const plainStanding = GROK_FOLDER_TRUST.standing(plain, env)
  assert.ok(plainStanding.kind === "untrusted")
  assert.deepEqual(plainStanding.folders, [plain])

  // GROK_HOME is where Grok reads trust when it's set.
  const elsewhere = join(root, "grok-home")
  await GROK_FOLDER_TRUST.grant([plain], { HOME: home, GROK_HOME: elsewhere })
  assert.equal(GROK_FOLDER_TRUST.standing(plain, { HOME: home, GROK_HOME: elsewhere }).kind, "trusted")
  assert.equal(GROK_FOLDER_TRUST.standing(plain, env).kind, "untrusted")
  console.log("Grok folder trust: asks before an untrusted start, grants the main checkout or project folder, and asks nothing where Grok already trusts")
} finally {
  await removeScratch(root)
}
