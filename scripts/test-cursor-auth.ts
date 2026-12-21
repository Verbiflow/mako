import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CURSOR_SDK_AUTH_REFUSED_MS,
  CURSOR_SDK_AUTH_RETRY_MS,
  CURSOR_SDK_AUTH_TTL_MS,
  CursorSdkAuth,
  rejectionText,
  CURSOR_UNREACHED,
  type CursorSdkProbeClient,
  type CursorSdkSpawnOptions,
} from "@mako/host/harnesses/cursor/sdk/auth"
import { CursorSdkError } from "@mako/host/harnesses/cursor/sdk/client"
import {
  CursorCredentialStore,
  CursorCredentialStoreError,
  parseCursorApiKey,
} from "@mako/host/harnesses/cursor/sdk/credentials"
import { authenticationFailure } from "@mako/host/harnesses/cursor/sdk/driver"
import { cursorConnection, cursorConnectionState } from "@mako/host/harnesses/cursor/connection"
import { CURSOR_SDK_WIRE_VERSION, type SdkMethod, type SdkResult } from "@mako/host/harnesses/cursor/sdk/wire"
import { wrappedKey } from "@mako/host/base/data-key"
import { aesSealer, fileSecrets } from "@mako/host/base/secrets"
import { keychainReachable, NO_SAFE_STORAGE } from "@mako/host/base/secure-storage"
import type { WrappingKeys } from "@mako/host/base/wrapping-keys"
import { electronSafeStorage } from "../electron/secure-storage-electron.ts"
import { standInKeychain, standInWrapping } from "./lib/stand-in-keychain.ts"

/**
 * Cursor's SDK sign-in: which key a child runs under, how a pasted or minted
 * key is verified and stored, and what the Settings row is told. Every child
 * here is a fake that answers `me` by the key in its environment, so a key
 * is judged the way Cursor judges it — by the answer, not its shape.
 */

const KEY_GOOD = "key_good_0123456789abcdef"
const KEY_CLI = "key_cli_0123456789abcdef"
const KEY_BAD = "key_bad_0123456789abcdef"
/** A key whose check can't reach Cursor at all. */
const KEY_OFFLINE = "key_offline_0123456789ab"
const KEY_MINTED = "key_minted_0123456789abcdef"

/** The stand-in keychain the host's wrapping key is kept in, and one that can't be asked. */
const login = standInKeychain()
const shut = standInKeychain()
shut.open = false
const keys = standInWrapping(login, "helper")
const locked = standInWrapping(shut, "helper")

/** The fake child's reply per method; an unlisted method is a test failure. */
type FakeAnswers = { [Method in SdkMethod]?: () => SdkResult<Method> }

interface Fake {
  spawned: string[]
  logins: number
  logouts: number
  sdkFile: "logged-in" | "logged-out"
}

/** A child that knows three keys: good and cli work, bad is refused; without a key the SDK's own file answers. */
function fakeClient(fake: Fake, options: CursorSdkSpawnOptions): CursorSdkProbeClient {
  const key = options.env.CURSOR_API_KEY
  fake.spawned.push(key ?? "<none>")
  const refuse = () =>
    new CursorSdkError({ kind: "authentication", message: "Unauthorized: the API key is invalid or has been revoked", code: "unauthenticated" })
  return {
    hello: async () => ({ wire: CURSOR_SDK_WIRE_VERSION, sdkVersion: "test", node: process.version }),
    request: async <Method extends SdkMethod>(method: Method): Promise<SdkResult<Method>> => {
      const answers: FakeAnswers = {
        me: () => {
          if (key === KEY_GOOD) return { email: "kash@example.com", apiKeyName: "laptop", createdAt: "2026-09-01T00:00:00Z" }
          if (key === KEY_CLI) return { email: "cli@example.com", apiKeyName: "cursor-agent", createdAt: "2026-09-01T00:00:00Z" }
          if (key === KEY_MINTED) return { email: "kash@example.com", apiKeyName: "Mako", createdAt: "2026-09-13T00:00:00Z" }
          if (key === KEY_OFFLINE) throw new Error("fetch failed: getaddrinfo ENOTFOUND api.cursor.com")
          throw refuse()
        },
        authStatus: () =>
          fake.sdkFile === "logged-in" ? { status: "logged-in", email: "file@example.com" } : { status: "logged-out" },
        login: () => {
          fake.logins += 1
          options.onEvent({ event: "login-url", url: "https://cursor.com/loginDeepControl?x=1" })
          return { apiKey: KEY_MINTED, email: "kash@example.com", apiKeyExpiresAtMs: 4_102_444_800_000 }
        },
        logout: () => {
          fake.logouts += 1
          fake.sdkFile = "logged-out"
          return {}
        },
      }
      const answer = answers[method]
      if (!answer) throw new Error(`unexpected ${method}`)
      return answer()
    },
    close: async () => undefined,
  }
}

