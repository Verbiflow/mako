import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { notarize } from "@electron/notarize"
import { buildBlockMap } from "app-builder-lib/out/targets/blockmap/blockmap.js"

const run = promisify(execFile)

export function macReleaseConfig(config, team) {
  return {
    ...config,
    forceCodeSigning: true,
    extraMetadata: { ...config.extraMetadata, makoDistribution: "signed" },
    mac: { ...config.mac, identity: `(${team})`, type: "distribution", notarize: true },
    artifactBuildCompleted: "./scripts/mac-release-signing.mjs",
  }
}

export async function verifyDeveloperId(path, team, execute = run) {
  assert.match(team, /^[A-Z0-9]{10}$/, "Expected a ten-character Apple Team ID")
  const disk = path.endsWith(".dmg")
  const requirement = [
    "anchor apple generic",
    "certificate 1[field.1.2.840.113635.100.6.2.6] exists",
    "certificate leaf[field.1.2.840.113635.100.6.1.13] exists",
    `certificate leaf[subject.OU] = "${team}"`,
    ...(disk ? [] : ['identifier "dev.mako.app"']),
  ].join(" and ")
  await execute("codesign", ["--verify", "--strict", ...(disk ? [] : ["--deep"]), "--test-requirement", `=${requirement}`, path])
}

// electron-builder notarizes the app, then signs the DMG and computes its update info.
// Stapling changes the DMG, so replace both the blockmap and the info before the feed is written.
export async function artifactBuildCompleted(event) {
  if (!event.file.endsWith(".dmg")) return
  await verifyDeveloperId(event.file, process.env.MAKO_MAC_TEAM_ID)
  await notarize({
    appPath: event.file,
    appleApiKey: process.env.APPLE_API_KEY,
    appleApiKeyId: process.env.APPLE_API_KEY_ID,
    appleApiIssuer: process.env.APPLE_API_ISSUER,
  })
  event.updateInfo = await buildBlockMap(event.file, "gzip", `${event.file}.blockmap`)
}
