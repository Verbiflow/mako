import type { SQLOutputValue } from "node:sqlite"

/**
 * A value `JSON.parse` gave back from a harness's own store, before any schema has read it. A field an object leaves
 * out reads as undefined. The guards below test each value's own tag (`Object.prototype.toString`), so a SQLite column
 * can be read through them as well.
 */
export type JsonScalar = boolean | number | string | null
export type JsonValue = JsonScalar | JsonObject | JsonValue[]
export interface JsonObject {
  [key: string]: JsonValue | undefined
}

type Read = JsonValue | SQLOutputValue | undefined

export function isJsonObject(value: Read): value is JsonObject {
  return Object.prototype.toString.call(value) === "[object Object]"
}

export function isStringValue(value: Read): value is string {
  return Object.prototype.toString.call(value) === "[object String]"
}

export function isNumberValue(value: Read): value is number {
  return Object.prototype.toString.call(value) === "[object Number]"
}

export function isBooleanValue(value: Read): value is boolean {
  return Object.prototype.toString.call(value) === "[object Boolean]"
}

export function objectValue(value: Read): JsonObject | undefined {
  return isJsonObject(value) ? value : undefined
}

export function booleanValue(value: Read): boolean | undefined {
  return isBooleanValue(value) ? value : undefined
}

export function stringValue(value: Read): string | undefined {
  return isStringValue(value) ? value : undefined
}

/** A finite number, or undefined: SQLite can hand back NaN or an infinity a JSON reader never would. */
export function numberValue(value: Read): number | undefined {
  return isNumberValue(value) && Number.isFinite(value) ? value : undefined
}

export function readString(record: JsonObject, key: string): string | undefined {
  return stringValue(record[key])
}

export function readNumber(record: JsonObject, key: string): number | undefined {
  return numberValue(record[key])
}

/** The text's JSON, or undefined when it isn't JSON. */
export function parseJson(raw: string): JsonValue | undefined {
  try {
    const value: JsonValue = JSON.parse(raw)
    return value
  } catch {
    return undefined
  }
}
