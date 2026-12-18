import { z } from "zod"
import { parseLine, readLineBatch } from "@mako/sessions/jsonl"
import type { TraceResponse, TraceUsage } from "../contracts/model-trace.js"

/**
 * What the harnesses' trace readers share over their JSON lines: each line parsed by the reader's schema, plain or
 * compressed (`readLineBatch`), and a field of the wrong type read as absent rather than losing its record, since a
 * trace shows what a record holds and a newer build may word one field differently.
 */

/** A field read leniently: absent, or of another type than `schema` says, both read as undefined. */
export function maybe<Schema extends z.ZodType>(schema: Schema) {
  return schema.optional().catch(undefined)
}

/** Each line of the record at `path` that `schema` reads, in order. */
export async function eachRecord<Schema extends z.ZodType>(path: string, schema: Schema, onRecord: (record: z.output<Schema>) => void): Promise<void> {
  await readLineBatch(path, 0, (line) => {
    const parsed = schema.safeParse(parseLine(line))
    if (parsed.success) onRecord(parsed.data)
  })
}

/** A record's ISO time as epoch milliseconds. */
export function timeOf(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined
  const parsed = Date.parse(iso)
  return Number.isNaN(parsed) ? undefined : parsed
}

/** A response's token counts, as the harness names them. */
export interface RecordedUsage {
  input?: number | undefined
  output?: number | undefined
  cacheRead?: number | undefined
  cacheWrite?: number | undefined
  reasoning?: number | undefined
}

/** The usage a response's tokens add up to: only the counts it has, or undefined when it has none. */
export function usageOf(usage: RecordedUsage | undefined): TraceUsage | undefined {
  if (!usage) return undefined
  const found: TraceUsage = {}
  if (usage.input !== undefined) found.input = usage.input
  if (usage.output !== undefined) found.output = usage.output
  if (usage.cacheRead !== undefined) found.cacheRead = usage.cacheRead
  if (usage.cacheWrite !== undefined) found.cacheWrite = usage.cacheWrite
  if (usage.reasoning !== undefined) found.reasoning = usage.reasoning
  return Object.keys(found).length ? found : undefined
}

/** A name and value for a response's details, when the value is there. */
export function detail(details: TraceResponse["details"], name: string, value: string | number | undefined): void {
  if (value === undefined || value === "") return
  details.push([name, String(value)])
}
