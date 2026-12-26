import ts from "typescript"

/**
 * A `@wire` tag says the schema a value crosses the host's wire as, which holds what TypeScript can't say (a length, a
 * count, no blanks): on a type alias, or on a zod schema's own property, whose inferred type has no declared one.
 */

/** The `@wire` tag on a declaration, or undefined. An empty one is a mistake, said as one. */
export function wireTag(declaration, name) {
  for (const tag of ts.getJSDocTags(declaration))
    if (tag.tagName.text === "wire") {
      const value = ts.getTextOfJSDocComment(tag.comment)?.trim()
      if (!value) throw new Error(`${name}'s @wire tag is empty`)
      return value
    }
  return undefined
}

/** Code as its tokens, whatever its spacing or line breaks: a string's text is one token, spaces and all. */
function tokens(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text)
  const found = []
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) found.push(scanner.getTokenText())
  return found
}

/** A schema's code as tokens, less a last `.optional()`, which the generated input adds itself. */
function schemaTokens(text) {
  const found = tokens(text)
  const tail = found.slice(-4).join(" ")
  return (tail === ". optional ( )" ? found.slice(0, -4) : found).join(" ")
}

/**
 * The `@wire` tag on a zod schema's property (`account: z.string().max(512).optional()`), which must be that property's
 * own schema, so the door never says a bound the schema doesn't hold: one that isn't is refused, naming both.
 */
export function propertyWire(declaration, name) {
  const value = wireTag(declaration, name)
  if (!value) return undefined
  if (schemaTokens(declaration.initializer.getText()) !== schemaTokens(value))
    throw new Error(`${name}'s @wire tag (${value}) isn't its schema (${declaration.initializer.getText()})`)
  return value
}
