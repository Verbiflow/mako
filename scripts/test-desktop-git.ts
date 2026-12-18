import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { Git, type RunOptions } from "@mako/git"
import { newKeyPair, softwareSigner } from "@mako/protocol/device-trust"
import { DesktopGitReadSchema, signDesktopGit, type DesktopGitGrant, type DesktopGitScope } from "@mako/protocol/desktop-git"
import { resolveExecutable } from "@mako/host/base/executable"
import { UnlistedProjectSigner } from "@mako/host/base/project-clone"
import { desktopGitRead, type DesktopGitInput } from "@mako/host/usage/desktop-git"

test("an approved desktop clone uses only its temporary Git environment", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mako-desktop-read-"))
  const original = { ...process.env }
  t.after(async () => {
    process.env = original
    await rm(root, { recursive: true, force: true })
  })
  const real = resolveExecutable("git")
  assert.ok(real)
  const git = (...args: string[]) => execFileSync(real, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
  const global = join(root, "config")
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: global, HOME: root, GIT_CONFIG_NOSYSTEM: "1" })
  git("config", "--global", "user.name", "Local author")
  git("config", "--global", "user.email", "local@example.com")
  git("config", "--global", "credential.helper", "untouched")
  git("init", "-qb", "main", "source")
  git("-C", "source", "commit", "--allow-empty", "-qm", "Original")
  const before = await readFile(global, "utf8")
  // Keep the real Git process on every platform. Redirect just this clone to disposable objects
  // after checking the environment, so the test needs neither a Unix shell nor network access.
  const run = Git.prototype.run
  const remote = "https://github.com/acme/shop.git"
  const localUrl = pathToFileURL(join(root, "source")).href
  t.mock.method(Git.prototype, "run", function (this: Git, options: RunOptions) {
    const env = { ...this.environment(), ...options.env }
    assert.ok(!env.GIT_CONFIG_GLOBAL && !env.GIT_CONFIG_PARAMETERS)
    if (!options.args.includes("clone")) {
      assert.ok(!env.MAKO_GIT_HEADER)
      assert.equal(env.GIT_ALLOW_PROTOCOL, "file")
      return run.call(this, options)
    }
    assert.ok(env.MAKO_GIT_HEADER)
    assert.equal(env.GIT_ALLOW_PROTOCOL, "https")
    assert.equal(options.args.at(-2), remote)
    assert.ok(options.args.includes("--config-env=http." + remote + ".extraHeader=MAKO_GIT_HEADER"))
    if (options.args.at(-1) === join(root, "too-long")) throw new Error("fatal: private details: Filename too long")
    return run.call(this, {
      ...options,
      args: ["-c", "url." + localUrl + ".insteadOf=" + remote, ...options.args],
      env: { ...options.env, GIT_ALLOW_PROTOCOL: "file" },
    })
  })
  const folder = join(root, "new")
  const input: DesktopGitInput = { account: "one", device: "desktop", operation: "clone", folder, remote: "git@github.com:Acme/Shop.git" }
  const key = await softwareSigner(await newKeyPair())
  const token = randomUUID()
  let revoked = 0, asks = 0, active = true
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.github.com/installation/token")
    assert.equal(init.method, "DELETE")
    revoked++
    return new Response(null, { status: 204 })
  })
  const access = {
    current: async () => active,
    identity: async () => { asks++; return "1001" },
    sign: (scope: DesktopGitScope) => signDesktopGit(scope, "https://gateway.example", key, Date.now()),
    spend: async ({ account, device, repository, githubId, nonce }: DesktopGitGrant) => DesktopGitReadSchema.parse({
      v: 1, account, device, repository, githubId, nonce, permissions: { contents: "read", metadata: "read" },
      expiresAt: new Date(Date.now() + 3600000).toISOString(), token,
    }),
  }
  const withUser = new URL("https://github.com/acme/shop")
  withUser.username = "someone"
  for (const remote of ["local", "https://example.com/acme/shop", withUser.href, "https://github.com/acme/..", "https://github.com/acme/shop?other"]) {
    assert.equal(await desktopGitRead({ ...input, remote }, access), false)
  }
  assert.equal(await desktopGitRead({ ...input, operation: "fetch", commit: "a".repeat(40) }, access), false)
  assert.equal(asks, 0)
  assert.equal(await desktopGitRead(input, { ...access, identity: async () => undefined }), false)
  assert.equal(await desktopGitRead(input, { ...access, sign: async () => undefined }), false)
  const missing = new UnlistedProjectSigner("1001", () => false)
  const project = { ...input, confirm: () => true }
  await assert.rejects(desktopGitRead(project, { ...access, sign: async () => { throw missing } }), error => error === missing)
  assert.equal(await desktopGitRead(project, { ...access, sign: async () => undefined }), false)
  assert.equal(await desktopGitRead(project, { ...access, spend: async () => { throw missing } }), false, "no retry after spend")
  assert.equal(existsSync(folder), false)
  let signed = false
  assert.equal(await desktopGitRead({ ...input, confirm: id => id === "1002" }, {
    ...access, sign: async () => { signed = true; return undefined },
  }), false)
  assert.equal(signed, false, "a stale project identity stops before signing")
  let spent = false
  assert.equal(await desktopGitRead(input, {
    ...access,
    sign: async scope => {
      const signed = await access.sign(scope)
      active = false
      return signed
    },
    spend: async () => { spent = true; return undefined },
  }), false)
  assert.equal(spent, false, "a withdrawn project cannot spend an approval after signing")
  active = true
  assert.equal(await desktopGitRead(input, { ...access, spend: async () => undefined }), false)
  assert.equal(existsSync(folder), false)
  assert.equal(await desktopGitRead(input, { ...access, spend: async (grant) => DesktopGitReadSchema.safeParse({ ...await access.spend(grant), permissions: { contents: "write" } }).data }), false)
  assert.equal(await desktopGitRead(input, { ...access, spend: async (grant) => ({ ...await access.spend(grant), githubId: "1002" }) }), false)
  assert.equal(await desktopGitRead(input, { ...access, spend: async (grant) => { active = false; return access.spend(grant) } }), false)
  assert.equal(existsSync(folder), false)
  active = true
  let checks = 0
  assert.equal(await desktopGitRead(input, { ...access, identity: async () => ++checks === 1 ? "1001" : "1002" }), false)
  assert.equal(existsSync(folder), false, "discard a clone if identity changed during Git")
  const tooLong = join(root, "too-long")
  await assert.rejects(desktopGitRead({ ...input, folder: tooLong }, access), (error: Error) =>
    error.message.startsWith("A file path is too long") && !error.message.includes("private details"))
  assert.equal(existsSync(tooLong), false)
  assert.equal(await desktopGitRead(input, access), true)
  assert.equal(revoked, 4)
  const enrolled = join(root, "enrolled")
  const local = { id: key.id, device: input.device, name: "Desktop", posture: "file" as const, spki: key.spki }
  const sign = async (scope: DesktopGitScope) => ({ grant: await access.sign(scope), key: local })
  let dispatched = 0
  const checkout = { ...access, sign, spend: async (grant: DesktopGitGrant, record?: { id: string }) => {
    assert.equal(record, local)
    dispatched++
    return access.spend(grant)
  } }
  assert.equal(await desktopGitRead({ ...input, folder: enrolled }, checkout), false, "ordinary desktop reads cannot use an unlisted key")
  assert.equal(await desktopGitRead({ ...project, folder: enrolled }, {
    ...checkout, sign: async scope => sign({ ...scope, repository: "acme/other" }),
  }), false)
  assert.equal(dispatched, 0)
  const stale = await access.sign({ account: input.account, device: input.device, githubId: "1001", repository: "acme/shop" })
  assert.equal(await desktopGitRead({ ...project, folder: enrolled }, { ...checkout, spend: () => access.spend(stale) }), false)
  assert.equal(existsSync(enrolled), false, "a different request's reply cannot populate the project")
  assert.ok(await desktopGitRead({ ...project, folder: enrolled }, checkout))
  assert.equal(dispatched, 1)
  assert.equal(revoked, 5)
  const background = join(root, "background")
  assert.equal(await desktopGitRead({ ...input, folder: background, signal: new AbortController().signal }, access), true)
  assert.equal(revoked, 6, "an automatic read also releases its temporary grant")
  assert.equal(await desktopGitRead(input, access), false, "no reuse of an existing folder")
  assert.equal(git("-C", folder, "rev-parse", "HEAD"), git("-C", "source", "rev-parse", "HEAD"))
  assert.equal(git("-C", folder, "remote", "get-url", "origin"), "https://github.com/acme/shop.git")
  assert.equal(git("-C", folder, "config", "user.name"), "Local author")
  assert.equal(await readFile(global, "utf8"), before)
  const config = await readFile(join(folder, ".git", "config"), "utf8")
  assert.ok(!config.includes(token) && !/credential|extraheader|user\s*\]/i.test(config))
})
