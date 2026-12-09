/** The entities React's server markup writes, as a person reads them. */
const ENTITIES = new Map([["#x27", "'"], ["#39", "'"], ["quot", '"'], ["amp", "&"], ["lt", "<"], ["gt", ">"]])

/** Markup's entities read in one pass, as a browser shows them: "&amp;lt;" reads "&lt;", never "<". */
export function unescapeMarkup(text: string): string {
  return text.replace(/&(#x27|#39|quot|amp|lt|gt);/g, (_, name: string) => ENTITIES.get(name) ?? "")
}

/** Markup with each tag replaced by `by`, read in one pass, so no tag can come of what's left. */
export function dropTags(html: string, by = ""): string {
  let out = ""
  let inTag = false
  for (const char of html) {
    if (inTag) {
      if (char === ">") {
        inTag = false
        out += by
      }
    } else if (char === "<") inTag = true
    else out += char
  }
  return out
}
