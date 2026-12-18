import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

// Settings › Integrations › API keys from `scripts/api-keys-check.html` (src/dev/api-keys-check.tsx): the account's
// keys, empty, signed out and unreadable; making one with its options open; the key shown once; Revoke asked (read,
// not captured); each of the six looks; and the page as a phone's Settings draws it. Mock bridge only: no host, no gateway, no
// home folder. The fixture is built once and opened from disk by a headless Chromium, which checks what each must say
// and writes the screenshots into <out>; no port is taken.
//
//   CHROMIUM_EXECUTABLE=<chromium> node scripts/api-keys-ui-screenshots.mjs <out>
const run = promisify(execFile)
const executable =
  process.env.CHROMIUM_EXECUTABLE ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium")
if (!existsSync(executable)) throw new Error(`No Chromium at ${executable}; set CHROMIUM_EXECUTABLE`)

const out = resolve(process.argv[2] ?? "api-keys-screenshots")
const work = await mkdtemp(join(tmpdir(), "mako-api-keys-shots-"))
try {
  // The mock bridge is in development builds only (`main.tsx`).
  process.env.NODE_ENV = "development"
  const { build } = await import("vite")
  const built = join(work, "build")
  await build({ mode: "development", logLevel: "warn", base: "./", build: { outDir: built, emptyOutDir: true, minify: false, rollupOptions: { input: resolve("scripts/api-keys-check.html") } } })
  await mkdir(out, { recursive: true })
  const page = pathToFileURL(join(built, "scripts", "api-keys-check.html")).href
  const chromium = (query, height, width, ...flags) =>
    run(
      executable,
      [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
        // What arrives is drawn where it lands, so a capture never catches it mid-way.
        "--force-prefers-reduced-motion",
        "--allow-file-access-from-files",
        `--user-data-dir=${join(work, "profile")}`,
        ...ownProfileChromiumFlags(),
        `--window-size=${width},${height}`,
        "--virtual-time-budget=10000",
        ...flags,
        `${page}?${query}`,
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
    )
  // What the page says, as words. A popover is checked this way only: a headless capture draws it before Radix places it.
  const read = async (query, height, width, check) => {
    const { stdout } = await chromium(query, height, width, "--dump-dom")
    check(stdout.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " "))
  }
  const shot = async (name, query, height, check, width = 1280) => {
    await read(query, height, width, check)
    await chromium(query, height, width, "--force-device-scale-factor=2", `--screenshot=${join(out, name)}`)
    assert.ok(existsSync(join(out, name)), `${name} was written`)
  }
  for (const theme of ["light", "dark"]) {
    await shot(`api-keys-list-${theme}.png`, `theme=${theme}&alone`, 640, (text) => {
      assert.match(text, /Keys let scripts, CI and other programs start and follow runs with Mako's API\. Make a key/)
      assert.match(text, /CI for acme\/web mk_live_Q7vR•••• Everything but reasoning · Mako's cloud · Full access Made 12 days ago · Last used 58 minutes ago · Never expires/)
      assert.match(text, /Nightly evals .* Never used · Expires in 2[34] days/)
      assert.match(text, /Old deploy script mk_live_bT4k•••• Expired Read only/)
      assert.match(text, /MCP clients such as Claude Code, Cursor and Codex sign in with OAuth and need no key\. Connect one/)
    })
    await shot(`api-keys-empty-${theme}.png`, `theme=${theme}&alone&api-keys=empty`, 300, (text) => {
      assert.match(text, /Keys let scripts, CI and other programs start and follow runs with Mako's API\. Make a key/)
      assert.doesNotMatch(text, /Revoke/)
    })
    await shot(`api-keys-make-${theme}.png`, `theme=${theme}&alone&make&name=Release%20pipeline&options`, 1000, (text) => {
      assert.match(text, /Name it/)
      assert.match(text, /Everything but reasoning · Mako's cloud · Full access · Never expires/)
      assert.match(text, /What it can do See its runs, their progress and results/)
      assert.match(text, /Where its runs go Mako's cloud/)
      assert.match(text, /take a key's runs once they accept API runs\. Turn it on in Devices & sync/)
      assert.match(text, /How far its runs may go without you/)
      assert.match(text, /Expires Never 30 days 90 days 1 year/)
    })
    await shot(`api-keys-made-${theme}.png`, `theme=${theme}&alone&make&name=Release%20pipeline&submit`, 1000, (text) => {
      assert.match(text, /“Release pipeline” is ready Copy it now: you won't see it again\./)
      assert.match(text, /API key mk_live_[\w-]{43} Copy/)
      assert.match(text, /Webhook secret whsec_[\w-]{43} Copy/)
      assert.match(text, /export MAKO_API_KEY="mk_live_[\w-]{43}"/)
      assert.match(text, /-H "Idempotency-Key: \$\(uuidgen\)"/)
      assert.match(text, /curl -N https:\/\/api\.runmako\.co\/v1\/runs\/\$RUN\/events/)
      assert.match(text, /Release pipeline mk_live_[\w-]{4}•••• New/)
    })
  }
  await read("theme=light&alone&revoke", 640, 1280, (text) => {
    assert.match(text, /Revoke “Release pipeline”\?|Revoke “Nightly evals”\?/)
    assert.match(text, /Anything using it is refused from now on\. This can't be undone\. Cancel Revoke key/)
  })
  await shot("api-keys-signed-out-light.png", "theme=light&alone&cloud=signed-out", 260, (text) => {
    assert.match(text, /Sign in to Mako to make keys for its API\. Sign in to Mako/)
  })
  await shot("api-keys-failed-light.png", "theme=light&alone&api-keys=failed", 260, (text) => {
    assert.match(text, /Your keys couldn't be read: The Mako cloud didn't answer within 20 seconds\. Read again/)
  })
  await shot("api-keys-settings-dark.png", "theme=dark", 900, (text) => {
    assert.match(text, /Integrations/)
    assert.match(text, /API keys/)
  })
  for (const look of ["Mako", "Abyss", "Kelp", "Driftwood", "Ink", "Dusk"])
    for (const theme of ["light", "dark"])
      await shot(`api-keys-look-${look.toLowerCase()}-${theme}.png`, `theme=${theme}&alone&look=${look}`, 640, (text) => assert.match(text, /CI for acme\/web/))
  for (const theme of ["light", "dark"]) {
    await shot(`api-keys-phone-${theme}.png`, `theme=${theme}&touch&width=390`, 1000, (text) => {
      assert.match(text, /API keys/)
      assert.match(text, /CI for acme\/web/)
    }, 390)
    await shot(`api-keys-phone-made-${theme}.png`, `theme=${theme}&touch&width=390&make&name=Release%20pipeline&submit`, 1400, (text) => {
      assert.match(text, /“Release pipeline” is ready/)
    }, 390)
  }
  await read("theme=dark&touch&width=390&revoke", 1000, 390, (text) => {
    assert.match(text, /Anything using it is refused from now on/)
    assert.match(text, /Cancel Revoke key/)
  })
  await shot("api-keys-phone-empty-light.png", "theme=light&touch&width=390&api-keys=empty", 500, (text) => {
    assert.match(text, /Keys let scripts/)
  }, 390)
  console.log(`API keys screenshots written to ${out}`)
} finally {
  await rm(work, { recursive: true, force: true })
}
