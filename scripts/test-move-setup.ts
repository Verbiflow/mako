import assert from "node:assert/strict"
import { test } from "node:test"
import type { CloudSignInsState } from "@mako/host/contracts/cloud-sign-ins"
import type { ProjectVariablesView } from "@mako/host/contracts/project-variables"
import { deviceSetupLine, moveSetup, readMoveSetup, variableSummary } from "@/state/move-setup"

const now = Date.now()
const signIns: CloudSignInsState = {
  sharing: true,
  checkedAt: new Date(now).toISOString(),
  harnesses: [{ harness: "fixture", label: null, status: "sent", expiresAt: null }],
}
const common = { updatedAt: now, updatedBy: { kind: "web" as const } }
const view: ProjectVariablesView = {
  state: "ready", project: "/shop", repository: "https://github.com/acme/shop", here: true, devices: ["mac", "linux"],
  variables: [
    { ...common, name: "ONE", scope: "personal" },
    { ...common, name: "ONE", scope: "project" },
    { ...common, name: "TWO", scope: "thread", thread: "this" },
    { ...common, name: "THREE", scope: "thread", thread: "another" },
  ],
}

test("one listing for every device, counting effective names only for this Thread", async () => {
  let calls = 0
  Object.assign(globalThis, { window: { mako: {
    projectVariables: async () => { calls++; return view },
    cloudSignIns: async (mode: string) => { assert.equal(mode, "current"); return signIns },
  } } })
  const offline = await readMoveSetup("/shop", "this", "fixture", false)
  assert.equal(offline.signIn, "unknown")
  assert.equal(offline.count, undefined)
  const setup = await readMoveSetup("/shop", "this", "fixture", true)
  assert.equal(setup.count, 2)
  assert.equal(setup.signIn, "configured")
  assert.match(deviceSetupLine(setup, "linux"), /2 saved variables enabled/)
  assert.match(deviceSetupLine(setup, "windows"), /Variables off/)
  assert.equal(calls, 1)
  assert.ok(!JSON.stringify(setup).includes("ONE"))
})

test("absent access, offline metadata and expired sign-ins never say ready", () => {
  const unknown = moveSetup({ ...view, problem: "offline" }, "this", undefined, "fixture", now)
  assert.equal(unknown.signIn, "unknown")
  assert.equal(variableSummary(unknown.count), "Variables unverified")
  assert.match(deviceSetupLine(unknown, "mac"), /unverified/)
  assert.equal(moveSetup(view, "this", { ...signIns, sharing: false }, "fixture", now).signIn, "local")
  assert.equal(moveSetup(view, "this", signIns, "fixture", now + 60_000).signIn, "unknown")
  assert.equal(moveSetup(view, "this", signIns, "elsewhere", now).signIn, "unknown")
  const expired = { ...signIns, harnesses: [{ ...signIns.harnesses[0]!, expiresAt: new Date(now).toISOString() }] }
  assert.equal(moveSetup(view, "this", expired, "fixture", now).signIn, "expired")
})
