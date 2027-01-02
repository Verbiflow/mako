import type { NamedTrustKey, TrustSigner } from "@mako/protocol/device-trust"
import { PeerScopeSchema, type PeerOffer, type PeerScope } from "../contracts/direct-peer.js"
import { desktopAnswer, pinned, readerSigned, type ReaderPermission } from "../contracts/reader-permission.js"

/** Held only by the owner's local approval surface. Neither key is sourced from the offer. */
export interface ReaderPair {
  env: string
  account: string
  desktop: string
  signer: TrustSigner
  reader: string
  browser: NamedTrustKey
  expiresAt: number
  /** Unpair, sign-out, key rotation, loss of trust freshness or changed ownership. */
  revoked: AbortSignal
}

export interface ReaderPlacement {
  readerPublished(scope: PeerScope, enrollment: string): boolean
}

type Approval = {
  permission: ReaderPermission
  pair: ReaderPair
  stop: AbortController
  phase: "pending" | "approved" | "used"
}

/** Memory only, scoped to one desktop enrollment. Never infer consent from account membership. */
export class ReaderApprovals {
  readonly #held = new Map<string, Approval>()
  readonly #placement: ReaderPlacement
  readonly #identity: { env: string; account: string; desktop: string; enrollment: string }
  #epoch = 0
  #retired = false

  constructor(identity: { env: string; account: string; desktop: string; enrollment: string }, placement: ReaderPlacement) {
    this.#identity = { ...identity }
    this.#placement = placement
  }

  #current(entry: Approval): boolean {
    if (this.#eligible(entry)) return true
    entry.stop.abort()
    return false
  }

  #eligible({ permission, pair, stop }: Approval): boolean {
    try {
      return !stop.signal.aborted && !pair.revoked.aborted && Date.now() < permission.expiresAt &&
        this.#placement.readerPublished(permission.scope, this.#identity.enrollment)
    } catch {
      // A journal or account list that can't be read can't authorize a stream.
      return false
    }
  }

  async approve(pair: ReaderPair, scope: PeerScope, confirm: (permission: ReaderPermission, signal: AbortSignal) => Promise<boolean>): Promise<ReaderPermission | undefined> {
    if (this.#retired) return
    const epoch = this.#epoch
    const { account, env, desktop } = this.#identity
    const placed = PeerScopeSchema.safeParse(scope)
    if (!placed.success || !this.#identity.enrollment || !env || !account || !desktop || pair.env !== env || pair.account !== account || pair.desktop !== desktop ||
        !pair.reader || pair.reader === desktop || placed.data.runtimeId !== `d-${desktop}` || !Number.isSafeInteger(pair.expiresAt) ||
        !await pinned(pair.browser) || !await pinned(pair.signer) || epoch !== this.#epoch) return
    const permission = { id: crypto.randomUUID(), account, env, reader: pair.reader, scope: placed.data, expiresAt: Math.min(Date.now() + 60_000, pair.expiresAt) }
    const stop = new AbortController()
    const entry: Approval = { pair, permission, stop, phase: "pending" }
    if (this.#held.size >= 4 || !this.#current(entry)) return
    this.#held.set(permission.id, entry)
    const revoke = () => stop.abort()
    const timer = setTimeout(revoke, permission.expiresAt - Date.now())
    timer.unref()
    pair.revoked.addEventListener("abort", revoke, { once: true })
    stop.signal.addEventListener("abort", () => {
      clearTimeout(timer)
      pair.revoked.removeEventListener("abort", revoke)
      this.#held.delete(permission.id)
    }, { once: true })
    let approved = false
    try {
      const cancelled = new Promise<false>(resolve => stop.signal.addEventListener("abort", () => resolve(false), { once: true }))
      approved = await Promise.race([cancelled, confirm(structuredClone(permission), stop.signal)]) && this.#current(entry)
      if (approved) {
        entry.phase = "approved"
        return structuredClone(permission)
      }
    } finally {
      if (!approved) revoke()
    }
  }

  /** Check the reader's possession of its paired key before giving WebRTC a description. */
  async take(account: string, reader: string, request: PeerOffer): Promise<{
    expiresAt: number
    revoked: AbortSignal
    current(): boolean
    answer: (answer: string) => ReturnType<typeof desktopAnswer>
  } | undefined> {
    const entry = this.#held.get(request.id)
    if (!entry || entry.phase !== "approved" || entry.permission.account !== account || entry.permission.reader !== reader || !this.#current(entry)) return
    const { permission, pair, stop } = entry
    if (!await readerSigned(permission, pair.browser, pair.signer, request) || entry.phase !== "approved" || !this.#current(entry)) return
    entry.phase = "used"
    return {
      expiresAt: permission.expiresAt, revoked: stop.signal, current: () => this.#current(entry),
      answer: (answer: string) => desktopAnswer(permission, pair.browser, pair.signer, request.offer, answer),
    }
  }

  /** A replaced interface never takes a new approval, including a pairing already in progress. */
  retire(): void {
    this.#retired = true
    this.invalidate()
  }

  invalidate(reader?: string): void {
    this.#epoch++
    for (const entry of this.#held.values()) if (!reader || entry.permission.reader === reader) entry.stop.abort()
  }

  recheck(): void {
    for (const entry of this.#held.values()) this.#current(entry)
  }
}
