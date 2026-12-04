import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { webcrypto } from "node:crypto"
import { z } from "zod"
import { fromBase64Url, keyIdOf, newKeyPair, toBase64Url, type KeyPosture, type TrustSigner } from "@mako/protocol/device-trust"
import { endChildInput } from "@mako/sessions/child-input"
import { hostCommand } from "../base/host-command.js"
import type { HostLogFields } from "../base/host-log.js"
import { onMac } from "../base/platform.js"
import type { Keychain } from "../base/keychain.js"

/*
 * This device's signing key (`@mako/protocol/device-trust`): what signs its grants, its entries on the person's key
 * list, its revocations and its runners' certificates. Held, in order of preference:
 *
 * - in a Mac's Secure Enclave, through the `mako-device-key` helper: the key never leaves the enclave, and what this
 *   host keeps is a handle only that enclave can use;
 * - else a software key sealed by the OS's secret store (the login keychain, the Secret Service, the Credential
 *   Manager), its private half never on disk;
 * - else, where neither answers (a headless Linux machine, a scratch host), a file of its own, readable by this user alone.
 *
 * What's on disk names the key and how it's held (`devices/key-<device>.json`); a device signed in again under another
 * ID makes another key.
 */

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const
/** Where the keychain holds a software key's private half, by the data root's device. */
const KEYCHAIN_SERVICE = "Mako device key"

/** This device's key: its ID and public key, how it's held, and its signature of any bytes. */
export interface DeviceKey extends TrustSigner {
  readonly posture: KeyPosture
}

const StoredSchema = z.discriminatedUnion("posture", [
  z.object({ posture: z.literal("secure-enclave"), spki: z.string(), blob: z.string() }),
  z.object({ posture: z.literal("keychain"), spki: z.string(), item: z.string() }),
  z.object({ posture: z.literal("file"), spki: z.string(), pkcs8: z.string() }),
])
type Stored = z.infer<typeof StoredSchema>

export type DeviceKeyPlaces = {
  /** `HostEnvironment.userRoot`: the key's record is `devices/key-<device>.json` there. */
  userRoot: string
  /** The Secure Enclave helper, on a Mac that has it built (`deviceKeyHelper`). */
  helper?: () => Promise<string | undefined>
  /** The OS's secret store, where software keys are sealed; absent for a host that must not touch it (a scratch host). */
  keychain?: Keychain
}

const HelperAnswerSchema = z.object({ spki: z.string().optional(), blob: z.string().optional(), sig: z.string().optional(), error: z.string().optional() })

/** What `sign` reads: the key's handle and the bytes, both base64. */
type SignAsk = { blob: string; data: string }

async function helperCall(helper: string, command: "create" | "sign", input?: SignAsk): Promise<z.infer<typeof HelperAnswerSchema>> {
  const run = hostCommand(helper, [command], { timeout: 15_000 })
  endChildInput(run.child, input ? JSON.stringify(input) : "")
  const { stdout } = await run
  const answer = HelperAnswerSchema.parse(JSON.parse(stdout))
  if (answer.error) throw new Error(answer.error)
  return answer
}

const fromStd = (text: string) => toBase64Url(new Uint8Array(Buffer.from(text, "base64")))

async function softwareKey(pkcs8: string, spki: string, posture: KeyPosture): Promise<DeviceKey> {
  const key = await webcrypto.subtle.importKey("pkcs8", fromBase64Url(pkcs8), ECDSA, false, ["sign"])
  return { id: await keyIdOf(spki), spki, posture, sign: async (bytes) => toBase64Url(new Uint8Array(await webcrypto.subtle.sign(SIGN, key, bytes))) }
}

async function enclaveKey(helper: string, stored: Extract<Stored, { posture: "secure-enclave" }>): Promise<DeviceKey> {
  return {
    id: await keyIdOf(stored.spki),
    spki: stored.spki,
    posture: "secure-enclave",
    sign: async (bytes) => {
      const answer = await helperCall(helper, "sign", { blob: stored.blob, data: Buffer.from(bytes).toString("base64") })
      if (!answer.sig) throw new Error("The Secure Enclave didn't sign.")
      return fromStd(answer.sig)
    },
  }
}

export function deviceKeyFile(userRoot: string, device: string): string {
  return join(userRoot, "devices", `key-${device.replace(/[^\w.-]/g, "_")}.json`)
}

async function keep(path: string, stored: Stored): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const part = `${path}.part`
  await writeFile(part, `${JSON.stringify(stored)}\n`, { mode: 0o600 })
  await chmod(part, 0o600)
  await rename(part, path)
}

/** The key as it's held now, or undefined when this device has none yet (or one it can no longer open). */
type Places = Omit<DeviceKeyPlaces, "helper"> & { helper?: string }

