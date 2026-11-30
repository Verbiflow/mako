import assert from "node:assert/strict"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GitHubSignIn } from "@mako/host/git/github-sign-in"

/**
 * Connect GitHub finishing in Mako: `gh auth login --web` run here with a stand-in for `gh`, its one-time code read
 * from what it prints, Git set to use the sign-in once GitHub confirms, and a refusal said in its own words. No
 * network, and no real `gh` or GitHub account anywhere.
 */
const root = await mkdtemp(join(tmpdir(), "mako-github-sign-in-"))
try {
  const runs = join(root, "runs")
  const stand = (outcome: "confirm" | "refuse" | "wait") => {
    const path = join(root, `gh-${outcome}`)
    return writeFile(path, `#!/bin/sh
echo "$*" >> ${JSON.stringify(runs)}
if [ "$1 $2" = "auth setup-git" ]; then exit 0; fi
echo "! First copy your one-time code: AB12-CD34" >&2
echo "Open this URL to continue in your web browser: https://github.com/login/device" >&2
read line
${outcome === "confirm" ? "exit 0" : outcome === "refuse" ? 'echo "authentication failed: access_denied" >&2; exit 1' : "sleep 30"}
`).then(() => chmod(path, 0o755)).then(() => path)
  }

  let forgotten = 0
  const confirm = await stand("confirm")
  const signIn = new GitHubSignIn({ executable: async () => confirm, done: async () => void (forgotten += 1) })
  const [first, second] = await Promise.all([signIn.start(), signIn.start()])
  assert.deepEqual(first, { code: "AB12-CD34", url: "https://github.com/login/device" })
  assert.deepEqual(second, first, "a second ask while one waits gets the same code")
  assert.deepEqual(await signIn.finished(), { signedIn: true })
  assert.equal(forgotten, 1, "what was read of GitHub is read again")
  const ran = (await readFile(runs, "utf8")).trim().split("\n")
  assert.deepEqual(ran, ["auth login --web --hostname github.com --git-protocol https --skip-ssh-key", "auth setup-git --hostname github.com"], "one login, then Git set to use it")
  console.log("ok  gh's code is read and shown, and once GitHub confirms, Git uses the sign-in")

  const refuse = await stand("refuse")
  const refused = new GitHubSignIn({ executable: async () => refuse, done: async () => assert.fail("not signed in") })
  await refused.start()
  assert.deepEqual(await refused.finished(), { signedIn: false, reason: "authentication failed: access_denied" })
  console.log("ok  a sign-in GitHub refused says why")

  const wait = await stand("wait")
  const cancelled = new GitHubSignIn({ executable: async () => wait, done: async () => assert.fail("not signed in") })
  await cancelled.start()
  cancelled.cancel()
  assert.equal((await cancelled.finished()).signedIn, false)
  await assert.rejects(new GitHubSignIn({ executable: async () => null, done: async () => {} }).start(), /isn't installed/)
  console.log("ok  a sign-in can be cancelled, and without gh it says so")

  // A new Mac: gh signed in with the token the person's account holds, on its input, never on its command line.
  const tokens = join(root, "tokens")
  const withToken = join(root, "gh-token")
  await writeFile(withToken, `#!/bin/sh
echo "$*" >> ${JSON.stringify(runs)}
if [ "$1 $2" = "auth setup-git" ]; then exit 0; fi
read token
echo "$token" > ${JSON.stringify(tokens)}
exit 0
`)
  await chmod(withToken, 0o755)
  await writeFile(runs, "")
  let read = 0
  const account = new GitHubSignIn({ executable: async () => withToken, done: async () => void (read += 1) })
  assert.deepEqual(await account.withToken("github_pat_test_fixture_token"), { signedIn: true })
  assert.equal((await readFile(tokens, "utf8")).trim(), "github_pat_test_fixture_token")
  const lines = (await readFile(runs, "utf8")).trim().split("\n")
  assert.deepEqual(lines, ["auth login --with-token --hostname github.com --git-protocol https", "auth setup-git --hostname github.com"])
  assert.ok(!lines.join("\n").includes("github_pat_"), "never an argument")
  assert.equal(read, 1)
  console.log("ok  the account's GitHub token signs gh in on its input, and Git uses it")
} finally {
  await rm(root, { recursive: true, force: true })
}
