import { HostFailureError } from "../contracts/provider-failure.js"
import type { CloudAccountSignIn, CloudSignIn, CloudWantedAccount } from "../contracts/cloud-sign-ins.js"
import { hostLog } from "../base/host-log.js"
import { localWords } from "@mako/protocol/computer-words"

/** How long a pinned launch waits for its account's sign-in to arrive before it's held for it instead. */
const ARRIVAL_WAIT_MS = 20_000

/**
 * On a cloud machine: which account each harness's sign-in there is. A machine runs one Thread, and holds one sign-in
 * per harness, written where the harness reads it. A binding pinned to an account (a Thread switched to `work` on the
 * person's Mac) runs on it only once the machine was given that account's own sign-in by name, never on whichever one
 * the account's devices have selected: the machine asks Mako Cloud for it (`sign-ins-wanted`), Mako Cloud asks the
 * devices, and a device that has it sends it. Until it's here the launch is held as signed out, and the work goes on
 * by itself once it's installed (`signInsRenewed`).
 */
export class MachineAccounts {
  /** Per harness: the account whose sign-in is installed, or null for the account's one per harness. */
  readonly #installed = new Map<string, string | null>()
  /** Per harness: the account a pinned launch asked for. */
  readonly #wanted = new Map<string, string>()
  /** Asked for, and not given: whether any of the account's devices was there to send it. */
  readonly #missing = new Map<string, { away: boolean }>()
  readonly #arrivals = new Set<() => void>()
  /** What the last `given` placed for each harness, until it's written. */
  #placing = new Map<string, string | null>()
  #tell: ((accounts: CloudWantedAccount[]) => void) | undefined

  /** The agent's channel, once the machine runtime has one; what was asked before it is asked again on it. */
  connect(tell: (accounts: CloudWantedAccount[]) => void): void {
    this.#tell = tell
    if (this.#wanted.size) tell(this.wanted())
  }

  wanted(): CloudWantedAccount[] {
    return [...this.#wanted].map(([harness, account]) => ({ harness, account }))
  }

  /**
   * The set the agent gave, with the accounts asked for by name: what each harness's store gets (an account's own
   * sign-in in place of the one per harness), and which account each harness runs as from now on.
   */
  given(signIns: readonly CloudSignIn[], accounts: readonly CloudAccountSignIn[] = []): CloudSignIn[] {
    const byName = new Map<string, CloudSignIn>()
    this.#missing.clear()
    for (const one of accounts) {
      if (this.#wanted.get(one.harness) !== one.account) continue
      if ("missing" in one) this.#missing.set(`${one.harness}:${one.account}`, { away: one.away })
      else byName.set(one.harness, { harness: one.harness, label: one.label, expiresAt: one.expiresAt, payload: one.payload })
    }
    const placed = signIns.map((signIn) => byName.get(signIn.harness) ?? signIn)
    for (const [harness, signIn] of byName) if (!signIns.some((each) => each.harness === harness)) placed.push(signIn)
    this.#placing = new Map(placed.map((signIn) => [signIn.harness, byName.has(signIn.harness) ? this.#wanted.get(signIn.harness)! : null]))
    // What's missing is known now; what's given counts once it's written (`installed`).
    for (const arrived of this.#arrivals) arrived()
    return placed
  }

  /** What `given` placed is written: each harness written runs as its account from now on, and a launch waiting on it goes. */
  installed(written: readonly { harness: string; status: string }[]): void {
    const placing = this.#placing
    this.#placing = new Map()
    for (const harness of this.#installed.keys()) if (!placing.has(harness)) this.#installed.delete(harness)
    for (const { harness, status } of written) {
      if (status === "installed" && placing.has(harness)) this.#installed.set(harness, placing.get(harness)!)
      else if (status !== "installed") this.#installed.delete(harness)
    }
    for (const arrived of this.#arrivals) arrived()
  }

  /**
   * A launch pinned to `account`: resolves once that account's sign-in is the one installed, asking for it first and
   * waiting a little for it. Throws a sign-in hold otherwise, in words that say where the sign-in is.
   */
  async pinned(harness: string, account: string, label: string, waitMs = ARRIVAL_WAIT_MS): Promise<void> {
    if (this.#installed.get(harness) === account) return
    if (this.#wanted.get(harness) !== account) {
      this.#wanted.set(harness, account)
      hostLog("machine", "asking for the sign-in of the account a Thread is pinned to", { harness, account })
      this.#tell?.(this.wanted())
    }
    const deadline = Date.now() + waitMs
    while (this.#installed.get(harness) !== account && !this.#missing.get(`${harness}:${account}`)?.away && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const arrived = () => {
          this.#arrivals.delete(arrived)
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(arrived, Math.max(1, deadline - Date.now()))
        this.#arrivals.add(arrived)
      })
    }
    if (this.#installed.get(harness) === account) return
    const away = this.#missing.get(`${harness}:${account}`)?.away === true
    throw new HostFailureError("auth", away
      ? localWords(`${account}'s ${label} sign-in is on your Mac, which isn't reachable now. This Thread goes on by itself once your Mac is back; or move it to another account or harness.`)
      : localWords(`This machine is getting ${account}'s ${label} sign-in from your Mac. The Thread goes on by itself once it's here.`))
  }
}
