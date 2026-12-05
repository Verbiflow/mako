import assert from "node:assert/strict"
import { memorySecrets } from "@mako/host/base/secrets"
import { McpOAuth } from "@mako/host/tools/mcp-oauth"
import { oauthFixture } from "./fixtures/oauth-server.ts"

/**
 * An MCP server's OAuth sign-in (`tools/mcp-oauth.ts`) against an authorization server in this process: the server is
 * found to need one; only `begin` (the person's button) opens the browser; a callback with a state Mako isn't waiting
 * on, or one already used, is refused and keeps nothing; the code is exchanged with PKCE and the tokens kept in
 * `Secrets` with their issuer; a token near its expiry is refreshed, one refresh at a time; a refused refresh, or a
 * server that names another authorization server, ends the sign-in; a new listener port registers the client again;
 * sign out forgets the token before revoking it.
 */
const fixture = await oauthFixture("SIGNED-IN-OK", 90)
const secrets = memorySecrets()
const opened: string[] = []
let now = 1_000_000
let endpoint = "http://127.0.0.1:41001"
const oauth = new McpOAuth({ secrets, openUrl: async (url) => void opened.push(url), endpoint: () => endpoint, now: () => now })
/** The person's browser: follows the authorization page to its redirect, and answers where it sends them. */
const browse = async (url: string) => {
  const answer = await fetch(url, { redirect: "manual" })
  return new URL(answer.headers.get("location")!)
}
try {
  assert.equal(await oauth.needsSignIn(fixture.url), true, "a 401 to an unauthenticated initialize")
  assert.equal(await oauth.signedIn("linear"), false)
  const begun = await oauth.begin("linear", fixture.url)
  assert.deepEqual(opened, [begun.url], "the person's default browser opens the authorization page")
  const page = new URL(begun.url)
  assert.equal(page.searchParams.get("code_challenge_method"), "S256")
  assert.equal(page.searchParams.get("resource"), fixture.url, "the token is asked for this server")
  assert.equal(page.searchParams.get("redirect_uri"), `${endpoint}/oauth/callback`)
  const back = await browse(begun.url)

  // A state Mako isn't waiting on: refused before anything else, and nothing kept.
  const forged = new URL(back)
  forged.searchParams.set("state", "not-a-state-mako-made")
  const refused = await oauth.callback(forged)
  assert.equal(refused.status, 400)
  assert.equal(await secrets.read("mcp-oauth", "linear"), null, "nothing kept for a forged state")
  const good = await oauth.callback(back)
  assert.equal(good.status, 200)
  assert.match(good.body, /Signed in, you can close this\./)
  assert.match(good.body, /history\.replaceState/, "the page clears the code from the address bar")
  assert.ok(!good.body.includes(back.searchParams.get("code")!) && !fixture.issued.access.some((token) => good.body.includes(token)), "no code or token on the page")
  assert.deepEqual(await begun.done, { signedIn: true })
  assert.equal((await oauth.callback(back)).status, 400, "a state is used once")
  console.log("ok  the person's sign-in: PKCE, the resource named, a forged or reused state refused, the page holds nothing")

  // The token, kept with its issuer, and refreshed within a minute of expiry, once however many ask.
  const first = await oauth.token("linear")
  assert.equal(first, fixture.issued.access[0])
  const kept = JSON.parse((await secrets.read("mcp-oauth", "linear"))!.value)
  assert.equal(kept.issuer, fixture.issuer)
  now += 40_000
  const [one, two] = await Promise.all([oauth.token("linear"), oauth.token("linear")])
  assert.equal(one, two)
  assert.notEqual(one, first, "refreshed ahead of its expiry")
  assert.equal(fixture.issued.access.length, 2, "one refresh for both requests")
  console.log("ok  a token near its expiry is refreshed, one refresh at a time")

  // A refused refresh ends the sign-in.
  fixture.refuseRefresh()
  now += 60_000
  assert.equal(await oauth.token("linear"), undefined)
  assert.equal(await oauth.signedIn("linear"), false, "its record is gone")
  console.log("ok  a refused refresh ends the sign-in")

  // The listener moved to another port: the client is registered again for the new redirect.
  endpoint = "http://127.0.0.1:41002"
  const again = await oauth.begin("linear", fixture.url)
  await oauth.callback(await browse(again.url))
  assert.equal((await again.done).signedIn, true)
  assert.equal(fixture.issued.registered.length, 2, "registered again for the new redirect")
  console.log("ok  a new redirect registers the client again")

  // The server now names another authorization server: a 401 ends the sign-in rather than send the token there.
  const home = fixture.issuer
  fixture.moveIssuer("http://127.0.0.1:1/elsewhere")
  assert.equal(await oauth.unauthorized("linear", fixture.url), undefined)
  assert.equal(await oauth.signedIn("linear"), false, "a fresh sign-in is needed")
  fixture.moveIssuer(home)
  console.log("ok  a server that names another authorization server needs a fresh sign-in")

  // Sign out: forgotten here first, then revoked.
  const third = await oauth.begin("notes", fixture.url)
  await oauth.callback(await browse(third.url))
  await third.done
  const token = await oauth.token("notes")
  await oauth.signOut("notes")
  assert.equal(await oauth.signedIn("notes"), false)
  assert.ok(fixture.issued.revoked.includes(token!), "revoked at the authorization server")
  console.log("ok  sign out forgets the token, then revokes it")
} finally {
  await fixture.close()
}
