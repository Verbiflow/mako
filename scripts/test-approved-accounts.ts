import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AccountUsage, HarnessAccount } from "@mako/host/contracts/accounts"
import { finLogin } from "@mako/host/contracts/fin-tuning"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { accountAdmission } from "@mako/host/harnesses/execution-admission"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { ProviderRegistry } from "@mako/host/harnesses/registry"

const root = mkdtempSync(join(tmpdir(), "approved-logins-"))
try {
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  const login: HarnessAccount = { harness: "fixture", name: "default", dir: root, active: true, portableIdentity: "a".repeat(64) }
  const approved = finLogin(login)!
  const window = { usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() + 4 * 3_600_000 }
  const full = { status: "ok" as const, windows: [window] }
  let usage: AccountUsage = full
  const manual = Promise.withResolvers<"reset">()
  registry.register({
    provider: "fixture", mode: "selectable", label: "Fixture", loginCommand: "fixture",
    accountEnv: async (_selection, base) => base,
    selectedAccount: () => ({ name: login.name }),
    credentialRevision: async () => "fixture",
    listAccounts: async () => [login],
    removeAccount: async () => { throw new Error("Unexpected removal") },
    accountUsage: async () => usage,
    useResetCredit: () => manual.promise,
  })
  const accounts = new HarnessAccounts(registry, new AccountRoot(root))
  const check = (source: boolean, resets = true) => accounts.verifyLimitAccount("fixture", login.name, approved, "exact", source, resets)
  assert.ok((await check(true))?.())
  assert.equal(await check(false), undefined)
  usage = { ...full, resetCredits: { available: 1, expiresAt: null } }
  assert.equal(await check(true), undefined, "a long wait has a reset to try first")
  const beforeReset = await check(true, false)
  assert.ok(beforeReset?.())
  const resetting = accounts.useResetCredit("fixture", login.name, "manual")
  assert.equal(beforeReset?.(), false, "manual reset immediately cancels a move before admission")
  assert.equal(await check(true, false), undefined, "a pending manual reset wins with auto disabled")
  manual.resolve("reset")
  await resetting
  assert.equal(beforeReset?.(), false, "the old approval cannot revive after the reset")
  usage = { ...full, balances: [{ label: "Prepaid", unit: "credits", remaining: 1, prepaid: true }] }
  assert.equal(await check(true), undefined)
  const ready = await check(false)
  assert.ok(ready?.())
  await accounts.changing("fixture", login.name, async () => {})
  assert.equal(ready?.(), false, "a concurrent account change invalidates the decision")
  usage = { ...full, balances: [{ label: "Extra usage", unit: "usd", remaining: 1 }] }
  assert.equal(await check(false), undefined, "extra usage is not plan room")
  usage = { ...full, windows: [{ ...window, usedPercent: 10 }] }
  assert.ok((await check(false))?.())
  usage = { status: "error" }
  assert.equal(await check(false), undefined, "a failed refresh cannot borrow last good usage")
  const admission = accountAdmission(accounts)
  const launch = await accounts.launch("fixture", {}, { account: login.name })
  await admission.assertCurrent("fixture", launch, login.name, approved)
  login.portableIdentity = "b".repeat(64)
  await assert.rejects(admission.assertCurrent("fixture", launch, login.name, approved), /approved login changed/)
  const replacement = await accounts.launch("fixture", {}, { account: login.name })
  await assert.rejects(admission.assertCurrent("fixture", replacement, login.name, approved), /approved login changed/)
  usage = full
  assert.equal(await check(true), undefined, "the same slot no longer belongs to the approved login")
  console.log("Approved account identity, plan room, reset priority and changes during a decision: ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
