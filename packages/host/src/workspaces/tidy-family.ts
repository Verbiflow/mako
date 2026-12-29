/** A display relationship only. Missing ancestors and cycles must never transfer an approval. */
export function familyRoot<T extends string>(thread: T, parent: (id: T) => T | undefined): T {
  const seen = new Set<T>()
  let current = thread
  while (!seen.has(current) && seen.size < 64) {
    seen.add(current)
    const next = parent(current)
    if (!next) return current
    current = next
  }
  return thread
}
