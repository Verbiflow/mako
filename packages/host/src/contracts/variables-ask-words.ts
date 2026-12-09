import { localWords } from "@mako/protocol/computer-words"
/**
 * What a `variables` ask's card says of where a value goes, beside its fields. Its own module, read by the surfaces
 * that draw the fields (and the phone's), so none of it loads before a window's first paint.
 */
export function variablesDetail(names: readonly string[]): string {
  const one = names.length === 1
  return `${one ? "The value goes" : "Each value goes"} to your account's variables, as in Settings › Projects & Git › Environment, and is hidden in everything Mako keeps. The agent hears only that ${one ? "it was" : "they were"} provided.`
}

/** The same, for an MCP server's values (`VariablesWant.server`): kept for that server alone. */
export function serverSecretsDetail(server: string, names: readonly string[]): string {
  const one = names.length === 1
  return localWords(`${one ? "The value is" : "Each value is"} kept on this Mac for the MCP server ${server} alone, and reaches it only through Mako: no harness, chat or log sees ${one ? "it" : "them"}. The agent hears only that ${one ? "it was" : "they were"} provided.`)
}

/** The same, for an MCP server that signs in (`VariablesWant.signIn`): where its token is kept. */
export function serverSignInDetail(server: string): string {
  return localWords(`Sign in opens ${server}'s page in your browser. Its token is kept on this Mac and reaches ${server} only through Mako: no harness, chat or log sees it. The agent hears only that you signed in.`)
}
