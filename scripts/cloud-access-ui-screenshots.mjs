import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

// Settings › Cloud access from `scripts/cloud-access-check.html` (src/dev/cloud-access-check.tsx), in Settings' own
// panes: the projects, one project's clouds with a test passed, AWS's guided setup in its three views, a refusal in
// the cloud's words, each other cloud's setup, and an environment with no cloud logins. Fixture projects and the mock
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
  const chromium = (query, height, ...flags) =>
    run(
      executable,
      [
        "--headless",
        "--disable-gpu",
        "--hide-scrollbars",
        "--allow-file-access-from-files",
        `--user-data-dir=${join(work, "profile")}`,
        `--window-size=1280,${height}`,
        "--virtual-time-budget=10000",
        ...flags,
        `${page}?${query}`,
      ],
      { maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
    )
  const shot = async (name, query, height, check) => {
    const { stdout } = await chromium(query, height, "--dump-dom")
    check(stdout.replace(/<(style|script)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " "))
    await chromium(query, height, "--force-device-scale-factor=2", `--screenshot=${join(out, name)}`)
    assert.ok(existsSync(join(out, name)), `${name} was written`)
  }
  for (const theme of ["light", "dark"]) {
    await shot(`cloud-access-projects-${theme}.png`, `theme=${theme}`, 720, (text) => {
      assert.match(text, /Threads get 15-minute credentials\. No keys are stored\./)
      assert.match(text, /web acme\/web AWS Vault/, "a project's connected clouds, in order")
      assert.match(text, /api acme\/api Google Cloud/)
      assert.match(text, /mobile acme\/mobile Not connected/)
      assert.match(text, /notes Its origin isn’t on GitHub, so it has no cloud Threads to sign in\./)
    })
    await shot(`cloud-access-project-${theme}.png`, `theme=${theme}&project=acme/web&test=aws&claims`, 1040, (text) => {
      assert.match(text, /arn:aws:iam::123456789012:role\/mako-acme-web Every Thread in acme\/web/)
      assert.match(text, /Works .*Signed in as arn:aws:sts::123456789012:assumed-role\/mako-acme-web\/mako-settings-test/)
      assert.match(text, /mako-acme-web on vault\.acme\.example:8200 Only Release, and its Fins/)
      assert.match(text, /Google Cloud Act as a service account through workload identity .*Connect/)
      assert.match(text, /Each Thread signs in with a token from https:\/\/api\.example\.com\/oidc/)
    })
    await shot(`cloud-access-connect-aws-${theme}.png`, `theme=${theme}&project=acme/mobile&connect=aws&account=123456789012`, 1960, (text) => {
      assert.match(text, /aws iam create-open-id-connect-provider --url https:\/\/api\.example\.com\/oidc --client-id-list sts\.amazonaws\.com/)
      assert.match(text, /"api\.example\.com\/oidc:sub": "account\/acct_7Hq2xR\/project\/acme\/mobile\/thread\/\*"/)
      assert.match(text, /Threads get 15-minute credentials for this role\. No keys are stored\./)
      assert.match(text, /Connect AWS/)
    })
  }
  await shot("cloud-access-aws-template-light.png", "theme=light&project=acme/mobile&connect=aws&account=123456789012&view=template", 2040, (text) => {
    assert.match(text, /Type: AWS::IAM::OIDCProvider/)
    assert.match(text, /Download/)
  })
  await shot("cloud-access-aws-policy-light.png", "theme=light&project=acme/mobile&connect=aws&account=123456789012&view=policy", 1560, (text) => {
    assert.match(text, /"Federated": "arn:aws:iam::123456789012:oidc-provider\/api\.example\.com\/oidc"/)
  })
  await shot("cloud-access-refused-light.png", "theme=light&project=acme/api&test=gcp", 820, (text) => {
    assert.match(text, /Refused .*Permission 'iam\.serviceAccounts\.getAccessToken' denied/)
  })
  for (const kind of ["gcp", "azure", "vault", "oidc"])
    await shot(`cloud-access-connect-${kind}-light.png`, `theme=light&project=acme/mobile&connect=${kind}`, kind === "oidc" ? 1240 : 1800, (text) => {
      if (kind === "gcp") assert.match(text, /--attribute-condition='assertion\.project=='\\''acme\/mobile'\\'''/)
      if (kind === "azure") assert.match(text, /"subject": "account\/acct_7Hq2xR\/project\/acme\/mobile"/)
      if (kind === "vault") assert.match(text, /vault write auth\/mako\/config oidc_discovery_url=https:\/\/api\.example\.com\/oidc/)
      if (kind === "oidc") assert.match(text, /JWKS https:\/\/api\.example\.com\/oidc\/jwks/)
    })
  await shot("cloud-access-unavailable-light.png", "theme=light&cloud-access=unavailable", 480, (text) => {
    assert.match(text, /Cloud logins aren't available in this environment yet\./)
    assert.doesNotMatch(text, /acme\/web/, "nothing else")
  })
} finally {
  await rm(work, { recursive: true, force: true })
}
console.log(`Cloud access screenshots: ${out}`)
