import type { BigIntStats } from "node:fs"
import { FOOTPRINT_PARTS } from "../contracts/thread-footprint.js"
import type { FootprintRoots } from "./thread-footprints.js"

/** A bounded change detector for roots and their largest direct children. Deep writes still need periodic walks. */
export function fileStamp(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}:${info.blocks}`
}

export function footprintStamp(roots: FootprintRoots, facts: Map<string, string>, largest: { path: string }[]): string {
  return JSON.stringify([
    ...FOOTPRINT_PARTS.map((part) => roots[part]).map((path) => path && [path, facts.get(path)]),
    ...largest.map(({ path }) => facts.get(path)),
  ])
}
