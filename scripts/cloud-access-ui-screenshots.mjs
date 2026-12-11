import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

// Settings › Integrations from `scripts/cloud-access-check.html` (src/dev/cloud-access-check.tsx), in Settings' own
// panes: the account's clouds with a test passed, AWS's guided setup in its views and narrowed to a project, a refusal
// in the cloud's words, each other cloud's setup, an environment with no cloud logins, and the page as a phone's and
// an iPad's Settings draw it. Fixture projects and the mock
// bridge only: no host, no home folder. The fixture is built once and opened from disk by a headless Chromium, which
// checks what each must say and writes the screenshots into <out>; no port is taken.
//
//   CHROMIUM_EXECUTABLE=<chromium> node scripts/cloud-access-ui-screenshots.mjs <out>
const run = promisify(execFile)
const executable =
  process.env.CHROMIUM_EXECUTABLE ??
  (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/chromium")
if (!existsSync(executable)) throw new Error(`No Chromium at ${executable}; set CHROMIUM_EXECUTABLE`)

const out = resolve(process.argv[2] ?? "cloud-access-screenshots")
const work = await mkdtemp(join(tmpdir(), "mako-access-shots-"))
try {
  // The mock bridge is in development builds only (`main.tsx`).
  process.env.NODE_ENV = "development"
  const { build } = await import("vite")
  const built = join(work, "build")
  await build({ mode: "development", logLevel: "warn", base: "./", build: { outDir: built, emptyOutDir: true, minify: false, rollupOptions: { input: resolve("scripts/cloud-access-check.html") } } })
  await mkdir(out, { recursive: true })
  const page = pathToFileURL(join(built, "scripts", "cloud-access-check.html")).href
  const chromium = (query, height, width, ...flags) =>
    run(
      executable,
      [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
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
  const shot = async (name, query, height, check, width = 1280) => {
    const { stdout } = await chromium(query, height, width, "--dump-dom")
    check(stdout.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " "))
    await chromium(query, height, width, "--force-device-scale-factor=2", `--screenshot=${join(out, name)}`)
    assert.ok(existsSync(join(out, name)), `${name} was written`)
  }
  for (const theme of ["light", "dark"]) {
    await shot(`cloud-access-account-${theme}.png`, `theme=${theme}&test=aws&claims`, 1100, (text) => {
      assert.match(text, /Connect a cloud once, and every cloud Thread, Apex and Fin in your account can sign in to it/)
      assert.match(text, /AWS arn:aws:iam::123456789012:role\/mako-access Every Thread, Apex and Fin/, "the account's AWS role, everyone's")
      assert.match(text, /Works .*Signed in as arn:aws:sts::123456789012:assumed-role\/mako-access\/mako-settings-test/)
      assert.match(text, /arn:aws:iam::123456789012:role\/mako-acme-api-deploy Only acme\/api/, "a second role, narrowed to one project")
      assert.match(text, /Add another AWS connection/)
      assert.match(text, /mako on vault\.acme\.example:8200 Only Release, and its Fins/)
      assert.match(text, /Azure Sign in as an app registration .*Connect/)
      assert.match(text, /sub_hash/)
      assert.match(text, /Each Thread signs in with a token from https:\/\/api\.example\.com\/oidc/)
    })
    await shot(`cloud-access-connect-aws-${theme}.png`, `theme=${theme}&cloud-access=empty&connect=aws&account=123456789012`, 2100, (text) => {
      assert.match(text, /aws iam create-open-id-connect-provider --url https:\/\/api\.example\.com\/oidc --client-id-list sts\.amazonaws\.com/)
      assert.match(text, /"api\.example\.com\/oidc:sub": "account\/acct_7Hq2xR\/\*"/, "the whole account's Threads, by default")
      assert.match(text, /To narrow it in your cloud, match account\/acct_7Hq2xR\/project\/<owner>\/<repo>\/\* for one project/)
      assert.match(text, /Everyone in the account/)
      assert.match(text, /Connect AWS/)
    })
  }
  await shot("cloud-access-aws-narrowed-light.png", "theme=light&cloud-access=empty&connect=aws&account=123456789012&view=policy&narrow=acme/web", 1900, (text) => {
    assert.match(text, /"api\.example\.com\/oidc:sub": "account\/acct_7Hq2xR\/project\/acme\/web\/\*"/, "narrowed to a project in Mako, the trust follows")
    assert.match(text, /Threads in the projects chosen/)
  })
  await shot("cloud-access-aws-template-light.png", "theme=light&cloud-access=empty&connect=aws&account=123456789012&view=template", 2100, (text) => {
    assert.match(text, /Type: AWS::IAM::OIDCProvider/)
    assert.match(text, /Download/)
  })
  await shot("cloud-access-refused-light.png", "theme=light&test=gcp", 1000, (text) => {
    assert.match(text, /Refused .*Permission 'iam\.serviceAccounts\.getAccessToken' denied/)
  })
  for (const kind of ["gcp", "azure", "vault", "oidc"])
    await shot(`cloud-access-connect-${kind}-light.png`, `theme=light&cloud-access=empty&connect=${kind}`, kind === "oidc" ? 1400 : 2000, (text) => {
      if (kind === "gcp") {
        assert.match(text, /--attribute-mapping=google\.subject=assertion\.sub_hash,/)
        assert.match(text, /--attribute-condition='assertion\.account=='\\''acct_7Hq2xR'\\'''/)
      }
      if (kind === "azure") assert.match(text, /"subject": "account\/acct_7Hq2xR"/)
      if (kind === "vault") assert.match(text, /vault write auth\/mako\/config oidc_discovery_url=https:\/\/api\.example\.com\/oidc/)
      if (kind === "oidc") assert.match(text, /JWKS https:\/\/api\.example\.com\/oidc\/jwks/)
    })
  await shot("cloud-access-unavailable-light.png", "theme=light&cloud-access=unavailable", 480, (text) => {
    assert.match(text, /Cloud logins aren't available in this environment yet\./)
    assert.doesNotMatch(text, /acme\/web/, "nothing else")
  })
  // A phone's Settings and an iPad's: the same page, its rows' actions under them, the setup's fields stacked.
  for (const [form, width] of [["phone", 390], ["ipad", 820]]) {
    await shot(`cloud-access-${form}-light.png`, `theme=light&touch&width=${width}&test=aws`, 1500, (text) => {
      assert.match(text, /Every Thread, Apex and Fin/)
      assert.match(text, /Test Edit Disconnect/)
    }, width)
    await shot(`cloud-access-${form}-connect-light.png`, `theme=light&touch&width=${width}&cloud-access=empty&connect=aws&account=123456789012`, 2600, (text) => {
      assert.match(text, /Connect AWS/)
    }, width)
  }
} finally {
  await rm(work, { recursive: true, force: true })
}
console.log(`Cloud access screenshots: ${out}`)
