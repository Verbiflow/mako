import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  SHARE_TOKEN, SharedReadSchema, redactSharedJson, ShareAudienceSchema, ShareStartSchema, audienceOpen, SharedThreadSchema, ShareListingSchema, redactSharedText, sharePageToken, sharePagePath, sharedRedacted, sharedReadAllowed,
} from "../dist/shares.js"

const token = `s1-${"a".repeat(26)}-${"b".repeat(26)}`

describe("a shared Thread on the wire", () => {
  test("a share's page names its token, and no other path is a share's", () => {
    assert.match(token, SHARE_TOKEN)
    assert.equal(sharePageToken(sharePagePath(token)), token)
    assert.equal(sharePageToken(`${sharePagePath(token)}/`), token)
    assert.equal(sharePageToken("/s/not-a-token"), undefined)
    assert.equal(sharePageToken(`/t/${token}`), undefined)
  })

  test("a viewer reads its conversation's history and turn media, never a record's raw bytes or anything else", () => {
    const read = (channel, ...args) => SharedReadSchema.safeParse({ channel, args })
    assert.ok(read("mako:live-read", { kind: "snapshot" }).success)
    assert.ok(sharedReadAllowed(read("mako:live-read", { kind: "earlier", token: crypto.randomUUID(), before: { blocks: 3, base: 0 } }).data))
    assert.equal(sharedReadAllowed(read("mako:live-read", { kind: "original", token: crypto.randomUUID(), at: { kind: "live", index: 0 } }).data), false)
    assert.ok(sharedReadAllowed(read("mako:live-turn-media", []).data))
    assert.equal(read("mako:live-prompt", { text: "hi" }).success, false, "a message is never a read")
    assert.equal(read("mako:read-live-file", "/etc/passwd").success, false, "a file's bytes come from its artifact, never the device")
  })

  test("the owner's home folder reads as ~ in every path", () => {
    assert.equal(redactSharedText("/Users/someone/projects/app/src/main.ts"), "~/projects/app/src/main.ts")
    assert.equal(redactSharedText("cd /home/someone && ls"), "cd ~ && ls")
    assert.equal(redactSharedText('read "/Users/someone/.zshrc"'), 'read "~/.zshrc"')
    assert.equal(redactSharedText("C:\\Users\\someone\\code\\app"), "~\\code\\app")
    assert.equal(redactSharedText("file:///Users/someone/shot.png"), "file://~/shot.png")
    assert.equal(redactSharedText("see https://example.com/Users/someone"), "see https://example.com/Users/someone", "a URL's path isn't a folder")
  })

  test("whatever looks like a credential is masked; ordinary words aren't", () => {
    for (const secret of ["sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "ghp_abcdefghijklmnopqrstuvwxyz0123", "github_pat_11ABCDEFG0123456789_abcdefghijklmnop", "xoxb-1234567890-abcdefghij", "AKIAABCDEFGHIJKLMNOP", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"]) {
      assert.equal(redactSharedText(`token is ${secret} here`).includes(secret), false, secret)
    }
    assert.equal(redactSharedText("export GITHUB_TOKEN=abc123def456"), "export GITHUB_TOKEN=••••")
    assert.equal(redactSharedText('"DB_PASSWORD": "hunter22"'), '"DB_PASSWORD": "••••"')
    assert.equal(redactSharedText("API_KEY=${API_KEY}"), "API_KEY=${API_KEY}", "a reference to a variable isn't its value")
    assert.equal(redactSharedText("Authorization: Bearer abcdefghijklmnop.qrs"), "Authorization: Bearer ••••")
    assert.equal(redactSharedText("postgres://app:s3cret@db.example.com/app"), "postgres://app:••••@db.example.com/app")
    assert.equal(redactSharedText("The author: someone. The token count was 5."), "The author: someone. The token count was 5.")
  })

  test("a value is redacted at any depth, keys too, and a picture's bytes are left whole", () => {
    const png = `data:image/png;base64,${"iVBORw0KGgo/Users/someone".repeat(30)}`
    const value = { path: "/Users/someone/a.png", nested: [{ text: "GITHUB_TOKEN=abcdef123456" }], byPath: { "/Users/someone/b.png": 1 }, png, n: 3, ok: true, none: null }
    assert.deepEqual(sharedRedacted(value), { path: "~/a.png", nested: [{ text: "GITHUB_TOKEN=••••" }], byPath: { "~/b.png": 1 }, png, n: 3, ok: true, none: null })
  })

  test("a live update's line is redacted as text, its key order and escapes kept", () => {
    const line = JSON.stringify({ channel: "event", type: "live-batch", conversation: "c-1", payload: { text: "ran\n/Users/someone/app\tGITHUB_TOKEN=abcdef123456" } })
    const redacted = redactSharedJson(line)
    assert.deepEqual(Object.keys(JSON.parse(redacted)), ["channel", "type", "conversation", "payload"])
    assert.equal(JSON.parse(redacted).payload.text, "ran\n~/app\tGITHUB_TOKEN=••••")
  })

  test("a share's audience: anyone with the link, the people it names, or a team's, which isn't open yet", () => {
    assert.deepEqual(ShareStartSchema.parse({ conversation: "c-1" }), { conversation: "c-1" }, "no audience is the link's")
    const named = ShareAudienceSchema.parse({ kind: "emails", emails: ["Someone@Example.com"] })
    assert.deepEqual(named, { kind: "emails", emails: ["someone@example.com"] }, "an address is read as its lower case")
    assert.equal(ShareAudienceSchema.safeParse({ kind: "emails", emails: [] }).success, false, "named people are at least one")
    assert.equal(ShareAudienceSchema.safeParse({ kind: "emails", emails: ["not an address"] }).success, false)
    assert.ok(audienceOpen({ kind: "link" }) && audienceOpen(named))
    assert.equal(audienceOpen({ kind: "team" }), false, "a team's is in the type, refused until Teams")
    assert.equal(ShareListingSchema.parse({ token, url: `https://app.example.com/s/${token}`, conversation: "c-1", thread: "t-1", title: "x", harness: "codex", createdAt: new Date().toISOString(), later: 1 }).audience.kind, "link", "a listing without one is the link's, and a field added later is passed over")
  })

  test("the person's list and the viewer's Thread parse", () => {
    assert.ok(ShareListingSchema.safeParse({ token, url: `https://app.example.com/s/${token}`, conversation: "c-1", thread: "t-1", title: "Fix the login", harness: "codex", createdAt: new Date().toISOString() }).success)
    assert.ok(SharedThreadSchema.safeParse({ title: "Fix the login", harness: "codex", conversation: "c-1", createdAt: new Date().toISOString(), artifacts: [], asleep: false }).success)
  })
})

test("one output requires its receipt, named readers and an expiry", () => {
  const output = { series: "a".repeat(64), occurrence: "run", revision: 2, sha256: "b".repeat(64), bytes: 10, file: "report.html", name: "Report", at: 10 }
  const start = { output, audience: { kind: "emails", emails: ["reader@example.com"] }, expiresAt: "2030-01-01T00:00:00Z" }
  assert.deepEqual(ShareStartSchema.parse(start), start)
  for (const change of [{ conversation: "c" }, { audience: { kind: "link" } }, { expiresAt: undefined }, { output: { ...output, sha256: undefined } }]) {
    assert.equal(ShareStartSchema.safeParse({ ...start, ...change }).success, false)
  }
})
