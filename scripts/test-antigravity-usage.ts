// Antigravity's account usage: what `agy usage --json` prints for a Google sign-in, read as a five-hour and a weekly
// window for each model group. The signed-in fixture is agy 1.5.22's own output, recorded from a real run by T3 Code
// (`apps/server/src/provider/antigravityUsageLimits.test.ts`, descriptions trimmed there): the quota summary under the
// command reply's `command.data`. The bare summary, the shape the binary's `printmode.quotaJSON` declares, still reads;
// the refusal is agy 1.5.22's own, captured signed out in a scratch home on 2026-12-02.
import assert from "node:assert/strict"
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import { existsSync } from "node:fs"
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { z } from "zod"
import { memorySecrets } from "@mako/host/base/secrets"
import { AccountRoot, clearLoginPending } from "@mako/host/harnesses/accounts-common"
import { agyArgs } from "@mako/host/harnesses/antigravity/acp"
import { ensureAgyAccountDirectory } from "@mako/host/harnesses/antigravity/account-directory"
import { AGY_CLI_DATA, AntigravityProvider, agyConversationPath, agyDataDirectory, agySignInDirectory } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { outline, parseAgyUsage, readAgyUsage } from "@mako/host/harnesses/antigravity/usage"

const LogLine = z.object({ level: z.string(), scope: z.string(), message: z.string(), fields: z.record(z.string(), z.json()).optional() })

const FIVE_HOURS = "2026-12-02T15:00:00Z"
const NEXT_WEEK = "2026-12-08T00:00:00Z"

/** agy 1.5.22's own reply, recorded from a real run: the summary in `command.data`, an untouched bucket's reset at the epoch. */
const signedIn = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.4327886402606964, reset_time: "2026-12-08T06:54:52Z" },
            { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0, reset_time: "2026-12-02T20:37:12Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [{ id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }],
        },
      ],
    },
  },
}

const read = parseAgyUsage(JSON.stringify(signedIn))
assert.equal(read.kind, "read")
assert.deepEqual(read.kind === "read" && read.usage, {
  status: "ok",
  windows: [
    { usedPercent: 100, windowMinutes: 300, resetsAt: Date.parse("2026-12-02T20:37:12Z"), scope: "Gemini Models" },
    { usedPercent: 0, windowMinutes: 300, resetsAt: null, scope: "Claude and GPT models" },
    { usedPercent: 56.72, windowMinutes: 7 * 24 * 60, resetsAt: Date.parse("2026-12-08T06:54:52Z"), scope: "Gemini Models" },
  ],
})
console.log("PASS: agy 1.5.22's reply reads from `command.data`: each group's five-hour and weekly buckets, shortest first, an untouched bucket's epoch no reset")

/** The bare summary, as agy 1.5.22's binary declares it: `{ description?, groups: [{ name, description?, buckets: [bucketJSON] }] }`. */
const bare = {
  description: "Models in a group share a weekly limit and a five-hour limit.",
  groups: [
    {
      name: "Gemini Pro",
      buckets: [
        { id: "gemini-pro-weekly", name: "Weekly limit", window: "weekly", remaining_fraction: 0.75, reset_time: NEXT_WEEK },
        { id: "gemini-pro-5h", name: "5-hour limit", window: "5h", remaining_fraction: 0.4, remaining_amount: 12, reset_time: FIVE_HOURS },
      ],
    },
    {
      name: "Claude",
      description: "Claude models",
      buckets: [
        { id: "claude-5h", name: "5-hour limit", window: "5h", remaining_fraction: 1, reset_time: FIVE_HOURS },
        { id: "claude-weekly", name: "Weekly limit", window: "weekly", remaining_fraction: 0, reset_time: NEXT_WEEK },
      ],
    },
    { name: "GPT models", buckets: [{ id: "gpt-weekly", name: "Weekly limit", disabled: true }] },
  ],
}
const bareRead = parseAgyUsage(JSON.stringify(bare))
assert.deepEqual(bareRead.kind === "read" && bareRead.usage, {
  status: "ok",
  windows: [
    { usedPercent: 60, windowMinutes: 300, resetsAt: Date.parse(FIVE_HOURS), scope: "Gemini Pro" },
    { usedPercent: 0, windowMinutes: 300, resetsAt: Date.parse(FIVE_HOURS), scope: "Claude" },
    { usedPercent: 25, windowMinutes: 7 * 24 * 60, resetsAt: Date.parse(NEXT_WEEK), scope: "Gemini Pro" },
    { usedPercent: 100, windowMinutes: 7 * 24 * 60, resetsAt: Date.parse(NEXT_WEEK), scope: "Claude" },
  ],
})
assert.deepEqual(parseAgyUsage(JSON.stringify({ ...signedIn, command: { name: "usage", data: { groups: [] } } })), { kind: "read", usage: { status: "ok", windows: [] } })
console.log("PASS: the bare summary reads too, and a disabled bucket shows none")

