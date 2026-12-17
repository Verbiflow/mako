import { randomBytes } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { keyId, wrappedKey } from "@mako/host/base/data-key"
import { dataKeyPath, hostWrappingKeys, openHostSecrets } from "@mako/host/base/host-secrets"
import { followHostLog } from "@mako/host/base/host-log"
import { processKeychain } from "@mako/host/base/keychain"
import { aesSealer, fileSecrets, SecretLocked, type SecretKey, type Secrets } from "@mako/host/base/secrets"
import { chromiumSafeStorage, NO_SAFE_STORAGE } from "@mako/host/base/secure-storage"
import { startWebHost } from "@mako/host/transport/server"
import { handOverSecretKey } from "../electron/secret-key-link.js"
import { desktopWrappingKeys, electronSafeStorage } from "../electron/secure-storage-electron.js"

/**
 * One step of `test-secrets-keychain.mjs` or `test-node-host-secrets.mjs`, in
 * a process of its own, against the real keychain of the `HOME` it runs with:
 * leave a store as an older build did (Electron's `safeStorage`), open it as
 * the desktop does (moving it to AES-256-GCM), serve it as a Node-mode host
 * does, hand that host the data key, or read it as a host on its own. Prints
 * what happened, never a value. Nothing is awaited at the top level: Electron
 * is ready only once its main module has loaded.
 */
interface Report {
  runtime: "electron" | "node"
  holder: string
  wrote?: boolean
  matched?: boolean
  wanted?: boolean
  handed?: string
  adopted?: boolean
  format?: number
  holders?: string[]
  failed?: string
}

const NAMES = ["proof", "proof-2"] as const

async function readBack(secrets: Secrets, expected: string, report: Report, names: readonly string[] = NAMES): Promise<void> {
  try {
    const values = await Promise.all(names.map((name) => secrets.read("saved-key", name)))
    report.matched = values.every((record) => record?.value === expected)
  } catch (error) {
    report.failed = error instanceof SecretLocked ? `locked:${error.reason}` : error instanceof Error ? error.message : "unknown"
  }
}

const KeyFileSchema = z.object({ format: z.number(), wraps: z.array(z.object({ holder: z.string() })).optional() })

/** The data key file's format and whose wraps it holds; never the key. */
async function keyFile(root: string): Promise<{ format: number; holders: string[] }> {
  const file = KeyFileSchema.parse(JSON.parse(await readFile(dataKeyPath(root), "utf8")))
  return { format: file.format, holders: (file.wraps ?? []).map((entry) => entry.holder) }
}

