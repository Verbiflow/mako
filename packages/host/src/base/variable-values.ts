import { createHash, randomBytes } from "node:crypto"
import { readdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { VARIABLE_NAME } from "@mako/protocol/variables"
import { heldFolder, HeldPrintsWriter, HeldRedaction, printsOf } from "@mako/sessions/held-redaction"
import { hostWarn } from "./host-log.js"

/*
 * The values of the person's environment variables (`@mako/protocol/variables`) a host holds, in memory only, for two
 * uses: the processes it starts for a Thread get them in their environment (`ThreadEnvironment.variables`, applied by
 * `applyThreadEnvironment`), and everything it records or shows of a conversation has them hidden (`redactHeld`).
 *
 * On a cloud machine they're the files its agent placed (`/run/mako/secrets/borrow/vars`, one per name), which every
 * new shell exports; this host reads them only to hide them. On a Mac they're what the account gave this host for a
 * Thread of a project the person turned on here. No value is ever written anywhere, answered or logged: what this host
 * keeps is their prints (`@mako/sessions/held-redaction`), in the record store's `held` folder, which the processes that
 * capture and serve sessions read to hide the values in the record store, the account's copies and every view.
 */

export type HeldValue = { name: string; value: string }
type Held = HeldValue

/** The variables' folder on a cloud machine: the agent's (`shell.sh` reads the same). */
export const MACHINE_VARIABLES_DIR = join(process.env.MAKO_BORROW_DIR ?? "/run/mako/secrets/borrow", "vars")

/** Reads a machine's placed variables: each file a name, its content the value. */
export async function readPlacedVariables(dir = MACHINE_VARIABLES_DIR): Promise<Held[]> {
  const names: string[] = await readdir(dir).catch(() => [])
  const read = await Promise.all(names.filter((name) => VARIABLE_NAME.test(name)).map(async (name): Promise<Held> => ({ name, value: await readFile(join(dir, name), "utf8").catch(() => "") })))
  return read.filter((each) => each.value.length > 0)
}

/** Names only, for an agent's tool: the variables placed on this machine now. */
export async function placedVariableNames(dir = MACHINE_VARIABLES_DIR): Promise<string[]> {
  // An unreadable directory is not evidence that the person needs to provide the values again.
  const entries = await readdir(dir, { withFileTypes: true })
  const names = entries.filter((entry) => entry.isFile() && VARIABLE_NAME.test(entry.name)).map((entry) => entry.name)
  const files = await Promise.all(names.map((name) => stat(join(dir, name))))
  return names.filter((_, index) => files[index]!.size > 0).sort()
}

/** What one host holds: each Thread's values on a Mac, and its machine's placed ones on a cloud machine. */
export class VariableValues {
  readonly #byThread = new Map<string, Record<string, string>>()
  #placed: Held[] = []
  readonly #prints: HeldPrintsWriter | null
  #redaction: HeldRedaction | null = null
  #maskVersion = {}
  #kept: Promise<void> = Promise.resolve()

  /** Opaque identity only. Never pin a superseded redactor in a display cache. */
  maskVersion(): object { return this.#maskVersion }

  #replace(redaction: HeldRedaction | null): void {
    this.#redaction = redaction
    this.#maskVersion = {}
  }

  /**
   * `prints`: where this host keeps the prints of what it holds (`HeldPrintsWriter`), which every process that captures
   * or serves sessions reads, and which keep a value hidden once it's no longer held. Without one, only what it holds
   * now is hidden, and only in what it records itself.
   */
  constructor(prints: HeldPrintsWriter | null = null) {
    this.#prints = prints
    // The prints an earlier life of this host kept, retired now, hide what its agents printed then.
    if (prints) this.#keep()
  }

  /** Keeps the values a Thread's processes get, replacing what it held; none forgets them. */
  hold(thread: string, values: Record<string, string>): void {
    // Renewing a lease often returns the same set. Keep the existing redaction instead of hashing every Thread again.
    const held = this.#byThread.get(thread)
    const names = Object.keys(values)
    if (!held && !names.length) return
    if (held && names.length === Object.keys(held).length && names.every((name) => held[name] === values[name])) return
    if (names.length) this.#byThread.set(thread, { ...values })
    else this.#byThread.delete(thread)
    this.#keep()
  }

  /**
   * A value the person just gave this host to send on (Settings): hidden from now on, though no Thread holds it yet, so
   * an agent that already has it from elsewhere never shows it. Kept only as its prints, retired at once.
   */
  saw(name: string, value: string): Promise<void> {
    if (!this.#prints) return Promise.resolve()
    void this.remember([{ name, value }])
    return this.#kept
  }

  /** Record a launch's prints together without keeping the app's values in any Thread. A launch can fail closed. */
  remember(seen: HeldValue[]): Promise<void> {
    const prints = this.#prints
    const held = [...this.held(), ...seen]
    const pending = this.#kept.then(async () => {
      if (!prints) {
        this.#replace(await memoryRedaction(held))
        return
      }
      await prints.hold(held)
      await prints.hold(this.held())
      await this.#refresh()
    })
    this.#kept = pending.catch(() => hostWarn("variables", "the prints of a value couldn't be kept"))
    return pending
  }

  /** The values a Thread's processes get, as the account last gave them to this host. */
  of(thread: string | undefined): Record<string, string> {
    return thread ? { ...this.#byThread.get(thread) } : {}
  }

  /** Every value this host holds now: what its Threads were given, and what its machine's agent placed. */
  held(): Held[] {
    const all = [...this.#placed]
    for (const values of this.#byThread.values()) for (const [name, value] of Object.entries(values)) all.push({ name, value })
    return all
  }

  /**
   * Resolves once what this host holds now is in its prints, so a process given a value starts only after every
   * capture of what it writes would hide it.
   */
  settled(): Promise<void> {
    return this.#kept
  }

  /** What this host hides in what it records and shows: what it holds and held before, by their prints. */
  redaction(): HeldRedaction | null {
    return this.#redaction
  }

  /** Reads the machine's placed values again. */
  async readPlaced(dir = MACHINE_VARIABLES_DIR): Promise<void> {
    const placed = await readPlacedVariables(dir)
    const same = placed.length === this.#placed.length && placed.every((each, index) => each.name === this.#placed[index]?.name && each.value === this.#placed[index]?.value)
    this.#placed = placed
    if (!same) this.#keep()
    await this.#kept
  }

  /**
   * Keeps the machine's placed values current while the host runs: read now and every `everyMs`, so a value changed in
   * Settings is hidden from the next update within that. Returns how to stop.
   */
  followPlaced(dir = MACHINE_VARIABLES_DIR, everyMs = 2_000): () => void {
    void this.readPlaced(dir)
    const timer = setInterval(() => void this.readPlaced(dir), everyMs)
    timer.unref()
    return () => clearInterval(timer)
  }

  #keep(): void {
    const held = this.held()
    const prints = this.#prints
    if (!prints) {
      this.#kept = this.#kept.then(async () => {
        this.#replace(await memoryRedaction(held))
      })
      return
    }
    this.#kept = this.#kept.then(async () => {
      await prints.hold(held)
      await this.#refresh()
    }).catch((error: Error) => hostWarn("variables", "the prints of what this host holds couldn't be kept", { error: error.message }))
  }

  async #refresh(): Promise<void> {
    if (!this.#prints) return
    const prints = await this.#prints.prints()
    this.#replace(prints.length ? new HeldRedaction(prints, await this.#prints.key()) : null)
  }
}

