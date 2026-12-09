import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { z } from "zod"

/**
 * What each of Mako's wire surfaces promises, hashed key by key, against the version that gates it. A schema or a limit
 * that changes on a surface whose version stays the same reaches builds already installed, which still read the old
 * one: on 2026-12-07 the cloud's 4.7 KB connection tokens met an installed sync daemon that read 4,096 characters of a
 * link's authorization (#1587 raised it to 8,192 without a new daemon protocol). `npm run protocol:record` writes the
 * hashes to `packages/protocol/protocol-fingerprint.json`; `scripts/test-protocol-fingerprint.ts` fails on a key that
 * changed or went without its surface's version moving too, or without a recorded reason it stays compatible. A key
 * that's only new (a schema, a constant) changes nothing an installed build reads, so it needs recording alone.
 *
 * A surface's promise is every exported zod schema (as JSON Schema, so a field, a type or a `.max()` shows), every
 * number, every string that's a word on the wire (a path, an op, a header: no spaces, so not a sentence for a person),
 * and lists and records of them three deep, read from source: `root` may be another checkout. A refinement says
 * nothing JSON Schema can show; a limit kept in one says it with `.meta()` (`terminals/protocol.ts`).
 */
export type SurfaceName = "link" | "public-api" | "run-events" | "syncd" | "terminal"

export const SURFACE_NAMES: readonly SurfaceName[] = ["link", "public-api", "run-events", "syncd", "terminal"]

/** Where each surface's version lives, for the failure that asks for a bump. */
export const VERSION_HOMES = {
  link: "LINK_VERSION in packages/protocol/src/version.ts (with its gate constant), or PROTOCOL_VERSION for an envelope",
  "public-api": "PUBLIC_API_VERSION in packages/protocol/src/public-api.ts",
  "run-events": "RUN_EVENTS_VERSION in packages/protocol/src/run-events.ts",
  syncd: "PROTOCOL_VERSION in packages/sessions/src/daemon.ts",
  terminal: "TERMINAL_PROTOCOL_VERSION in packages/host/src/terminals/protocol.ts",
} as const satisfies Record<SurfaceName, string>

export const FINGERPRINT_FILE = "packages/protocol/protocol-fingerprint.json"

/** The constants that gate a surface, by name. */
export type Versions = Record<string, number>

export const LiveSurfaceSchema = z.object({
  versions: z.record(z.string(), z.number()),
  sha256: z.string(),
  /** Each key's own hash, so a change names its keys and a key that's only new is told from one that changed. */
  keys: z.record(z.string(), z.string()),
})
export type LiveSurface = z.infer<typeof LiveSurfaceSchema>

export const RecordedSurfaceSchema = LiveSurfaceSchema.extend({
  /** Changes recorded as compatible under the same versions: the hash each made, and why it's safe. */
  compatibleChanges: z.array(z.object({ sha256: z.string(), reason: z.string() })),
})
export type RecordedSurface = z.infer<typeof RecordedSurfaceSchema>

const RecordedFingerprintSchema = z.object({
  link: RecordedSurfaceSchema.optional(),
  "public-api": RecordedSurfaceSchema.optional(),
  "run-events": RecordedSurfaceSchema.optional(),
  syncd: RecordedSurfaceSchema.optional(),
  terminal: RecordedSurfaceSchema.optional(),
})
export type RecordedFingerprint = z.infer<typeof RecordedFingerprintSchema>

/** How a surface's keys moved since they were recorded. */
export interface KeyChanges {
  added: string[]
  changed: string[]
  removed: string[]
}

/**
 * Protocol modules outside the link: the public API and its events have their own versions, and the fake gateway and
 * the conformance suites are tests a gateway passes, not what crosses the wire.
 */
const NOT_LINK = new Set(["public-api", "run-events", "fake-gateway", "conformance", "attribution-conformance", "borrow-conformance", "index"])

