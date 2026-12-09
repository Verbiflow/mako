import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import * as publicApi from "../../packages/protocol/src/public-api.ts"
import * as runEvents from "../../packages/protocol/src/run-events.ts"

/**
 * Every name the public API's v1 promises a program: its calls (`POST /v1/runs`), the fields of what it sends and gets
 * back (`Run.waiting.on`), its events (`RunEvent<fin.asked>`) and their fields, and the words a key or a webhook is
 * given (`scope:runs:read`, `webhook:run.completed`, `status:limited`). `stable-public-api.json` holds the ones v1
 * promises; a name not in it ships as `experimental_<name>` (a field, an event type, a word) until it's promoted with
 * `npm run protocol:record -- --promote`, and a promised one is never taken away within v1.
 */
export const STABLE_FILE = "packages/protocol/stable-public-api.json"

/** A name, or a name under one, the API offers without promising it. */
export const EXPERIMENTAL = /(^|[.<:])experimental_/

/** What a name is read from in a JSON Schema: its properties, its items, its branches, and a branch's `type`. */
interface NameNode {
  properties?: Record<string, NameNode>
  items?: NameNode | NameNode[]
  anyOf?: NameNode[]
  oneOf?: NameNode[]
  allOf?: NameNode[]
}
const NameNodeSchema: z.ZodType<NameNode> = z.lazy(() => z.looseObject({
  properties: z.record(z.string(), NameNodeSchema).optional(),
  items: z.union([NameNodeSchema, z.array(NameNodeSchema)]).optional(),
  anyOf: z.array(NameNodeSchema).optional(),
  oneOf: z.array(NameNodeSchema).optional(),
  allOf: z.array(NameNodeSchema).optional(),
}))
/** A union's branch that names its kind, as each run event does (`type`). */
const KindSchema = z.looseObject({ properties: z.looseObject({ type: z.looseObject({ const: z.string() }) }) })

function walk(names: Set<string>, node: NameNode, path: string): void {
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    names.add(`${path}.${key}`)
    walk(names, child, `${path}.${key}`)
  }
  for (const item of Array.isArray(node.items) ? node.items : node.items ? [node.items] : []) walk(names, item, path)
  for (const branch of [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]) {
    const kind = KindSchema.safeParse(branch).data?.properties.type.const
    if (kind === undefined) walk(names, branch, path)
    else {
      names.add(`${path}<${kind}>`)
      walk(names, branch, `${path}<${kind}>`)
    }
  }
}

/** Every public name the API's source offers today, sorted. */
export function publicApiNames(): string[] {
  const names = new Set<string>()
  for (const module of [publicApi, runEvents]) {
    for (const [name, value] of Object.entries(module)) {
      if (!(value instanceof z.ZodType) || !name.endsWith("Schema")) continue
      walk(names, NameNodeSchema.parse(z.toJSONSchema(value, { unrepresentable: "any", io: "input", cycles: "ref", reused: "inline" })), name.slice(0, -"Schema".length))
    }
  }
  const document = publicApi.publicApiOpenApi()
  for (const [path, methods] of Object.entries(document.paths)) for (const method of Object.keys(methods)) names.add(`${method.toUpperCase()} ${path}`)
  const words: Array<[string, readonly string[]]> = [
    ["scope", publicApi.API_SCOPES], ["access", publicApi.API_ACCESS], ["webhook", publicApi.WEBHOOK_EVENTS], ["status", publicApi.RUN_STATUSES],
    ["deliver", publicApi.DELIVER], ["delivery", publicApi.DELIVERY], ["problem", publicApi.PROBLEM_CODES], ["event", runEvents.RUN_EVENT_TYPES],
  ]
  for (const [kind, values] of words) for (const value of values) names.add(`${kind}:${value}`)
  return [...names].sort()
}

const StableSchema = z.object({ names: z.array(z.string()) })

export function readStable(root: string): string[] {
  return StableSchema.parse(JSON.parse(readFileSync(join(root, STABLE_FILE), "utf8"))).names
}

export function writeStable(root: string, names: readonly string[]): void {
  writeFileSync(join(root, STABLE_FILE), `${JSON.stringify({ names: [...names].sort() }, null, 2)}\n`)
}

/** What the API offers that v1 doesn't promise and isn't marked experimental, and what v1 promised that's gone. */
export interface StableVerdict {
  unmarked: string[]
  removed: string[]
}

export function stableVerdict(stable: readonly string[], live: readonly string[]): StableVerdict {
  const promised = new Set(stable)
  const offered = new Set(live)
  return {
    unmarked: live.filter((name) => !promised.has(name) && !EXPERIMENTAL.test(name)),
    removed: stable.filter((name) => !offered.has(name)),
  }
}
