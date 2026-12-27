import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { mock } from "node:test"
import { claudeProbeUsage } from "@mako/host/harnesses/claude/usage-probe"
import { claudeAccountCapability, parseClaudeUsage } from "@mako/host/harnesses/claude/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"

const securityStandIn = fileURLToPath(new URL("./fixtures/security-stand-in.cjs", import.meta.url))

// Exercise actual account consumers without reading or changing the user's Keychain.
if (process.platform === "darwin") {
  const root = await mkdtemp(join(os.tmpdir(), "mako-claude-credential-source-"))
  const claude = claudeAccountCapability(new AccountRoot(join(root, ".mako")))
  const originalEnv = { ...process.env }
  const originalFetch = globalThis.fetch
  mock.method(os, "homedir", () => root)
  syncBuiltinESMExports()
  const service = (dir: string) =>
    `Claude Code-credentials-${createHash("sha256").update(dir.normalize("NFC")).digest("hex").slice(0, 8)}`
  const credentials = (token: string) => JSON.stringify({
    claudeAiOauth: { accessToken: token, refreshToken: `refresh-${token}` },
  })
  const keychain = join(root, "keychain.json")
  const stores: Record<string, string> = {}
  const setKeychain = async (name: string, token: string) => {
    stores[name] = credentials(token)
    await writeFile(keychain, JSON.stringify(stores))
  }
  let bearer: string | null = null
  globalThis.fetch = async (_input, init) => {
    bearer = new Headers(init?.headers).get("Authorization")
    return new Response("{}", { status: 200 })
  }
  try {
    const bin = join(root, "bin")
    await mkdir(bin)
    await writeFile(join(bin, "security"), `#!${process.execPath}
const fs = require('node:fs');
const security = require(${JSON.stringify(securityStandIn)});
const file = ${JSON.stringify(keychain)};
const args = security.command();
const get = key => args[args.indexOf(key) + 1];
const stores = JSON.parse(fs.readFileSync(file, 'utf8'));
if (args[0] === 'find-generic-password') {
  if (!args.includes('-a')) process.exit(1);
  const value = stores[get('-s')];
  if (!value) process.exit(44);
  if (args.includes('-g')) process.stderr.write(security.report(value));
} else if (args[0] === 'add-generic-password') {
  stores[get('-s')] = security.value(args);
  fs.writeFileSync(file, JSON.stringify(stores));
} else process.exit(1);
`, { mode: 0o700 })
    process.env.PATH = `${bin}:${originalEnv.PATH ?? ""}`
    const native = join(root, ".claude")
    await mkdir(native, { recursive: true })
    await writeFile(join(native, ".credentials.json"), credentials("old-file"))
    await setKeychain("Claude Code-credentials", "fresh-native")
    const elsewhere = join(root, "elsewhere")
    process.env.CLAUDE_CONFIG_DIR = elsewhere
    process.env.CLAUDE_SECURESTORAGE_CONFIG_DIR = elsewhere
    await setKeychain(service(elsewhere), "other-login")
    assert.equal((await claude.accountUsage("default")).status, "ok")
    assert.equal(bearer, "Bearer fresh-native", "the default account is the terminal's ordinary login, whatever config home the shell exported")

    // The file may be corrupt while the native Keychain login remains healthy.
    await writeFile(join(native, ".credentials.json"), "broken")
    assert.ok(claude.captureAccount, "Claude captures accounts")
    await claude.captureAccount("saved")
    const saved = join(root, ".mako", "accounts", "claude", "saved")
    assert.equal(await readFile(join(saved, ".credentials.json"), "utf8"), credentials("fresh-native"))
    const capturedStores = JSON.parse(await readFile(keychain, "utf8"))
    assert.equal(capturedStores[service(saved)], credentials("fresh-native"))
    stores[service(saved)] = capturedStores[service(saved)]
    await writeFile(join(saved, ".credentials.json"), "broken")
    const env = await claude.accountEnv("saved", {
      ...process.env,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: "/unrelated-account",
      ANTHROPIC_AUTH_TOKEN: "unrelated-token",
    })
    assert.equal(env.CLAUDE_CONFIG_DIR, saved)
    assert.equal(env.CLAUDE_SECURESTORAGE_CONFIG_DIR, undefined)
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined)

    // Usage resolves the same named account as launch.
    await setKeychain(service(saved), "captured-current")
    await claude.accountUsage("saved")
    assert.equal(bearer, "Bearer captured-current")

    // A prompt-free SDK start can rotate the named login even if its usage request fails.
    const executable = join(bin, "claude-stand-in")
    const calls = join(root, "calls")
    await writeFile(executable, String.raw`#!${process.execPath}
const fs = require('node:fs');
const input = require('node:readline').createInterface({ input: process.stdin });
input.on("line", line => {
  const { type, request_id, request } = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(calls)}, (request?.subtype ?? type) + "\n");
  if (type !== "control_request" || process.env.CLAUDE_CONFIG_DIR !== ${JSON.stringify(saved)}) process.exit(1);
  if (request.subtype === "get_usage") {
    const file = ${JSON.stringify(keychain)};
    const stores = JSON.parse(fs.readFileSync(file, "utf8"));
    stores[${JSON.stringify(service(saved))}] = ${JSON.stringify(credentials("renewed"))};
    fs.writeFileSync(file, JSON.stringify(stores));
    process.exit(1);
  }
  console.log(JSON.stringify({type:"control_response", response:{subtype:"success", request_id, response:{commands:[],models:[],account:{}}}}));
});
`, { mode: 0o700 })
    process.env.CLAUDE_CODE_EXECUTABLE = executable
    process.env.HOME = root
    const successfulFetch = globalThis.fetch
    globalThis.fetch = async (_input, init) => new Headers(init?.headers).get("Authorization") === "Bearer renewed"
      ? new Response(JSON.stringify({ five_hour: { utilization: 28 } }))
      : new Response(null, { status: 401 })
    assert.equal((await claude.usedElsewhere?.read("saved"))?.status, "stale-token")
    const recovered = await claude.accountUsage("saved")
    assert.equal(recovered.status === "ok" && recovered.windows[0]?.usedPercent, 28)
    stores[service(saved)] = JSON.stringify({ claudeAiOauth: { accessToken: "access-only" } })
    await writeFile(keychain, JSON.stringify(stores))
    await claude.refreshForExport?.("saved")
    assert.equal((await claude.accountUsage("saved")).status, "missing-credentials")
    assert.equal(await readFile(calls, "utf8"), "initialize\nget_usage\n")
    // A sealed development host can run the same control request only against a loopback stand-in.
    process.env.MAKO_SEALED = "1"
    const sealed = { PATH: process.env.PATH, HOME: root, CLAUDE_CONFIG_DIR: saved, CLAUDE_CODE_EXECUTABLE: executable }
    await assert.rejects(claudeProbeUsage(sealed, parseClaudeUsage), /sealed host/)
    await claudeProbeUsage({ ...sealed, ANTHROPIC_BASE_URL: "http://127.0.0.1" }, parseClaudeUsage)
    assert.equal(await readFile(calls, "utf8"), "initialize\nget_usage\n".repeat(2))
    delete process.env.MAKO_SEALED
    globalThis.fetch = successfulFetch

    // When Keychain has no entry, native plaintext fallback still works.
    delete stores["Claude Code-credentials"]
    await writeFile(keychain, JSON.stringify(stores))
    await writeFile(join(native, ".credentials.json"), credentials("file-only"))
    await claude.accountUsage("default")
    assert.equal(bearer, "Bearer file-only")
    await rm(join(native, ".credentials.json"))
    assert.deepEqual(await claude.accountUsage("default"), { status: "missing-credentials" })
    console.log("Claude credential source: native Keychain precedence, the default ignores shell config homes, capture, account isolation, and file fallback pass")
  } finally {
    globalThis.fetch = originalFetch
    for (const key of ["PATH", "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "HOME", "CLAUDE_CODE_EXECUTABLE", "MAKO_SEALED"]) {
      if (originalEnv[key] === undefined) delete process.env[key]
      else process.env[key] = originalEnv[key]
    }
    mock.restoreAll()
    syncBuiltinESMExports()
    await rm(root, { recursive: true, force: true })
  }
}
