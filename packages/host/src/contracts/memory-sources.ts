/** A bare link ends before an unmatched closing delimiter, even when more prose follows it. */
function linkEnd(text: string, start: number, markdown: boolean): number {
  let parentheses = 0
  let brackets = 0
  for (let i = start; i < text.length; i++) {
    const char = text[i]!
    if (/[\s<>"`]/u.test(char)) return i
    if (char === "(") parentheses++
    if (char === "[") brackets++
    if (char === ")" && --parentheses < 0) return i
    if (!markdown && char === "]" && --brackets < 0) return i
  }
  return text.length
}

/** Only links already kept in lesson prose count. Quotes and conversation history stay out of a merge. */
function* links(text: string) {
  const pattern = /<https?:\/\/[^\s<>]+>|https?:\/\//giu
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const start = match.index
    if (match[0].startsWith("<")) {
      yield { start, end: pattern.lastIndex, link: match[0].slice(1, -1) }
      continue
    }
    const markdown = /\]\(\s*$/u.test(text.slice(0, start))
    const end = linkEnd(text, pattern.lastIndex, markdown)
    pattern.lastIndex = end
    const raw = text.slice(start, end)
    // A Markdown destination can end in punctuation that would close a sentence in plain prose.
    const link = markdown ? raw : raw.replace(/[.,;:!'”’]+$/u, "")
    yield { start, end, link }
  }
}

/** Compare the spelling the person kept, including case, anchors and query strings. */
export function lessonSources(text: string): Set<string> {
  const sources = new Set<string>()
  for (const { link } of links(text)) {
    const url = URL.parse(link)
    if (url && !url.username && !url.password) sources.add(link)
  }
  return sources
}

/** A shared URL says nothing about whether two decisions agree. */
export function withoutLinks(text: string): string {
  let prose = ""
  let from = 0
  for (const { start, end } of links(text)) {
    prose += text.slice(from, start) + " "
    from = end
  }
  return prose + text.slice(from)
}

/** Complete the proposal before review. Approval must save exactly what the person saw. */
export function withLessonSources(lesson: string, older: readonly { lesson: string }[]): string {
  const included = lessonSources(lesson)
  for (const memory of older) {
    for (const link of lessonSources(memory.lesson)) {
      if (included.has(link)) continue
      lesson += ` <${link}>`
      included.add(link)
    }
  }
  return lesson
}
