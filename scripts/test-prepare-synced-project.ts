import { dirtyCheckout, init, linkedProject, localGit, source } from "./lib/synced-project.js"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git, type RunOptions } from "@mako/git"
import { PROJECT_GITHUB_VERIFICATION_REQUIRED, PROJECT_SIGNER_UNLISTED } from "@mako/host/contracts/synced-project"
import type { SignerWait } from "@mako/host/conversations/recent-projects"
import { UnlistedProjectSigner, projectSpace } from "@mako/host/base/project-clone"
import { withHostClient } from "@mako/host/base/host-client"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { ProjectSync } from "@mako/host/conversations/project-sync"
import { PlacedCheckouts } from "@mako/host/conversations/placed-checkouts"
import { prepareSyncedProject, projectHere, projectOrigins } from "@mako/host/conversations/synced-project"

const root = realpathSync(mkdtempSync(join(tmpdir(), "prepare-project-")))
const request = { source, folder: String.raw`C:\Users\someone\suite` }
const owner = join(root, "published")
const device = async () => "desktop"
const api = "https://github.com/example/api"
const web = "https://github.com/example/web"
const repositories = [{ path: "api", remote: api }, { path: "apps/web", remote: web }]
const review = { device: "desktop", github: true, repositories }

// Only file transport to scratch repositories. Inspect the production invocation before substituting the URL.
class FixtureGit extends Git {
  calls = 0
  remote: string[] = []
  copies = 0
  afterClone?: () => void
  failure?: string
  override async run(options: RunOptions) {
    this.calls++
    if (options.args[0] !== "clone") return super.run(options)
    const from = options.args.at(-2)!
    const path = options.args.at(-1)!
    const row = repositories.find(member => member.remote === from)
    if (options.signal) {
      assert.ok(options.background)
      assert.ok(options.args.includes("--template=") && options.args.includes("--no-checkout"))
      assert.equal(options.env?.GIT_TERMINAL_PROMPT, "0")
      assert.equal(options.env?.GIT_CONFIG_GLOBAL, undefined)
      assert.equal(options.env?.GIT_CONFIG_PARAMETERS, undefined)
      assert.equal(options.env?.GIT_ASKPASS, undefined)
      assert.equal(options.env?.GIT_CONFIG_NOSYSTEM, "1")
      assert.equal(options.env?.GIT_ALLOW_PROTOCOL, row ? "https" : "file")
      if (process.platform === "win32") assert.ok(options.args.includes("--config=core.longpaths=true"))
    }
    if (!row) {
      assert.ok(from.startsWith(root))
      this.copies++
      return super.run(options)
    }
    this.remote.push(from)
    if (this.failure) throw new Error(this.failure)
    const result = await super.run({ ...options, args: [...options.args.slice(0, -2), join(owner, row.path), path],
      env: { ...options.env, GIT_ALLOW_PROTOCOL: "file" } })
    localGit(path, "remote", "set-url", "origin", from)
    this.afterClone?.()
    return result
  }
}
const git = new FixtureGit()

