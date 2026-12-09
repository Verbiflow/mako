import type { AccountCatalog, AccountLogin, AccountLoginResult } from "../contracts/accounts.js"
import type { PlaceSignInEnd, PlaceSignInInput, PlaceSignInStarted, PlaceSignInWait, PlaceSignInWaited } from "../contracts/place-sign-in.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"

/** How long an ended sign-in still answers a wait: a client that lost a call asks again within this. */
const ENDED_KEPT_MS = 5 * 60_000

/** What a sign-in asked from another device needs of this host's harnesses. */
export interface PlaceSignInDeps {
  logins: {
    start(harness: string, renew?: string): Promise<AccountLogin>
    wait(id: string): Promise<AccountLoginResult>
    submitCode(id: string, code: string): void
    cancel(id: string): Promise<void>
  }
  accounts: {
    catalog(): Promise<AccountCatalog>
    select(harness: string, name: string | null): Promise<void>
  }
  /** Reads the harness's profile again, so what this device says of it (`mako:place-harnesses`) is its newest. */
  refresh(harness: string): Promise<void>
  /** This host is a cloud machine: its harnesses sign in with the account's sign-ins, never one of their own. */
  cloudMachine: boolean
}

/**
 * A harness's sign-in on this device asked from another of the person's devices (`mako:place-sign-in`,
 * `contracts/place-sign-in.ts`): the harness's own sign-in, run here as Settings › Agents runs one, its page handed
 * back to the device that asked. One whose account Mako keeps here and that signed out is signed in again; otherwise
 * a new account is added. Once it ends signed in, this host makes it the account the harness runs on here, since
 * the ask came because none it had could, and reads the harness again: a start or a move here may go on.
 */
export class PlaceSignIns {
  readonly #deps: PlaceSignInDeps
  /** Each sign-in begun here at another device's ask, by its ID: how it ended, once this host finished it. */
  readonly #ends = new Map<string, Promise<PlaceSignInEnd>>()

  constructor(deps: PlaceSignInDeps) {
    this.#deps = deps
  }

  async act(input: PlaceSignInInput): Promise<PlaceSignInStarted | null> {
    if (this.#deps.cloudMachine) throw new Error("A cloud machine's harnesses sign in with the account's sign-ins, not one of their own.")
    if (input.action === "code") {
      this.#known(input.id)
      this.#deps.logins.submitCode(input.id, input.code)
      return null
    }
    if (input.action === "cancel") {
      if (this.#ends.has(input.id)) await this.#deps.logins.cancel(input.id)
      return null
    }
    const catalog = await this.#deps.accounts.catalog()
    if (input.action === "use") {
      // Only an account this device lists and can run on: one gone, going or signed out is signed in here first.
      const account = catalog.accounts.find((each) => each.harness === input.harness && each.name === input.name)
      if (!account || account.missing || account.removing) throw new Error("That account isn't on this device any more.")
      if (account.signedOut) throw new Error("That account is signed out on this device. Sign it in again first.")
      await this.#deps.accounts.select(input.harness, input.name === "default" ? null : input.name)
      await this.#deps.refresh(input.harness)
      hostLog("accounts", "an account was chosen for new Threads at another device's ask", { harness: input.harness })
      return null
    }
    const provider = catalog.providers.find((each) => each.provider === input.harness)
    if (!provider?.nativeLogin) throw new Error(`${provider?.label ?? input.harness} doesn't sign in from another device: run its own login on this device.`)
    // The account it runs on here, signed out: signed in again, so nothing else changes here.
    const active = catalog.accounts.find((each) => each.harness === input.harness && each.active && each.source === "mako" && each.signedOut)
    const login = await this.#deps.logins.start(input.harness, active?.name)
    this.#ends.set(login.id, this.#finish(input.harness, login.id))
    hostLog("accounts", "a sign-in was begun here at another device's ask", { harness: input.harness, renew: active !== undefined })
    return { login: { id: login.id, harness: login.harness, ...login.url && { url: login.url }, ...login.paste && { paste: login.paste }, ...login.pasteOnly && { pasteOnly: true as const } } }
  }

  /** How the sign-in stands after `waitMs` at most: its end, or still waiting on the person. */
  async wait(input: PlaceSignInWait): Promise<PlaceSignInWaited> {
    const ended = this.#known(input.id)
    let timer: ReturnType<typeof setTimeout> | undefined
    const waiting = new Promise<PlaceSignInWaited>((resolve) => {
      timer = setTimeout(() => resolve({ kind: "waiting" }), input.waitMs ?? 0)
    })
    try {
      return await Promise.race([ended, waiting])
    } finally {
      clearTimeout(timer)
    }
  }

  /** An ended sign-in still answers a client that asks again a while after, then is forgotten. */
  #forgetLater(id: string): void {
    setTimeout(() => this.#ends.delete(id), ENDED_KEPT_MS).unref?.()
  }

  #known(id: string): Promise<PlaceSignInEnd> {
    const ended = this.#ends.get(id)
    if (!ended) throw new Error("That sign-in isn't one this device runs. Start it again.")
    return ended
  }

  async #finish(harness: string, id: string): Promise<PlaceSignInEnd> {
    let result: AccountLoginResult
    try {
      result = await this.#deps.logins.wait(id)
    } catch (error) {
      this.#forgetLater(id)
      return { kind: "failed", why: errorMessage({ error }) }
    }
    if (result.status === "cancelled") {
      this.#forgetLater(id)
      return { kind: "cancelled" }
    }
    try {
      await this.#deps.accounts.select(harness, result.name)
      await this.#deps.refresh(harness)
    } catch (error) {
      hostWarn("accounts", "a sign-in asked from another device landed, and its harness wasn't read again", { harness, error: errorMessage({ error }) })
    }
    hostLog("accounts", "a sign-in asked from another device landed", { harness, status: result.status })
    this.#forgetLater(id)
    return { kind: "signed-in", ...result.email !== undefined && { email: result.email } }
  }
}
