import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

// Settings › Maintenance from `scripts/storage-check.html` (src/dev/storage-check.tsx), light and dark: the parts as
// measured, the line Free up space leaves, and the warning on a disk under the line. The fixture is built once and
// opened from disk by a headless Chromium, which checks what each must say and writes the screenshots into <out>;
// no port is taken.
//
//   CHROMIUM_EXECUTABLE=<chromium> node scripts/storage-ui-screenshots.mjs <out>
const run = promisify(execFile)
const executable =
  process.env.CHROMIUM_EXECUTABLE ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium")
if (!existsSync(executable)) throw new Error(`No Chromium at ${executable}; set CHROMIUM_EXECUTABLE`)

const out = resolve(process.argv[2] ?? "storage-screenshots")
const work = await mkdtemp(join(tmpdir(), "mako-storage-shots-"))
try {
  // The mock bridge is in development builds only (`main.tsx`).
  process.env.NODE_ENV = "development"
  const { build } = await import("vite")
  const built = join(work, "build")
  await build({ mode: "development", logLevel: "warn", base: "./", build: { outDir: built, emptyOutDir: true, minify: false, rollupOptions: { input: resolve("scripts/storage-check.html") } } })
  await mkdir(out, { recursive: true })
  const page = pathToFileURL(join(built, "scripts", "storage-check.html")).href
  // A headless desktop window may be wider than its screenshot. Constrain the actual sheet viewport.
  const frame = join(built, "scripts", "phone.html")
  await writeFile(frame, `<!doctype html><body style="margin:0"><iframe width="390" height="900" style="border:0"></iframe><script>document.querySelector("iframe").src="storage-check.html"+location.search</script>`)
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
        "--window-size=768,3000",
        "--virtual-time-budget=10000",
        ...flags,
        `${query.includes("phone") ? pathToFileURL(frame).href : page}?${query}`,
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
    )
  const shot = async (name, query, check) => {
    const { stdout } = await chromium(query, "--dump-dom")
    check(stdout.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " "))
    await chromium(query, "--force-device-scale-factor=2", `--screenshot=${join(out, name)}`)
    assert.ok(existsSync(join(out, name)), `${name} was written`)
  }
  for (const narrow of [false, true]) {
    const size = narrow ? "narrow" : "wide"
    const flags = narrow ? ["--window-size=390,900"] : ["--window-size=1100,1000"]
    for (const inbox of [false, true]) {
      const surface = inbox ? "inbox" : "settings"
      const query = ["scratch", "large", narrow && "narrow", inbox && "inbox", inbox && "review"].filter(Boolean).join("&")
      for (const approve of [false, true]) {
        const name = join(out, `${surface}-${size}-${approve ? "receipt" : "copies"}.png`)
        const scene = query + (approve ? "&tidy=held&review&approve" : "")
        const { stdout } = await chromium(scene, ...flags, "--dump-dom")
        await chromium(narrow ? scene + "&phone" : scene, ...flags, `--screenshot=${name}`)
        assert.ok(existsSync(name), name)
        if (approve) {
          if (inbox) assert.ok(!stdout.includes('aria-label="Search project copies"'), "the last approval keeps the receipt in view")
          for (const text of ["3 Threads marked Done", "On hold", "Removed", "Kept", "Undo"])
            assert.ok(stdout.includes(text), `${name} is missing ${text}`)
        } else {
          assert.ok(stdout.includes('aria-label="Search project copies"'), name)
          assert.ok(stdout.includes("280 local copies"), name)
        }
      }
    }
  }
  if (!process.argv.includes("--tidy-only")) for (const theme of ["light", "dark"]) {
    await shot(`disk-budget-storage-${theme}.png`, `theme=${theme}`, (text) => {
      assert.match(text, /Cursor agents/)
      assert.match(text, /Collected by Mako/)
      assert.match(text, /\d+\.\d GB free of 926 GB/)
      assert.doesNotMatch(text, /Under 30\.0 GB free\. Mako frees/, "a disk with room isn't warned about")
      assert.match(text, /Review only .*Mobile release/)
      assert.match(text, /allocated .*cached/)
      assert.doesNotMatch(text, /Remove checkpoints/)
      assert.match(text, /Free space increased by 14\.2 GB when the disk ran low/)
      assert.match(text, /Free space when the disk runs low/)
    })
    await shot(`storage-family-${theme}.png`, `theme=${theme}&open`, (text) => {
      assert.match(text, /phone-open-2 .*a Thread above it is still open.*queue-rules/)
    })
    await shot(`storage-confirm-${theme}.png`, `theme=${theme}&narrow&confirm`, (text) => {
      assert.match(text, /2 checkpoints .*6\.2 GB estimated .*This can’t be undone.*Cancel .*Remove checkpoints/)
    })
    await shot(`disk-budget-storage-freed-${theme}.png`, `theme=${theme}&free`, (text) => {
      assert.match(text, /Cursor agents: freed .* when you asked/)
    })
    await shot(`disk-budget-storage-low-${theme}.png`, `theme=${theme}&storage=low`, (text) => {
      assert.match(text, /Under 30\.0 GB free/)
    })
  }
} finally {
  await rm(work, { recursive: true, force: true })
}
console.log(`Storage screenshots: ${out}`)
