import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

// Settings › Projects & Git › Environment's Setup part from `scripts/environment-setup-check.html`
// (src/dev/environment-setup-check.tsx), light and dark: the setup and refresh steps, what Threads launch, the cloud
// snapshot with the version that built it, its builds with a failed test's log open, a snapshot behind the published
// version, and one being built. The fixture is built once and opened from disk by a headless Chromium, which checks what
// each must say and writes the screenshots into <out>; no port is taken.
//
//   CHROMIUM_EXECUTABLE=<chromium> node scripts/environment-setup-screenshots.mjs <out>
const run = promisify(execFile)
const executable =
  process.env.CHROMIUM_EXECUTABLE ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium")
if (!existsSync(executable)) throw new Error(`No Chromium at ${executable}; set CHROMIUM_EXECUTABLE`)

const out = resolve(process.argv[2] ?? "environment-setup-screenshots")
const work = await mkdtemp(join(tmpdir(), "mako-env-setup-shots-"))
try {
  // The mock bridge is in development builds only (`main.tsx`).
  process.env.NODE_ENV = "development"
  const { build } = await import("vite")
  const built = join(work, "build")
  await build({ mode: "development", logLevel: "warn", base: "./", build: { outDir: built, emptyOutDir: true, minify: false, rollupOptions: { input: resolve("scripts/environment-setup-check.html") } } })
  await mkdir(out, { recursive: true })
  const page = pathToFileURL(join(built, "scripts", "environment-setup-check.html")).href
  const chromium = (query, ...flags) =>
    run(
      executable,
      [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
        "--allow-file-access-from-files",
        `--user-data-dir=${join(work, "profile")}`,
        ...ownProfileChromiumFlags(),
        "--window-size=768,1100",
        "--virtual-time-budget=10000",
        ...flags,
        `${page}?${query}`,
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
    )
  const shot = async (name, query, check) => {
    const { stdout } = await chromium(query, "--dump-dom")
    check(stdout.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " "))
    await chromium(query, "--force-device-scale-factor=2", `--screenshot=${join(out, name)}`)
    assert.ok(existsSync(join(out, name)), `${name} was written`)
  }
  for (const theme of ["light", "dark"]) {
    await shot(`environment-setup-${theme}.png`, `theme=${theme}`, (text) => {
      assert.match(text, /Setup .*npm install .*In the snapshot/)
      assert.match(text, /Refresh .*migrate .*npx prisma migrate deploy/)
      assert.match(text, /Launch .*web .*api .*Quick check/)
      assert.match(text, /Built .* with version 4 at 9f2c4e1/)
      assert.match(text, /Roll back to version 3/)
      assert.match(text, /Test at move-schema .*setup 2 exited 1/)
    })
    await shot(`environment-setup-log-${theme}.png`, `theme=${theme}&open=1`, (text) => {
      assert.match(text, /Could not find Prisma Schema/, "the failed test's log opens beside it")
    })
    await shot(`environment-setup-behind-${theme}.png`, `theme=${theme}&setup=behind`, (text) => {
      assert.match(text, /Build with version 5/, "a snapshot built with an older version offers the one action that fixes it")
    })
    await shot(`environment-setup-building-${theme}.png`, `theme=${theme}&setup=building`, (text) => {
      assert.match(text, /Building for/)
    })
  }
} finally {
  await rm(work, { recursive: true, force: true })
}
console.log(`Environment setup screenshots: ${out}`)
