import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { webcrypto } from "node:crypto"
import { z } from "zod"
import { fromBase64Url, keyIdOf, mlDsaHalf, mlDsaSpkiOfRaw, newKeyPair, newMlDsaPkcs8, toBase64Url, type KeyPosture, type MlDsaHalf, type TrustSigner } from "@mako/protocol/device-trust"
import { endChildInput } from "@mako/sessions/child-input"
import { hostCommand } from "../base/host-command.js"
import type { HostLogFields } from "../base/host-log.js"
import { onMac } from "../base/platform.js"
import type { Keychain } from "../base/keychain.js"

/*
 * This device's signing key (`@mako/protocol/device-trust`): what signs its grants, its entries on the person's key
 * list, its revocations and its runners' certificates. A key is hybrid: a P-256 half and an ML-DSA-65 half, both
 * signing everything, so a forgery needs both broken. Each half is held, in order of preference:
 *
 * - in a Mac's Secure Enclave, through the `mako-device-key` helper: the key never leaves the enclave, and what this
 *   host keeps is a handle only that enclave can use. The enclave holds P-256 keys on every Mac that has one, and
 *   ML-DSA-65 keys from macOS 26; on an older macOS the ML-DSA half is held as a software key, below;
 * - else a software key sealed by the OS's secret store (the login keychain, the Secret Service, the Credential
 *   Manager), its private half never on disk;
 * - else, where neither answers (a headless Linux machine, a scratch host), a file of its own, readable by this user alone.
 *
 * What's on disk names the key and how each half is held (`devices/key-<device>.json`); a device signed in again
 * under another ID makes another key. A key from before hybrid keys has its P-256 half alone: the device moves to a
 * hybrid one through the list's `rotate` (`DeviceTrustHost`), the new key kept beside the old
 * (`key-<device>.next.json`) until the account has taken the rotation, so a host stopped in between finds it again.
 */

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const
/** Where the keychain holds a software key's private half, by the data root's device. */
const KEYCHAIN_SERVICE = "Mako device key"

/** A hybrid key's ML-DSA-65 half: how it's held, its SPKI and its signature. */
export interface DeviceKeyHalf extends MlDsaHalf {
  readonly posture: KeyPosture
}

/** This device's key: its ID and public key, how it's held, and its signature of any bytes; `mldsa`, its other half. */
export interface DeviceKey extends TrustSigner {
  readonly posture: KeyPosture
  readonly mldsa?: DeviceKeyHalf
}

/** A key made but not yet this device's: `commit` makes it so, once the list has it. */
export type NextKey = { key: DeviceKey; commit: () => Promise<void> }

const HeldSchema = {
  enclave: z.object({ posture: z.literal("secure-enclave"), spki: z.string(), blob: z.string() }),
  keychain: z.object({ posture: z.literal("keychain"), spki: z.string(), item: z.string() }),
  file: z.object({ posture: z.literal("file"), spki: z.string(), pkcs8: z.string() }),
}
const HalfSchema = z.lazy(() => z.discriminatedUnion("posture", [HeldSchema.enclave, HeldSchema.keychain, HeldSchema.file]))
type Half = z.infer<typeof HalfSchema>
/** A key's record: its P-256 half as every build wrote it, and `mldsa` beside it, which a build from before drops unread. */
const StoredSchema = z.lazy(() => z.discriminatedUnion("posture", [
  HeldSchema.enclave.extend({ mldsa: HalfSchema.optional() }),
  HeldSchema.keychain.extend({ mldsa: HalfSchema.optional() }),
  HeldSchema.file.extend({ mldsa: HalfSchema.optional() }),
]))
type Stored = z.infer<typeof StoredSchema>

export type DeviceKeyPlaces = {
  /** `HostEnvironment.userRoot`: the key's record is `devices/key-<device>.json` there. */
  userRoot: string
  /** The Secure Enclave helper, on a Mac that has it built (`deviceKeyHelper`). */
  helper?: () => Promise<string | undefined>
  /** The OS's secret store, where software keys are sealed; absent for a host that must not touch it (a scratch host). */
  keychain?: Keychain
}

const HelperAnswerSchema = z.lazy(() => z.object({ spki: z.string().optional(), mldsa: z.string().optional(), blob: z.string().optional(), sig: z.string().optional(), error: z.string().optional() }))

/** What a signing command reads: the key's handle and the bytes, both base64, and an ML-DSA signature's context. */
type SignAsk = { blob: string; data: string; context?: string }

