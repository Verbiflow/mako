/**
 * Whether `text` begins with `head`, for a streaming answer checked against what was drawn of it, every batch and
 * every frame. `String.prototype.startsWith` compares a character at a time in V8: 350 µs on a 150 KB answer, which a
 * paint frame pays for each such check. The two heads compared whole as strings is a memory compare, 5 µs there.
 */
export function startsWithText(text: string, head: string): boolean {
  return text.length >= head.length && (text.length === head.length ? text === head : text.slice(0, head.length) === head)
}
