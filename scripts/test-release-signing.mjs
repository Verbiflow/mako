import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { parse } from "yaml"
import { validateConfiguration } from "app-builder-lib/out/util/config/config.js"
import { resolveFunction } from "app-builder-lib/out/util/resolve.js"
import { macReleaseConfig, verifyDeveloperId, artifactBuildCompleted } from "./mac-release-signing.mjs"
import { releaseSigning } from "./release-signing.mjs"
import { verifySignedHelper, verifyWindowsSigning } from "./verify-windows-signing.mjs"

const team = "ABCDEFGHIJ"
const publisher = "Example"
const mac = {
  MAKO_MAC_TEAM_ID: team, CSC_LINK: "present", CSC_KEY_PASSWORD: "present",
  APPLE_API_KEY_P8: "present", APPLE_API_KEY_ID: "present", APPLE_API_ISSUER: "present",
}
const azure = {
  MAKO_WINDOWS_PUBLISHER: publisher,
  AZURE_TENANT_ID: "present", AZURE_CLIENT_ID: "present", AZURE_CLIENT_SECRET: "present",
  MAKO_AZURE_SIGNING_ENDPOINT: "https://example.com", MAKO_AZURE_SIGNING_ACCOUNT: "present", MAKO_AZURE_SIGNING_PROFILE: "present",
}
const certificate = { MAKO_WINDOWS_PUBLISHER: publisher, WIN_CSC_LINK: "present", WIN_CSC_KEY_PASSWORD: "present" }

for (const platform of ["windows", "mac"]) {
  assert.equal(releaseSigning(platform, {}).kind, "unsigned")
  assert.throws(() => releaseSigning(platform, { MAKO_REQUIRE_SIGNING: "1" }), /Missing/)
  assert.throws(() => releaseSigning(platform, { MAKO_REQUIRE_SIGNING: "typo" }), /MAKO_REQUIRE_SIGNING/)
  const result = spawnSync(process.execPath, ["scripts/release-signing.mjs", platform, "--require-signed"], { env: {}, encoding: "utf8" })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Missing/)
  assert.equal(result.stdout, "")
  const packaging = spawnSync(process.execPath, [`scripts/package-${platform}.mjs`], {
    env: { MAKO_REQUIRE_SIGNING: "1" }, encoding: "utf8",
  })
  assert.equal(packaging.status, 1)
  assert.match(packaging.stderr, /Missing .* release signing inputs/)
}
for (const [platform, inputs, kind] of [["mac", mac, "developer-id"], ["windows", azure, "azure-trusted-signing"], ["windows", certificate, "certificate"]]) {
  assert.equal(releaseSigning(platform, inputs, true).kind, kind)
  for (const name of Object.keys(inputs)) {
    assert.throws(() => releaseSigning(platform, { ...inputs, [name]: " " }), /Missing/)
    assert.throws(() => releaseSigning(platform, { [name]: inputs[name] }))
  }
}
assert.throws(() => releaseSigning("windows", { ...azure, WIN_CSC_LINK: "present" }), /one Windows/)
assert.throws(() => releaseSigning("windows", { ...certificate, ...azure }), /one Windows/)
assert.throws(() => releaseSigning("mac", { ...mac, MAKO_MAC_TEAM_ID: "-" }), /Team ID/)

const { build } = JSON.parse(readFileSync("package.json", "utf8"))
const config = macReleaseConfig(build, team)
assert.equal(config.mac.identity, `(${team})`)
assert.equal(config.extraMetadata.makoDistribution, "signed")
assert.equal(config.forceCodeSigning, true)
assert.equal(build.extraMetadata.makoDistribution, "unsigned")
await validateConfiguration(config, { isEnabled: false })
assert.equal(await resolveFunction("module", config.artifactBuildCompleted, "artifactBuildCompleted", process.cwd()), artifactBuildCompleted)
for (const inputs of [azure, certificate]) {
  const { win } = releaseSigning("windows", inputs)
  assert.equal((win.azureSignOptions ?? win.signtoolOptions).publisherName, publisher)
  await validateConfiguration({ ...build, forceCodeSigning: true, win: { ...build.win, ...win } }, { isEnabled: false })
}

// The native verifier must reject a failed, interrupted or incomplete result before publication.
const interrupted = new Error("interrupted")
for (const file of ["Mako.app", "Mako-arm64.dmg"]) {
  await assert.rejects(verifyDeveloperId(file, team, async (command, args) => {
    assert.equal(command, "codesign")
    const requirement = args.at(-2)
    assert.ok(requirement.includes(`certificate leaf[subject.OU] = "${team}"`))
    assert.ok(requirement.includes("1.2.840.113635.100.6.1.13"))
    assert.equal(requirement.includes('identifier "dev.mako.app"'), file.endsWith(".app"))
    throw interrupted
  }), interrupted)
}
const files = ["Mako.exe", "Mako-Setup-x64.exe"]
const feed = "publisherName: [Example]"
assert.throws(() => verifyWindowsSigning(files, publisher, "publisherName: [Other]"), /updater/)
assert.throws(() => verifyWindowsSigning(files, publisher, feed, () => { throw interrupted }), interrupted)
for (const result of ['"Example"', '"Example"\n"Other"', '"Other"\n"Example"', ""]) {
  assert.throws(() => verifyWindowsSigning(files, publisher, feed, () => result))
}

// Synthetic PE layout only. This checks the frozen bytes independently of Windows trust.
const original = Buffer.alloc(513)
original.writeUInt32LE(128, 0x3c)
original.writeUInt32LE(0x4550, 128)
original.writeUInt16LE(0x20b, 152)
const changed = Buffer.alloc(536)
original.copy(changed)
changed.writeUInt32LE(42, 216)
changed.writeUInt32LE(520, 296)
changed.writeUInt32LE(16, 300)
verifySignedHelper(original, Buffer.from(changed))
for (const offset of [0, 512, 514, 296, 300]) {
  const altered = Buffer.from(changed)
  altered[offset] ^= 1
  assert.throws(() => verifySignedHelper(original, altered))
}

for (const [workflow, job, inputs] of [["release", "macos-arm64", mac], ["windows-release", "windows-x64", { ...certificate, ...azure }]]) {
  const { jobs } = parse(readFileSync(`.github/workflows/${workflow}.yml`, "utf8"))
  const { steps, env } = jobs[job]
  const preflight = steps.findIndex((step) => step.run?.includes("scripts/release-signing.mjs"))
  assert.ok(preflight >= 0 && preflight < steps.findIndex((step) => step.uses?.includes("install-dependencies")))
  const packaging = steps.find((step) => step.env && step.run?.includes("node scripts/package-"))
  assert.deepEqual(steps[preflight].env, packaging.env)
  for (const name of [...Object.keys(inputs), "MAKO_REQUIRE_SIGNING"]) {
    assert.match(env[name] ?? packaging.env[name], /startsWith\(github.ref, 'refs\/tags\/v'\)/)
  }
}
console.log("Release signing requires complete inputs and rejects wrong publishers, interrupted checks and changed helper bytes")
