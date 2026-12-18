import assert from "node:assert/strict"
import { subscribe } from "node:diagnostics_channel"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { mock } from "node:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import type { JsonObject, JsonValue } from "@mako/host/contracts/json"
import { DeviceAccess } from "@mako/host/control/device-access"
import { Vault } from "@mako/host/control/device-secrets"
import { RemoteControl, RemoteControlHost, RemoteCallerSchema, type RemoteSessions } from "@mako/host/control/remote-control"

/**
 * A device's sign-ins copied to a cloud Thread (`d.cookies(site)`, `d.credential({aws}|{gh})`), two hosts in one
 * process: the Mac's `RemoteControlHost` answers from its browser through a stand-in for Mako's browser control (a
 * scratch profile's cookies and local storage, never the person's) and from stand-in `aws` and `gh` CLIs printing fake
 * values; the machine's `RemoteControl` keeps each copy in its vault. The values reach the vault's files and nowhere
 * else: not the Thread's program, the Mac's audit, a host log line, or any file of either host outside the vault.
 * Full access and the Mac's switch are required, a program can't ask for the values itself, a host without a vault
 * copies nothing, and forget and the host's stop delete them.
 */

const FAKE = { cookie: "FAKE-COOKIE-VALUE-7f3k", storage: "FAKE-STORAGE-TOKEN-9q2w", awsSecret: "FAKE-AWS-SECRET-4m8n", awsKey: "AKIAFAKEKEY000000001", awsSession: "FAKE-AWS-SESSION-2b6v", gh: "FAKE-GH-TOKEN-5c1x" }
const root = mkdtempSync(join(tmpdir(), "mako-device-copies-"))
const logged: string[] = []
/** Every host log line, whole, as the process's log would write it. */
const listen: Parameters<typeof subscribe>[1] = (message) => void logged.push(JSON.stringify(message))
subscribe("mako:host-log", listen)
const Command = z.record(z.string(), z.json())
const Summary = z.object({ name: z.string(), files: z.record(z.string(), z.string()), env: z.record(z.string(), z.string()).optional(), cookies: z.number().optional(), cookieNames: z.array(z.string()).optional(), localStorage: z.number().optional(), use: z.string(), note: z.string().optional(), expiresAt: z.string() })

/** Every file under `folder` that holds one of the fake values, but those under `except`. */
function holding(folder: string, except?: string): string[] {
  const found: string[] = []
  const walk = (path: string) => {
    if (except && path.startsWith(except)) return
    const info = statSync(path)
    if (info.isDirectory()) return void readdirSync(path).forEach((name) => walk(join(path, name)))
    const text = readFileSync(path, "latin1")
    if (Object.values(FAKE).some((value) => text.includes(value))) found.push(path)
  }
  if (existsSync(folder)) walk(folder)
  return found
}

