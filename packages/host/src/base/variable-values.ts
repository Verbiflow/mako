import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { redactValues, REDACT_MIN_CHARS, VARIABLE_NAME } from "@mako/protocol/variables"

/*
 * The values of the person's environment variables (`@mako/protocol/variables`) this host holds, in memory only, for
 * two uses: the processes it starts for a Thread get them in their environment (`threadVariables`, read by
 * `applyThreadEnvironment`), and everything it records or shows of a conversation has them hidden (`redactHeld`).
 *
 * On a cloud machine they're the files its agent placed (`/run/mako/secrets/borrow/vars`, one per name), which every
 * new shell exports; this host reads them only to hide them. On a Mac they're what the account gave this host for a
 * Thread of a project the person turned on here. Nothing here is ever written anywhere, answered or logged.
 */

type Held = { name: string; value: string }

const byThread = new Map<string, Record<string, string>>()
let placed: Held[] = []

/** Keeps the values a Thread's processes get, replacing what it held; none forgets them. */
export function holdThreadVariables(thread: string, values: Record<string, string>): void {
  if (Object.keys(values).length) byThread.set(thread, { ...values })
  else byThread.delete(thread)
}

/** The values a Thread's processes get, as the account last gave them to this host. */
export function threadVariables(thread: string | undefined): Record<string, string> {
  return thread ? { ...(byThread.get(thread) ?? {}) } : {}
}

/** Every value this host holds now: what its Threads were given, and what its machine's agent placed. */
export function heldValues(): Held[] {
  const all = [...placed]
  for (const values of byThread.values()) for (const [name, value] of Object.entries(values)) all.push({ name, value })
  return all
}

/** The variables' folder on a cloud machine: the agent's (`shell.sh` reads the same). */
export const MACHINE_VARIABLES_DIR = join(process.env.MAKO_BORROW_DIR ?? "/run/mako/secrets/borrow", "vars")

/** Reads the machine's placed variables again: each file a name, its content the value. */
export async function readPlacedVariables(dir = MACHINE_VARIABLES_DIR): Promise<Held[]> {
  const names = await readdir(dir).catch(() => [] as string[])
  const read = await Promise.all(names.filter((name) => VARIABLE_NAME.test(name)).map(async (name) => ({ name, value: await readFile(join(dir, name), "utf8").catch(() => "") })))
  placed = read.filter((each) => each.value.length > 0)
  return placed
}

/** Names only, for an agent's tool: the variables placed on this machine now. */
export async function placedVariableNames(dir = MACHINE_VARIABLES_DIR): Promise<string[]> {
  return (await readPlacedVariables(dir)).map((each) => each.name).sort()
}

/**
 * Keeps the machine's placed values current while the host runs: read now and every `everyMs`, so a value changed in
 * Settings is hidden from the next update within that. Returns how to stop.
 */
export function followPlacedVariables(dir = MACHINE_VARIABLES_DIR, everyMs = 2_000): () => void {
  void readPlacedVariables(dir)
  const timer = setInterval(() => void readPlacedVariables(dir), everyMs)
  timer.unref()
  return () => clearInterval(timer)
}

/**
 * `value` with every held value hidden behind its name (`[NAME hidden]`), in every string it holds, however deep:
 * the same object when nothing is held or hidden, so a conversation's updates cost nothing while no variable is set.
 */
export function redactHeld<T>(value: T, held: readonly Held[] = heldValues()): T {
  const values = held.filter((each) => each.value.length >= REDACT_MIN_CHARS)
  if (!values.length) return value
  const shortest = Math.min(...values.map((each) => each.value.length))
  const walk = (item: unknown, depth: number): unknown => {
    if (typeof item === "string") return item.length < shortest ? item : redactValues(item, values)
    if (depth > 32 || item === null || typeof item !== "object") return item
    if (Array.isArray(item)) {
      let changed = false
      const out = item.map((entry) => {
        const next = walk(entry, depth + 1)
        if (next !== entry) changed = true
        return next
      })
      return changed ? out : item
    }
    if (!isPlain(item)) return item
    let changed = false
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(item)) {
      const next = walk(entry, depth + 1)
      if (next !== entry) changed = true
      out[key] = next
    }
    return changed ? out : item
  }
  return walk(value, 0) as T
}

function isPlain(item: object): item is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(item)
  return prototype === Object.prototype || prototype === null
}