// The protobuf's own spelling, as a later agy might print it: camelCase, wrapped, the window only in its name or id.
const protobuf = parseAgyUsage(JSON.stringify({
  quotaSummary: {
    groups: [{
      displayName: "Gemini Flash",
      buckets: [
        { bucketId: "FIVE_HOUR", displayName: "Five-hour", remainingFraction: "0.5", resetTime: FIVE_HOURS },
        { bucketId: "flash", displayName: "Weekly", remainingFraction: 0.9 },
        { bucketId: "flash-burst", displayName: "Burst", remainingFraction: 0.2 },
      ],
    }],
  },
}))
assert.deepEqual(protobuf.kind === "read" && protobuf.usage.windows, [
  { usedPercent: 50, windowMinutes: 300, resetsAt: Date.parse(FIVE_HOURS), scope: "Gemini Flash" },
  { usedPercent: 10, windowMinutes: 7 * 24 * 60, resetsAt: null, scope: "Gemini Flash" },
  { usedPercent: 80, windowMinutes: 0, resetsAt: null, scope: "Gemini Flash · Burst" },
])
assert.deepEqual(parseAgyUsage(JSON.stringify({ groups: [] })), { kind: "read", usage: { status: "ok", windows: [] } })
console.log("PASS: the protobuf's camelCase names, a wrapping object and a window named only by its bucket read too")

assert.deepEqual(parseAgyUsage("Models & Quota\n  Gemini Pro  60% left"), { kind: "unread", seen: "not JSON" })
assert.deepEqual(parseAgyUsage(""), { kind: "unread", seen: "nothing" })
assert.deepEqual(parseAgyUsage(JSON.stringify({ models: [{ id: "gemini" }], plan: "Pro", total: 3 })), { kind: "unread", seen: "{models: array, plan: string, total: number}" })
assert.deepEqual(parseAgyUsage(JSON.stringify({ groups: [{ name: "Gemini Pro", buckets: [{ name: "5h", remaining_amount: 3 }] }] })),
  { kind: "unread", seen: "{groups: array}, its buckets without a remaining fraction" })
assert.equal(outline([1]), "array")
assert.equal(outline(null), "null")
console.log("PASS: output that isn't the quota is named by its keys and kinds, never its values")

