/**
 * What a `variables` ask's card says of where a value goes, beside its fields. Its own module, read by the surfaces
 * that draw the fields (and the phone's), so none of it loads before a window's first paint.
 */
export function variablesDetail(names: readonly string[]): string {
  const one = names.length === 1
  return `${one ? "The value goes" : "Each value goes"} to your account's variables, as in Settings › Projects › Environment, and is hidden in everything Mako keeps. The agent hears only that ${one ? "it was" : "they were"} provided.`
}
