import { z } from "zod"

const Label = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/)
const Digest = z.string().regex(/^[a-f0-9]{64}$/)
export const ProjectPathSchema = z.string().min(1).max(1024).refine((value) =>
  /^\/(Users|home)\//.test(value) && !value.endsWith("/") && !value.includes("\\") &&
  !value.includes("\0") && !value.includes("//") && !value.split("/").some((part) => part === "." || part === ".."))
const Repository = z.string().max(256).regex(/^https:\/\/github\.com\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/)
  .refine((value) => !value.endsWith(".git") && !value.endsWith(".") && !value.includes(".."))
  .transform((value) => value.toLowerCase())
const SlotId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
export const ProjectSlotSchema = z.object({
  slot: SlotId, kind: z.enum(["primary", "secondary"]), url: Repository,
  repositoryId: Label, path: ProjectPathSchema, checkpoint: Digest,
  branch: z.string().max(200).regex(/^(?![-/.])(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9_./-]+(?<![./])$/).optional(),
}).strict()
export type ProjectSlot = z.infer<typeof ProjectSlotSchema>

/** Data decoded by the bounded descriptor copier; no functions, undefined values or accessor properties. */
export type PlainProtocolValue = string | number | boolean | null | PlainProtocolValue[] | { [key: string]: PlainProtocolValue }

/** Runtime schemas do not authenticate caller objects. Reject/charge data before copying, never serialize a graph to measure it. */
export function plainProtocolValue(input: unknown): PlainProtocolValue {
  let remaining = 4096, bytes = 32768
  const visited = new WeakSet<object>()
  const charge = (count: number): void => { bytes -= count; if (bytes < 0) throw new Error("bad-input") }
  const string = (value: string): void => {
    charge(2) // JSON quotes
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index)
      if (code === 34 || code === 92) charge(2)
      else if (code < 32) charge(code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6)
      else if (code < 128) charge(1)
      else if (code < 2048) charge(2)
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { charge(4); index++ }
      else charge(code >= 0xd800 && code <= 0xdfff ? 6 : 3)
    }
  }
  const copy = (value: unknown, depth: number): PlainProtocolValue => {
    if (--remaining < 0 || depth > 16) throw new Error("bad-input")
    if (typeof value === "string") { string(value); return value }
    if (value === null) { charge(4); return null }
    if (typeof value === "boolean") { charge(value ? 4 : 5); return value }
    if (typeof value === "number" && Number.isFinite(value)) { charge(String(value).length); return value }
    if (typeof value !== "object" || visited.has(value)) throw new Error("bad-input")
    visited.add(value)
    const array = Array.isArray(value)
    if (!array && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new Error("bad-input")
    // JS own-key enumeration (including Proxy traps) is not preemptible. No descriptor graph/value vector is made.
    const keys = Reflect.ownKeys(value)
    if (keys.length > remaining + 1) throw new Error("bad-input")
    charge(2) // container delimiters
    if (array) {
      const descriptor = Object.getOwnPropertyDescriptor(value, "length"), length: unknown = descriptor?.value
      if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > 4096 || keys.length !== length + 1) throw new Error("bad-input")
      const output: PlainProtocolValue[] = []
      for (let index = 0; index < length; index++) {
        if (index) charge(1)
        const entry = Object.getOwnPropertyDescriptor(value, String(index))
        if (!entry || !("value" in entry) || !entry.enumerable) throw new Error("bad-input")
        output.push(copy(entry.value, depth + 1))
      }
      return output
    }
    const output: Record<string, PlainProtocolValue> = Object.create(null) // locally constructed data-only properties
    let first = true
    for (const key of keys) {
      if (typeof key !== "string" || key === "__proto__" || key === "constructor" || key === "prototype") throw new Error("bad-input")
      if (!first) charge(1)
      first = false
      string(key); charge(1) // key and colon charged before descriptor lookup/value copy
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) throw new Error("bad-input")
      output[key] = copy(descriptor.value, depth + 1)
    }
    return output
  }
  return copy(input, 0)
}
