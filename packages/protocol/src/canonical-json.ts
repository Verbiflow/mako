import type { Json } from "./ids.js"

/** What's signed and digested: JSON, whose objects may leave a field out (`undefined`, never written). */
export type Canonical = Json | undefined | readonly Canonical[] | { readonly [key: string]: Canonical }

/** JSON with keys sorted at every depth and nothing absent written: the same text for the same value, everywhere. */
export function canonicalJson(value: Canonical): string {
  if (Array.isArray(value)) return `[${value.map((each: Canonical) => canonicalJson(each)).join(",")}]`
  if (value instanceof Object)
    return `{${Object.entries(value).filter(([, each]) => each !== undefined).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([key, each]: [string, Canonical]) => `${JSON.stringify(key)}:${canonicalJson(each)}`).join(",")}}`
  return JSON.stringify(value)
}
