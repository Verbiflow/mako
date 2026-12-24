/**
 * How a conversation's live updates are written on their way to a reader. Each reader says the newest form it reads,
 * and a runtime writes an update in a newer form than the oldest one its readers read only where every one of them reads
 * it (`readersForm`):
 * - 1, whole: what an update changed, each value in full, with the line's route ahead of it. Every build reads it.
 * - 2, compact: what an update changed relative to the update before it, which an older reader would misread as whole
 *   (`COMPACT_LIVE_FORM`); its line is the update alone, read by its own first characters.
 * - 3, rosters: form 2, with a roster as the entries that changed (`ROSTER_LIVE_FORM`), which a reader of form 2 would
 *   miss and go on showing the old one.
 * - 4, page patches: form 3, with a history page as what changed of it (`BASE_PATCH_LIVE_FORM`).
 *
 * A window says `WINDOW_LIVE_FORM`, a host over a direct route `DIRECT_LIVE_FORM` (`direct-routes.ts`), a gateway
 * client its own on its connection's URL (`LIVE_FORM_PARAM`); one that says nothing reads form 1. From link version 13
 * (`COMPACT_LIVE_VERSION`), the gateway tells a runtime the form every current reader of each of its watched
 * conversations reads (`watch`'s `forms`) and of each Thread it runs (`live-form`), again each time that changes; the
 * runtime marks an update it writes in a form above 1 (`live`'s and `event`'s `form`), and the gateway gives a reader
 * of an older form the notice to read the conversation again in its place (`streamNotice: "reread"`). So a reader never
 * sees a form it doesn't read, and a reader that comes or goes changes what's written from the runtime's next update
 * on, with nothing missed or applied twice between. Forms 3 and 4 go on the link from version 45
 * (`BASE_PATCH_LIVE_VERSION`); an older runtime is told 2 at most (`linkLiveForm`).
 *
 * Imports no code, so a window's preload reads it without bundling zod.
 */
export type LiveForm = 1 | 2 | 3 | 4

export const WHOLE_LIVE_FORM = 1 satisfies LiveForm
export const COMPACT_LIVE_FORM = 2 satisfies LiveForm
export const ROSTER_LIVE_FORM = 3 satisfies LiveForm
export const BASE_PATCH_LIVE_FORM = 4 satisfies LiveForm

/** The newest form this build reads and writes, which a client of the gateway says it reads. */
export const LIVE_FORM: LiveForm = BASE_PATCH_LIVE_FORM

/** The newest form a window reads from its own host. */
export const WINDOW_LIVE_FORM: LiveForm = BASE_PATCH_LIVE_FORM

/** The first link version whose gateway may tell a runtime, and take from it, forms 3 and 4 (`version.ts`). */
export const BASE_PATCH_LIVE_VERSION = 45

/** What a runtime on a link at `version` is told its readers of `form` read: 2 at most before 45, 4 from it. */
export function linkLiveForm(form: LiveForm, version: number): LiveForm {
  const most = version >= BASE_PATCH_LIVE_VERSION ? BASE_PATCH_LIVE_FORM : COMPACT_LIVE_FORM
  return form <= most ? form : most
}

/** The query parameter a client's connection says the form it reads in. */
export const LIVE_FORM_PARAM = "live"

/**
 * A client says it reads `ephemeral` frames (a watched conversation's passing state, `EPHEMERAL_LIVE_VERSION`) with this
 * on its connection's URL, set to 1. A gateway sends them to no other connection: an older client closes on a frame it
 * doesn't know.
 */
export const EPHEMERAL_PARAM = "ephemeral"

/** Whether a client connection's URL says it reads `ephemeral` frames. */
export function declaredEphemeral(url: URL): boolean {
  return url.searchParams.get(EPHEMERAL_PARAM) === "1"
}

/**
 * A client says it reads the owner's number of each update of a watched conversation (`n` on an event frame and on a
 * stream's notices, `live-tail.ts`) with this on its connection's URL, set to 1. Nothing sends `n` to any other
 * connection: an older client refuses a frame with a field it doesn't know, and one that ignores the parameter sends
 * none.
 */
export const NUMBERED_PARAM = "numbered"

/** Whether a client connection's URL says it reads the owner's numbers (`NUMBERED_PARAM`). */
export function declaredNumbered(url: URL): boolean {
  return url.searchParams.get(NUMBERED_PARAM) === "1"
}

/** The form a reader says it reads, as text (a URL's parameter, a header): form 1 when it says none, the newest this build knows for a newer one. */
export function saidLiveForm(said: string | null | undefined): LiveForm {
  const form = Number(said)
  if (!said || !Number.isInteger(form) || form <= WHOLE_LIVE_FORM) return WHOLE_LIVE_FORM
  return form >= BASE_PATCH_LIVE_FORM ? BASE_PATCH_LIVE_FORM : form === ROSTER_LIVE_FORM ? ROSTER_LIVE_FORM : COMPACT_LIVE_FORM
}

/** The form a connection's URL says its client reads (`saidLiveForm`). */
export function declaredLiveForm(url: URL): LiveForm {
  return saidLiveForm(url.searchParams.get(LIVE_FORM_PARAM))
}

/** A client connection's path, saying it reads `form`. */
export function readingLiveForm(path: string, form: LiveForm = LIVE_FORM): string {
  return form === WHOLE_LIVE_FORM ? path : `${path}${path.includes("?") ? "&" : "?"}${LIVE_FORM_PARAM}=${form}`
}

/** The form every reader of a stream reads, with how many read it and how many of them read only form 1 (`whole`). */
export type ReadersForm = { form: LiveForm; readers: number; whole: number }

/** The form every one of `readers` reads, and why, for the logs that say it. Form 1 for none, since a reader who comes later may read no other. */
export function readersForm(readers: Iterable<LiveForm>): ReadersForm {
  let common: LiveForm | undefined
  let count = 0
  let whole = 0
  for (const form of readers) {
    count += 1
    if (form === WHOLE_LIVE_FORM) whole += 1
    if (common === undefined || form < common) common = form
  }
  return { form: common ?? WHOLE_LIVE_FORM, readers: count, whole }
}

/** Whether a reader of `reads` reads an update written in `form` (absent: form 1). */
export function readsLiveForm(reads: LiveForm, form: LiveForm | undefined): boolean {
  return (form ?? WHOLE_LIVE_FORM) <= reads
}
