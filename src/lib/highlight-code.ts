import { codeToTokens, bundledLanguages, type BundledLanguage, type GrammarState } from "shiki"
import { syntaxTheme } from "@/lib/syntax-theme"

/** The file viewer's theme; code blocks sit on the raised plane, so their ground is that. */
const theme = { ...syntaxTheme("mako"), bg: "var(--shiki-background)" }

function supportedLanguage(language: string): language is BundledLanguage {
  return Object.hasOwn(bundledLanguages, language)
}

/** One block, in order. The TextMate stack stays with its grammar in the worker. */
export function blockTokenizer(language: string) {
  const lang = supportedLanguage(language) ? language : "text"
  let grammarState: GrammarState | undefined
  return async (source: string) => {
    const result = await codeToTokens(source, { lang, theme, grammarState })
    grammarState = result.grammarState
    return result.tokens.map((line) => line.map(({ content, color }) => ({ content, color })))
  }
}

export function highlightCode(source: string, language: string) {
  return blockTokenizer(language)(source)
}
