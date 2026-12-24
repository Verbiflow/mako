/**
 * A sealed host: one a test, a bench or a development world starts, with `MAKO_SEALED=1` in its environment. It
 * reaches no real model and no account: it starts a harness only on a model on this computer and outside the real
 * user's own home (`harnesses/sealed-launch.ts`), and sends no credential to another computer (`hostFetch`). The
 * variable passes through whatever starts the host (a wrapper, a shell, Electron, a packaged app), which a check of the
 * command that started it could not follow. The person's own host never has it, and reads it once per launch or request.
 */
export const SEALED_VARIABLE = "MAKO_SEALED"

/** Whether this process is a sealed host's. */
export function sealedHost(): boolean {
  return process.env[SEALED_VARIABLE] === "1"
}

/** Whether `endpoint` is a URL on this computer: a loopback address, as every stand-in model listens on. */
export function onThisComputer(endpoint: string | URL): boolean {
  const url = endpoint instanceof URL ? endpoint : URL.parse(endpoint)
  if (!url) return false
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host)
}
