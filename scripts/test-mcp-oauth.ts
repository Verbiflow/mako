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
  const sharedLogin = (await oauth.deviceLogin("linear", fixture.url))!.login
  assert.equal(await oauth.deviceToken("linear", fixture.url, "https://other.example.com/", sharedLogin), undefined)
  assert.equal(await oauth.deviceToken("linear", "https://other.example.com/", fixture.issuer, sharedLogin), undefined)
  assert.equal(await oauth.deviceToken("linear", fixture.url, fixture.issuer, "other-login"), undefined)
  const local = await oauth.deviceToken("linear", fixture.url, fixture.issuer, sharedLogin)
  assert.ok(await local?.current())
  const first = await oauth.token("linear")
  assert.equal(first?.token, fixture.issued.access[0])
  const kept = JSON.parse((await secrets.read("mcp-oauth", "linear"))!.value)
  assert.equal(kept.issuer, fixture.issuer)
  now += 40_000
  const [one, two] = await Promise.all([oauth.token("linear"), oauth.token("linear")])
  assert.deepEqual(one, two)
  assert.notEqual(one?.token, first?.token, "refreshed ahead of its expiry")
  assert.equal(await local?.current(), false, "a call already holding the old token cannot proceed")
  const refreshed = await oauth.deviceToken("linear", fixture.url, fixture.issuer, sharedLogin)
  assert.ok(await refreshed?.current(), "the same sign-in still serves after refresh")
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
  assert.equal(await oauth.unauthorized("linear", fixture.url, (await oauth.token("linear"))!), undefined)
  assert.equal(await oauth.signedIn("linear"), false, "a fresh sign-in is needed")
  fixture.moveIssuer(home)
  console.log("ok  a server that names another authorization server needs a fresh sign-in")

  // The authorization server answered, but the person signed out before the client received the refresh.
  const pending = await oauth.begin("pending", fixture.url)
  await oauth.callback(await browse(pending.url))
  await pending.done
  const grantedLogin = (await oauth.deviceLogin("pending", fixture.url))!.login
  now += 40_000
  let signedOut = false
  const delayed = new McpOAuth({
    secrets, openUrl: async () => assert.fail(), endpoint: () => endpoint, now: () => now,
    fetch: async (input, init) => {
      const result = await fetch(input, init)
      if (init?.method === "POST" && result.ok) {
        await oauth.signOut("pending")
        signedOut = true
      }
      return result
    },
  })
  const stale = await delayed.deviceToken("pending", fixture.url, fixture.issuer, grantedLogin)
  assert.ok(signedOut)
  assert.equal(!!stale, false, "a late refresh cannot restore a withdrawn sign-in")
  assert.equal(await oauth.signedIn("pending"), false)

  const signIn = async (key: string) => {
    const start = await oauth.begin(key, fixture.url)
    await oauth.callback(await browse(start.url))
    assert.ok((await start.done).signedIn)
    return (await oauth.deviceLogin(key, fixture.url))!.login
  }
  // The version condition must reach the store, even after the caller checked and yielded.
  const original = await signIn("replace")
  const next = await signIn("replace")
  assert.notEqual(original, next, "two logins in the same millisecond")
  now -= 1_000
  const rolled = await signIn("replace")
  assert.notEqual(next, rolled)
  assert.ok(!await oauth.deviceToken("replace", fixture.url, fixture.issuer, original))
  const write = Promise.withResolvers<void>()
  let firstWrite = true
  const resume = Promise.withResolvers<void>()
  const racing = new McpOAuth({
    secrets: { ...secrets, write: async (...args) => {
      if (firstWrite) {
        firstWrite = false
        write.resolve()
        await resume.promise
      }
      return secrets.write(...args)
    } },
    endpoint: () => endpoint, openUrl: async () => {}, now: () => now,
  })
  now += 40_000
  const slow = racing.token("replace")
  await write.promise
  const replacement = await signIn("replace")
  now += 40_000
  assert.ok(await racing.token("replace"), "a new sign-in never joins the stale refresh")
  resume.resolve()
  assert.ok(!await slow)
  assert.equal((await oauth.deviceLogin("replace", fixture.url))?.login, replacement)

  const sent = (await oauth.token("replace"))!
  assert.ok(!await oauth.unauthorized("replace", fixture.url, { token: sent.token, login: rolled }), "the token alone does not identify a login")
  const deletion = Promise.withResolvers<void>()
  const proceed = Promise.withResolvers<void>()
  const mismatch = new McpOAuth({
    secrets: { ...secrets, delete: async (...args) => { deletion.resolve(); await proceed.promise; return secrets.delete(...args) } },
    endpoint: () => endpoint, openUrl: async () => {}, now: () => now,
  })
  fixture.moveIssuer("http://127.0.0.1:1/elsewhere")
  const outdated = mismatch.unauthorized("replace", fixture.url, (await oauth.token("replace"))!)
  await deletion.promise
  fixture.moveIssuer(home)
  const newer = await signIn("replace")
  proceed.resolve()
  assert.ok(!await outdated)
  assert.equal((await oauth.deviceLogin("replace", fixture.url))?.login, newer, "a stale issuer mismatch cannot remove the new sign-in")

  // A callback can already have consumed its state and be committing when the person signs out.
  const committing = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const interrupted = new McpOAuth({
    secrets: { ...secrets, write: async (...args) => {
      committing.resolve()
      await finish.promise
      return secrets.write(...args)
    } },
    endpoint: () => endpoint, openUrl: async () => {}, now: () => now,
  })
  const began = await interrupted.begin("interrupted", fixture.url)
  const completing = interrupted.callback(await browse(began.url))
  await committing.promise
  await interrupted.signOut("interrupted")
  finish.resolve()
  assert.equal((await completing).status, 400)
  assert.equal((await began.done).signedIn, false)
  assert.equal(await oauth.signedIn("interrupted"), false)

  const abandoned = await oauth.begin("abandoned", fixture.url)
  const abandonedUrl = await browse(abandoned.url)
  await oauth.signOut("abandoned")
  assert.equal((await oauth.callback(abandonedUrl)).status, 400)
  assert.equal((await abandoned.done).signedIn, false)
  const older = await oauth.begin("replace", fixture.url)
  const olderUrl = await browse(older.url)
  const latest = await signIn("replace")
  assert.equal((await oauth.callback(olderUrl)).status, 400)
  assert.equal((await oauth.deviceLogin("replace", fixture.url))?.login, latest)

  // Sign out: forgotten here first, then revoked.
  const third = await oauth.begin("notes", fixture.url)
  await oauth.callback(await browse(third.url))
  await third.done
  const token = await oauth.token("notes")
  await oauth.signOut("notes")
  assert.equal(await oauth.signedIn("notes"), false)
  assert.ok(fixture.issued.revoked.includes(token!.token), "revoked at the authorization server")
  console.log("ok  sign out forgets the token, then revokes it")
} finally {
  await fixture.close()
}