async function check(): Promise<void> {
  const root = process.env.PROOF_ROOT ?? ""
  const expected = process.env.PROOF_VALUE ?? ""
  const socket = process.env.PROOF_SOCKET ?? ""
  const appName = process.env.PROOF_APP ?? ""
  const step = process.env.PROOF_STEP
  // What the store logs (never a value) goes to stderr, so a failed step says why.
  followHostLog((line) => console.error(`[${step}] ${line.level} ${line.scope}: ${line.message} ${JSON.stringify(line.fields ?? {})}`))
  // Electron's main process is "browser"; its Helper in Node mode has no type and no `app`.
  const app = process.type === "browser" ? (await import("electron")).app : undefined
  await app?.whenReady()
  const keychain = processKeychain(() => import("@napi-rs/keyring"))
  const desktop = { wrapping: desktopWrappingKeys(appName), safeStorage: electronSafeStorage() }
  const host = { wrapping: hostWrappingKeys(appName), safeStorage: chromiumSafeStorage({ appName, keychain }) }
  const report: Report = { runtime: app ? "electron" : "node", holder: (app ? desktop : host).wrapping.holder }
  const legacyFile = join(root, "legacy", "proof-legacy.bin")

  if (step === "older") {
    // An older build's store: the data key in format 1, wrapped by safeStorage (`v10`), and records sealed under it.
    const { safeStorage } = await import("electron")
    const key = randomBytes(32)
    await mkdir(join(root, "secrets"), { recursive: true, mode: 0o700 })
    const wrapped = await safeStorage.encryptStringAsync(key.toString("base64"))
    await writeFile(dataKeyPath(root), JSON.stringify({ format: 1, id: keyId(key), wrapped: wrapped.toString("base64") }), { mode: 0o600 })
    const fixed: SecretKey = { available: async () => true, key: async () => key }
    const secrets = fileSecrets(join(root, "secrets"), aesSealer(fixed))
    for (const name of NAMES) await secrets.write("saved-key", name, expected)
    await mkdir(join(root, "legacy"), { recursive: true })
    await writeFile(legacyFile, await safeStorage.encryptStringAsync(expected))
    report.wrote = true
  } else if (step === "serve") {
    // A host started by the desktop: it waits for the handover rather than asking the keychain as another binary.
    const { secrets, handover } = openHostSecrets({ userRoot: root, ...host, legacy: [], handoverUntil: Date.now() + 60_000 })
    const server = await startWebHost(socket, async () => JSON.stringify(null), async () => new Response(""), undefined, undefined, undefined, handover)
    report.wanted = await handover.wanted()
    console.log("PROOF_READY")
    for (const end = Date.now() + 30_000; (await handover.wanted()) && Date.now() < end; ) await delay(50)
    await readBack(secrets, expected, report)
    // Behind the handover the host wraps the key for itself.
    for (const end = Date.now() + 10_000; !report.adopted && Date.now() < end; await delay(50))
      report.adopted = await keyFile(root).then(({ holders }) => holders.includes(host.wrapping.holder), () => false)
    server.close()
  } else if (step === "hand") {
    try {
      report.handed = await handOverSecretKey(socket, dataKeyPath(root), desktop)
    } catch (error) {
      report.failed = error instanceof Error ? error.message : "unknown"
    }
  } else if (step === "old-key-read") {
    const bytes = Buffer.from(process.env.PROOF_OLD_WRAPPED ?? "", "base64")
    const old = Buffer.from(await desktop.safeStorage.decrypt(bytes), "base64")
    await readBack(fileSecrets(join(root, "secrets"), aesSealer({ available: async () => true, key: async () => old })), expected, report)
    old.fill(0)
  } else if (step === "desktop-read") {
    // No safeStorage at all: after the move, the desktop's own wrapping key is all it reads.
    const key = wrappedKey(dataKeyPath(root), { wrapping: desktop.wrapping, safeStorage: NO_SAFE_STORAGE, migrate: true })
    await readBack(fileSecrets(join(root, "secrets"), aesSealer(key)), expected, report)
  } else if (step === "host-alone") {
    // A host with no desktop: no handover to wait for, and no safeStorage either.
    const restarted = openHostSecrets({ userRoot: root, wrapping: host.wrapping, safeStorage: NO_SAFE_STORAGE, legacy: [] })
    report.wanted = await restarted.handover.wanted()
    await readBack(restarted.secrets, expected, report)
  } else if (step === "legacy-read") {
    const legacy = [{
      path: (kind: string, name: string) => kind === "saved-key" && name === "proof-legacy" ? legacyFile : null,
      names: async () => ["proof-legacy"],
    }]
    await readBack(openHostSecrets({ userRoot: root, ...host, legacy }).secrets, expected, report, ["proof-legacy"])
    report.adopted = !(await readFile(legacyFile).then(() => true, () => false))
  } else if (step === "fresh") {
    const secrets = fileSecrets(join(root, "secrets"), aesSealer(wrappedKey(dataKeyPath(root), { ...desktop, migrate: true })))
    for (const name of process.env.PROOF_SAVED_KEY ? [process.env.PROOF_SAVED_KEY] : NAMES) await secrets.write("saved-key", name, expected)
    report.wrote = true
  } else {
    report.failed = `unknown step ${step}`
  }
  const file = await keyFile(root).catch(() => undefined)
  if (file) Object.assign(report, file)
  console.log(`PROOF ${JSON.stringify(report)}`)
  if (app) app.exit(0)
  else process.exit(0)
}

void check()
