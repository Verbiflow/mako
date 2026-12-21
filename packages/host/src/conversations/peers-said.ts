import { FIN_WORD } from "../contracts/agents.js"

interface Said {
  from: string
  to: string
  words: string
  at: number
}

/** The most messages a lead's note tells of, and how much of each. */
const TOLD = 5
const WORDS = 160

/**
 * What a lead's Fins said to each other since it last heard: a line each in its next note, never a wake of their own.
 * It's news, not a record (each message is in its Fin's Thread), so a host that restarts forgets what it hadn't told.
 */
export class PeersSaid {
  readonly #said = new Map<string, Said[]>()

  said(lead: string, said: Said): void {
    this.#said.set(lead, [...(this.#said.get(lead) ?? []), said].slice(-TOLD))
  }

  take(lead: string): string[] {
    const said = this.#said.get(lead) ?? []
    this.#said.delete(lead)
    if (!said.length) return []
    return [`Your ${FIN_WORD}s told each other since your last note:`, ...said.map(({ from, to, words }) => {
      const line = words.replace(/\s+/g, " ")
      return `- fin:${from} → fin:${to}: ${line.length > WORDS ? `${line.slice(0, WORDS - 1)}…` : line}`
    })]
  }
}
