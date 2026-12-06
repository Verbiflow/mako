import { randomBytes } from "node:crypto"
import { z } from "zod"
import { heavy } from "../base/heavy-packages.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { Secrets } from "../base/secrets.js"
import type { AuthorizationServerMetadata } from "@modelcontextprotocol/sdk/shared/auth.js"

/**
 * OAuth for the HTTP servers Mako serves (`docs/agent-abilities.md` §3, the design of 2026-12-04): the MCP SDK's client
 * steps (protected-resource and authorization-server discovery, dynamic client registration, PKCE S256, the `resource`
 * indicator), run by the host only when the person presses Sign in on the server's card; never from an agent's call.
 * The browser that opens is the person's default one. The redirect is Mako's own loopback listener, `127.0.0.1` only,
 * at one exact path; a callback's `state` is checked before anything else, used once, and expires in ten minutes.
 *
 * The tokens are kept in `Secrets` (kind `mcp-oauth`, by the server's key) with the authorization server that issued
 * them and the resource they're for, which together are their identity: a server whose metadata points at another
 * authorization server later needs a fresh sign-in, so a token is never sent where it wasn't issued for. The proxy asks
 * for a token per request (`token`) and sets `Authorization` itself, refreshed on demand within a minute of expiry, one
 * refresh at a time a server; no harness, window, log, proposal or transcript holds one. Sign out and removal delete the
 * record before they revoke, so a revocation that fails never leaves a token kept.
 */
export interface McpOAuthDeps {
  secrets: Pick<Secrets, "read" | "write" | "delete">
  /** Opens the person's default browser (`presentMachine.openUrl`); a host without one says so in the log. */
  openUrl(url: string): Promise<void>
  /** Mako's loopback listener, `http://127.0.0.1:<port>`, once it listens. */
  endpoint(): string | undefined
  fetch?: typeof fetch
  now?(): number
}

/** The exact path the authorization server redirects to. */
export const OAUTH_CALLBACK_PATH = "/oauth/callback"
/** A sign-in the person doesn't finish in this long is forgotten. */
const PENDING_MS = 10 * 60_000
/** A token this close to its expiry is refreshed before it's used. */
const REFRESH_AHEAD_MS = 60_000

const TokensSchema = z.lazy(() => z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  refresh_token: z.string().optional(),
  scope: z.string().optional(),
  expires_at: z.number().optional(),
}))

/** Where an authorization server takes a token back (RFC 7009), when its metadata says. */
const RevocationSchema = z.lazy(() => z.object({ revocation_endpoint: z.url().optional() }).loose())

/** A server's sign-in as `Secrets` keeps it: its tokens, the client Mako registered, and what issued them for what. */
const RecordSchema = z.lazy(() => z.object({
  issuer: z.string().min(1),
  resource: z.string().min(1),
  redirectUri: z.string().min(1),
  client: z.object({ client_id: z.string().min(1), client_secret: z.string().optional() }).loose(),
  tokens: TokensSchema,
}))
type SignIn = z.infer<typeof RecordSchema>

interface Pending {
  key: string
  serverUrl: string
  issuer: string
  resource: string
  redirectUri: string
  client: SignIn["client"]
  verifier: string
  expiresAt: number
  done: (signedIn: boolean, why?: string) => void
}

