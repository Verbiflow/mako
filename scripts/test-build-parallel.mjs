import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { dirname, join } from "node:path"
import { testScratch } from "./lib/test-scratch.mjs"

const scratch = process.env.MAKO_THREAD_SCRATCH_DIR
  ? mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR, "build-guard-"))
  : testScratch("build-guard-")
const entry = "scripts/build-parallel.mjs"

function fixture(name) {
  const root = join(scratch, name)
  mkdirSync(join(root, "scripts"), { recursive: true })
  copyFileSync(new URL("./build-parallel.mjs", import.meta.url), join(root, entry))
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { "build:browser-extension": "node --version" } }))
  for (const file of [
    "scripts/patch-cursor-sdk.mjs", "scripts/patch-sdk-schemas.mjs", "scripts/prune-host-output.mjs",
    "node_modules/@typescript/native-preview/bin/tsgo", "node_modules/vite/bin/vite.js",
    "scripts/build-preload.mjs", "scripts/bundle-main.mjs",
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), `
      const fs = process.getBuiltinModule("fs")
      const name = process.getBuiltinModule("path").basename(process.argv[1])
      fs.appendFileSync("calls", name + "\\n")
      if (name === "patch-cursor-sdk.mjs") console.log("patching")
      if (name === process.env.FAIL) process.exitCode = 2
      if (name === process.env.HOLD) {
        const watcher = fs.watch(".", () => {
          if (fs.existsSync("release")) watcher.close()
        })
        console.log("holding")
      }
    `)
  }
  return root
}

function start(root, env = {}, script = entry) {
  const child = spawn(process.execPath, [script], { cwd: root, env: { ...process.env, ...env } })
  let stderr = ""
  child.stderr.on("data", (chunk) => { stderr += chunk })
  const done = once(child, "close").then(([code]) => ({ code, stderr }))
  return { child, done }
}

async function blocked(root, pid) {
  const result = await start(root).done
  assert.equal(result.code, 1)
  assert.ok(result.stderr.includes(`PID ${pid}, started `), result.stderr)
  assert.match(result.stderr, /Retry npm run build.*children.*\.mako-build\.lock/)
}

async function whileHeld(root, env, check) {
  const { child, done } = start(root, env)
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.endsWith("holding")) continue
      await check(child.pid)
      return done
    }
    assert.fail(`Build finished before ${env.HOLD} held the lock: ${(await done).stderr}`)
  } finally {
    writeFileSync(join(root, "release"), "")
    await done
  }
}

try {
  const other = fixture("independent")
  for (const [hold, fail] of [["bundle-main.mjs", ""], ["vite.js", "build-preload.mjs"]]) {
    const root = fixture(hold)
    const lock = join(root, ".mako-build.lock")
    const result = await whileHeld(root, { HOLD: hold, FAIL: fail }, async (pid) => {
      await Promise.all([blocked(root, pid), blocked(root, pid)])
      assert.equal((await start(other).done).code, 0)
      const calls = readFileSync(join(root, "calls"), "utf8").trim().split("\n")
      assert.equal(calls.filter((name) => name === "patch-cursor-sdk.mjs").length, 1)
      assert.ok(calls.includes(hold))
      assert.equal(existsSync(lock), true)
    })
    assert.equal(result.code, fail ? 1 : 0, result.stderr)
    if (fail) assert.match(result.stderr, /preload exited 2/)
    assert.equal(existsSync(lock), false)
    assert.equal((await start(root).done).code, 0)
  }

  // Recovery must be explicit even when the recorded owner is ancient.
  const root = fixture("interrupted")
  const lock = join(root, ".mako-build.lock")
  mkdirSync(lock)
  assert.match((await start(root).done).stderr, /owner unavailable/)
  mkdirSync(join(lock, "99999999-1-00000000-0000-0000-0000-000000000000"))
  await blocked(root, 99999999)
  assert.equal(existsSync(join(root, "calls")), false)
  renameSync(lock, join(root, "retired"))
  assert.equal((await start(root).done).code, 0)
  // Simulate a parent crashing on the first lane's output, without signalling any process.
  writeFileSync(join(root, "interrupt.mjs"), `
    process.stdout.write = () => process.exit(77)
    await import("./scripts/build-parallel.mjs")
  `)
  const crash = start(root, {}, "interrupt.mjs")
  assert.equal((await crash.done).code, 77)
  await blocked(root, crash.child.pid)
  renameSync(lock, join(root, "crashed"))

  // Even an incorrectly recovered lock must survive the previous owner's cleanup.
  const previous = await whileHeld(root, { HOLD: "bundle-main.mjs" }, () => {
    renameSync(lock, join(root, "previous"))
    mkdirSync(lock)
  })
  assert.equal(previous.code, 1)
  assert.equal(existsSync(lock), true)
  console.log("Build guard passed")
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
