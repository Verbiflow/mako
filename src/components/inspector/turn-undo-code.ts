import { chunk, readOnIdle } from "@/lib/code-chunk"

/**
 * Undo's preview and confirmation (`turn-undo.tsx`), code of its own: read the first time Undo is clicked
 * (`turn-undo-slot.tsx`), or on idle once the desk has settled (`readOnIdle`). Here rather than in
 * `desk/pieces.ts` because the web client's review draws it too.
 */
export const turnUndoCode = chunk(() => import("@/components/inspector/turn-undo"))

readOnIdle(turnUndoCode)