async function opened(places: Places, stored: Stored): Promise<DeviceKey | undefined> {
  switch (stored.posture) {
    case "secure-enclave":
      return places.helper ? enclaveKey(places.helper, stored) : undefined
    case "keychain": {
      const read = await places.keychain?.read({ service: KEYCHAIN_SERVICE, account: stored.item })
      return read?.kind === "found" ? softwareKey(read.value, stored.spki, "keychain") : undefined
    }
    case "file":
      return softwareKey(stored.pkcs8, stored.spki, "file")
  }
}

/** Makes a new key, held the best way this device can. `item` names its keychain item. */
async function made(places: Places, item: string, log: (message: string, fields?: HostLogFields) => void): Promise<{ stored: Stored; key: DeviceKey }> {
  if (places.helper) {
    try {
      const answer = await helperCall(places.helper, "create")
      if (answer.spki && answer.blob) {
        const stored: Stored = { posture: "secure-enclave", spki: fromStd(answer.spki), blob: answer.blob }
        return { stored, key: await enclaveKey(places.helper, stored) }
      }
    } catch (error) {
      log("Secure Enclave key unavailable, using a software key", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  const pair = await newKeyPair(true)
  const spki = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey("spki", pair.publicKey)))
  const pkcs8 = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey)))
  if (places.keychain) {
    try {
      await places.keychain.write({ service: KEYCHAIN_SERVICE, account: item }, pkcs8)
      const read = await places.keychain.read({ service: KEYCHAIN_SERVICE, account: item })
      if (read.kind === "found" && read.value === pkcs8) {
        const stored: Stored = { posture: "keychain", spki, item }
        return { stored, key: await softwareKey(pkcs8, spki, "keychain") }
      }
    } catch (error) {
      log("the OS's secret store didn't keep the device key; it is kept in a file of this user's", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  const stored: Stored = { posture: "file", spki, pkcs8 }
  return { stored, key: await softwareKey(pkcs8, spki, "file") }
}

/**
 * This device's key, made the first time it's asked for. `fresh` makes a new one in its place (a rotation): the old
 * one's record stays beside it until the list says the new one (`commit`).
 */
export class DeviceKeys {
  readonly #places: DeviceKeyPlaces
  readonly #log: (message: string, fields?: HostLogFields) => void
  readonly #held = new Map<string, Promise<DeviceKey>>()

  constructor(places: DeviceKeyPlaces, log: (message: string, fields?: HostLogFields) => void = () => {}) {
    this.#places = places
    this.#log = log
  }

  key(device: string): Promise<DeviceKey> {
    let held = this.#held.get(device)
    if (!held) {
      held = this.#open(device)
      this.#held.set(device, held)
      held.catch(() => this.#held.delete(device))
    }
    return held
  }

  async #resolved(): Promise<Places> {
    const helper = await this.#places.helper?.()
    return { userRoot: this.#places.userRoot, ...(this.#places.keychain && { keychain: this.#places.keychain }), ...(helper && { helper }) }
  }

  async #open(device: string): Promise<DeviceKey> {
    const places = await this.#resolved()
    const path = deviceKeyFile(this.#places.userRoot, device)
    const text = await readFile(path, "utf8").catch(() => undefined)
    const stored = text === undefined ? undefined : StoredSchema.safeParse(JSON.parse(text)).data
    const key = stored && (await opened(places, stored))
    if (key) return key
    if (stored) this.#log("this device's key can't be opened here; a new one is made, and the list takes it as a rotation", { posture: stored.posture })
    const next = await made(places, `${this.#places.userRoot}:${device}`, this.#log)
    await keep(path, next.stored)
    return next.key
  }

  /** A new key for `device`, not yet this device's: `commit` makes it so once the list has it. */
  async fresh(device: string): Promise<{ key: DeviceKey; commit: () => Promise<void> }> {
    const next = await made(await this.#resolved(), `${this.#places.userRoot}:${device}:${Date.now()}`, this.#log)
    return {
      key: next.key,
      commit: async () => {
        await keep(deviceKeyFile(this.#places.userRoot, device), next.stored)
        this.#held.set(device, Promise.resolve(next.key))
      },
    }
  }
}

/** The Secure Enclave helper's name, in a packaged app's `Contents/MacOS` and in a checkout's build of it. */
export const DEVICE_KEY_HELPER = "mako-device-key"

/** Where the helper is: a packaged app's, beside its executable; a checkout's, in its build. Undefined off a Mac, or unbuilt. */
export async function deviceKeyHelper(environment: { appRoot: string; packaged: boolean }): Promise<string | undefined> {
  if (!onMac()) return undefined
  const helper = environment.packaged
    ? join(dirname(dirname(environment.appRoot)), "MacOS", DEVICE_KEY_HELPER)
    : join(environment.appRoot, "build", DEVICE_KEY_HELPER)
  return (await stat(helper).catch(() => undefined)) ? helper : undefined
}
