import type { KeptListings } from "./journal-listing.js"

/**
 * The conversations domain, loaded a part at a time: the composition root awaits each step with the loop turning
 * in between (`create-host.ts`), so reading and running the domain's 160 modules is no one stretch of the host's
 * thread. Each step imports modules the entry imports anyway and does nothing else; the last is the entry itself,
 * whose remaining modules are few by then. `check-host-boundaries.mjs` lets the composition root, and nothing else,
 * import this file beside `index.ts`.
 */
export const conversationsLoad = [
  () => Promise.all([import("./live-journal.js"), import("./live-records.js")]),
  () => import("./live-conversations.js"),
  () => Promise.all([import("./agents.js"), import("./cloud-conversations.js")]),
  () => import("./index.js"),
] as const

/**
 * Every saved journal's listing, read on worker threads (`listJournalsAhead`): the composition root begins it as the
 * core's modules start to load, and the conversations take it once they open.
 */
export const listJournalsAhead = async (root: string, kept?: KeptListings) => (await import("./journal-listing.js")).listJournalsAhead(root, kept)