/** What the callback's page says: no code, no token, and the address bar cleared of its query. */
function page(words: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Mako</title><p style="font:16px system-ui;margin:3em">${words}</p><script>history.replaceState(null, "", location.pathname)</script>`
}

export class McpOAuth {
  readonly #deps: McpOAuthDeps
  readonly #pending = new Map<string, Pending>()
  readonly #refreshing = new Map<string, Promise<string | undefined>>()
  /** Each authorization server's metadata as last read: its token endpoint for an exchange and a refresh. */
  readonly #metadata = new Map<string, AuthorizationServerMetadata>()

  constructor(deps: McpOAuthDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** Whether a server asks for a sign-in: it answers an unauthenticated `initialize` with 401. Off any turn's path. */
  async needsSignIn(serverUrl: string): Promise<boolean> {
    const answer = await (this.#deps.fetch ?? fetch)(serverUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "mako", version: "1" } } }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined)
    await answer?.body?.cancel().catch(() => undefined)
    return answer?.status === 401
  }

  /** Whether a server is signed in here. */
  async signedIn(key: string): Promise<boolean> {
    return (await this.#record(key)) !== undefined
  }

  /**
   * The person's Sign in, from the card: registers Mako as a client where it has none for this redirect, opens the
   * authorization page in their default browser, and resolves once the callback took the tokens (or failed, or the
   * ten minutes passed). Answers the page's address too, for a host with no browser to open.
   */
  async begin(key: string, serverUrl: string): Promise<{ url: string; done: Promise<{ signedIn: boolean; why?: string }> }> {
    const endpoint = this.#deps.endpoint()
    if (!endpoint) throw new Error("Mako's loopback listener isn't up yet; try again in a moment.")
    const redirectUri = `${endpoint}${OAUTH_CALLBACK_PATH}`
    const auth = await heavy.mcpAuth.load("an MCP server's sign-in")
    const fetchFn = this.#deps.fetch
    const info = await auth.discoverOAuthServerInfo(serverUrl, { ...(fetchFn && { fetchFn }) })
    const metadata = info.authorizationServerMetadata
    if (!metadata) throw new Error(`${serverUrl} names no authorization server Mako can read.`)
    if (!metadata.code_challenge_methods_supported?.includes("S256")) throw new Error("Its authorization server doesn't offer PKCE with S256, which Mako requires.")
    const issuer = info.authorizationServerUrl
    this.#metadata.set(issuer, metadata)
    const resource = info.resourceMetadata?.resource ?? serverUrl
    // A client registered for another redirect (the listener's port changed) or another issuer is registered again.
    const kept = await this.#record(key)
    const client = kept && kept.issuer === issuer && kept.redirectUri === redirectUri
      ? kept.client
      : await auth.registerClient(issuer, { metadata, clientMetadata: { client_name: "Mako", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }, ...(fetchFn && { fetchFn }) })
    const state = randomBytes(32).toString("base64url")
    const { authorizationUrl, codeVerifier } = await auth.startAuthorization(issuer, { metadata, clientInformation: client, redirectUrl: redirectUri, state, resource })
    let done!: (signedIn: boolean, why?: string) => void
    const finished = new Promise<{ signedIn: boolean; why?: string }>((resolve) => {
      done = (signedIn, why) => resolve({ signedIn, ...(why && { why }) })
    })
    this.#pending.set(state, { key, serverUrl, issuer, resource, redirectUri, client, verifier: codeVerifier, expiresAt: this.#now() + PENDING_MS, done })
    const expiry = setTimeout(() => {
      if (this.#pending.delete(state)) done(false, "The sign-in wasn't finished within ten minutes.")
    }, PENDING_MS)
    expiry.unref()
    hostLog("tools", "an MCP server's sign-in opened", { server: key })
    await this.#deps.openUrl(authorizationUrl.toString()).catch((error: Error) => hostWarn("tools", "the browser didn't open for an MCP server's sign-in", { server: key, problem: error.message.slice(0, 200) }))
    return { url: authorizationUrl.toString(), done: finished }
  }

  /**
   * The authorization server's redirect, at the exact callback path. The state is checked before anything else, and
   * used once; a state that isn't one Mako is waiting on is refused and nothing is kept.
   */
  async callback(url: URL): Promise<{ status: number; body: string }> {
    const state = url.searchParams.get("state") ?? ""
    const pending = this.#pending.get(state)
    if (!pending || pending.expiresAt < this.#now()) {
      this.#pending.delete(state)
      hostWarn("tools", "an MCP sign-in callback named no sign-in Mako is waiting on")
      return { status: 400, body: page("This sign-in isn't one Mako is waiting on. Start it again from Mako.") }
    }
    this.#pending.delete(state)
    const code = url.searchParams.get("code")
    if (!code) {
      pending.done(false, url.searchParams.get("error") ?? "The authorization server sent no code.")
      return { status: 400, body: page("The sign-in didn't finish. Start it again from Mako.") }
    }
    try {
      const auth = await heavy.mcpAuth.load("an MCP server's sign-in")
      const fetchFn = this.#deps.fetch
      const metadata = await this.#issuerMetadata(pending.issuer)
      const tokens = await auth.exchangeAuthorization(pending.issuer, { ...(metadata && { metadata }), clientInformation: pending.client, authorizationCode: code, codeVerifier: pending.verifier, redirectUri: pending.redirectUri, resource: pending.resource, ...(fetchFn && { fetchFn }) })
      await this.#keep(pending.key, { issuer: pending.issuer, resource: pending.resource, redirectUri: pending.redirectUri, client: pending.client, tokens: this.#tokens(tokens) })
      hostLog("tools", "an MCP server was signed in", { server: pending.key })
      pending.done(true)
      return { status: 200, body: page("Signed in, you can close this.") }
    } catch (error) {
      pending.done(false, error instanceof Error ? error.message.slice(0, 300) : String(error))
      return { status: 400, body: page("The sign-in didn't finish. Start it again from Mako.") }
    }
  }

  /**
   * The token a request to `key` carries, refreshed first when it's within a minute of expiry; undefined when the
   * server isn't signed in, or its refresh was refused (the record is deleted then, and it needs signing in again).
   */
  async token(key: string): Promise<string | undefined> {
    const kept = await this.#record(key)
    if (!kept) return undefined
    const expires = kept.tokens.expires_at
    if (expires === undefined || expires - REFRESH_AHEAD_MS > this.#now()) return kept.tokens.access_token
    return this.#refresh(key, kept)
  }

  /**
   * The server answered 401 to a token: refreshed once, unless its metadata now names another authorization server,
   * which needs a fresh sign-in (the record is deleted, so the token goes nowhere else). Undefined when it can't be.
   */
  async unauthorized(key: string, serverUrl: string): Promise<string | undefined> {
    const kept = await this.#record(key)
    if (!kept) return undefined
    const auth = await heavy.mcpAuth.load("an MCP server's sign-in")
    const fetchFn = this.#deps.fetch
    const info = await auth.discoverOAuthServerInfo(serverUrl, { ...(fetchFn && { fetchFn }) }).catch(() => undefined)
    if (info && (info.authorizationServerUrl !== kept.issuer || (info.resourceMetadata?.resource ?? serverUrl) !== kept.resource)) {
      await this.#deps.secrets.delete("mcp-oauth", key)
      hostWarn("tools", "an MCP server names another authorization server now; it needs signing in again", { server: key })
      return undefined
    }
    return this.#refresh(key, kept)
  }

  /** Sign out, or the server's removal: the record goes first, then the authorization server is asked to revoke. */
  async signOut(key: string): Promise<void> {
    const kept = await this.#record(key)
    await this.#deps.secrets.delete("mcp-oauth", key)
    if (!kept) return
    const fetchFn = this.#deps.fetch ?? fetch
    const metadata = await this.#issuerMetadata(kept.issuer).catch(() => undefined)
    const endpoint = RevocationSchema.safeParse(metadata).data?.revocation_endpoint
    if (!endpoint) return
    for (const token of [kept.tokens.refresh_token, kept.tokens.access_token].filter((each) => each !== undefined)) {
      await fetchFn(endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token, client_id: kept.client.client_id }), signal: AbortSignal.timeout(10_000) })
        .then((answer) => answer.body?.cancel(), () => hostWarn("tools", "an MCP server's token wasn't revoked; it's no longer kept here", { server: key }))
    }
  }

  #refresh(key: string, kept: SignIn): Promise<string | undefined> {
    let refreshing = this.#refreshing.get(key)
    if (!refreshing) {
      refreshing = (async () => {
        const refreshToken = kept.tokens.refresh_token
        if (!refreshToken) {
          await this.#deps.secrets.delete("mcp-oauth", key)
          return undefined
        }
        try {
          const auth = await heavy.mcpAuth.load("an MCP server's token refresh")
          const fetchFn = this.#deps.fetch
          const metadata = await this.#issuerMetadata(kept.issuer)
          const tokens = this.#tokens(await auth.refreshAuthorization(kept.issuer, { ...(metadata && { metadata }), clientInformation: kept.client, refreshToken, resource: kept.resource, ...(fetchFn && { fetchFn }) }))
          await this.#keep(key, { ...kept, tokens: { ...tokens, refresh_token: tokens.refresh_token ?? refreshToken } })
          return tokens.access_token
        } catch (error) {
          // A refresh the authorization server refuses ends the sign-in; one that didn't reach it tries again next time.
          const refused = error instanceof Error && /invalid_?grant|invalid_?client|unauthorized_?client/i.test(`${error.name} ${error.message}`)
          if (refused) await this.#deps.secrets.delete("mcp-oauth", key)
          hostWarn("tools", refused ? "an MCP server's sign-in ended: its refresh was refused" : "an MCP server's token wasn't refreshed", { server: key })
          return undefined
        }
      })().finally(() => this.#refreshing.delete(key))
      this.#refreshing.set(key, refreshing)
    }
    return refreshing
  }

  #tokens(tokens: { access_token: string; token_type?: string; refresh_token?: string; scope?: string; expires_in?: number }): SignIn["tokens"] {
    return {
      access_token: tokens.access_token,
      ...(tokens.token_type && { token_type: tokens.token_type }),
      ...(tokens.refresh_token && { refresh_token: tokens.refresh_token }),
      ...(tokens.scope && { scope: tokens.scope }),
      ...(tokens.expires_in !== undefined && { expires_at: this.#now() + tokens.expires_in * 1000 }),
    }
  }

  /** An authorization server's metadata, read once a host life. */
  async #issuerMetadata(issuer: string): Promise<AuthorizationServerMetadata | undefined> {
    const known = this.#metadata.get(issuer)
    if (known) return known
    const auth = await heavy.mcpAuth.load("an authorization server's metadata")
    const fetchFn = this.#deps.fetch
    const read = await auth.discoverAuthorizationServerMetadata(issuer, { ...(fetchFn && { fetchFn }) })
    if (read) this.#metadata.set(issuer, read)
    return read
  }

  async #record(key: string): Promise<SignIn | undefined> {
    const kept = await this.#deps.secrets.read("mcp-oauth", key)
    if (!kept) return undefined
    try {
      return RecordSchema.safeParse(JSON.parse(kept.value)).data
    } catch {
      return undefined
    }
  }

  async #keep(key: string, record: SignIn): Promise<void> {
    await this.#deps.secrets.write("mcp-oauth", key, JSON.stringify(RecordSchema.parse(record)))
  }
}
