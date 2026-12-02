import {
  MachineGrantsAnswerSchema, RunnerCertAnswerSchema, machineDeviceGrantsPath, machineRunnerCertPath, newKeyPair, newNonce, signDeviceCall, softwareSigner,
  type DeviceCallAuth, type Grant, type RunnerCert, type TrustSigner,
} from "@mako/protocol/device-trust"
import { hostStopping, untilStopped } from "../base/host-stopping.js"

/*
 * A cloud machine's runner (`@mako/protocol/device-trust`): the key its calls to the person's devices are signed with,
 * held in this host's memory alone, and the certificate Mako's cloud signs on it for the machine's Thread (and the Apex
 * it is or runs under, as the account knows it), at most an hour, asked for again before it lapses. With it go the
 * grants the person's devices gave that Thread or Apex, read from the account. A cloud from before grants answers 404
 * to both, and the machine's calls go as they went before.
 */

/** The machine's link to the account: where it is, the machine's name, and the credential it calls with. */
export type RunnerLink = { gatewayUrl: string; machine: string; credential: string }

/** The grants are read again after this long, or at once when a call finds none for its device. */
const GRANTS_FRESH_MS = 30_000
/** Nor more often than this, when calls find none. */
const GRANTS_AGAIN_MS = 2_000
/** A certificate is asked for again with this little left. */
const CERT_RENEW_MS = 10 * 60_000
/** A cloud that didn't sign one is asked again after this long. */
const UNSERVED_MS = 10 * 60_000
const CALL_MS = 20_000

export class MachineRunner {
  readonly #link: () => RunnerLink | null
  readonly #fetch: typeof fetch
  readonly #now: () => number
  #signer: Promise<TrustSigner> | undefined
  #cert: { cert: RunnerCert } | { unserved: number } | undefined
  #certing: Promise<RunnerCert | undefined> | undefined
  /** The grants as last read, and when that read began; a read under way is `#reading`. */
  #grants: { at: number; grants: Grant[] } | undefined
  #reading: Promise<void> | undefined

  constructor(link: () => RunnerLink | null, fetching: typeof fetch = fetch, now: () => number = Date.now) {
    this.#link = link
    this.#fetch = fetching
    this.#now = now
  }

  async #call(path: (machine: string) => string, body?: string): Promise<{ status: number; text: string } | undefined> {
    const link = this.#link()
    if (!link) return undefined
    const lifetime = hostStopping()?.signal
    const signal = AbortSignal.any([AbortSignal.timeout(CALL_MS), ...(lifetime ? [lifetime] : [])])
    const headers = { authorization: `Bearer ${link.credential}`, ...(body !== undefined && { "content-type": "application/json" }) }
    const response = await untilStopped(this.#fetch(new URL(path(link.machine), link.gatewayUrl), { method: body === undefined ? "GET" : "POST", headers, ...(body !== undefined && { body }), signal }), signal)
    return { status: response.status, text: await untilStopped(response.text(), signal) }
  }

  /** The certificate on this machine's runner key, asked for once at a time; undefined from a cloud that signs none. */
  async #certificate(): Promise<RunnerCert | undefined> {
    const now = this.#now()
    const held = this.#cert
    if (held && "cert" in held && held.cert.expires - now > CERT_RENEW_MS) return held.cert
    if (held && "unserved" in held && now - held.unserved < UNSERVED_MS) return undefined
    this.#certing ??= (async () => {
      try {
        this.#signer ??= newKeyPair().then(softwareSigner)
        const signer = await this.#signer
        const called = await this.#call(machineRunnerCertPath, JSON.stringify({ runner: signer.spki })).catch(() => undefined)
        const read = called?.status === 200 ? RunnerCertAnswerSchema.safeParse(JSON.parse(called.text)).data : undefined
        if (!read || read.cert.runner !== signer.spki) {
          this.#cert = { unserved: this.#now() }
          return undefined
        }
        this.#cert = { cert: read.cert }
        return read.cert
      } finally {
        this.#certing = undefined
      }
    })()
    return this.#certing
  }

  /**
   * The grant `device` gave this machine's Thread or Apex, from the grants as last read: the first read is waited for,
   * and later ones go on behind the calls (every `GRANTS_FRESH_MS`, or `GRANTS_AGAIN_MS` after a call found none), so a
   * call never waits on the account for them. A call that goes without one is served by the device's own record of a
   * grant it just gave.
   */
  async #grantsFor(device: string, cert: RunnerCert): Promise<Grant | undefined> {
    if (!this.#grants) await this.#readGrants()
    const now = this.#now()
    const pick = (grants: readonly Grant[]) => grants
      .filter((grant) => grant.device === device && grant.expires > now && (grant.scope.kind === "thread" ? grant.scope.thread === cert.thread : grant.scope.apex === cert.apex || grant.scope.apex === cert.thread))
      .sort((left, right) => (left.scope.kind === right.scope.kind ? right.expires - left.expires : left.scope.kind === "thread" ? -1 : 1))[0]
    const found = pick(this.#grants?.grants ?? [])
    const age = now - (this.#grants?.at ?? 0)
    if (age > GRANTS_FRESH_MS || (!found && age > GRANTS_AGAIN_MS)) void this.#readGrants()
    return found
  }

  #readGrants(): Promise<void> {
    this.#reading ??= (async () => {
      const at = this.#now()
      try {
        const called = await this.#call(machineDeviceGrantsPath).catch(() => undefined)
        const grants = called?.status === 200 ? (MachineGrantsAnswerSchema.safeParse(JSON.parse(called.text)).data?.grants ?? []) : []
        this.#grants = { at, grants }
      } finally {
        this.#reading = undefined
      }
    })()
    return this.#reading
  }

  /** What a call to `device` carries: its grant, the runner's certificate and the request signed for it; none unsigned. */
  async authorize(device: string, call: { action: string; digest: string }): Promise<DeviceCallAuth | undefined> {
    const cert = await this.#certificate()
    if (!cert?.thread || !this.#signer) return undefined
    const grant = await this.#grantsFor(device, cert)
    return signDeviceCall({
      cert,
      ...(grant && { grant }),
      req: { device, thread: cert.thread, ...(cert.apex && { apex: cert.apex }), action: call.action, digest: call.digest, nonce: newNonce(), at: this.#now() },
    }, await this.#signer)
  }
}
