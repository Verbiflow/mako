/**
 * A `@wire` tag on a zod schema's own property must be that property's schema (`propertyWire`): the generated door
 * never says a bound the schema doesn't hold. One that is, whatever its spacing or a last `.optional()`, is taken; one
 * that differs, even only inside a string, is refused naming both; a property with no tag has none.
 *
 *   node scripts/test-wire-tags.mjs
 */
import assert from "node:assert/strict"
import ts from "typescript"
import { propertyWire } from "./lib/wire-tags.mjs"

const source = `const Schema = z.object({
  /** @wire z.string().min(1).max(512) */
  same: z.string().min(1).max(512).optional(),
  /** @wire z.string( ).min(1)
   *   .max(512) */
  spaced: z.string().min(1).max(512),
  /** @wire z.string().min(1).max(512) */
  looser: z.string().optional(),
  /** @wire z.literal("a b") */
  quoted: z.literal("ab"),
  untagged: z.string(),
})`
const file = ts.createSourceFile("schema.ts", source, ts.ScriptTarget.Latest, true)
const properties = new Map()
const walk = (node) => {
  if (ts.isPropertyAssignment(node)) properties.set(node.name.getText(), node)
  ts.forEachChild(node, walk)
}
walk(file)
const wire = (name) => propertyWire(properties.get(name), name)

assert.equal(wire("same"), "z.string().min(1).max(512)", "the schema itself, less the .optional() the door adds")
assert.ok(wire("spaced"), "spacing and line breaks in the tag don't count")
assert.throws(() => wire("looser"), /looser's @wire tag \(z\.string\(\)\.min\(1\)\.max\(512\)\) isn't its schema \(z\.string\(\)\.optional\(\)\)/, "a schema looser than its tag is refused")
assert.throws(() => wire("quoted"), /quoted's @wire tag/, "a string that differs only in a space is a different schema")
assert.equal(wire("untagged"), undefined, "no tag, no wire schema")
console.log("wire tags: a zod property's tag is taken when it's the property's schema, refused naming both when it isn't")
