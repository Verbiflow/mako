// The highlight pool outlives a Review. Give it compact keys that survive a
// reopen without keeping another copy of the text on every displayed file.
const keys = new Map<string, string>()
let next = 0

export function reviewHighlightKey(inputs: (string | undefined)[] | undefined): string {
  if (!inputs) return `review:${++next}`
  // Lengths distinguish missing sides and field boundaries.
  const text = `${inputs.map((part) => part?.length ?? -1).join(",")}:${inputs.join("")}`
  const key = keys.get(text) ?? `review:${++next}`
  keys.delete(text)
  if (keys.size >= 16) keys.delete(keys.keys().next().value!)
  keys.set(text, key)
  return key
}

export function clearReviewHighlightKeys(): void {
  keys.clear()
}
