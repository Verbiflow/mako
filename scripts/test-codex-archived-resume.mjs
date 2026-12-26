import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { chmod, readFile, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { admitted } from "./fixtures/admitted-start.ts"
import { withoutAccounts } from "./lib/account-variables.mjs"
import { pointHomeNowhere } from "./lib/stand-in-configs.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

// Resuming a thread Codex archived: Codex refuses until it's unarchived, and
// Mako leaves the archive to Codex. The refusal reaches the caller and no
// unarchive is ever sent; the catalog routes replies to such a thread into a
// new session instead.
if (!process.versions.electron) {
  const root = testScratch("mako-codex-archived-test-")
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-codex-archived-test", main: fileURLToPath(import.meta.url) }))
    const executable = join(root, "codex")
    await writeFile(executable, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${resolve("scripts/fixtures/codex-archived-app-server.mjs")}" "$@"\n`)
    await chmod(executable, 0o755)
    // A home of its own, whose Codex config points nowhere: the fixture app-server sends nothing, and the sealed host
    // starts Codex only on a model on this computer.
    const env = { ...withoutAccounts(process.env), HOME: root, ...pointHomeNowhere(root), MAKO_CODEX_ARCHIVED_ROOT: root, MAKO_REPO: resolve("."), CODEX_EXECUTABLE: executable }
    delete env.ELECTRON_RUN_AS_NODE
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    const deadline = setTimeout(() => child.kill("SIGTERM"), 60_000)
    const [code] = await once(child, "exit")
    clearTimeout(deadline)
    process.exitCode = code ?? 1
  } finally {
    await rm(root, { recursive: true, force: true })
  }
} else {
  const { app } = await import("electron")
  void check().then(() => app.exit(0), (error) => {
    console.error(error)
    app.exit(1)
  })
}

async function check() {
  const { app } = await import("electron")
  const root = process.env.MAKO_CODEX_ARCHIVED_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const { createCodexEngine } = await import(join(process.env.MAKO_REPO, "packages/host/dist/harnesses/codex-app.js"))
  const codex = createCodexEngine({ dataRoot: root })
  const thread = "01a0e752-670b-7900-8d93-804fefadacbd"
  const start = async (name, missing) => {
    const log = join(root, `${name}.log`)
    process.env.MAKO_CODEX_ARCHIVED_LOG = log
    process.env.MAKO_CODEX_ARCHIVED_MISSING = missing ? "1" : "0"
    const id = randomUUID()
    const opened = codex.start(root, admitted("codex", {
      conversationId: id,
      emit: () => {},
      resume: thread,
      mcpSnapshot: async () => ({ cwd: root, generatedAt: Date.now(), servers: [], providers: [] }),
    }))
    const outcome = await opened.then((state) => ({ state }), (error) => ({ error }))
    await codex.close(id)
    return { ...outcome, calls: (await readFile(log, "utf8")).trim().split("\n") }
  }

  const archived = await start("archived", false)
  assert.match(archived.error?.message ?? "", /is archived/, "Codex's refusal reaches the caller")
  assert.deepEqual(archived.calls.filter((call) => call === "thread/resume" || call === "thread/unarchive"), ["thread/resume"], "nothing is unarchived")

  const missing = await start("missing", true)
  assert.match(missing.error?.message ?? "", /no rollout found/, "another refusal fails the same way")
  assert.equal(missing.calls.includes("thread/unarchive"), false)
  console.log("Codex archived resume: resuming a thread Codex archived fails with Codex's refusal and never unarchives it")
}
