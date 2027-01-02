/** Only links already kept in lesson prose count. Quotes and conversation history stay out of a merge. */
const LINK = /<https?:\/\/[^\s<>]+>|https?:\/\/[^\s<>"`]+/giu

/** Compare the spelling the person kept, including case, anchors and query strings. */
export function lessonSources(text: string): Set<string> {
  const sources = new Set<string>()
  for (const match of text.matchAll(LINK)) {
    const token = match[0]
    let link = token.startsWith("<") ? token.slice(1, -1) : token.replace(/[.,;:!'”’]+$/u, "")
    // A Markdown destination may itself end with balanced parentheses.
    if (!token.startsWith("<")) {
      let excess = link.split(")").length - link.split("(").length
      while (excess-- > 0 && link.endsWith(")")) link = link.slice(0, -1)
    }
    const url = URL.parse(link)
    if (url && !url.username && !url.password) sources.add(link)
  }
  return sources
}

/** A shared URL says nothing about whether two decisions agree. */
export function withoutLinks(text: string): string {
  return text.replace(LINK, " ")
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