// The read itself, through the host's command runner, against a scripted `agy` on PATH.
const scratch = await mkdtemp(join(tmpdir(), "mako-agy-usage-"))
try {
  const bin = join(scratch, "bin")
  await writeFile(join(scratch, "signed-in.json"), JSON.stringify(signedIn))
  await writeFile(join(scratch, "other.json"), JSON.stringify({ models: [] }))
  await mkdir(bin)
  const calls = join(scratch, "calls")
  await writeFile(join(bin, "agy"), `#!/bin/sh
printf '%s|%s\\n' "$*" "$AGY_CLI_DISABLE_AUTO_UPDATE" >> "${calls}"
case "$AGY_FIXTURE" in
  signed-out) echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." >&2; exit 1 ;;
  broken) echo "Error: something else went wrong" >&2; exit 3 ;;
  old) printf 'Error: unexpected argument "usage".\nPrompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored.\n' >&2; exit 2 ;;
  *) cat "${scratch}/$AGY_FIXTURE.json" ;;
esac
`)
  await chmod(join(bin, "agy"), 0o755)
  const env = (fixture: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ PATH: `${bin}:/usr/bin:/bin`, HOME: scratch, AGY_FIXTURE: fixture, ...extra })
  const seen: string[] = []
  const unread = (outlined: string) => seen.push(outlined)

  assert.deepEqual(await readAgyUsage(env("signed-in"), unread), read.kind === "read" && read.usage)
  assert.equal((await readFile(calls, "utf8")).trim(), "usage --json|true", "agy is asked for JSON, its updater held back")
  assert.deepEqual(await readAgyUsage(env("signed-out"), unread), { status: "unavailable", detail: "Antigravity shows quota for a Google sign-in." })
  assert.deepEqual(await readAgyUsage(env("broken"), unread), { status: "error", detail: "Error: something else went wrong" })
  assert.deepEqual(await readAgyUsage(env("other"), unread), { status: "unavailable", detail: "Antigravity manages this account's limits." })
  assert.deepEqual(seen, ["{models: array}"], "only output Mako can't read is handed to the log")
  const before = (await readFile(calls, "utf8")).split("\n").length
  assert.deepEqual(await readAgyUsage(env("signed-in", { GEMINI_API_KEY: "key" }), unread), { status: "unavailable", detail: "Usage is billed to your Gemini API key." })
  assert.equal((await readFile(calls, "utf8")).split("\n").length, before, "a Gemini API key starts no agy: it has no quota to read")
  // agy 1.5.19's words, captured in a scratch home on 2026-12-02: it has no `usage` and takes the word for a prompt.
  assert.deepEqual(await readAgyUsage(env("old"), unread), { status: "unavailable", detail: "Update Antigravity to see its usage." })
  console.log("PASS: `agy usage --json` runs through the host's runner; a refusal, an API key or an agy without it is no reading, quietly")

  // Wired: the terminal's sign-in reads through agy, and output Mako can't read is logged once, however often it's read.
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, AGY_FIXTURE: process.env.AGY_FIXTURE, GEMINI_API_KEY: process.env.GEMINI_API_KEY }
  const warnings: z.infer<typeof LogLine>[] = []
  const listen: Parameters<typeof subscribe>[1] = (message) => {
    const line = LogLine.parse(message)
    if (line.scope === "antigravity") warnings.push(line)
  }
  subscribe("mako:host-log", listen)
  try {
    Object.assign(process.env, env("signed-in"))
    delete process.env.GEMINI_API_KEY
    const accounts = antigravityAccounts(new AccountRoot(join(scratch, "accounts")), memorySecrets())
    assert.deepEqual(await accounts.accountUsage("default"), read.kind === "read" && read.usage)
    process.env.AGY_FIXTURE = "other"
    await accounts.accountUsage("default")
    await accounts.accountUsage("default")
    assert.equal(warnings.length, 1, "one log line for each outline, not one a read")
    assert.deepEqual(warnings[0], { level: "warn", scope: "antigravity", message: "`agy usage --json` printed output Mako doesn't read", fields: { seen: "{models: array}" } })
  } finally {
    unsubscribe("mako:host-log", listen)
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  console.log("PASS: Antigravity's account reads its usage through agy and logs output it can't read once")

  // Several accounts on one conversation store (`ensureAgyAccountDirectory`): each account its own app data dir, where
  // agy keeps its sign-in in a file, and its conversations the shared store's.
  const gemini = join(scratch, ".gemini")
  const shared = join(gemini, AGY_CLI_DATA)
  const kept = { PATH: process.env.PATH, HOME: process.env.HOME, AGY_FIXTURE: process.env.AGY_FIXTURE, GEMINI_API_KEY: process.env.GEMINI_API_KEY, GEMINI_HOME: process.env.GEMINI_HOME }
  try {
    Object.assign(process.env, env("signed-in"))
    delete process.env.GEMINI_API_KEY
    delete process.env.GEMINI_HOME
    // An older Mako's key folder held its conversations itself: they join the shared store, and its old path still reads.
    const older = join(gemini, "mako-antigravity-key.0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d")
    const OLD = "1b2c3d4e-5f60-4718-892a-3b4c5d6e7f80.db"
    await mkdir(join(older, "conversations"), { recursive: true })
    await writeFile(join(older, "conversations", OLD), "old conversation")
    await mkdir(join(older, "brain", "1b2c3d4e-5f60-4718-892a-3b4c5d6e7f80"), { recursive: true })
    await mkdir(join(shared, "implicit"), { recursive: true })
    await writeFile(join(shared, "implicit", "same.pb"), "the store's own")
    await mkdir(join(older, "implicit"), { recursive: true })
    await writeFile(join(older, "implicit", "same.pb"), "the key's")
    await ensureAgyAccountDirectory(gemini, basename(older))
    assert.equal(await readFile(join(shared, "conversations", OLD), "utf8"), "old conversation", "its conversation is in the shared store")
    assert.equal(await readFile(join(older, "conversations", OLD), "utf8"), "old conversation", "and reads at its old path, through the link")
    assert.ok((await lstat(join(older, "conversations"))).isSymbolicLink() && (await lstat(join(older, "brain"))).isSymbolicLink())
    assert.ok(!(await lstat(join(older, "implicit"))).isSymbolicLink(), "a name both hold stays where it was, nothing overwritten")
    assert.equal(await readFile(join(shared, "implicit", "same.pb"), "utf8"), "the store's own")
    await ensureAgyAccountDirectory(gemini, basename(older))
    assert.ok((await lstat(join(older, "conversations"))).isSymbolicLink(), "run again, it holds")
    // The catalog reads each conversation once, in the shared store, and Mako's own path for it is that one.
    const provider = new AntigravityProvider(new NativeStores(false), gemini)
    assert.deepEqual((await provider.discover()).map((file) => file.path), [join(shared, "conversations", OLD)], "one conversation, read once")
    assert.equal(agyConversationPath({ HOME: scratch, GEMINI_API_KEY: "k", MAKO_AGY_DATA_DIRECTORY: basename(older) }, OLD.slice(0, -3)), join(shared, "conversations", OLD))
    assert.deepEqual(agyArgs({ HOME: scratch }), ["acp", "--process-per-session", "--app-data-dir", AGY_CLI_DATA], "a Google sign-in's store is named, never left to a build's default")
    console.log("PASS: an account's folder links the shared store; an older key's conversations join it and still read at their old path")

    // A Google sign-in kept beside the default: agy's own login, in the account's own app data dir.
    const secrets = memorySecrets()
    const root = new AccountRoot(join(scratch, "accounts"))
    const accounts = antigravityAccounts(root, secrets)
    assert.equal(accounts.nativeLogin, true, "a Google sign-in is added from Mako")
    const login = await accounts.prepareAccountLogin!({ name: "Work", renew: false })
    assert.ok(login.kind === "command")
    assert.deepEqual(login.args, ["acp", "--login", "--app-data-dir", agySignInDirectory("work")])
    assert.equal(login.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1", "its sign-in goes to a file in its own folder, not the keychain item the default uses")
    assert.equal(login.paste, "code")
    assert.ok((await lstat(join(gemini, agySignInDirectory("work"), "conversations"))).isSymbolicLink(), "its folder is made before it signs in")
    assert.deepEqual((await accounts.listAccounts(null)).map((account) => account.name), ["default"], "a sign-in still running isn't listed")
    await assert.rejects(accounts.confirmAccountLogin!({ name: "work", renew: false }), /no sign-in was saved/)
    await writeFile(join(gemini, agySignInDirectory("work"), "antigravity-oauth-token"), "token-1")
    await accounts.confirmAccountLogin!({ name: "work", renew: false })
    await clearLoginPending(root.dir("antigravity", "work"))
    const listed = await accounts.listAccounts("work")
    assert.deepEqual(listed.map(({ name, active, signedOut }) => ({ name, active, signedOut })), [{ name: "default", active: false, signedOut: undefined }, { name: "work", active: true, signedOut: undefined }])
    const launched = await accounts.accountEnv("work", { ...process.env, GEMINI_API_KEY: "the terminal's key", GOOGLE_API_KEY: "stray" })
    assert.equal(launched.GEMINI_API_KEY, undefined, "no key signs it in as someone else")
    assert.equal(launched.GOOGLE_API_KEY, undefined)
    assert.equal(agyDataDirectory(launched), agySignInDirectory("work"))
    assert.deepEqual(agyArgs(launched).slice(-2), ["--app-data-dir", agySignInDirectory("work")])
    // Its quota through `agy usage`, in a home whose `antigravity-cli` links its sign-in; a refresh there comes back.
    await writeFile(join(bin, "agy"), `#!/bin/sh
[ "$USERPROFILE" = "$HOME" ] || exit 7
cat "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" >> "${calls}"; echo >> "${calls}"
rm "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"; echo token-2 > "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"
cat "${scratch}/signed-in.json"
`)
    assert.deepEqual(await accounts.accountUsage("work"), read.kind === "read" && read.usage)
    assert.equal((await readFile(calls, "utf8")).trim().split("\n").at(-1), "token-1", "agy read the account's own sign-in")
    assert.equal((await readFile(join(gemini, agySignInDirectory("work"), "antigravity-oauth-token"), "utf8")).trim(), "token-2", "the sign-in agy refreshed is kept")
    assert.notEqual(await accounts.credentialRevision("work"), await accounts.credentialRevision("default"))
    // The file names the Google account it's for, which the account's row shows.
    assert.equal((await accounts.listAccounts(null)).find((account) => account.name === "work")?.email, undefined, "a file that names none shows none")
    await writeFile(join(gemini, agySignInDirectory("work"), "antigravity-oauth-token"), JSON.stringify({ auth_method: "consumer", id_token_email: " someone@example.com ", token: { access_token: "a", refresh_token: "r" } }))
    const named = (await accounts.listAccounts(null)).find((account) => account.name === "work")
    assert.deepEqual([named?.email, named?.signedOut], ["someone@example.com", undefined])
    // Signed out: its file gone, it says so and a launch asks for the sign-in.
    await rm(join(gemini, agySignInDirectory("work"), "antigravity-oauth-token"))
    assert.equal((await accounts.listAccounts(null)).find((account) => account.name === "work")?.signedOut, true)
    await assert.rejects(accounts.accountEnv("work", { ...process.env }), /signed out/)
    assert.deepEqual(await accounts.accountUsage("work"), { status: "missing-credentials" })
    // Removed: its folder goes, the conversations it linked stay.
    await writeFile(join(shared, "conversations", "2c3d4e5f-6071-4829-9a3b-4c5d6e7f8091.db"), "made under work")
    await accounts.removeAccount("work")
    assert.ok(!existsSync(join(gemini, agySignInDirectory("work"))) && !existsSync(root.dir("antigravity", "work")))
    assert.equal(await readFile(join(shared, "conversations", "2c3d4e5f-6071-4829-9a3b-4c5d6e7f8091.db"), "utf8"), "made under work")
    console.log("PASS: a Google sign-in kept beside the default signs in to its own folder, shows its Google email, runs and reads its quota there (its home in HOME and USERPROFILE), and leaves its conversations when removed")

    // A saved key's launch makes its folder a link to the shared store too.
    await accounts.addApiKey!("key.3c4d5e6f-7081-492a-8b3c-5d6e7f809102", "AIzaSy-test-fixture")
    const keyed = await accounts.accountEnv("key.3c4d5e6f-7081-492a-8b3c-5d6e7f809102", { ...process.env })
    assert.equal(agyDataDirectory(keyed), "mako-antigravity-key.3c4d5e6f-7081-492a-8b3c-5d6e7f809102")
    assert.ok((await lstat(join(gemini, agyDataDirectory(keyed), "conversations"))).isSymbolicLink())
    console.log("PASS: a saved key runs in its own folder, on the shared store")
  } finally {
    for (const [name, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}
