/**
 * An answer's words as an agent wrote them, with the "(Recommended)" Claude and others put in the label itself taken out
 * and said on its own: the card draws a quiet tag for it. Only how it reads: what's sent back is the label as it came
 * (`option.value ?? option.label`), which is what the agent matches.
 */
export function optionWords(label: string): { words: string; recommended: boolean } {
  const match = /^\s*\(recommended\)\s*[:–—-]?\s*(.+)$/is.exec(label) ?? /^(.+?)\s*[–—-]?\s*\(recommended\)\s*$/is.exec(label)
  return match ? { words: match[1]!.trim(), recommended: true } : { words: label, recommended: false }
}

/** A title that only says the agent asks ("The agent has 3 questions.", "Claude has a question"), which the card says itself. */
export function genericQuestionTitle(title: string): boolean {
  return /^\s*(question|questions)\s*$/i.test(title) || /\bhas (a|an|one|some|several|\d+) (more )?questions?\.?\s*$/i.test(title)
}
