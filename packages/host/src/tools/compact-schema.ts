import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"

/** A JSON Schema as a tools/list sends it: JSON, read as such (`z.json()`). */
export type JsonSchema = z.core.util.JSONType

const SchemaObject = z.lazy(() => z.record(z.string(), z.json()))
/** One literal of a union as zod writes it: `{type, const}`. */
const Literal = z.lazy(() => z.strictObject({ const: z.union([z.string(), z.number(), z.boolean()]), type: z.string().optional() }))
const Literals = z.lazy(() => z.array(Literal).min(2))
const EmptyObject = z.lazy(() => z.strictObject({}))
/** A field's words, as a schema's `description` holds them. */
const Text = z.string()

/**
 * A tool's input schema as an agent's context pays for it, said in fewer tokens and meaning the same: no `$schema`
 * (no harness reads it; 697 tokens over the `mako` server), a union of literals as one `enum` (zod writes each as
 * `{type, const}` in an `anyOf`; 840 tokens), and no `additionalProperties: {}` or a field's `properties: {}` (a
 * tool's own stays: some clients want it), which allow what leaving them out allows. Plain JSON Schema that Claude
 * Code, Codex, Cursor, Grok, OpenCode and Devin all take.
 */
export function compactSchema(schema: JsonSchema, root = true, fieldWords = true): JsonSchema {
  if (Array.isArray(schema)) return schema.map((each) => compactSchema(each, false, fieldWords))
  const object = SchemaObject.safeParse(schema)
  if (!object.success) return schema
  const compact: Record<string, JsonSchema> = {}
  for (const [key, value] of Object.entries(object.data)) {
    if (root && key === "$schema") continue
    if (key === "additionalProperties" && EmptyObject.safeParse(value).success) continue
    if (!root && key === "properties" && object.data.type === "object" && EmptyObject.safeParse(value).success) continue
    if (!fieldWords && !root && key === "description" && Text.safeParse(value).success) continue
    const literals = key === "anyOf" ? literalUnion(value) : undefined
    if (literals) {
      if (literals.type !== undefined) compact.type = literals.type
      compact.enum = literals.values
      continue
    }
    // A property named `description` is a field, not a field's words: it stays.
    compact[key] = key === "properties" ? propertiesOf(value, fieldWords) : compactSchema(value, false, fieldWords)
  }
  return compact
}

/**
 * The fields whose words stay in a listing without field words, as a model can't tell from the name what their value
 * does (agy's Gemini, `eval:orch-tools:live`, 2026-12-04): told nothing of `clientKey`, it filled one made-up key
 * (`mako-antigravity-key`) into every call, and a repeated key is the same call, so a second message to a Fin went
 * nowhere; told nothing of `rule`, it saved "always run lint before committing here" as a lesson, not the folder's
 * standing rule (memory_save), and it's how agents_start picks the person's rule for a Fin. `note` is read by other
 * Fins, which its name doesn't say. A pull request's `as` needs the person's choice, and settings take specific names
 * and values that their string types leave open.
 */
export const KEPT_FIELD_WORDS: ReadonlySet<string> = new Set(["clientKey", "rule", "note", "as", "setting", "value"])

/** An object's `properties`, each field compacted; their names are never words to drop. */
function propertiesOf(properties: JsonSchema, fieldWords: boolean): JsonSchema {
  const fields = SchemaObject.safeParse(properties)
  return fields.success ? Object.fromEntries(Object.entries(fields.data).map(([name, field]) => [name, compactSchema(field, false, fieldWords || KEPT_FIELD_WORDS.has(name))])) : properties
}

/** An `anyOf` whose branches are each one literal of the same type (or none named), as that type and its values. */
function literalUnion(anyOf: JsonSchema): { type?: string; values: JsonSchema[] } | undefined {
  const branches = Literals.safeParse(anyOf)
  if (!branches.success) return undefined
  const types = new Set(branches.data.map((branch) => branch.type))
  if (types.size !== 1) return undefined
  const [type] = types
  return { ...(type !== undefined && { type }), values: branches.data.map((branch) => branch.const) }
}

/** A tools/list result, each tool's input schema read as JSON; the rest of each tool passes through as it is. */
const ListedTools = z.lazy(() => z.looseObject({ tools: z.array(z.looseObject({ inputSchema: z.json() })) }))

/**
 * Lists `server`'s tools with compact input schemas (`compactSchema`). Call before registering any tool: the server
 * installs its tools/list handler with its first tool, and that handler is the one wrapped here, so a listing is the
 * SDK's own with each schema compacted. Calls are still validated against the registered schemas. `fieldWords: false`
 * leaves out every field's description (`withoutFieldWords`) but those of `KEPT_FIELD_WORDS`.
 */
export function compactToolLists(server: McpServer, options: { fieldWords?: boolean } = {}): McpServer {
  const inner = server.server
  const set = inner.setRequestHandler.bind(inner)
  inner.setRequestHandler = (schema, handler) =>
    set(schema, async (request, extra) => {
      const result = await handler(request, extra)
      const listed = request.method === "tools/list" ? ListedTools.safeParse(result) : undefined
      if (!listed?.success) return result
      return Object.assign(result, { tools: listed.data.tools.map((tool) => ({ ...tool, inputSchema: compactSchema(tool.inputSchema, true, options.fieldWords !== false) })) })
    })
  return server
}