/** A redaction of `held` alone, keyed for this process only: for a host that keeps no prints. */
async function memoryRedaction(held: readonly Held[]): Promise<HeldRedaction | null> {
  const key = { salt: randomBytes(16), base: (randomBytes(4).readUInt32LE(0) | 1) >>> 0 }
  const prints = held.flatMap(({ name, value }) => printsOf(name, value, key))
  return prints.length ? new HeldRedaction(prints, key) : null
}

/** Where this host keeps its prints in the record store's `held` folder: a file of its own, named for its data root. */
export function heldPrintsWriter(recordsFolder: string, dataRoot: string): HeldPrintsWriter {
  return new HeldPrintsWriter(heldFolder(recordsFolder), `host-${createHash("sha256").update(dataRoot).digest("hex").slice(0, 16)}`)
}

/**
 * `value` with every value this host holds or held hidden behind its name (`[NAME hidden]`), in every string it holds,
 * however deep: the same object when nothing is held or hidden, so a conversation's updates cost nothing while no
 * variable is set. Read as the JSON a conversation keeps, which is what anything recorded or shown of it is: each value
 * is found as it's written inside a JSON string, escaped as JSON escapes it (`valueForms`), and replaced by its name.
 */
export function redactHeld<T>(value: T, redaction: HeldRedaction | null | undefined): T {
  return redaction ? redaction.hide(value) : value
}
