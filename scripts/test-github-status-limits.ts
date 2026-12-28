import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse as parseYaml } from "yaml"
import { z } from "zod"
import { Git } from "@mako/git"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { pullSetupReason } from "@mako/host/contracts/git-actions"
import { compactToolLists } from "@mako/host/tools/compact-schema"
import { HostStopping } from "@mako/host/base/host-stopping"
import { githubStatus } from "@mako/host/git/github"
import { pullRequestTools, registerPullRequestTools } from "@mako/host/git/pull-request-tools"

// Actual status/open MCP handlers with a valid origin. gh and push's destination are strictly local fixtures.
const root = await mkdtemp(join(tmpdir(), "mako-github-limit-")), repo = join(root, "repo"), origin = join(root, "origin.git")
const state = join(root, "mode"), calls = join(root, "calls"), binary = join(root, "gh-fixture")
const previous = process.env.GH_PATH
const git = new Git()
const host = new HostStopping()
const server = new McpServer({ name: "fixture", version: "1" })
const client = new Client({ name: "fixture-client", version: "1" })
try {
  await mkdir(repo)
  execFileSync("git", ["init", "-q", "-b", "fix", repo])
  execFileSync("git", ["init", "-q", "--bare", origin])
  const run = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
  run("config", "user.name", "Fixture"); run("config", "user.email", "fixture@example.invalid")
  await writeFile(join(repo, "README"), "Fixture\n"); run("add", "README"); run("commit", "-qm", "Fixture")
  run("remote", "add", "origin", "https://github.com/fixture/project.git")
  run("remote", "set-url", "--push", "origin", origin)
  await writeFile(state, "repo")
  await writeFile(binary, `#!${process.execPath}\nimport{readFileSync,appendFileSync}from'node:fs';\nconst a=process.argv.slice(2), mode=readFileSync(${JSON.stringify(state)},'utf8');\nappendFileSync(${JSON.stringify(calls)},a[0]+' '+(a[1]||'')+'\\n');\nconst fail=()=>{if(a.includes('--include'))process.stdout.write('HTTP/2.0 403 Forbidden\\nRetry-After: 180\\n\\n{}');process.stderr.write('HTTP 403: You have exceeded a secondary rate limit. DO-NOT-SHOW-FIXTURE-DETAIL');process.exit(1)};\nif(a[0]==='--version')console.log('gh fixture');\nelse if(a[0]==='api'&&a[1]==='user'){if(mode==='user')fail();if(mode==='down'){process.stderr.write('HTTP 502: Bad Gateway (https://api.github.com/user)');process.exit(1)}if(mode==='out'){process.stderr.write('To get started with GitHub CLI, please run:  gh auth login');process.exit(4)}if(mode==='locked'){if(a.includes('--include'))process.stdout.write('HTTP/2.0 401 Unauthorized\\n\\n{\\"message\\":\\"Requires authentication\\"}');process.stderr.write('gh: Requires authentication (HTTP 401)');process.exit(1)}if(mode==='refused'){if(a.includes('--include'))process.stdout.write('HTTP/2.0 401 Unauthorized\\n\\n{\\"message\\":\\"Bad credentials\\"}');process.stderr.write('gh: Bad credentials (HTTP 401)');process.exit(1)}if(a.includes('--include'))process.stdout.write('HTTP/2.0 200 OK\\n\\n');console.log('{"login":"fixture","id":7}')}\nelse if((a[0]==='api'&&a[1]==='repos/{owner}/{repo}')){if(mode==='remote'){process.stderr.write('no git remotes found');process.exit(1)}if(mode!=='pull')fail();console.log('{"html_url":"https://github.com/fixture/project","full_name":"fixture/project","default_branch":"main"}')}else if(a[0]==='api'&&a[1]==='graphql')fail();else process.exit(1);\n`, { mode: 0o700 })
  process.env.GH_PATH = binary
  const tools = pullRequestTools({ git, place: async () => ({ folder: repo, repositories: [{ name: "repo", root: repo, startedFrom: null }] }), changed: () => { throw new Error("A limited request cannot publish a change") } })
  for (const fieldWords of [true, false]) {
    const probe = compactToolLists(new McpServer({ name: "selectors", version: "1" }), { fieldWords })
    const caller = new Client({ name: "selectors", version: "1" })
    let dispatched = 0
    registerPullRequestTools(probe, { ...tools, status: async () => { dispatched++; return "read" } }, () => "fixture", () => true)
    const [request, response] = InMemoryTransport.createLinkedPair()
    await Promise.all([probe.connect(request), caller.connect(response)])
    try {
      const listing = (await caller.listTools()).tools.find(tool => tool.name === "pull_request_status")
      assert.deepEqual(Object.keys(listing!.inputSchema.properties ?? {}).sort(), ["checks", "job", "logs", "number", "repository", "run"])
      const status = (args: Record<string, number | undefined>) => caller.callTool({ name: "pull_request_status", arguments: args })
      for (const args of [{ job: 1, run: 2 }, { number: 7, job: 1, run: 2 }, { pr: 7 }]) {
        const refused = await status(args)
        assert.equal(refused.isError, true)
        if ("job" in args) assert.match(JSON.stringify(refused), /job.*run/)
      }
      assert.equal(dispatched, 0)
      for (const args of [{ number: 7, job: 1 }, { number: 7, run: 2 }, { job: 1 }, { run: 2 }]) {
        assert.ok(!(await status(args)).isError)
      }
      assert.equal(dispatched, 4)
    } finally { await caller.close(); await probe.close() }
  }
  await assert.rejects(tools.status("fixture", { job: 1, run: 2 }), /job.*run/)
  registerPullRequestTools(server, tools, () => "fixture", () => true)
  const [left, right] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(left), client.connect(right)])
  const limited = async (name: "pull_request_status" | "pull_request_open") => {
    const before = Date.now()
    const result = await host.run(() => client.callTool({ name, arguments: name === "pull_request_open" ? { title: "Fixture", body: "Fixture" } : {} }))
    const text = JSON.stringify(result)
    console.log(JSON.stringify({ name, result: text }))
    assert.match(text, /GitHub is rate limiting this login/)
    assert.match(text, /until \d\d:\d\d:/)
    assert.doesNotMatch(text, /Add a GitHub remote|gh auth login|DO-NOT-SHOW-FIXTURE-DETAIL/)
    const stamp = /until ([\d:.]+) UTC on ([\d-]+)/.exec(text)!
    const retry = Date.parse(`${stamp[2]}T${stamp[1]}Z`)
    assert.ok(retry >= before, "retry deadline is a future bound, not a fresh duration guessed by the tool")
    return retry
  }
  const deadline = await limited("pull_request_status")
  const limitedState = await host.run(() => githubStatus(repo))
  assert.equal(limitedState.limited?.until, deadline, "the failed lookup is explicitly limited, not a plain missing-repository answer")
  const prior = (await readFile(calls, "utf8")).split("\n").filter(line => !line.startsWith("--version")).length
  assert.equal(await limited("pull_request_open"), deadline, "open preserves the same cooldown even after forgetting its preflight")
  assert.equal((await readFile(calls, "utf8")).split("\n").filter(line => !line.startsWith("--version")).length, prior, "cooldown starts no remote command")
  assert.equal(run("ls-remote", origin), "", "neither tool pushed anything")
  for (const [mode, reason] of [["repo", "rate-limited"], ["out", "auth"], ["locked", "auth"], ["down", "unavailable"], ["remote", "setup"]] as const) {
    await writeFile(state, mode)
    const isolated = new HostStopping()
    try {
      for (const args of [{ number: 7 }, { number: 7, logs: true }, { number: 7, job: 2 }, { run: 3 }, {}]) {
        const result = await isolated.run(() => client.callTool({ name: "pull_request_status", arguments: args }))
        const answer = parseYaml(z.array(z.object({ text: z.string() })).parse(result.content)[0]!.text)
        assert.equal(answer.reason, reason)
        assert.match(answer.next, /pull_request_status/)
        assert.doesNotMatch(JSON.stringify(answer), /DO-NOT-SHOW-FIXTURE-DETAIL|Bad Gateway/)
        if ("run" in args || "job" in args) assert.equal(result.isError, true)
        if ("number" in args) assert.equal(answer.number, 7)
        if (reason === "rate-limited") assert.ok(answer.retryAt > Date.now())
      }
    } finally { await isolated.stop() }
  }
  // Also cover a rate limit at account lookup, with an actual exposed Retry-After header.
  await writeFile(state, "user")
  const other = new HostStopping()
  try {
    const before = Date.now(), status = await other.run(() => githubStatus(repo)), after = Date.now()
    assert.ok(status.limited)
    assert.ok(status.limited.until >= before + 180_000 && status.limited.until <= after + 180_000)
  } finally { await other.stop() }
  // A later PR lookup may hit the limit even though account/repository setup already succeeded.
  await writeFile(state, "pull")
  const pullHost = new HostStopping()
  try {
    const result = await pullHost.run(() => client.callTool({ name: "pull_request_status", arguments: {} }))
    assert.equal(result.isError, true)
    assert.match(JSON.stringify(result), /GitHub is rate limiting this login until/)
    assert.doesNotMatch(JSON.stringify(result), /Add a GitHub remote|gh auth login|DO-NOT-SHOW-FIXTURE-DETAIL/)
  } finally { await pullHost.stop() }
  // An account lookup that fails for any reason but the login is a lookup to try again, never "Sign in": an agent
  // relayed that to the person while its next push went through.
  for (const [mode, signedOut] of [["down", false], ["out", true]] as const) {
    await writeFile(state, mode)
    const each = new HostStopping()
    try {
      const status = await each.run(() => githubStatus(repo))
      const reason = pullSetupReason(status) ?? ""
      if (signedOut) assert.match(reason, /gh auth login/, "gh saying it has no login is the one case that asks for one")
      else {
        assert.ok(status.repoLookup, `GitHub ${mode} reads as a lookup that failed`)
        assert.doesNotMatch(reason, /gh auth login|Sign in/, "a failed lookup never asks the person to sign in")
      }
    } finally { await each.stop() }
  }
  // gh signed in but unable to read its token (a locked Keychain) asks GitHub with none, which answers "Requires
  // authentication": not a sign-in to redo, not a rate limit; the one thing that fixes it, and a retry. A token GitHub
  // refused ("Bad credentials") is one to sign in again for.
  for (const [mode, locked] of [["locked", true], ["refused", false]] as const) {
    await writeFile(state, mode)
    const each = new HostStopping()
    try {
      const before = Date.now()
      const status = await each.run(() => githubStatus(repo))
      const reason = pullSetupReason(status) ?? ""
      assert.equal(status.limited, undefined, `${mode}: never a rate limit`)
      if (locked) {
        assert.ok(status.locked && status.locked.until >= before + 60_000, "a locked sign-in is asked about again in a minute")
        assert.match(reason, /Keychain is locked/)
        assert.doesNotMatch(reason, /gh auth login|rate limit/)
      } else {
        assert.equal(status.locked, undefined)
        assert.match(reason, /gh auth login/, "a token GitHub refused is one to sign in again for")
      }
    } finally { await each.stop() }
  }
  await writeFile(state, "user")
  // Standalone consumers without a host still retain a safe minimum retry time.
  const standalone = await githubStatus(repo)
  assert.ok(standalone.limited)
  assert.match(pullSetupReason({ installed: false, authenticated: false })!, /Install the GitHub CLI/)
  assert.match(pullSetupReason({ installed: true, authenticated: false })!, /gh auth login/)
  assert.match(pullSetupReason({ installed: true, authenticated: true })!, /Add a GitHub remote/)
  assert.equal(pullSetupReason({ installed: true, authenticated: true, repo: "fixture/project" }), null)
  console.log("GitHub status/open: rate limits retain their retry deadline, never report missing remote/login, and do no writes")
} finally {
  if (previous === undefined) delete process.env.GH_PATH; else process.env.GH_PATH = previous
  await Promise.allSettled([client.close(), server.close(), host.stop(), git.close()])
  await rm(root, { recursive: true, force: true })
}
