import { chunk } from "@/lib/code-chunk"

/** Prefetch and opening share a read so a missing bridge uses the same retry and reload UI as the screen. */
export const conversationsChunk = chunk(() => import("./conversations"))

/** A Thread's transcript: read as soon as the list has painted, and drawn by its screen in the frame it's opened. */
export const transcriptChunk = chunk(() => import("./live-session"))

/** The Files screen's code (its browser, its file kinds, its reader): read after the list's next screens, or when Files opens. */
export const filesScreenChunk = chunk(() => import("./files-screen"))

/**
 * The desktop's composer, which only a laptop's browser (the desk) draws under a Thread: read as the desk mounts, so it's
 * here before a Thread opens there, and never on a phone or a tablet, whose Thread has the web's own dock.
 */
export const deskComposerChunk = chunk(() => import("@/components/composer/composer"))

/** The roster a phone's Agents sheet draws (the desk's Agents panel): read when the sheet first opens. */
export const agentsPanelChunk = chunk(() => import("@/components/inspector/agents-panel"))

/**
 * What a row offers when it's held (its menu, Share's panel, copying its transcript): read after the list's next screens,
 * or at once when a row is held first, so the list paints without it.
 */
export const rowMenuChunk = chunk(() => import("./row-menu"))