try {
  // Stand-in CLIs on the Mac, printing fake values as `aws configure export-credentials` and `gh auth token` do.
  const bin = join(root, "bin")
  mkdirSync(bin)
  const profile = (expiration?: string) => {
    const reply = { Version: 1, AccessKeyId: FAKE.awsKey, SecretAccessKey: FAKE.awsSecret, SessionToken: FAKE.awsSession, Expiration: expiration }
    writeFileSync(join(bin, "aws"), `#!/bin/sh\nif [ "$2" = "export-credentials" ]; then [ "$4" = "work" ] || exit 255; echo '${JSON.stringify(reply)}'; else echo us-west-2; fi\n`)
  }
  profile(new Date(Date.now() + 3_600_000).toISOString())
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n[ "$4" = "github.com" ] || exit 1\necho ${FAKE.gh}\n`)
  chmodSync(join(bin, "aws"), 0o755)
  chmodSync(join(bin, "gh"), 0o755)
  process.env.PATH = `${bin}:${process.env.PATH ?? ""}`

  // The Mac: its control session answers as Mako's browser control does, from a scratch profile.
  const macRoot = join(root, "mac")
  mkdirSync(macRoot)
  const access = new DeviceAccess(macRoot)
  const pages: string[] = []
  const sessions: RemoteSessions = {
    start: async () => {},
    running: () => true,
    call: async (_binding, command): Promise<JsonValue> => {
      const name = String(command.name)
      pages.push(name)
      if (name === "open") return { browser: "scratch", tab: "t1", generation: "g1", lease: "l1" }
      if (name === "cookies") return { cookies: [
        { name: "session", value: FAKE.cookie, domain: ".example.com", path: "/", expires: 2_000_000_000, secure: true, httpOnly: true, sameSite: "Lax" },
        { name: "theme", value: "dark", domain: "example.com", path: "/", expires: null, secure: false, httpOnly: false, sameSite: null },
      ] }
      if (name === "evaluate") return { result: { type: "string", value: JSON.stringify([["auth", FAKE.storage], ["lang", "en"]]) } }
      return { closed: true }
    },
    stop: async () => {},
  }
  const mac = new RemoteControlHost(sessions, () => "Mac", { access })

  // The machine: a vault, and each operation relayed to the Mac as the account's call for this cloud Thread.
  const vaultRoot = join(root, "shm", "mako-vault")
  const vault = new Vault(vaultRoot)
  const machineData = join(root, "machine-data")
  mkdirSync(machineData)
  let tier: "full" | "auto" = "full"
  const answers: string[] = []
  let calls = 0
  const machine = new RemoteControl({
    devices: async () => ({ devices: [{ id: "mac-id", name: "Mac", kind: "desktop", link: { up: true, at: new Date().toISOString(), quiet: false } }], current: "" }),
    call: async (_device, _channel, args) => {
      calls++
      return mac.run("cloud:cloud-thread-1", RemoteCallerSchema.parse(args[0]), Command.parse(args[1]), AbortSignal.timeout(30_000))
    },
    caller: () => ({ thread: "thread-1", label: "Checkout flow", tier }),
    dataDir: () => machineData,
    vault,
  })
  const signal = new AbortController().signal
  /** What the Thread's program gets back, kept to prove no value is in it. */
  const onMac = async (command: JsonObject) => {
    const answer = await machine.call("c1", "Mac", command, signal)
    answers.push(JSON.stringify(answer))
    return answer
  }

  // A CLI outside the two supported copies stays on its device. Neither a key nor a value belongs in the error.
  const unsupported: JsonObject[] = [{ [FAKE.gh]: FAKE.awsSecret }, { aws: "work", gh: "github.com" }]
  for (const selector of unsupported) {
    await assert.rejects(onMac({ action: "credential", ...selector }), (error: Error) => {
      assert.match(error.message, /d\.run.*environment_variables/)
      return !error.message.includes(FAKE.gh) && !error.message.includes(FAKE.awsSecret)
    })
  }
  assert.equal(calls, 0)

  // One site's cookies and local storage.
  const site = Summary.parse(await onMac({ action: "cookies", site: "example.com" }))
  assert.equal(site.name, "cookies:example.com")
  assert.deepEqual(site.cookieNames, ["session", "theme"])
  assert.equal(site.localStorage, 2)
  assert.deepEqual(pages, ["open", "cookies", "evaluate", "close"], "a task tab on the site, its cookies and storage read, the tab closed")
  const jar = readFileSync(site.files.cookieJar!, "utf8")
  assert.match(jar, new RegExp(`^#HttpOnly_\\.example\\.com\\tTRUE\\t/\\tTRUE\\t2000000000\\tsession\\t${FAKE.cookie}$`, "m"))
  assert.equal(statSync(site.files.cookieJar!).mode & 0o777, 0o600)
  assert.equal(statSync(vaultRoot).mode & 0o777, 0o700)
  const state = z.object({ origins: z.array(z.object({ origin: z.string(), localStorage: z.array(z.object({ name: z.string(), value: z.string() })) })) }).loose().parse(JSON.parse(readFileSync(site.files.storageState!, "utf8")))
  assert.deepEqual(state.origins[0], { origin: "https://example.com", localStorage: [{ name: "auth", value: FAKE.storage }, { name: "lang", value: "en" }] })

  // Where the account's cloud access gives the Thread an AWS role, no profile is copied and the Mac isn't asked; an
  // access.json listing only other clouds, or none at all, leaves the copy to go on.
  const cloudAccess = join(root, "cloud-access")
  mkdirSync(cloudAccess)
  process.env.MAKO_CLOUD_ACCESS = cloudAccess
  const roleArn = "arn:aws:iam::123456789012:role/mako-acme-web"
  const accessFile = join(cloudAccess, "access.json")
  const beforeRoles = calls
  const checkedAt = new Date().toISOString()
  // A configured but missing file, invalid JSON or an invalid list must never become a request to the device.
  const refused = () => assert.rejects(onMac({ action: "credential", aws: "work" }), (error: Error) =>
    error.message === "Mako couldn't confirm this Thread's AWS role. Check cloud access before trying again. Nothing was copied.")
  // An older agent can leave the file missing even after a successful lookup. Only an explicit list counts.
  await refused()
  mkdirSync(accessFile)
  await refused()
  rmSync(accessFile, { recursive: true })
  for (const invalid of [
    FAKE.awsSecret,
    JSON.stringify({ checkedAt, targets: FAKE.awsSecret }),
    JSON.stringify({ checkedAt: "invalid", targets: [] }),
    JSON.stringify({ checkedAt, targets: [{ kind: "AWS" }] }),
    JSON.stringify({ checkedAt, targets: [{ kind: "aws", roleArn: FAKE.awsSecret }] }),
    JSON.stringify({ checkedAt, targets: [{ kind: "aws", roleArn, expiresAt: "invalid" }] }),
  ]) {
    writeFileSync(accessFile, invalid)
    await refused()
  }
  writeFileSync(accessFile, JSON.stringify({ checkedAt, targets: [{ kind: "gcp", provider: "//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/mako/providers/mako" }, { kind: "aws", roleArn, region: "us-west-2", expiresAt: new Date(Date.now() + 900_000).toISOString() }] }))
  await assert.rejects(onMac({ action: "credential", aws: "work" }), (error: Error) => error.message === `This Thread already reaches AWS as ${roleArn} through the account's cloud access: 15-minute credentials Mako refreshes. Run aws here as is; nothing was copied.`)
  writeFileSync(accessFile, JSON.stringify({ checkedAt, targets: [{ kind: "aws", roleArn, expiresAt: new Date(0).toISOString() }] }))
  await refused()
  assert.equal(calls, beforeRoles, "no source request for uncertain metadata or a listed role")
  assert.equal((await access.recent(50)).some((entry) => entry.action === "secret-credential"), false, "the Mac was never asked")
  assert.deepEqual(z.array(Summary).parse(await onMac({ action: "copies" })).map((each) => each.name), ["cookies:example.com"], "nothing was copied")
  writeFileSync(accessFile, JSON.stringify({ checkedAt, targets: [{ kind: "vault" }] }))

  writeFileSync(join(bin, "aws"), `#!/bin/sh\necho ${FAKE.awsSecret}\n`)
  await assert.rejects(onMac({ action: "credential", aws: "work" }), (error: Error) =>
    error.message === "AWS returned an invalid profile. Refresh it on the device and try again.")
  profile("")
  await assert.rejects(onMac({ action: "credential", aws: "work" }), /invalid expiration/)
  profile(new Date(0).toISOString())
  await assert.rejects(onMac({ action: "credential", aws: "work" }), /expired/)
  assert.equal(readdirSync(vaultRoot).length, 1, "only the site, no expired profile even temporarily kept")
  profile()
  writeFileSync(accessFile, JSON.stringify({ checkedAt, targets: [] }))

  // One AWS profile and one GitHub host, as the Mac's own CLIs give them.
  const aws = Summary.parse(await onMac({ action: "credential", aws: "work" }))
  assert.equal(aws.env?.AWS_PROFILE, "work")
  assert.equal(aws.note, "No AWS role is set up for this Thread, so this is a copy of the device's profile. Connect AWS in Settings › Integrations to use 15-minute credentials instead.")
  assert.match(readFileSync(aws.env!.AWS_SHARED_CREDENTIALS_FILE!, "utf8"), new RegExp(`^\\[work\\]\\naws_access_key_id = ${FAKE.awsKey}\\naws_secret_access_key = ${FAKE.awsSecret}\\naws_session_token = ${FAKE.awsSession}\\n$`))
  assert.equal(readFileSync(aws.env!.AWS_CONFIG_FILE!, "utf8"), "[profile work]\nregion = us-west-2\n")
  const gh = Summary.parse(await onMac({ action: "credential", gh: "github.com" }))
  assert.equal(readFileSync(gh.files.token!, "utf8"), FAKE.gh)
  assert.equal(gh.note, undefined, "a GitHub token is no AWS profile")
  // A failed refresh can withdraw the previous empty list. Check again before asking the device.
  const beforeFailure = calls
  rmSync(accessFile)
  await refused()
  assert.equal(calls, beforeFailure)
  assert.ok(existsSync(aws.files.credentials!))
  rmSync(cloudAccess, { recursive: true, force: true })
  delete process.env.MAKO_CLOUD_ACCESS
  const unconfirmed = Summary.parse(await machine.call("other", "Mac", { action: "credential", aws: "work" }, signal))
  assert.match(unconfirmed.note ?? "", /couldn't confirm/)
  assert.equal(await vault.forget("other"), 1)
  await assert.rejects(onMac({ action: "credential", aws: "nope" }), /aws on this device couldn't give it: that profile or host isn't signed in there/)
  await assert.rejects(onMac({ action: "cookies", site: "https://example.com/path" }), /Invalid/, "a site is a host name")
  assert.deepEqual(z.array(Summary).parse(await onMac({ action: "copies" })).map((each) => each.name), ["cookies:example.com", "aws:work", "gh:github.com"])

  // A program never gets the values itself; below full access, or with the Mac's switch off, nothing is copied.
  await assert.rejects(onMac({ action: "secret-cookies", site: "example.com" }), /its values go to this machine's vault, never into a program/)
  tier = "auto"
  await assert.rejects(onMac({ action: "cookies", site: "example.com" }), /act only with full access/)
  tier = "full"
  await access.set(false)
  await assert.rejects(onMac({ action: "credential", gh: "github.com" }), /doesn't take calls from Threads elsewhere/)
  await access.set(true)

  // A host with no vault (a Mac's own Threads) copies nothing: the work runs on the device.
  const desk = new RemoteControl({ devices: async () => ({ devices: [{ id: "mac-id", name: "Mac", kind: "desktop", link: { up: true, at: new Date().toISOString(), quiet: false } }], current: "" }), call: async () => null, caller: () => ({ thread: "t", label: "Desk", tier: "full" }), dataDir: () => machineData })
  await assert.rejects(desk.call("c1", "Mac", { action: "cookies", site: "example.com" }, signal), /Copying a sign-in is for a Thread in the cloud\. Here, run the work on that device instead/)

  // The values are in the vault's files and nowhere else: the program's answers, the audit, the log, either host's files.
  const everything = [...answers, ...logged].join("\n")
  for (const [what, value] of Object.entries(FAKE)) assert.equal(everything.includes(value), false, `${what} isn't in the program's answers or a log line`)
  assert.deepEqual(holding(macRoot), [], "nothing on the Mac holds a value, its audit included")
  assert.deepEqual(holding(root, vaultRoot).filter((path) => !path.startsWith(bin)), [], "nothing outside the vault holds a value")
  const audit = await access.recent(50)
  assert.ok(audit.some((entry) => entry.what === "copied cookies and local storage of example.com" && entry.label === "Checkout flow" && entry.from === "cloud"))
  assert.ok(audit.some((entry) => entry.what === "copied AWS profile work"))
  assert.ok(audit.some((entry) => entry.what === "copied GitHub token for github.com"))
  assert.ok(audit.some((entry) => entry.action === "secret-credential" && entry.outcome === "refused" && entry.why === "switched off"))

  // Forget deletes one; the host's stop deletes the rest and the vault itself.
  // Its answer comes once the files are gone.
  assert.deepEqual(await onMac({ action: "forget", name: "gh:github.com" }), { forgot: 1 })
  assert.equal(existsSync(gh.files.token!), false)
  assert.equal(holding(vaultRoot).length, 3, "the cookie jar, its storage state and the AWS credentials stay until their time")
  await vault.wipe()
  assert.equal(existsSync(vaultRoot), false)
  assert.deepEqual(z.array(Summary).parse(await onMac({ action: "copies" })), [])

  // Reading the region for the second file lets the test advance time after the first write.
  const timed = new Vault(vaultRoot)
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  try {
    const now = Date.now()
    const copy = { kind: "aws", profile: "work", accessKeyId: FAKE.awsKey, secretAccessKey: FAKE.awsSecret } as const
    const store = (expiration?: string, writingMs = 0) => timed.keepCredential("one", "Mac", {
      ...copy,
      expiration,
      get region() {
        mock.timers.tick(writingMs)
        return undefined
      },
    }, 60_000)
    for (const bad of ["invalid", "2099-02-30T12:00:00Z", "2099-01-01", new Date(now).toISOString()])
      await assert.rejects(store(bad), /invalid expiration|expired/)
    assert.equal(existsSync(vaultRoot), false)
    const first = await store(undefined, 1_000)
    assert.equal(Date.parse(first.expiresAt), now + 60_000, "a static profile keeps the requested deadline")
    await assert.rejects(store(new Date(now + 2_000).toISOString(), 1_000), /expired/)
    await assert.rejects(timed.keepCredential("one", "Mac", { ...copy, get region(): string { throw new Error("failed preparing config") } }, 60_000), /failed preparing config/)
    assert.equal(readdirSync(vaultRoot).length, 1, "failed refreshes remove partial files")
    assert.deepEqual(timed.list("one"), [first])
    assert.ok(existsSync(first.files.credentials!))
    const capped = await store(new Date(now + 120_000).toISOString())
    assert.equal(Date.parse(capped.expiresAt), now + 62_000)
    const short = await store(new Date(now + 12_000).toISOString(), 3_000)
    assert.equal(Date.parse(short.expiresAt), now + 12_000)
    mock.timers.tick(6_999)
    assert.deepEqual(timed.list("one"), [short])
    mock.timers.tick(1)
    assert.deepEqual(timed.list("one"), [], "the timer counts time spent writing")
  } finally {
    mock.timers.reset()
    await timed.wipe()
  }

  mac.close()
  console.log("copies: no AWS profile where the project's role reaches AWS; one site's cookies and storage, one AWS profile and one GitHub token, each only in the vault, never in the program, the audit, a log or a record; full access and the switch required; forget and stop delete them")
} finally {
  rmSync(root, { recursive: true, force: true })
}
