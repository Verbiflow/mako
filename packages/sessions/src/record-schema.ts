import type { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { RecordRow } from "./harness-records.js"

/**
 * A harness database's schema as the record store keeps it: one unit per database, its statements in the order
 * creating them writes them (`schemaInOrder`), and written back into a destination object by object (`applySchema`).
 */
export const SchemaSnapshotSchema = z.lazy(() => z.object({ statements: z.array(z.string()), userVersion: z.number() }))

/** A database's schema as one unit holds it. */
export type SchemaSnapshot = z.infer<typeof SchemaSnapshotSchema>

export const UserVersionSchema = z.lazy(() => z.object({ user_version: z.union([z.number(), z.bigint()]) }))

const SchemaObjectSchema = z.lazy(() => z.object({ name: z.string(), sql: z.string().nullable() }))

/**
 * The object a schema statement creates, as `sqlite_master` names it. SQLite keeps each statement normalized
 * (`CREATE <kind> <name>`, no `IF NOT EXISTS`, no schema qualifier), so the name is the token after the kind,
 * in any of SQLite's quotings. Undefined for a statement of another shape.
 */
function schemaObjectName(statement: string): string | undefined {
  const kind = /^CREATE (?:UNIQUE INDEX|VIRTUAL TABLE|TABLE|INDEX|VIEW|TRIGGER) /.exec(statement)
  if (!kind) return undefined
  const rest = statement.slice(kind[0].length)
  const close = { '"': '"', "`": "`", "'": "'", "[": "]" }[rest[0] ?? ""]
  if (!close) return /^[^\s(]+/.exec(rest)?.[0]
  let name = ""
  for (let at = 1; at < rest.length; at++) {
    if (rest[at] !== close) name += rest[at]
    // A doubled quote is the quote itself; brackets have no escape.
    else if (close !== "]" && rest[at + 1] === close) name += rest[at++]
    else return name
  }
  return undefined
}

/** Each virtual table a schema creates, by the prefix its shadow tables' names take, with its statement. */
function virtualTables(statements: readonly string[]): Map<string, string> {
  const tables = new Map<string, string>()
  for (const statement of statements) {
    const name = statement.startsWith("CREATE VIRTUAL TABLE ") ? schemaObjectName(statement) : undefined
    if (name !== undefined) tables.set(`${name.toLowerCase()}_`, statement)
  }
  return tables
}

/** The virtual table whose shadow table `statement` creates, among `tables`. */
function shadowOwner(tables: ReadonlyMap<string, string>, statement: string): string | undefined {
  const name = statement.startsWith("CREATE TABLE ") ? schemaObjectName(statement) : undefined
  return name === undefined ? undefined : [...tables].find(([prefix]) => name.toLowerCase().startsWith(prefix))?.[1]
}

/**
 * A database's schema in the order it's made: `rowid` order, with each virtual table's shadow tables right after
 * it, as creating it writes them. `VACUUM` moves shadow tables ahead of their table (it makes every table with pages
 * first), so a store and its restore, made by creating, list the same schema once it's in this order.
 */
export function schemaInOrder(statements: readonly string[]): string[] {
  const tables = virtualTables(statements)
  const ordered: string[] = []
  for (const statement of statements) {
    if (shadowOwner(tables, statement) !== undefined) continue
    ordered.push(statement)
    if (tables.has(`${schemaObjectName(statement)?.toLowerCase()}_`) && statement.startsWith("CREATE VIRTUAL TABLE "))
      ordered.push(...statements.filter((shadow) => shadowOwner(tables, shadow) === statement))
  }
  return ordered
}

/** Each database's tables' columns, as a restore writing into it reads them once. */
const COLUMNS = new WeakMap<DatabaseSync, Map<string, Set<string>>>()

/**
 * `row` without the columns `table` has no place for: only empty ones reach a write, since a restore is refused where
 * a row holds a value in one (`OutdatedRuntime.lacks`).
 */
export function withoutAbsent(db: DatabaseSync, table: string, row: RecordRow): RecordRow {
  let tables = COLUMNS.get(db)
  if (!tables) COLUMNS.set(db, tables = new Map())
  let columns = tables.get(table)
  if (!columns) tables.set(table, columns = new Set(ColumnNameSchema.array().parse(db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table)).map((column) => column.name)))
  if (!columns.size || Object.keys(row).every((column) => columns.has(column))) return row
  return Object.fromEntries(Object.entries(row).filter(([column]) => columns.has(column)))
}

const ColumnNameSchema = z.lazy(() => z.object({ name: z.string() }))

/**
 * A captured schema written into the database a restore opened: each object the database lacks, by name, and
 * the user version when it has none. One it already holds stays as it is, whatever its text: a store its harness
 * migrated keeps statements `ALTER TABLE` rewrote, and a virtual table makes its shadow tables itself (Devin 3000.11's
 * `message_search`, FTS5, makes `message_search_data` and the rest).
 */
export function applySchema(db: DatabaseSync, snapshot: SchemaSnapshot): void {
  const virtual = virtualTables(snapshot.statements)
  const objects = () => SchemaObjectSchema.array().parse(db.prepare("SELECT name, sql FROM sqlite_master").all())
  const names = new Set<string>()
  const texts = new Set<string>()
  const list = () => {
    for (const object of objects()) {
      names.add(object.name.toLowerCase())
      if (object.sql !== null) texts.add(object.sql)
    }
  }
  list()
  for (const statement of snapshot.statements) {
    const name = schemaObjectName(statement)
    if (name === undefined ? texts.has(statement) : names.has(name.toLowerCase())) continue
    // A schema captured in `rowid` order from a vacuumed store lists a shadow table first: its table makes it.
    db.exec(shadowOwner(virtual, statement) ?? statement)
    // A virtual table's shadow tables come with it.
    list()
  }
  const current = Number(UserVersionSchema.parse(db.prepare("PRAGMA user_version").get()).user_version)
  if (current === 0 && snapshot.userVersion !== 0) db.exec(`PRAGMA user_version = ${Math.trunc(snapshot.userVersion)}`)
}
