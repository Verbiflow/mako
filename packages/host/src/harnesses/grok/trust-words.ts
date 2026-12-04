import type { AcpAsk } from "../acp-source.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * The words of Mako's card for Grok's folder trust (`GROK_FOLDER_TRUST`), apart from what reads the disk, so every
 * window draws and tests the same card.
 */

/** The card's title, which a proof finds the card by. */
export const GROK_TRUST_TITLE = "Trust this project in Grok?"

/** A path under the home folder as `~/…`. */
export function tildePath(path: string, home: string): string {
  return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/**
 * Mako's card before a Grok session opens in a folder it doesn't trust. On a cloud machine (`place`) the person answers
 * from whichever device they're on, the settings run on that machine, and the answer is kept for the repository.
 */
export function grokTrustAsk(project: string, home: string, place?: "cloud"): AcpAsk {
  return {
    request: {
      title: GROK_TRUST_TITLE,
      detail: [
        `Grok reads none of ${tildePath(project, home)}'s own instructions, skills, MCP servers or hooks until you trust it, and this conversation starts once you answer.`,
        place === "cloud"
          ? "A project's settings can run commands on its cloud machine, so trust only one you know. Trusted, every cloud Thread of it reads them; without, the next one asks again."
          : localWords("A project's settings can run commands on this Mac, so trust only one you know."),
      ].join(" "),
      options: [
        { optionId: "trust", name: "Trust project", kind: "allow_always" },
        { optionId: "reject", name: "Start without them", kind: "reject_once" },
      ],
    },
    answers: [
      { optionId: "trust", result: { outcome: "trust" } },
      { optionId: "reject", result: { outcome: "reject" } },
    ],
    dismissed: { outcome: "reject" },
  }
}

