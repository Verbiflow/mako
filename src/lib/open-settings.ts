/**
 * Opens Settings, at a section when given and at a row in it after `#` ("agents", "git#commit-messages"): the one
 * event the desk's Settings and the web desk's hear (`mako:settings`). One function, so each of the many places that
 * offers a way there carries a call, not the event.
 */
export function openSettings(at?: string): void {
  window.dispatchEvent(new CustomEvent("mako:settings", at === undefined ? undefined : { detail: at }))
}
