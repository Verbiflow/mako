/**
 * Subsequence matcher tuned for short identifier-ish strings (model names,
 * command names, file paths). Returns a score plus the matched indices so the
 * caller can highlight; `null` means no match.
 */

export interface FuzzyMatch {
  score: number
  indices: number[]
}

export function fuzzy(needle: string, haystack: string): FuzzyMatch | null {
  const indices: number[] = []
  const score = fuzzyScore(needle.toLowerCase(), haystack.toLowerCase(), indices)
  return score === null ? null : { score, indices }
}

/** A picker with folded keys only needs scores until it knows which rows to draw. */
export function fuzzyScore(query: string, target: string, indices?: number[]): number | null {
  if (!query) return 0

  // Fast path: a contiguous hit always beats a scattered one.
  const direct = target.indexOf(query)
  if (direct >= 0) {
    if (indices) for (let i = 0; i < query.length; i++) indices.push(direct + i)
    const boundary = direct === 0 || /[^a-z0-9]/.test(target[direct - 1] ?? "")
    return 1000 - direct + (boundary ? 220 : 0)
  }

  let score = 0
  let cursor = 0
  let streak = 0
  for (const char of query) {
    const at = target.indexOf(char, cursor)
    if (at < 0) return null
    const boundary = at === 0 || /[^a-z0-9]/.test(target[at - 1] ?? "")
    streak = at === cursor ? streak + 1 : 0
    score += 12 + streak * 8 + (boundary ? 26 : 0) - Math.min(at - cursor, 12)
    indices?.push(at)
    cursor = at + 1
  }
  return score
}

/** Once a space signals a phrase, require ordered word starts. This keeps
 * "fix checks" useful for fix-checks without matching scattered prose. */
export function mentionScorer(query: string) {
  const term = query.trim().toLowerCase()
  if (!term || !query.includes(" ")) return (key: string) => fuzzyScore(term, key)
  const words = term.split(" ")
  return (key: string) => {
    let cursor = 0
    for (const word of words) {
      let at = key.indexOf(word, cursor)
      while (at > 0 && /[\p{L}\p{N}]/u.test(key[at - 1]!)) at = key.indexOf(word, at + 1)
      if (at < 0) return null
      cursor = at + word.length
    }
    return key.startsWith(term) ? 1250 : 1000
  }
}

export function mentionMatcher(query: string) {
  if (!query.includes(" ")) return (label: string) => fuzzy(query, label)
  const score = mentionScorer(query)
  return (label: string): FuzzyMatch | null => {
    const value = score(label.toLowerCase())
    return value === null ? null : { score: value, indices: [] }
  }
}

export function rank<T>(items: T[], query: string, key: (item: T) => string): T[] {
  if (!query.trim()) return items
  const scored: Array<{ item: T; score: number }> = []
  for (const item of items) {
    const match = fuzzy(query.trim(), key(item))
    if (match) scored.push({ item, score: match.score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.map((entry) => entry.item)
}

/** Split a string into matched / unmatched runs for highlight rendering. */
export function segments(text: string, indices: number[]) {
  if (!indices.length) return [{ text, hit: false }]
  const set = new Set(indices)
  const out: Array<{ text: string; hit: boolean }> = []
  let buffer = ""
  let hit = set.has(0)
  for (let i = 0; i < text.length; i += 1) {
    const isHit = set.has(i)
    if (isHit !== hit) {
      if (buffer) out.push({ text: buffer, hit })
      buffer = ""
      hit = isHit
    }
    buffer += text[i]
  }
  if (buffer) out.push({ text: buffer, hit })
  return out
}
