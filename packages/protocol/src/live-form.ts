/**
 * How a conversation's live updates are written on their way to a reader. Each reader says the newest form it reads,
 * and a runtime writes an update in a newer form than the oldest one its readers read only where the gateway said every
 * one of them reads it:
 * - 1, whole: what an update changed, each value in full, with the line's route ahead of it. Every build reads it.
 * - 2, compact: what an update changed relative to the update before it, which an older reader would misread as whole
 *   (`COMPACT_LIVE_FORM`); its line is the update alone, read by its own first characters.
 * - 3, rosters: form 2, with a roster as the entries that changed (`ROSTER_LIVE_FORM`), which a reader of form 2 would
 *   miss and go on showing the old one. A host's own windows read it, being its own build, and another host of the
 *   account reads it over a direct route (`DIRECT_LIVE_FORM`), relaying it to its windows as it came. It's no form of the
 *   gateway's link (`LiveForm`): a window says `WINDOW_LIVE_FORM` on its own stream, a host `DIRECT_LIVE_FORM` on its
 *   direct connections, and nothing else says it. A roster an Apex's Codex kept polling went whole, 72 KB, for each
 *   entry that moved.
 *
 * A client says the form it reads when it connects (`LIVE_FORM_PARAM` on its connection's URL), for every subscription
 * of that connection; one that says nothing reads form 1. From link version 13 (`COMPACT_LIVE_VERSION`), the gateway
 * tells a runtime the form every current reader of each of its watched conversations reads (`watch`'s `forms`) and of
 * each Thread it runs (`live-form`), again each time that changes; the runtime marks an update it writes in a form above
 * 1 (`live`'s and `event`'s `form`), and the gateway gives a reader of an older form the notice to read the conversation
 * again in its place (`streamNotice: "reread"`). So a reader never sees a form it doesn't read, and a reader that comes or
 * goes changes what's written from the runtime's next update on, with nothing missed or applied twice between.
 *
 * Imports no code, so a window's preload reads it without bundling zod.
 */
export type LiveForm = 1 | 2

export const WHOLE_LIVE_FORM = 1 satisfies LiveForm
export const COMPACT_LIVE_FORM = 2 satisfies LiveForm
export const ROSTER_LIVE_FORM = 3

/** The forms of a host's event stream, which only its own windows read past `LiveForm`. */
export type WindowLiveForm = LiveForm | typeof ROSTER_LIVE_FORM

/** The newest form this build reads and writes. */
export const LIVE_FORM: LiveForm = COMPACT_LIVE_FORM

/** The newest form a window reads from its own host. */
export const WINDOW_LIVE_FORM: WindowLiveForm = ROSTER_LIVE_FORM

/** The newest form a host reads from another host of the account over a direct route, and relays to its windows. */
export const DIRECT_LIVE_FORM: WindowLiveForm = ROSTER_LIVE_FORM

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

/** The form a reader says it reads, as text (a URL's parameter, a header): form 1 when it says none, the newest this build knows for a newer one. */
export function saidLiveForm(said: string | null | undefined): LiveForm {
  const form = Number(said)
  return said && Number.isInteger(form) && form >= COMPACT_LIVE_FORM ? COMPACT_LIVE_FORM : WHOLE_LIVE_FORM
}

/** The form a reader of a host's event stream says it reads (`saidLiveForm`). */
export function saidWindowForm(said: string | null | undefined): WindowLiveForm {
  return said && Number.isInteger(Number(said)) && Number(said) >= ROSTER_LIVE_FORM ? ROSTER_LIVE_FORM : saidLiveForm(said)
}

/** The form a connection's URL says its client reads (`saidLiveForm`). */
export function declaredLiveForm(url: URL): LiveForm {
  return saidLiveForm(url.searchParams.get(LIVE_FORM_PARAM))
}

/** The form a direct connection's URL says its client reads, which a host's says up to `DIRECT_LIVE_FORM` (`saidWindowForm`). */
export function declaredDirectForm(url: URL): WindowLiveForm {
  return saidWindowForm(url.searchParams.get(LIVE_FORM_PARAM))
}

/** The newest form every one of `readers` reads: form 1 for none, since a reader who comes later may read no other. */
export function commonForm(readers: Iterable<WindowLiveForm>): WindowLiveForm {
  let common: WindowLiveForm | undefined
  for (const form of readers) if (common === undefined || form < common) common = form
  return common ?? WHOLE_LIVE_FORM
}

/** A client connection's path, saying it reads `form`. */
export function readingLiveForm(path: string, form: WindowLiveForm = LIVE_FORM): string {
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
export function readsLiveForm(reads: WindowLiveForm, form: WindowLiveForm | undefined): boolean {
  return (form ?? WHOLE_LIVE_FORM) <= reads
}
