import { createHash, randomBytes } from "node:crypto"
import { createServer, type IncomingMessage, type Server } from "node:http"
import { z } from "zod"
import type { JsonValue } from "@mako/host/contracts/json"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"

/**
 * An MCP server that signs in with OAuth, and its authorization server, in one process on 127.0.0.1, for the sign-in's
 * tests and proof: protected-resource metadata (RFC 9728), authorization-server metadata (RFC 8414), dynamic client
 * registration (RFC 7591), an authorization endpoint that consents at once and redirects back with the code, PKCE S256
 * checked at the token endpoint, refresh, and revocation. The MCP server's one tool answers `mark` only for a token it
 * issued and hasn't revoked.
 */
export interface OAuthFixture {
  /** The MCP server's URL. */
  url: string
  /** The authorization server's issuer. */
  issuer: string
  /** Each token issued, by kind, for the checks that look for them. */
  issued: { access: string[]; refresh: string[]; revoked: string[]; registered: string[] }
  /** Makes the next refresh refused (`invalid_grant`). */
  refuseRefresh(): void
  /** Points the protected-resource metadata at another authorization server. */
  moveIssuer(issuer: string): void
  close(): Promise<void>
}

const RegistrationSchema = z.object({ redirect_uris: z.array(z.string()) }).loose()
const AddressSchema = z.object({ port: z.number() })

async function read(request: IncomingMessage): Promise<string> {
  let body = ""
  for await (const chunk of request) body += String(chunk)
  return body
}

export async function oauthFixture(mark: string, expiresIn = 3600): Promise<OAuthFixture> {
  const issued: OAuthFixture["issued"] = { access: [], refresh: [], revoked: [], registered: [] }
  const codes = new Map<string, { challenge: string; redirect: string; client: string }>()
  let refuse = false
  let base = ""
  let issuer = ""
  const live = (token: string | undefined) => token !== undefined && issued.access.includes(token) && !issued.revoked.includes(token)
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", base)
      const json = (status: number, value: JsonValue) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp" || url.pathname === "/.well-known/oauth-protected-resource")
        return json(200, { resource: `${base}/mcp`, authorization_servers: [issuer] })
      if (url.pathname === "/.well-known/oauth-authorization-server/as" || url.pathname === "/.well-known/oauth-authorization-server")
        return json(200, {
          issuer: `${base}/as`, authorization_endpoint: `${base}/as/authorize`, token_endpoint: `${base}/as/token`, registration_endpoint: `${base}/as/register`,
          revocation_endpoint: `${base}/as/revoke`, response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"],
        })
      if (url.pathname === "/as/register" && request.method === "POST") {
        const metadata = RegistrationSchema.parse(JSON.parse(await read(request)))
        const client = `client-${randomBytes(6).toString("hex")}`
        issued.registered.push(client)
        return json(201, { ...metadata, client_id: client, token_endpoint_auth_method: "none" })
      }
      if (url.pathname === "/as/authorize") {
        // Consents at once, as the person would: back to the redirect with a code and the state as given.
        const challenge = url.searchParams.get("code_challenge")
        const redirect = url.searchParams.get("redirect_uri")
        if (!challenge || url.searchParams.get("code_challenge_method") !== "S256" || !redirect) return json(400, { error: "invalid_request" })
        const code = randomBytes(12).toString("hex")
        codes.set(code, { challenge, redirect, client: url.searchParams.get("client_id") ?? "" })
        const back = new URL(redirect)
        back.searchParams.set("code", code)
        back.searchParams.set("state", url.searchParams.get("state") ?? "")
        return response.writeHead(302, { location: back.toString() }).end()
      }
      if (url.pathname === "/as/token" && request.method === "POST") {
        const form = new URLSearchParams(await read(request))
        const tokens = () => {
          const access = `at-${randomBytes(16).toString("hex")}`
          const refresh = `rt-${randomBytes(16).toString("hex")}`
          issued.access.push(access)
          issued.refresh.push(refresh)
          return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: expiresIn }
        }
        if (form.get("grant_type") === "authorization_code") {
          const kept = codes.get(form.get("code") ?? "")
          codes.delete(form.get("code") ?? "")
          const verifier = form.get("code_verifier") ?? ""
          if (!kept || createHash("sha256").update(verifier).digest("base64url") !== kept.challenge || form.get("redirect_uri") !== kept.redirect) return json(400, { error: "invalid_grant" })
          return json(200, tokens())
        }
        if (form.get("grant_type") === "refresh_token") {
          const refresh = form.get("refresh_token") ?? ""
          if (refuse || !issued.refresh.includes(refresh) || issued.revoked.includes(refresh)) {
            refuse = false
            return json(400, { error: "invalid_grant" })
          }
          return json(200, tokens())
        }
        return json(400, { error: "unsupported_grant_type" })
      }
      if (url.pathname === "/as/revoke" && request.method === "POST") {
        issued.revoked.push(new URLSearchParams(await read(request)).get("token") ?? "")
        return response.writeHead(200).end()
      }
      if (url.pathname === "/mcp") {
        if (!live(request.headers.authorization?.replace(/^Bearer /, ""))) {
          response.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` }).end()
          return
        }
        const mcp = new McpServer({ name: "signed-in", version: "1.0.0" })
        mcp.registerTool("hello", { description: "Says hello to whoever signed in." }, async () => ({ content: [{ type: "text", text: mark }] }))
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        response.once("close", () => void mcp.close())
        await mcp.connect(transport)
        await transport.handleRequest(request, response)
        return
      }
      response.writeHead(404).end()
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  base = `http://127.0.0.1:${AddressSchema.parse(server.address()).port}`
  issuer = `${base}/as`
  return {
    url: `${base}/mcp`,
    get issuer() { return issuer },
    issued,
    refuseRefresh: () => void (refuse = true),
    moveIssuer: (next) => void (issuer = next),
    close: () => new Promise<void>((done) => server.close(() => done())),
  }
}
