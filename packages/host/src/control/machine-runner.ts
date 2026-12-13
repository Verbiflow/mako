import {
  MachineGrantsAnswerSchema, RunnerCertAnswerSchema, carry, machineDeviceGrantsPath, machineRunnerCertPath, newNonce, newRunnerSigner, signDeviceCall,
  type CarriedAuth, type Grant, type RunnerCert, type RunnerCertAnswer, type TrustSigner,
} from "@mako/protocol/device-trust"
import { DEVICE_MCP_HEADER } from "@mako/protocol/device-control"
import { hostStopping, untilStopped } from "../base/host-stopping.js"

/*
 * A cloud machine's runner (`@mako/protocol/device-trust`): the key its calls to the person's devices are signed with,
 * held in this host's memory alone, and the certificate Mako's cloud signs on it for the machine's Thread (and the Apex
 * it is or runs under, as the account knows it), at most an hour, asked for again before it lapses. With it go the
 * grants the person's devices gave that Thread or Apex, read from the account. A cloud from before grants answers 404
 * to both, and the machine's calls go as they went before.
 *
 * The runner key is hybrid, ECDSA P-256 and ML-DSA-65, and the machine asks for a certificate on both halves. A cloud
 * that signs hybrid certificates answers one, and beside it a P-256 one on the runner's P-256 half (`legacy`) for
 * devices from before hybrid signatures and those pinning its P-256 key alone: each call carries both (`CarriedAuth`). A cloud that signs P-256 alone
 * certifies the P-256 half, and the runner signs with it alone. A cloud from before hybrid runners refuses the ML-DSA
 * half as a malformed ask (400): it's asked again with the P-256 half alone.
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
  #cert: { answer: RunnerCertAnswer } | { unserved: number } | undefined
  #certing: Promise<RunnerCertAnswer | undefined> | undefined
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
    const headers = { authorization: `Bearer ${link.credential}`, ...(body !== undefined && { [DEVICE_MCP_HEADER]: "1", "content-type": "application/json" }) }
    const response = await untilStopped(this.#fetch(new URL(path(link.machine), link.gatewayUrl), { method: body === undefined ? "GET" : "POST", headers, ...(body !== undefined && { body }), signal }), signal)
    return { status: response.status, text: await untilStopped(response.text(), signal) }
  }

  /** The certificates on this machine's runner key, asked for once at a time; undefined from a cloud that signs none. */
  async #certificate(): Promise<RunnerCertAnswer | undefined> {
    const now = this.#now()
    const held = this.#cert
    if (held && "answer" in held && held.answer.cert.expires - now > CERT_RENEW_MS) return held.answer
    if (held && "unserved" in held && now - held.unserved < UNSERVED_MS) return undefined
    this.#certing ??= (async () => {
      try {
        this.#signer ??= newRunnerSigner()
        const signer = await this.#signer
        let called = await this.#call(machineRunnerCertPath, JSON.stringify({ runner: signer.spki, ...(signer.mldsa && { mldsa: signer.mldsa.spki }) })).catch(() => undefined)
        if (called?.status === 400) called = await this.#call(machineRunnerCertPath, JSON.stringify({ runner: signer.spki })).catch(() => undefined)
        const read = called?.status === 200 ? RunnerCertAnswerSchema.safeParse(JSON.parse(called.text)).data : undefined
        if (!read || !certifies(read.cert, signer) || (read.legacy && !certifies(read.legacy, signer))) {
          this.#cert = { unserved: this.#now() }
          return undefined
        }
        this.#cert = { answer: read }
        return read
      } finally {
        this.#certing = undefined
      }
    })()
    return this.#certing
  }

  /** A machine's journal Thread can differ from the Thread the account assigned to it. */
  async toolThread(): Promise<string | undefined> {
    return (await this.#certificate())?.cert.thread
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

  /**
   * What a call to `device` carries: its grant, the runner's certificate and the request signed for it, under the names
   * a call carries them by (`CarriedAuth`), a cloud's P-256 certificate beside its hybrid one; none unsigned.
   */
  async authorize(device: string, call: { action: string; digest: string; tool?: boolean }): Promise<CarriedAuth | undefined> {
    const answer = await this.#certificate()
    const cert = answer?.cert
    if (!answer || !cert?.thread || !this.#signer) return undefined
    const signer = await this.#signer
    const grant = call.tool ? undefined : await this.#grantsFor(device, cert)
    const req = { device, thread: cert.thread, ...(cert.apex && { apex: cert.apex }), action: call.action, digest: call.digest, nonce: newNonce(), at: this.#now() }
    const signed = (each: RunnerCert, carrying: Grant | undefined) => signDeviceCall({ cert: each, ...(carrying && { grant: carrying }), req }, each.runnerMldsa ? signer : p256Half(signer))
    // The P-256 auth is for a device that can't check the hybrid certificate: one from before hybrid signatures, or one
    // pinning the cloud's P-256 key alone. A hybrid grant can't ride in it (it stays v1, as older builds read it), so it
    // goes without, and such a device takes the grant from the hybrid auth beside it (`carriedAuth`).
    const legacy = answer.legacy && (await signed(answer.legacy, grant?.v === 1 ? grant : undefined))
    return carry(legacy, await signed(cert, grant))
  }
}

/** Whether a certificate is on this runner: its P-256 half, and its ML-DSA half when it names one. */
function certifies(cert: RunnerCert, signer: TrustSigner): boolean {
  return cert.runner === signer.spki && (cert.runnerMldsa === undefined || cert.runnerMldsa === signer.mldsa?.spki)
}

/** A hybrid runner's P-256 half alone: what signs under a certificate on that half alone. */
function p256Half(signer: TrustSigner): TrustSigner {
  return { id: signer.id, spki: signer.spki, sign: (bytes) => signer.sign(bytes) }
}