/** What an export promises, read as one of the forms the fingerprint keeps; anything else (a function, a class) isn't. */
type Promised =
  | { kind: "schema"; schema: z.ZodType }
  | { kind: "value"; value: number | string }
  | { kind: "list"; items: Promised[] }
  | { kind: "record"; entries: Array<[string, Promised]> }

const PromisedSchema: z.ZodType<Promised> = z.lazy(() => z.union([
  z.instanceof(z.ZodType).transform((schema): Promised => ({ kind: "schema", schema })),
  z.union([z.number(), z.string().regex(/^\S{1,200}$/)]).transform((value): Promised => ({ kind: "value", value })),
  z.array(PromisedSchema).transform((items): Promised => ({ kind: "list", items })),
  z.record(z.string(), PromisedSchema).transform((record): Promised => ({ kind: "record", entries: Object.entries(record).sort(([a], [b]) => a.localeCompare(b)) })),
]))

/** A module's export that makes a surface's frames (`daemonWireSurface`, `terminalWireSurface`), called to read them. */
const SurfaceMakerSchema = z.custom<() => object>((value) => value instanceof Function)

let hooked: string | undefined

/** Reads `@mako/protocol`, `@mako/lazy` and `@mako/sessions` from `root`'s source, so nothing needs a build first. */
function readSourcesOf(root: string): void {
  if (hooked === root) return
  if (hooked !== undefined) throw new Error(`protocol-fingerprint already reads ${hooked}; one root a process`)
  hooked = root
  registerHooks({
    resolve(specifier, context, next) {
      const named = /^@mako\/(protocol|lazy|sessions)\/(.+)$/.exec(specifier)
      const file = named && join(root, "packages", named[1] ?? "", "src", `${named[2] ?? ""}.ts`)
      if (file && existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true }
      return next(specifier, context)
    },
  })
}

/** Each key's promise as the text that's hashed: a schema's JSON Schema, a constant's value. */
type Promises = Map<string, string>

function collect(out: Promises, path: string, promised: Promised, depth: number): void {
  switch (promised.kind) {
    case "schema":
      out.set(path, JSON.stringify(z.toJSONSchema(promised.schema, { unrepresentable: "any", io: "input", cycles: "ref", reused: "inline" })))
      return
    case "value":
      out.set(path, JSON.stringify(promised.value))
      return
    case "list":
      if (depth < 3) promised.items.forEach((item, index) => collect(out, `${path}[${index}]`, item, depth + 1))
      return
    case "record":
      if (depth < 3) for (const [key, item] of promised.entries) collect(out, `${path}.${key}`, item, depth + 1)
  }
}

/** A module's exports, as what each promises; a module a checkout doesn't have yet (the public API before 2026-12-07) has none. */
interface ModuleExports {
  promised: Map<string, Promised>
  /** The export named `name`, when it makes a surface's frames. */
  maker(name: string): (() => object) | undefined
}

async function importFile(root: string, file: string): Promise<ModuleExports> {
  const exported = existsSync(join(root, file)) ? Object.entries(await import(pathToFileURL(join(root, file)).href)) : []
  const promised = new Map<string, Promised>()
  for (const [name, value] of exported.sort(([a], [b]) => a.localeCompare(b))) {
    const read = PromisedSchema.safeParse(value)
    if (read.success) promised.set(name, read.data)
  }
  return { promised, maker: (name) => SurfaceMakerSchema.safeParse(exported.find(([each]) => each === name)?.[1]).data }
}

function exportsOf(out: Promises, prefix: string, module: ModuleExports): void {
  for (const [name, promised] of module.promised) collect(out, `${prefix}:${name}`, promised, 0)
}

/** What a module's frame maker makes, kept under `prefix`; nothing where the module has none. */
function framesOf(out: Promises, prefix: string, module: ModuleExports, maker: string): void {
  const make = module.maker(maker)
  const frames = make && PromisedSchema.safeParse(make())
  if (frames?.success) collect(out, prefix, frames.data, 0)
}

const VersionSchema = z.number().int().nonnegative()