try {
  const known = Array.from({ length: 128 }, (_, i) => {
    const folder = join(root, "empty-" + i)
    mkdirSync(folder)
    return folder
  })
  for (const row of repositories) {
    const local = init(owner, row.path, row.path.split("/").at(-1))
    writeFileSync(join(local, "tracked"), row.path)
    localGit(local, "add", "tracked")
    localGit(local, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-qm", "tracked")
  }
  const read = async () => repositories
  assert.deepEqual(await projectOrigins(git, owner), repositories)
  let account = source.account
  let enrollment = "desktop"
  const grants: string[] = []
  let unlisted: string | undefined
  let missingProof = false
  let switched = false
  let liveId: string | undefined = "123"
  const desktop = {
    accountId: () => account, deviceId: async () => enrollment,
    desktopGitRead: async (input: { remote: string; folder: string; signal?: AbortSignal; confirm?(id: string): boolean }) => {
      if (!liveId || !input.confirm?.(liveId)) return false
      if (unlisted === input.remote) throw new UnlistedProjectSigner(liveId, () => !unlisted, missingProof)
      assert.ok(input.signal)
      grants.push(input.remote)
      if (switched) liveId = "456"
      const row = repositories.find(member => member.remote === input.remote)!
      localGit(root, "clone", "-q", join(owner, row.path), input.folder)
      localGit(input.folder, "remote", "set-url", "origin", input.remote)
      return true
    },
  }
  const placements = (name: string, folders = known) => new PlacedCheckouts({ git, projects: join(root, name), known: () => folders, desktop: () => desktop })
  const approved = async (preview: typeof review) => {
    assert.deepEqual(preview, review)
    return { githubId: "123" }
  }
  const prepare = (held: PlacedCheckouts, signal?: AbortSignal) => prepareSyncedProject(git, held, request, device, read, approved, signal)
  const held = placements("managed")
  // A peer may have mistaken the repositories inside Home for a multi-repository project.
  for (const folder of ["/Users/someone", "D:\\Users\\someone", "/home/someone"]) {
    const home = { ...request, folder }
    assert.equal(await prepareSyncedProject(git, held, home, device, read, approved), undefined)
    await assert.rejects(projectHere(git, held, home, review, device, read), /original device/)
  }
  assert.deepEqual(git.remote, [])
  assert.deepEqual(grants, [])
  const swapped = [{ ...repositories[0]!, path: "Apps/one" }, { ...repositories[1]!, path: "apps/two" }]
  assert.equal(await prepareSyncedProject(git, held, request, device, async () => swapped, async () => ({ githubId: "123" })), undefined)
  assert.equal(await prepare(placements("bounded", Array.from({ length: 1_025 }, (_, at) => join(root, "absent-" + at)))), undefined)
  assert.ok(!existsSync(join(root, "bounded")))
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(projectSpace(root, Number.MAX_SAFE_INTEGER), /enough space/)
  assert.equal(await prepare(held, controller.signal), undefined)
  assert.equal(await withHostClient("gateway:desktop:peer", () => prepare(held)), undefined)
  assert.equal(await prepareSyncedProject(git, held, request, device, read, async () => false), undefined)
  assert.equal(await prepareSyncedProject(git, held, request, device, async () => undefined, approved), undefined)
  assert.deepEqual(git.remote, [])
  assert.deepEqual(grants, [])
  assert.ok(!existsSync(join(root, "managed")))

  const expected = { folder: join(root, "managed", "suite-2"), repositories }
  mkdirSync(join(root, "managed", "suite"), { recursive: true })
  git.calls = 0
  const began = performance.now()
  assert.deepEqual(await Promise.all([prepare(held), prepare(held)]), [expected, expected])
  console.log("Cold duplicate preparation", { ms: Math.round(performance.now() - began), calls: git.calls, clones: git.remote.length })
  assert.deepEqual(git.remote, [api, web])
  for (const row of repositories) assert.equal(readFileSync(join(expected.folder, row.path, "tracked"), "utf8"), row.path)
  const keep = dirtyCheckout(join(expected.folder, "apps/web"))
  git.calls = 0
  const warm = performance.now()
  assert.deepEqual(await prepare(placements("managed")), expected)
  console.log("Restart reuse", { ms: Math.round(performance.now() - warm), calls: git.calls })
  assert.ok(git.calls < 15)
  assert.deepEqual(await projectHere(git, held, request, review, device, read), { folder: expected.folder })
  assert.deepEqual(git.remote, [api, web])
  keep()
  const first = join(expected.folder, "api")
  localGit(first, "remote", "set-url", "origin", "https://github.com/example/other")
  localGit(first, "config", "url." + api + ".insteadOf", "https://github.com/example/other")
  assert.equal(await prepare(held), undefined, "a local rewrite cannot turn an unrelated repository into an approved one")
  assert.deepEqual(git.remote, [api, web])

  const partial = join(root, "partial")
  const untouched = dirtyCheckout(init(partial, "api"))
  git.remote.length = 0
  const fresh = await prepare(placements("missing", [partial]))
  assert.ok(fresh)
  assert.equal(git.copies, 1)
  assert.deepEqual(git.remote, [web])
  assert.ok(!existsSync(join(partial, "apps")))
  assert.ok(!existsSync(join(fresh.folder, "api", "new")))
  untouched()

  for (const stop of ["abort", "device", "account", "approval", "owner"]) {
    const abort = new AbortController()
    git.remote.length = 0
    let current = true
    git.afterClone = () => {
      if (stop === "abort") abort.abort()
      if (stop === "account") account = "other"
      if (stop === "device") enrollment = "other"
      current = false
    }
    const latest = async () => !current && stop === "owner" ? repositories.slice(0, 1) : repositories
    const found = await prepareSyncedProject(git, placements(stop, []), request, device, latest, async () => current || stop !== "approval" ? { githubId: "123" } : false, abort.signal)
    assert.equal(found, undefined)
    assert.deepEqual(readdirSync(join(root, stop)), [])
    assert.deepEqual(git.remote, stop === "owner" ? [api, web] : [api])
    assert.deepEqual(grants, [])
    account = source.account
    enrollment = "desktop"
  }
  git.afterClone = undefined
  const changed = placements("missing-member", [])
  const incomplete = async () => {
    const pending = readdirSync(join(root, "missing-member"), { withFileTypes: true }).find(row => row.name.startsWith(".cloning-"))
    if (pending) localGit(join(root, "missing-member", pending.name, "project/api"), "symbolic-ref", "HEAD", "refs/heads/unborn")
    return repositories
  }
  mkdirSync(join(root, "missing-member"))
  assert.equal(await prepareSyncedProject(git, changed, request, device, incomplete, approved), undefined)
  assert.deepEqual(readdirSync(join(root, "missing-member")), [])
  git.failure = "no space left"
  assert.equal(await prepare(placements("no-space", [])), undefined)
  assert.deepEqual(grants, [])
  git.failure = "access denied"
  const blocked = placements("blocked", [])
  const waits: SignerWait[] = []
  const wait = (missing: SignerWait) => waits.push(missing)
  missingProof = true
  unlisted = web
  assert.equal(await prepareSyncedProject(git, blocked, request, device, read, approved, undefined, { wait }), undefined)
  assert.equal(waits.length, 0, "a completed first slot can never request another checkout")
  assert.deepEqual(grants, [api])
  assert.deepEqual(readdirSync(join(root, "blocked")), [])
  grants.length = 0
  unlisted = api
  await assert.rejects(projectHere(git, blocked, request, review, device, read), { message: PROJECT_GITHUB_VERIFICATION_REQUIRED })
  missingProof = false
  await assert.rejects(projectHere(git, blocked, request, review, device, read), { message: PROJECT_SIGNER_UNLISTED })
  assert.equal(await prepareSyncedProject(git, blocked, request, device, read, approved, undefined, { wait }), undefined)
  assert.equal(waits.length, 1)
  const resume = waits[0]!
  assert.equal(resume.eligible(), false)
  assert.deepEqual(resume.preview, review)
  assert.deepEqual(readdirSync(join(root, "blocked")), [])
  unlisted = undefined
  git.remote.length = 0
  assert.equal(await prepareSyncedProject(git, blocked, request, device, async () => repositories.slice(1), approved, undefined, { resume }), undefined)
  assert.equal(await prepareSyncedProject(git, blocked, request, device, read, async () => false, undefined, { resume }), undefined)
  assert.deepEqual(git.remote, [], "changed repository set or policy stops before Git")
  liveId = "456"
  assert.equal(await prepareSyncedProject(git, blocked, request, device, read, async () => ({ githubId: null }), undefined, { resume }), undefined)
  assert.deepEqual(grants, [], "a changed live identity cannot spend the earlier approval")
  liveId = "123"
  assert.ok(await prepare(placements("private", [])))
  assert.deepEqual(grants, [api, web])
  // No prior Open here on this enrollment. The scheduler receives an exact, live owner
  // response. A foreground preview, a disabled project or an older owner cannot trigger it.
  const home = join(root, "paired")
  const links = new ProjectLinks(home)
  const scope = { account, device: enrollment, roots: [{ device: source.device, folder: request.folder }] }
  let linkedId: string | undefined
  let offered = false
  const prepared: string[] = []
  const sync = new ProjectSync({
    git, destination: device, current: async () => true, folders: () => [], watch: () => () => {},
    // SAFETY: this fixture supplies just the signed-in fields used by the project host.
    account: () => ({ status: "signed-in", connection: "connected", account: { id: account, githubId: linkedId },
      device: { id: enrollment } }) as never,
    read: async (_, mode) => mode === "sync" && offered ? { sync: repositories } : undefined,
    changed: id => prepared.push(id),
  }, links, placements(join("paired", "projects"), []))
  try {
    const background = () => sync.prepare(request, { current: () => true, signal: new AbortController().signal })
    git.remote.length = 0
    grants.length = 0
    assert.equal(await background(), undefined)
    offered = true
    assert.equal(await sync.prepare(request), undefined)
    await sync.setting(scope, false)
    await assert.rejects(background(), /sync stopped/)
    assert.deepEqual(git.remote, [])
    await sync.setting(scope, true)
    liveId = undefined
    assert.equal(await background(), undefined, "no linked identity for a private repository")
    assert.deepEqual(grants, [])
    assert.deepEqual(git.remote, [api])
    liveId = "123"
    switched = true
    assert.equal(await background(), undefined, "a linked account switch between slots cannot combine checkouts")
    assert.deepEqual(grants, [api])
    assert.deepEqual(readdirSync(join(home, "projects")), [])
    grants.length = 0
    switched = false
    liveId = "123"
    linkedId = "456"
    assert.equal(await background(), undefined, "a stale identity cannot spend the current link")
    assert.deepEqual(grants, [])
    linkedId = liveId
    const normal = sync.desktop.read
    let responses = 0
    let retries = 0
    sync.desktop.read = async (...args) => ++responses === 1 ? normal(...args) : { publicationPending: true }
    assert.equal(await sync.prepare(request, { current: () => true, signal: new AbortController().signal, retry: () => { retries++ } }), undefined)
    assert.equal(responses, 2)
    assert.equal(retries, 0, "losing publication after the clone cannot request another checkout")
    assert.deepEqual(grants, [api, web])
    assert.deepEqual(readdirSync(join(home, "projects")), [])
    grants.length = 0
    sync.desktop.read = normal
    const ready = await background()
    assert.ok(ready)
    assert.deepEqual(grants, [api, web])
    assert.deepEqual(prepared, [source.conversation])
    assert.equal(await links.approved(request, review, linkedId), false, "automatic setup writes no manual approval")
    const edit = dirtyCheckout(join(ready, "api"))
    git.remote.length = 0
    assert.equal(await background(), ready)
    assert.deepEqual(git.remote, [])
    assert.deepEqual(grants, [api, web])
    edit()
  } finally {
    sync.close()
  }

  const { linked, main, keep: keepLinked } = linkedProject(root)
  const standalone = await projectOrigins(git, linked)
  const engine = await prepareSyncedProject(git, placements("simulator", [linked]), { source, folder: linked },
    device, async () => standalone, async () => false)
  assert.deepEqual(engine, { folder: main, repositories: standalone })
  keepLinked()
  console.log("PASS: paired desktop checkout preparation, cancellation, exact reuse and withdrawal")
} finally {
  await git.close()
  rmSync(root, { recursive: true, force: true })
}
