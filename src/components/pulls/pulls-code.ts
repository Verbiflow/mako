import { chunk, readOnIdle } from "@/lib/code-chunk"

/**
 * The Pull requests page and panel's lists, each code of its own: their rows, an issue's Threads, the page's preview
 * and keys. Read as either first draws, or on idle once the desk has settled (`readOnIdle`). Here rather than in
 * `desk/pieces.ts` so the web client, which draws the page too, doesn't take the desk's other pieces with it.
 */
/** The page over the conversation (`pulls-page.tsx`). */
export const pullsPageCode = chunk(() => import("@/components/pulls/pulls-page-pane"))
/** The right panel's list (`pulls-panel.tsx`). */
export const pullsPanelCode = chunk(() => import("@/components/pulls/pulls-panel-list"))

readOnIdle(pullsPageCode, pullsPanelCode)
