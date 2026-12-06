import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import { join } from "node:path"
import { memorySecrets, SecretLocked, type Secrets } from "@mako/host/base/secrets"
import { accountIdentity, apiKeyLabel, type HarnessAccount } from "@mako/host/contracts/accounts"
import { limitOffer } from "@mako/host/contracts/account-usage"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { accountLabel } from "../src/lib/account-health"

/**
 * How an account is named, the one rule every surface follows (`accountIdentity`): the composer's model chip
 * (`accountLabel`), Settings, the limit and switch cards and the host's own lines. A Gemini API key's account read
 * "key.947ec83a-c7…" in the chip; it reads "Gemini API key ••••c7ab" now, and never more of the key than its last four.
 * Fixture keys only, an in-memory secret store and a scratch account root.
 */

/** A made-up key: no provider issued it. */
const KEY = "AIza-fixture-not-a-real-key-0000c7ab"
const OTHER = "AIza-fixture-not-a-real-key-00001f2e"
const KEY_ID = "key.947ec83a-c7ab-4c4e-9d1a-0123456789ab"

// The label: the key's name and its last four characters, nothing more of it.
assert.equal(apiKeyLabel("Gemini API key", KEY), "Gemini API key ••••c7ab")
assert.equal(apiKeyLabel("Gemini API key", `  ${KEY}\n`), "Gemini API key ••••c7ab", "a pasted key's spaces aren't its ending")
assert.ok(!apiKeyLabel("Gemini API key", KEY).includes(KEY.slice(-5)), "never more than four characters of the key")
assert.equal(apiKeyLabel("Gemini API key", "short-key"), "Gemini API key", "a key too short to show any of it shows none")
console.log("ok  an API key's label is its name and last four characters")

// The rule: the email, else the harness's label, else words; never a name Mako made.
const named = (account: Partial<HarnessAccount> & { name: string }) => accountIdentity(account)
assert.equal(named({ name: KEY_ID, authType: "api", source: "mako", label: "Gemini API key ••••c7ab" }), "Gemini API key ••••c7ab")
assert.equal(named({ name: KEY_ID, authType: "api", source: "mako" }), "API key", "a key the store couldn't open is still no id")
assert.equal(named({ name: "account-1a2b3c4d", source: "mako", email: "ada@example.com" }), "ada@example.com")
assert.equal(named({ name: "account-1a2b3c4d", source: "mako" }), "Account added in Mako")
assert.equal(named({ name: "default", source: "cli", route: "native" }), "Your terminal’s login")
assert.equal(named({ name: "account-1a2b3c4d", source: "mako", label: "my-project · us-central1" }), "my-project · us-central1")
console.log("ok  every account is named by its email, its harness's label or words, never by Mako's id")

// The composer's model chip follows the same rule; a shared email still says which org.
const key = { name: KEY_ID, authType: "api" as const, source: "mako" as const, label: "Gemini API key ••••c7ab" }
assert.equal(accountLabel(key), "Gemini API key ••••c7ab")
assert.equal(accountLabel({ name: KEY_ID, authType: "api", source: "mako" }), "API key")
assert.equal(accountLabel({ name: "default", source: "cli", route: "native" }), "Your terminal’s login")
assert.equal(accountLabel({ name: "account-a", email: "ada@example.com", plan: "Team" }, [{ name: "account-b", email: "ada@example.com" }]), "ada@example.com · Team")
console.log("ok  the model chip names a key account by its key's ending")

// A limit's offer carries what names each side, so a switch card reads the same label.
const offer = limitOffer("antigravity", [
  { name: "default", source: "cli", route: "native", active: true, usage: { status: "ok", windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: null }] } },
  { ...key, usage: { status: "unavailable", detail: "Usage is billed to your Gemini API key." } },
], Date.now(), true)
assert.ok(offer?.to, "a refusal offers the key account")
assert.equal(accountIdentity(offer.to), "Gemini API key ••••c7ab")
console.log("ok  a limit card's switch names the key account by its ending")

// Antigravity's saved keys, as Settings saves a pasted one: listed by their endings, read from the store once a version.
const root = await mkdtemp(join(os.tmpdir(), "mako-account-names-"))
try {
  const accountRoot = new AccountRoot(join(root, ".mako"))
  const store = memorySecrets()
  let reads = 0
  let locked = false
  const secrets: Secrets = {
    ...store,
    async read(kind, name) {
      reads++
      if (locked) throw new SecretLocked("unavailable")
      return store.read(kind, name)
    },
  }
  const saving = antigravityAccounts(accountRoot, secrets)
  await saving.addApiKey!(KEY_ID, KEY)
  const keyAccounts = async (capability: typeof saving) => (await capability.listAccounts(null)).filter((account) => account.authType === "api")
  assert.deepEqual((await keyAccounts(saving)).map((account) => account.label), ["Gemini API key ••••c7ab"])
  assert.equal(reads, 0, "a key saved here is named as it's saved, without reading it back")

  // Another host on the same store (the app restarted) reads each key once, then names it from memory.
  const restarted = antigravityAccounts(accountRoot, secrets)
  await keyAccounts(restarted)
  await keyAccounts(restarted)
  assert.equal(reads, 1, "one read per saved version")
  for (const account of await keyAccounts(restarted)) {
    assert.equal(account.label, "Gemini API key ••••c7ab")
    assert.ok(!JSON.stringify(account).includes(KEY.slice(0, -4)), "the listing carries no more of the key than its ending")
  }

  // A key the keychain won't open now is still listed, as "API key", never by its id.
  const lockedOut = antigravityAccounts(accountRoot, secrets)
  locked = true
  const [unread] = await keyAccounts(lockedOut)
  assert.ok(unread)
  assert.equal(unread.label, undefined)
  assert.equal(accountIdentity(unread), "API key")
  locked = false

  // A second key: each is told apart by its own ending.
  await saving.addApiKey!("key.1f2e3d4c-0000-4000-8000-000000001f2e", OTHER)
  assert.deepEqual((await keyAccounts(saving)).map((account) => account.label).sort(), ["Gemini API key ••••1f2e", "Gemini API key ••••c7ab"])
  console.log("ok  saved Gemini keys are listed by their endings, read from the store once a version")
} finally {
  await rm(root, { recursive: true, force: true })
}