/** A gating constant; 0 for one a checkout doesn't have yet, so its first appearance reads as a raise. */
function versionOf(module: ModuleExports, name: string): number {
  const promised = module.promised.get(name)
  return promised?.kind === "value" ? VersionSchema.parse(promised.value) : 0
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex")

/** A surface made from its keys' promises, under `versions`. */
export function surfaceOf(versions: Versions, promises: ReadonlyMap<string, string>): LiveSurface {
  const keys = Object.fromEntries([...promises.keys()].sort().map((key) => [key, digest(promises.get(key) ?? "").slice(0, 16)]))
  return { versions, keys, sha256: digest(JSON.stringify(keys)) }
}

/** Every surface as `root`'s source has it. */
export async function liveSurfaces(root: string): Promise<Record<SurfaceName, LiveSurface>> {
  readSourcesOf(root)
  const protocol = join("packages", "protocol", "src")
  const version = await importFile(root, join(protocol, "version.ts"))

  const link: Promises = new Map()
  const modules = readdirSync(join(root, protocol)).filter((name) => name.endsWith(".ts") && !NOT_LINK.has(name.slice(0, -3))).sort()
  for (const name of modules) exportsOf(link, name.slice(0, -3), await importFile(root, join(protocol, name)))

  const publicApi: Promises = new Map()
  const publicModule = await importFile(root, join(protocol, "public-api.ts"))
  exportsOf(publicApi, "public-api", publicModule)
  const runEvents: Promises = new Map()
  const runModule = await importFile(root, join(protocol, "run-events.ts"))
  exportsOf(runEvents, "run-events", runModule)

  const syncd: Promises = new Map()
  const wire = await importFile(root, join("packages", "sessions", "src", "daemon-wire.ts"))
  const daemon = await importFile(root, join("packages", "sessions", "src", "daemon.ts"))
  exportsOf(syncd, "daemon-wire", wire)
  framesOf(syncd, "daemon-wire:frames", wire, "daemonWireSurface")

  const terminal: Promises = new Map()
  const terminals = await importFile(root, join("packages", "host", "src", "terminals", "protocol.ts"))
  exportsOf(terminal, "terminals/protocol", terminals)
  framesOf(terminal, "terminals/protocol:frames", terminals, "terminalWireSurface")

  return {
    link: surfaceOf({ PROTOCOL_VERSION: versionOf(version, "PROTOCOL_VERSION"), LINK_VERSION: versionOf(version, "LINK_VERSION") }, link),
    "public-api": surfaceOf({ PUBLIC_API_VERSION: versionOf(publicModule, "PUBLIC_API_VERSION") }, publicApi),
    "run-events": surfaceOf({ RUN_EVENTS_VERSION: versionOf(runModule, "RUN_EVENTS_VERSION") }, runEvents),
    syncd: surfaceOf({ PROTOCOL_VERSION: versionOf(daemon, "PROTOCOL_VERSION") }, syncd),
    terminal: surfaceOf({ TERMINAL_PROTOCOL_VERSION: versionOf(terminals, "TERMINAL_PROTOCOL_VERSION") }, terminal),
  }
}

/** How a surface's versions moved since they were recorded: `up` when one rose and none fell. */
export function versionsMoved(recorded: Versions, live: Versions): "same" | "up" | "down" {
  const names = new Set([...Object.keys(recorded), ...Object.keys(live)])
  let rose = false
  for (const name of names) {
    const before = recorded[name] ?? 0
    const now = live[name] ?? 0
    if (now < before) return "down"
    if (now > before) rose = true
  }
  return rose ? "up" : "same"
}

export function keyChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): KeyChanges {
  const added = Object.keys(after).filter((key) => !(key in before)).sort()
  const removed = Object.keys(before).filter((key) => !(key in after)).sort()
  const changed = Object.keys(after).filter((key) => key in before && before[key] !== after[key]).sort()
  return { added, changed, removed }
}

const listed = (keys: readonly string[]) => `${keys.slice(0, 8).join(", ")}${keys.length > 8 ? ` and ${keys.length - 8} more` : ""}`