async function helperCall(helper: string, command: "create" | "sign" | "create-mldsa" | "sign-mldsa", input?: SignAsk): Promise<z.infer<typeof HelperAnswerSchema>> {
  const run = hostCommand(helper, [command], { timeout: 15_000 })
  endChildInput(run.child, input ? JSON.stringify(input) : "")
  const { stdout } = await run
  const answer = HelperAnswerSchema.parse(JSON.parse(stdout))
  if (answer.error) throw new Error(answer.error)
  return answer
}

const fromStd = (text: string) => toBase64Url(new Uint8Array(Buffer.from(text, "base64")))
const toStd = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64")

async function softwareP256(pkcs8: string): Promise<(bytes: Uint8Array<ArrayBuffer>) => Promise<string>> {
  const key = await webcrypto.subtle.importKey("pkcs8", fromBase64Url(pkcs8), ECDSA, false, ["sign"])
  return async (bytes) => toBase64Url(new Uint8Array(await webcrypto.subtle.sign(SIGN, key, bytes)))
}

function enclaveP256(helper: string, blob: string): (bytes: Uint8Array<ArrayBuffer>) => Promise<string> {
  return async (bytes) => {
    const answer = await helperCall(helper, "sign", { blob, data: toStd(bytes) })
    if (!answer.sig) throw new Error("The Secure Enclave didn't sign.")
    return fromStd(answer.sig)
  }
}

function enclaveMlDsa(helper: string, half: Extract<Half, { posture: "secure-enclave" }>): DeviceKeyHalf {
  return {
    spki: half.spki,
    posture: "secure-enclave",
    sign: async (bytes, context) => {
      const answer = await helperCall(helper, "sign-mldsa", { blob: half.blob, data: toStd(bytes), context: toStd(context) })
      if (!answer.sig) throw new Error("The Secure Enclave didn't sign with its ML-DSA key.")
      return fromStd(answer.sig)
    },
  }
}

async function softwareMlDsa(pkcs8: string, posture: KeyPosture): Promise<DeviceKeyHalf> {
  const half = await mlDsaHalf(pkcs8)
  return { spki: half.spki, posture, sign: half.sign }
}

export function deviceKeyFile(userRoot: string, device: string): string {
  return join(userRoot, "devices", `key-${device.replace(/[^\w.-]/g, "_")}.json`)
}

/** Where a key made to rotate to waits until the list has it. */
function nextKeyFile(userRoot: string, device: string): string {
  return deviceKeyFile(userRoot, device).replace(/\.json$/, ".next.json")
}

async function keep(path: string, stored: Stored): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const part = `${path}.part`
  await writeFile(part, `${JSON.stringify(stored)}\n`, { mode: 0o600 })
  await chmod(part, 0o600)
  await rename(part, path)
}