const root = mkdtempSync(join(tmpdir(), "mako-fixture-cursor-auth-"))
try {
  let clock = 1_000_000
  const opened: string[] = []
  /** The host's store under a stand-in keychain; each case keeps its key under its own name. */
  const vault = join(root, "secrets")
  const secrets = (wrapping: WrappingKeys = keys) => fileSecrets(vault, aesSealer(wrappedKey(join(vault, "data-key"), { wrapping, safeStorage: NO_SAFE_STORAGE, migrate: false })))
  const make = (options: { env?: NodeJS.ProcessEnv; wrapping?: WrappingKeys; cliKey?: string | null; fake?: Partial<Fake>; name?: string }) => {
    const fake: Fake = { spawned: [], logins: 0, logouts: 0, sdkFile: "logged-out", ...options.fake }
    const credentials = new CursorCredentialStore(secrets(options.wrapping), options.name)
    const auth = new CursorSdkAuth({
      env: async () => options.env ?? {},
      openUrl: async (url) => {
        opened.push(url)
      },
      credentials,
      cliKey: async () => options.cliKey ?? null,
      client: (spawn) => fakeClient(fake, spawn),
      now: () => clock,
    })
    return { auth, fake, credentials }
  }

  // Credentials: shape check before any spawn; encrypted at rest; a locked
  // keychain refuses to save and names the lock when loading.
  assert.equal(parseCursorApiKey(`  ${KEY_GOOD}\n`), KEY_GOOD)
  assert.throws(() => parseCursorApiKey("short"), /whole API key/)
  assert.throws(() => parseCursorApiKey("has spaces in it and is long enough"), /whole API key/)
  {
    const store = new CursorCredentialStore(secrets(), "c1")
    assert.equal(await store.load(), null)
    await store.save({ version: 1, apiKey: KEY_GOOD, method: "pasted", keyName: "laptop", savedAt: "2026-09-13T00:00:00Z" })
    assert.ok(!readFileSync(join(vault, "saved-key", "c1.json")).includes(KEY_GOOD), "the record never holds the key in clear")
    assert.equal((await store.load())?.apiKey, KEY_GOOD)
    const firstRevision = (await store.load())?.revision
    assert.ok(firstRevision)
    await store.save({ version: 1, apiKey: KEY_GOOD, method: "pasted", savedAt: "2026-09-13T00:00:00Z" })
    assert.notEqual((await store.load())?.revision, firstRevision, "each save records a new opaque revision, even for the same key")
    await store.clear()
    assert.equal(await store.load(), null)
    const lockedStore = new CursorCredentialStore(secrets(locked), "c1")
    await assert.rejects(lockedStore.save({ version: 1, apiKey: KEY_GOOD, method: "pasted", savedAt: "" }), CursorCredentialStoreError)
    writeFileSync(join(vault, "saved-key", "c2.json"), "garbage")
    await assert.rejects(new CursorCredentialStore(secrets(), "c2").load(), /could not be opened/)
    await new CursorCredentialStore(secrets(), "c3").save({ version: 1, apiKey: KEY_GOOD, method: "pasted", savedAt: "" })
    await assert.rejects(new CursorCredentialStore(secrets(locked), "c3").load(), /locked/)
    await new CursorCredentialStore(secrets(), "c4").save({ version: 1, apiKey: KEY_GOOD, method: "pasted", savedAt: "", expiresAt: "2027-02-01T00:00:00.000Z" })
    assert.equal((await secrets().read("saved-key", "c4"))?.expiresAt, "2027-02-01T00:00:00.000Z", "the key's expiry is the record's")
  }

  // Precedence: the host's env first, then Mako's key, then the CLI's, then the SDK's file.
  {
    const { auth, fake } = make({ env: { CURSOR_API_KEY: KEY_GOOD }, cliKey: KEY_CLI })
    const status = await auth.status()
    assert.deepEqual(status.state, { status: "signed-in", source: "env", email: "kash@example.com", keyName: "laptop" })
    assert.equal((await auth.childEnv()).CURSOR_API_KEY, KEY_GOOD)
    const launch = await auth.childLaunch()
    assert.equal(launch.credential.kind, "configured")
    if (launch.credential.kind === "configured") {
      assert.equal(launch.credential.source, "env")
      assert.equal(launch.credential.revision.kind, "unavailable")
    }
    assert.ok(!JSON.stringify(launch.credential).includes(KEY_GOOD), "public credential facts never contain key material")
    assert.equal(fake.spawned.length, 1, "childEnv spawns nothing")
    assert.equal(await auth.status(), status, "a fresh answer is reused")
    clock += CURSOR_SDK_AUTH_TTL_MS
    await auth.status()
    assert.equal(fake.spawned.length, 2, "a stale answer is re-asked")
  }
  {
    const { auth } = make({ cliKey: KEY_CLI })
    assert.deepEqual((await auth.status()).state, { status: "signed-in", source: "cli", email: "cli@example.com", keyName: "cursor-agent" })
    assert.equal((await auth.childEnv()).CURSOR_API_KEY, KEY_CLI, "the CLI's login runs the child")
  }
  {
    const { auth, fake } = make({ fake: { sdkFile: "logged-in" } })
    assert.deepEqual((await auth.status()).state, { status: "signed-in", source: "sdk", email: "file@example.com" })
    assert.equal((await auth.childEnv()).CURSOR_API_KEY, undefined, "the SDK reads its own file")
    assert.deepEqual(fake.spawned, ["<none>"])
  }
  {
    const { auth } = make({})
    assert.deepEqual((await auth.status()).state, { status: "signed-out" })
  }
  // A session starting asks on its own child, which runs under the key the answer is about: no child is spawned for
  // it, and the session's is left running. A child under another key answers nothing here.
  {
    const { auth, fake } = make({ fake: { sdkFile: "logged-in" } })
    const running = fakeClient(fake, { owner: "session", cwd: root, env: {}, onEvent: () => undefined })
    let closed = false
    const session = { ...running, close: async () => { closed = true } }
    assert.deepEqual((await auth.status(false, { client: session, apiKey: undefined })).state, { status: "signed-in", source: "sdk", email: "file@example.com" })
    assert.deepEqual(fake.spawned, ["<none>"], "only the session's own child")
    assert.equal(closed, false, "which keeps running")
  }
  {
    const { auth, fake } = make({ env: { CURSOR_API_KEY: KEY_GOOD } })
    const other = fakeClient(fake, { owner: "session", cwd: root, env: { CURSOR_API_KEY: KEY_CLI }, onEvent: () => undefined })
    assert.equal((await auth.status(false, { client: other, apiKey: KEY_CLI })).state.status, "signed-in")
    assert.deepEqual(fake.spawned, [KEY_CLI, KEY_GOOD], "a child under another key isn't asked: one is spawned under the key resolved")
    const same = fakeClient(fake, { owner: "session", cwd: root, env: { CURSOR_API_KEY: KEY_GOOD }, onEvent: () => undefined })
    assert.equal((await auth.status(true, { client: same, apiKey: KEY_GOOD })).state.status, "signed-in")
    assert.deepEqual(fake.spawned, [KEY_CLI, KEY_GOOD, KEY_GOOD], "one under the same key answers, and nothing more is spawned")
  }

  // A pasted key is verified before it is saved; a refused one leaves the store untouched.
  {
    const name = "pasted"
    const { auth, fake, credentials } = make({ name, cliKey: KEY_CLI })
    const changes: string[] = []
    auth.onChange((snapshot) => changes.push(snapshot.state.status === "signed-in" ? snapshot.state.source : "out"))
    await assert.rejects(auth.signInWithKey(KEY_BAD), { name: "CursorSdkError", kind: "authentication" })
    assert.equal(await credentials.load(), null, "a refused key is not saved")
    const signedIn = await auth.signInWithKey(KEY_GOOD)
    assert.deepEqual(signedIn.state, { status: "signed-in", source: "mako", method: "pasted", email: "kash@example.com", keyName: "laptop" })
    assert.equal((await credentials.load())?.apiKey, KEY_GOOD)
    assert.equal((await auth.childEnv()).CURSOR_API_KEY, KEY_GOOD, "Mako's key now outranks the CLI's")
    const configured = (await auth.childLaunch()).credential
    assert.equal(configured.kind, "configured")
    if (configured.kind === "configured") {
      assert.equal(configured.source, "mako")
      assert.equal(configured.revision.kind, "reported")
    }
    const admitted: NodeJS.ProcessEnv = { PATH: "/fixture/bin", MAKO_THREAD_PORT: "20020", ADMITTED_ACCOUNT: "one" }
    const resolved = await auth.childLaunch(admitted)
    assert.equal(resolved.env.CURSOR_API_KEY, KEY_GOOD, "an admitted base environment still resolves Mako's saved credential")
    assert.equal(resolved.env.PATH, admitted.PATH)
    assert.equal(resolved.env.MAKO_THREAD_PORT, admitted.MAKO_THREAD_PORT)
    assert.equal(resolved.env.ADMITTED_ACCOUNT, admitted.ADMITTED_ACCOUNT)
    assert.equal(admitted.CURSOR_API_KEY, undefined, "resolution does not mutate the admitted base environment")
    assert.deepEqual(resolved.credential, configured, "the resolved environment carries the same public credential revision")
    assert.deepEqual(changes, ["mako"])
    // Sign-out forgets Mako's key and the SDK's file; the CLI's login remains and is reported as such.
    const after = await auth.signOut()
    assert.equal(fake.logouts, 1)
    assert.equal(await credentials.load(), null)
    assert.deepEqual(after.state, { status: "signed-in", source: "cli", email: "cli@example.com", keyName: "cursor-agent" })
    assert.deepEqual(changes, ["mako", "cli"])
  }

  // The browser mint: the URL goes to the host, the minted key to Mako's store, with its expiry.
  {
    const name = "browser"
    const { auth, fake, credentials } = make({ name })
    const result = await auth.signInWithBrowser()
    assert.equal(fake.logins, 1)
    assert.deepEqual(opened, ["https://cursor.com/loginDeepControl?x=1"])
    assert.deepEqual(result.state, {
      status: "signed-in",
      source: "mako",
      method: "browser",
      email: "kash@example.com",
      keyName: "Mako",
      expiresAt: "2100-01-01T00:00:00.000Z",
    })
    assert.equal((await credentials.load())?.apiKey, KEY_MINTED)
    assert.equal((await auth.childEnv()).CURSOR_API_KEY, KEY_MINTED)
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(make({ name: "aborted" }).auth.signInWithBrowser(controller.signal), /cancelled/)
  }

  // A saved key Cursor no longer accepts: the probe says so, in terms of the source and the fix.
  {
    const name = "revoked"
    const store = new CursorCredentialStore(secrets(), name)
    await store.save({ version: 1, apiKey: KEY_BAD, method: "pasted", savedAt: "" })
    const { auth, fake } = make({ name })
    const status = await auth.status()
    assert.equal(status.state.status, "signed-out")
    assert.ok(status.state.status === "signed-out" && status.state.problem?.source === "mako")
    assert.match(status.state.problem.message, /rejected the saved key/)
    assert.doesNotMatch(status.state.problem.message, /Unauthorized|revoked\)/, "Cursor's own words are the log's")
    assert.equal((await auth.childEnv()).CURSOR_API_KEY, KEY_BAD, "the child still gets the key; the rejection is Cursor's to make")
    await auth.status()
    assert.equal(fake.spawned.length, 1, "a rejection is not re-asked at once")
    // An open window goes on asking each minute, and Cursor would say the same of the same key every time.
    for (let minute = 0; minute < 30; minute++) {
      clock += 60_000
      assert.deepEqual((await auth.status()).state, status.state)
    }
    assert.equal(fake.spawned.length, 1, "nor while the key is the one it refused")
    await auth.status(true)
    assert.equal(fake.spawned.length, 2, "the person's own refresh asks Cursor again")
    clock += CURSOR_SDK_AUTH_REFUSED_MS
    await auth.status()
    assert.equal(fake.spawned.length, 3, "and so does an hour, in case the refusal was Cursor's mistake")
    await store.save({ version: 1, apiKey: KEY_GOOD, method: "pasted", savedAt: "" })
    clock += CURSOR_SDK_AUTH_RETRY_MS
    assert.equal((await auth.status()).state.status, "signed-in", "another key is seen at the next check, long before that")
  }
  {
    const { auth } = make({ env: { CURSOR_API_KEY: KEY_BAD } })
    const status = await auth.status()
    assert.ok(status.state.status === "signed-out" && status.state.problem)
    assert.match(status.state.problem.message, /CURSOR_API_KEY/)
    assert.match(rejectionText("cli"), /cursor-agent login/)
  }

  // A first check that couldn't reach Cursor says so in the row's words, not the network's, and is asked again soon.
  {
    const { auth, fake } = make({ env: { CURSOR_API_KEY: KEY_OFFLINE } })
    const status = await auth.status()
    assert.ok(status.state.status === "signed-out" && status.state.problem)
    assert.equal(status.state.problem.message, CURSOR_UNREACHED)
    const asked = fake.spawned.length
    clock += CURSOR_SDK_AUTH_RETRY_MS
    await auth.status()
    assert.equal(fake.spawned.length, asked + 1, "asked again after the retry window, not the full TTL")
  }

  // An unreadable saved key cannot silently switch the executing identity to CLI/SDK.
  {
    const name = "opaque"
    mkdirSync(join(vault, "saved-key"), { recursive: true })
    writeFileSync(join(vault, "saved-key", "opaque.json"), "not-mako")
    const { auth, fake } = make({ name, cliKey: KEY_CLI })
    const status = await auth.status()
    assert.ok(status.state.status === "signed-out" && status.state.problem?.source === "mako")
    await assert.rejects(auth.childLaunch(), /could not be opened/)
    assert.equal(fake.spawned.length, 0, "an unreadable saved credential cannot launch a different account")
    const explicit = make({ name, cliKey: KEY_CLI, env: { CURSOR_API_KEY: KEY_GOOD } }).auth
    assert.equal((await explicit.childEnv()).CURSOR_API_KEY, KEY_GOOD, "an explicit environment override keeps declared precedence")
    const alone = make({ name }).auth
    const problem = await alone.status()
    assert.ok(problem.state.status === "signed-out" && problem.state.problem?.source === "mako")
    assert.match(problem.state.problem.message, /could not be opened/)
  }

  // A live session's rejection flips the state at once and every listener hears it.
  {
    const { auth } = make({ env: { CURSOR_API_KEY: KEY_GOOD } })
    await auth.status()
    const heard: string[] = []
    auth.onChange((snapshot) => heard.push(snapshot.state.status))
    auth.reportRejected("Unauthorized")
    assert.deepEqual(heard, ["signed-out"])
    assert.equal(auth.signedIn, false)
    assert.ok(authenticationFailure({ message: "x", code: "unauthenticated" }))
    assert.ok(authenticationFailure({ message: "Unauthorized: bad key" }))
    assert.equal(authenticationFailure({ message: "http/2 stream closed" }), false)
    assert.equal(authenticationFailure(undefined), false)
  }

  // The connection capability projects the state without the key, and its actions round-trip.
  {
    const name = "capability"
    const { auth } = make({ name })
    const capability = cursorConnection(auth, async () => true)
    assert.equal(capability.provider, "cursor")
    assert.equal(await capability.secureStorage(), true)
    const before = await capability.status(false)
    assert.equal(before.status, "signed-out")
    assert.ok(before.checkedAt)
    const keyed = await capability.act({ kind: "sign-in-key", apiKey: KEY_GOOD })
    assert.deepEqual(keyed, { status: "signed-in", source: "mako", method: "pasted", account: "kash@example.com", keyName: "laptop" })
    assert.ok(!JSON.stringify(keyed).includes(KEY_GOOD), "no snapshot carries the key")
    const heard: string[] = []
    const stop = capability.onChange?.(() => heard.push("changed"))
    const out = await capability.act({ kind: "sign-out" })
    assert.deepEqual(out, { status: "signed-out" })
    assert.deepEqual(heard, ["changed"])
    stop?.()
    const projected = cursorConnectionState({ state: { status: "signed-in", source: "env", email: "a@b", expiresAt: "2027-01-01T00:00:00Z" }, checkedAt: 0 })
    assert.deepEqual(projected, { status: "signed-in", source: "env", account: "a@b", expiresAt: "2027-01-01T00:00:00Z" })
  }

  // A temporary HOME has no login keychain; asking Electron there opens a macOS dialog.
  {
    const home = join(root, "home")
    mkdirSync(home)
    if (process.platform === "darwin") assert.equal(keychainReachable(home), false)
    mkdirSync(join(home, "Library", "Keychains"), { recursive: true })
    assert.equal(keychainReachable(home), true)
    const realHome = process.env.HOME
    process.env.HOME = join(root, "keychainless")
    try {
      if (process.platform === "darwin") assert.equal(await electronSafeStorage().available(), false)
    } finally {
      process.env.HOME = realHome
    }
  }

  console.log(
    "Cursor auth: env, Mako, CLI and SDK-file keys in that order; pasted keys verified before saving; browser mint stored with expiry; rejections named by source and re-asked sooner; live rejections flip every listener; snapshots never carry the key; a home without a keychain is never asked"
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
