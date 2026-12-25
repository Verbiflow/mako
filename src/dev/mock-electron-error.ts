/**
 * A host's refusal as a window's call gets it through Electron, which puts its own words before the host's error, so the
 * mock desk's windows read refusals as the running desk's do.
 */
export function electronRefusal(channel: string, message: string): Error {
  return new Error(`Error invoking remote method '${channel}': Error: ${message}`)
}