async function readStored(path: string): Promise<Stored | undefined> {
  const text = await readFile(path, "utf8").catch(() => undefined)
  if (text === undefined) return undefined
  try {
    return StoredSchema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** The key as it's held now, or undefined when this device has none yet (or one it can no longer open). */
type Places = Omit<DeviceKeyPlaces, "helper"> & { helper?: string }

/** One half's private key, as its store gives it; undefined when it can't be opened here. */
async function openedHalf(places: Places, half: Half): Promise<{ posture: KeyPosture; pkcs8?: string; blob?: string } | undefined> {
  switch (half.posture) {
    case "secure-enclave":
      return places.helper ? { posture: half.posture, blob: half.blob } : undefined
    case "keychain": {
      const read = await places.keychain?.read({ service: KEYCHAIN_SERVICE, account: half.item })
      return read?.kind === "found" ? { posture: half.posture, pkcs8: read.value } : undefined
    }
    case "file":
      return { posture: half.posture, pkcs8: half.pkcs8 }
  }
}

async function opened(places: Places, stored: Stored): Promise<DeviceKey | undefined> {
  const p256 = await openedHalf(places, stored)
  if (!p256) return undefined
  const sign = p256.blob !== undefined && places.helper ? enclaveP256(places.helper, p256.blob) : await softwareP256(p256.pkcs8 ?? "")
  let mldsa: DeviceKeyHalf | undefined
  if (stored.mldsa) {
    const held = await openedHalf(places, stored.mldsa)
    if (!held) return undefined
    mldsa = stored.mldsa.posture === "secure-enclave" && places.helper ? enclaveMlDsa(places.helper, stored.mldsa) : await softwareMlDsa(held.pkcs8 ?? "", held.posture)
  }
  return { id: await keyIdOf(stored.spki, mldsa?.spki), spki: stored.spki, posture: stored.posture, ...(mldsa && { mldsa }), sign }
}

type Log = (message: string, fields?: HostLogFields) => void

/** A software private key kept the best way this device can: its secret store, else a file. `item` names its keychain item. */
async function heldSoftware(places: Places, item: string, spki: string, pkcs8: string, log: Log): Promise<Half> {
  if (places.keychain) {
    try {
      await places.keychain.write({ service: KEYCHAIN_SERVICE, account: item }, pkcs8)
      const read = await places.keychain.read({ service: KEYCHAIN_SERVICE, account: item })
      if (read.kind === "found" && read.value === pkcs8) return { posture: "keychain", spki, item }
    } catch (error) {
      log("the OS's secret store didn't keep the device key; it is kept in a file of this user's", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { posture: "file", spki, pkcs8 }
}

/** A new P-256 half, held the best way this device can. */
async function madeP256(places: Places, item: string, log: Log): Promise<Half> {
  if (places.helper) {
    try {
      const answer = await helperCall(places.helper, "create")
      if (answer.spki && answer.blob) return { posture: "secure-enclave", spki: fromStd(answer.spki), blob: answer.blob }
    } catch (error) {
      log("Secure Enclave key unavailable, using a software key", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  const pair = await newKeyPair(true)
  const spki = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey("spki", pair.publicKey)))
  const pkcs8 = toBase64Url(new Uint8Array(await webcrypto.subtle.exportKey("pkcs8", pair.privateKey)))
  return heldSoftware(places, item, spki, pkcs8, log)
}

/** A new ML-DSA-65 half: in the Secure Enclave from macOS 26, else as a software key, as the P-256 half would be. */
async function madeMlDsa(places: Places, item: string, log: Log): Promise<Half> {
  if (places.helper) {
    try {
      const answer = await helperCall(places.helper, "create-mldsa")
      if (answer.mldsa && answer.blob) return { posture: "secure-enclave", spki: mlDsaSpkiOfRaw(fromStd(answer.mldsa)), blob: answer.blob }
    } catch (error) {
      log("the Secure Enclave holds no ML-DSA key here (it does from macOS 26); its ML-DSA half is a software key", { error: error instanceof Error ? error.message : String(error) })
    }
  }
  const pkcs8 = await newMlDsaPkcs8()
  return heldSoftware(places, `${item}:ml-dsa-65`, (await mlDsaHalf(pkcs8)).spki, pkcs8, log)
}

/** Makes a new hybrid key, each half held the best way this device can. `item` names its keychain items. */
async function made(places: Places, item: string, log: Log): Promise<{ stored: Stored; key: DeviceKey }> {
  const stored: Stored = { ...(await madeP256(places, item, log)), mldsa: await madeMlDsa(places, item, log) }
  const key = await opened(places, stored)
  if (!key) throw new Error("A device key just made couldn't be opened.")
  return { stored, key }
}

/**
 * This device's key, made the first time it's asked for. `fresh` makes a new one to take its place (a rotation): kept
 * beside it until the list says the new one (`commit`), and found again by `pending` after a restart.
 */
export class DeviceKeys {
  readonly #places: DeviceKeyPlaces
  readonly #log: Log
  readonly #held = new Map<string, Promise<DeviceKey>>()

  constructor(places: DeviceKeyPlaces, log: Log = () => {}) {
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
    const stored = await readStored(path)
    const key = stored && (await opened(places, stored))
    if (key) return key
    if (stored) this.#log("this device's key can't be opened here; a new one is made, and the device pairs again", { posture: stored.posture })
    const next = await made(places, `${this.#places.userRoot}:${device}`, this.#log)
    await keep(path, next.stored)
    return next.key
  }

  /** A new key for `device`, not yet this device's: kept aside at once, and made its key by `commit` once the list has it. */
  async fresh(device: string): Promise<NextKey> {
    const next = await made(await this.#resolved(), `${this.#places.userRoot}:${device}:${Date.now()}`, this.#log)
    const aside = nextKeyFile(this.#places.userRoot, device)
    await keep(aside, next.stored)
    return { key: next.key, commit: () => this.#commit(device, aside, next.key) }
  }

  /** The key `fresh` made and kept aside for `device`, if one waits: what a rotation the host stopped during goes on with. */
  async pending(device: string): Promise<NextKey | undefined> {
    const aside = nextKeyFile(this.#places.userRoot, device)
    const stored = await readStored(aside)
    const key = stored && (await opened(await this.#resolved(), stored))
    return key && { key, commit: () => this.#commit(device, aside, key) }
  }

  async #commit(device: string, aside: string, key: DeviceKey): Promise<void> {
    const path = deviceKeyFile(this.#places.userRoot, device)
    await rename(aside, path).catch(async (error: NodeJS.ErrnoException) => {
      // Committed before: what's kept is this key already.
      if (error.code !== "ENOENT" || (await readStored(path))?.spki !== key.spki) throw error
    })
    await rm(`${aside}.part`, { force: true })
    this.#held.set(device, Promise.resolve(key))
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