/** What a check says of one surface: nothing when it stands as recorded. */
export function surfaceVerdict(name: SurfaceName, recorded: RecordedSurface | undefined, live: LiveSurface): string | undefined {
  if (!recorded) return `${name} has no recorded fingerprint: run npm run protocol:record`
  const moved = versionsMoved(recorded.versions, live.versions)
  if (moved === "down") return `${name}'s version went down (${JSON.stringify(recorded.versions)} → ${JSON.stringify(live.versions)})`
  if (live.sha256 === recorded.sha256) {
    return moved === "same" ? undefined : `${name}'s version moved with no change to its wire: record it with npm run protocol:record`
  }
  if (moved === "up") return `${name}'s wire changed and its version was raised: record it with npm run protocol:record`
  const { added, changed, removed } = keyChanges(recorded.keys, live.keys)
  if (!changed.length && !removed.length) return `${name} has new keys (${listed(added)}), which no installed build reads: record them with npm run protocol:record`
  return (
    `${name}'s schemas or limits changed but its version didn't: ${listed([...changed, ...removed.map((key) => `${key} (gone)`)])}. ` +
    `A build already installed still reads the old wire, so raise ${VERSION_HOMES[name]} and run npm run protocol:record. ` +
    `If every build out there stays compatible and a test proves it, run ` +
    `npm run protocol:record -- --compatible "<why, and the test that proves it>" instead.`
  )
}

export function readRecorded(root: string): RecordedFingerprint {
  return RecordedFingerprintSchema.parse(JSON.parse(readFileSync(join(root, FINGERPRINT_FILE), "utf8")))
}

export function writeRecorded(root: string, record: RecordedFingerprint): void {
  writeFileSync(join(root, FINGERPRINT_FILE), `${JSON.stringify(record, null, 2)}\n`)
}

/** What a record step made: the record to write, the surfaces it refused, and a line for each surface it moved. */
export interface RecordStep {
  record: RecordedFingerprint
  refused: SurfaceName[]
  notes: string[]
}

/**
 * The record after this checkout's surfaces: an unchanged surface takes its versions, a raised one starts again, one
 * with only new keys takes them, and one whose keys changed or went under the same versions is taken only with a
 * reason.
 */
export function nextRecord(recorded: RecordedFingerprint, live: Record<SurfaceName, LiveSurface>, reason: string | undefined): RecordStep {
  const record: RecordedFingerprint = {}
  const refused: SurfaceName[] = []
  const notes: string[] = []
  for (const name of SURFACE_NAMES) {
    const was = recorded[name]
    const now = live[name]
    const taken = (compatibleChanges: RecordedSurface["compatibleChanges"]): RecordedSurface => ({ versions: now.versions, sha256: now.sha256, keys: now.keys, compatibleChanges })
    const moved = was && versionsMoved(was.versions, now.versions)
    if (!was || moved === "up") {
      record[name] = taken([])
      notes.push(was ? `${name}: recorded for ${JSON.stringify(now.versions)}` : `${name}: first record`)
      continue
    }
    if (moved === "down") {
      record[name] = was
      refused.push(name)
      notes.push(`${name}: its version went down`)
      continue
    }
    if (now.sha256 === was.sha256) {
      record[name] = was
      continue
    }
    const { added, changed, removed } = keyChanges(was.keys, now.keys)
    if (!changed.length && !removed.length) {
      record[name] = taken(was.compatibleChanges)
      notes.push(`${name}: recorded new keys ${listed(added)}`)
    } else if (reason !== undefined && reason.trim() !== "") {
      record[name] = taken([...was.compatibleChanges, { sha256: now.sha256, reason: reason.trim() }])
      notes.push(`${name}: recorded a compatible change to ${listed([...changed, ...removed])}`)
    } else {
      record[name] = was
      refused.push(name)
      notes.push(`${name}: ${listed([...changed, ...removed])} changed under ${JSON.stringify(now.versions)}; raise ${VERSION_HOMES[name]}, or pass --compatible "<why, and the test that proves it>"`)
    }
  }
  return { record, refused, notes }
}
