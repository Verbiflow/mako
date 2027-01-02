import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync, realpathSync } from "node:fs"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { query } from "@anthropic-ai/claude-agent-sdk"
import { z } from "zod"
import type { ProviderHost } from "@mako/host/harnesses/host"
import type { ProviderUpdateSource } from "@mako/host/harnesses/update-source"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import {
  bundledClaudeExecutable,
  claudeRuntime,
  terminalClaudeExecutable,
} from "@mako/host/harnesses/claude/runtime"
import { RuntimeUpdates, resolveRuntimeChannel } from "@mako/host/harnesses/runtime-updates"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

/** The vendor's feed, never asked in a test: it names nothing newer than any build here. */
const noNewerRelease = async () => "0.0.0"

const nativeStores = new NativeStores(false)

const processes = new DiscoveryProcesses()

// Settings and model discovery read the build the SDK itself launches.
const bundled = bundledClaudeExecutable()
assert.ok(bundled, "the SDK's platform build is installed")
let spawned: string | undefined
assert.throws(
  () =>
    query({
      prompt: "unused",
      options: {
        spawnClaudeCodeProcess: (options) => {
          spawned = options.command
          throw new Error("spawn intercepted")
        },
      },
    }),
  /spawn intercepted/
)
assert.equal(spawned, bundled, "Mako reads the executable the SDK spawns")

const sdk = z.object({ claudeCodeVersion: z.string() }).parse(JSON.parse(
  readFileSync("node_modules/@anthropic-ai/claude-agent-sdk/package.json", "utf8")
))
assert.match(
  execFileSync(bundled, ["--version"], { encoding: "utf8" }),
  new RegExp(`^${sdk.claudeCodeVersion.replaceAll(".", "\\.")} `),
  "the platform build matches the SDK's pinned Claude Code"
)
console.log(`Bundled Claude Code ${sdk.claudeCodeVersion} is the executable the SDK spawns`)

const root = await mkdtemp(join(tmpdir(), "mako-claude-runtime-"))
try {
  const terminal = join(root, "bin", "claude")
  const linked = join(root, "linked-claude")
  await mkdir(join(root, "bin"))
  await writeFile(terminal, "#!/bin/sh\necho '2.1.290 (Claude Code)'\n", { mode: 0o700 })
  await symlink(terminal, linked)
  const env = { PATH: join(root, "bin") }

  assert.deepEqual(claudeRuntime(env), { kind: "bundled", executable: bundled })
  assert.equal(
    await terminalClaudeExecutable(env),
    terminal,
    "a newer terminal CLI is listed separately and never replaces the session runtime"
  )
  assert.deepEqual(
    claudeRuntime({ ...env, CLAUDE_CODE_EXECUTABLE: linked }),
    { kind: "configured", executable: linked }
  )
  assert.equal(
    await terminalClaudeExecutable({ ...env, CLAUDE_CODE_EXECUTABLE: linked }),
    null,
    "a configured executable is not listed twice"
  )
  assert.equal(
    claudeRuntime({ ...env, CLAUDE_CODE_EXECUTABLE: join(root, "missing") }),
    null,
    "a missing configured executable is never replaced by the bundled build"
  )

  // Run by hand, the build the SDK ships updates itself like any Claude Code: on Windows it renamed the running
  // executable to `claude.exe.old.<time>` and installed the new version with npm elsewhere, which left the package
  // folder with no executable and every session start failing with "Claude Code is unavailable".
  const name = `${process.platform}-${process.arch}`
  const executableName = process.platform === "win32" ? "claude.exe" : "claude"
  await mkdir(join(root, "app", "node_modules", "@anthropic-ai", `claude-agent-sdk-${name}`), { recursive: true })
  // As Node resolves it: a temporary folder can be behind a link (`/var` is `/private/var` on macOS).
  const shipped = realpathSync(join(root, "app", "node_modules", "@anthropic-ai", `claude-agent-sdk-${name}`))
  await writeFile(join(shipped, "package.json"), JSON.stringify({ name: `@anthropic-ai/claude-agent-sdk-${name}`, version: "0.0.1" }))
  await writeFile(join(shipped, `${executableName}.old.1798197000717`), "the package's build")
  await writeFile(join(shipped, `${executableName}.old.1798100000000`), "an earlier rename")
  await writeFile(join(shipped, `${executableName}.old.notes`), "not a rename")
  const from = pathToFileURL(join(root, "app", "index.js")).href
  assert.equal(bundledClaudeExecutable(from), join(shipped, executableName), "the renamed build is the SDK's build again")
  assert.equal(readFileSync(join(shipped, executableName), "utf8"), "the package's build", "the newest rename is the one put back")
  assert.equal(readFileSync(join(shipped, `${executableName}.old.1798100000000`), "utf8"), "an earlier rename", "older renames stay as they were")
  assert.equal(bundledClaudeExecutable(from), join(shipped, executableName), "a build in place is found as before")
  await rm(join(shipped, executableName))
  await rm(join(shipped, `${executableName}.old.1798100000000`))
  assert.equal(bundledClaudeExecutable(from), null, "a folder with no build and no rename of it has none")

  const sources: ProviderUpdateSource[] = []
  const accounts = new AccountRoot(root)
  const collect = new Proxy(
    {},
    {
      get: (_, key) => ({
        root: accounts,
        register: (value: ProviderUpdateSource) => {
          if (key === "updateSources") sources.push(value)
        },
        readsModelAt: () => undefined,
      }),
    }
  )
  // SAFETY: installClaude uses `register` on registries and `root` and `readsModelAt` on accounts, which this proxy
  // answers for every key.
  installClaude(collect as ProviderHost, detachedHarnessContext(nativeStores))
  const [source] = sources
  assert.ok(source)
  assert.equal(await source.binary(env), bundled)
  assert.deepEqual(resolveRuntimeChannel(source, bundled, bundled), {
    channel: "managed",
    managedBy: "Mako",
  })
  const packaged =
    "/Applications/Mako.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude"
  assert.deepEqual(resolveRuntimeChannel(source, packaged, packaged), {
    channel: "managed",
    managedBy: "Mako",
  })

  const versions = new Map([
    [bundled, "2.1.283 (Claude Code)"],
    [terminal, "2.1.290 (Claude Code)"],
  ])
  const updates = new RuntimeUpdates({ served: noNewerRelease,
    processes,
    sources: () => sources,
    path: join(root, "runtime-updates.json"),
    env: () => env,
    emit: () => undefined,
    version: async (binary) => versions.get(binary) ?? "",
    latest: async () => "2.1.290",
    stat: async () => ({ mtimeMs: 1, size: 1 }),
    realpath: async (path) =>
      path === terminal ? join(root, ".local/share/claude/versions/2.1.290") : path,
  })
  const rows = await updates.refresh({ latest: true })
  assert.equal(rows.claude.primary, true, "the session runtime is the row new conversations use")
  assert.equal(rows.claude.binary, bundled)
  assert.equal(rows.claude.installed, "2.1.283")
  assert.equal(rows.claude.latest, "2.1.290", "a newer public release is visible on the session row")
  assert.equal(rows.claude.update, undefined, "the bundled build is updated by updating Mako")
  assert.equal(rows["claude:terminal"].binary, terminal)
  assert.equal(rows["claude:terminal"].channel, "self")
  assert.deepEqual(rows["claude:terminal"].update?.args, ["update"])
  assert.notEqual(rows["claude:terminal"].primary, true)
  console.log("Settings lists the session runtime first and the terminal CLI beside it")
} finally {
  await rm(root, { recursive: true, force: true })
}
