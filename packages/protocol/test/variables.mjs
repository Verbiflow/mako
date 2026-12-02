import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { emptyBroker, step } from "../dist/borrow.js"
import {
  REDACT_MIN_CHARS,
  VARIABLE_GRANT_LEVEL,
  VARIABLE_SCOPES,
  VariableListingSchema,
  VariablePutSchema,
  VariablesAnswerSchema,
  hiddenValue,
  redactValues,
  variableNameProblem,
  variableValueProblem,
  variablesInEffect,
} from "../dist/variables.js"

const ACCOUNT = "acct-a"
const REPOSITORY = "acme/api"
const THREAD = "t-1"
const machine = { account: ACCOUNT, repository: REPOSITORY, thread: THREAD, place: { kind: "machine", machine: "m-1" } }
const at = 1_700_000_000_000

/** A variable's grant as the gateway gives it: `env`, the vault's, a copy, secret, at the scope's level. */
function variableGrant(scope, name, version = 1) {
  const level = VARIABLE_GRANT_LEVEL[scope]
  const grantScope = level === "thread" ? { level, account: ACCOUNT, thread: THREAD } : level === "project" ? { level, account: ACCOUNT, repository: REPOSITORY } : { level, account: ACCOUNT }
  return {
    id: `var-${scope}-${name}`,
    resource: { kind: "env", ref: name },
    source: { kind: "vault" },
    scope: grantScope,
    mode: "copy",
    access: "read",
    lifetime: { until: "revoked" },
    ask: "never",
    secret: true,
    label: name,
    grantedBy: { kind: "person", account: ACCOUNT, device: "mac" },
    grantedAt: at,
    version,
  }
}

let ids = 0
/** Borrows `name` for the machine's Thread; answers the grant whose lease it got. */
function borrow(state, name) {
  ids += 1
  const result = step(state, {
    type: "borrow",
    need: { kind: "env", ref: name, for: machine, why: "the Thread reads it", correlationId: `c-${ids}` },
    at: at + ids,
    lease: `lease-${ids}`,
    ask: `ask-${ids}`,
    content: { version: "a".repeat(64), size: 8 },
  })
  return { state: result.state, grant: result.answer?.lease?.grant, refused: result.answer?.refusal?.refused }
}

function given(state, grant) {
  const result = step(state, { type: "grant", grant, at })
  assert.equal(result.rejected, undefined, result.rejected)
  return result.state
}

describe("variables: precedence", () => {
  test("a Thread's value wins over the project's, and the project's over the person's", () => {
    let state = emptyBroker(ACCOUNT)
    for (const scope of ["personal", "project", "thread"]) state = given(state, variableGrant(scope, "API_URL"))
    assert.equal(borrow(state, "API_URL").grant, "var-thread-API_URL")
    const withoutThread = step(state, { type: "revoke", grant: "var-thread-API_URL", by: { kind: "person", account: ACCOUNT }, at }).state
    assert.equal(borrow(withoutThread, "API_URL").grant, "var-project-API_URL")
    const personalOnly = step(withoutThread, { type: "revoke", grant: "var-project-API_URL", by: { kind: "person", account: ACCOUNT }, at }).state
    assert.equal(borrow(personalOnly, "API_URL").grant, "var-personal-API_URL")
  })

  test("the order they were given in doesn't change which wins", () => {
    for (const order of [["thread", "project", "personal"], ["project", "personal", "thread"], ["personal", "thread", "project"]]) {
      let state = emptyBroker(ACCOUNT)
      for (const scope of order) state = given(state, variableGrant(scope, "TOKEN"))
      assert.equal(borrow(state, "TOKEN").grant, "var-thread-TOKEN", order.join(" then "))
    }
  })

  test("a project's variable doesn't reach another project's Thread; a personal one does", () => {
    let state = emptyBroker(ACCOUNT)
    state = given(state, variableGrant("project", "ONLY_API"))
    state = given(state, variableGrant("personal", "EVERYWHERE"))
    const other = { ...machine, repository: "acme/web", thread: "t-2" }
    const ask = (name) => step(state, { type: "borrow", need: { kind: "env", ref: name, for: other, why: "x", correlationId: `o-${name}` }, at, lease: `l-${name}`, ask: `a-${name}`, content: { version: "b".repeat(64), size: 1 } }).answer
    assert.equal(ask("ONLY_API").refusal?.refused, "out-of-scope")
    assert.equal(ask("EVERYWHERE").lease?.grant, "var-personal-EVERYWHERE")
  })

  test("variablesInEffect keeps the narrowest scope of each name", () => {
    const rows = [
      { name: "A", scope: "personal" },
      { name: "A", scope: "thread" },
      { name: "A", scope: "project" },
      { name: "B", scope: "personal" },
      { name: "C", scope: "project" },
      { name: "C", scope: "personal" },
    ]
    const effect = variablesInEffect(rows)
    assert.deepEqual(Object.fromEntries([...effect].map(([name, row]) => [name, row.scope])), { A: "thread", B: "personal", C: "project" })
  })
})

describe("variables: names and values", () => {
  test("names a shell exports, never the shell's own or Mako's", () => {
    for (const name of ["API_URL", "_x", "a1"]) assert.equal(variableNameProblem(name), undefined, name)
    for (const name of ["1A", "A-B", "", "A".repeat(65), "PATH", "HOME", "BASH_ENV", "LD_PRELOAD", "MAKO_THREAD_ID", "MAKO_ANY", "GIT_AUTHOR_EMAIL"])
      assert.ok(variableNameProblem(name), name)
  })

  test("values are one line, not empty, at most 4096 characters", () => {
    assert.equal(variableValueProblem("postgres://x"), undefined)
    assert.ok(variableValueProblem(""))
    assert.ok(variableValueProblem("a\nb"))
    assert.ok(variableValueProblem("a\0b"))
    assert.ok(variableValueProblem("x".repeat(4097)))
    assert.equal(variableValueProblem("x".repeat(4096)), undefined)
  })

  test("a write names its project or Thread", () => {
    assert.ok(VariablePutSchema.safeParse({ name: "A", scope: "project", value: "v" }).error)
    assert.ok(VariablePutSchema.safeParse({ name: "A", scope: "thread", value: "v" }).error)
    assert.ok(VariablePutSchema.safeParse({ name: "A", scope: "personal", value: "v" }).success)
    assert.ok(VariablePutSchema.safeParse({ name: "A", scope: "personal", value: "v", extra: 1 }).error)
  })
})

describe("variables: no value is ever read back", () => {
  test("a listing has no field that could hold a value", () => {
    const listing = { name: "A", scope: "project", updatedAt: at, updatedBy: { kind: "device", name: "Mac" }, reach: { threads: 1, current: 1 } }
    assert.ok(VariableListingSchema.safeParse(listing).success)
    for (const field of ["value", "values", "secret", "data"]) assert.ok(VariableListingSchema.safeParse({ ...listing, [field]: "s3cret-value" }).error, field)
    assert.ok(VariablesAnswerSchema.safeParse({ variables: [{ ...listing, value: "s3cret-value" }] }).error)
  })

  test("every scope has a borrowing level", () => {
    for (const scope of VARIABLE_SCOPES) assert.ok(VARIABLE_GRANT_LEVEL[scope])
  })
})

describe("variables: redaction", () => {
  const values = [
    { name: "DATABASE_URL", value: "postgres://user:hunter22@db.internal/app" },
    { name: "DB_PASSWORD", value: "hunter22" },
    { name: "SHORT", value: "abc" },
  ]

  test("a value in text reads as its name, the longest first", () => {
    const text = "connecting to postgres://user:hunter22@db.internal/app with hunter22"
    assert.equal(redactValues(text, values), `connecting to ${hiddenValue("DATABASE_URL")} with ${hiddenValue("DB_PASSWORD")}`)
  })

  test("every occurrence, and nothing else", () => {
    assert.equal(redactValues("hunter22hunter22 ok", values), `${hiddenValue("DB_PASSWORD")}${hiddenValue("DB_PASSWORD")} ok`)
    assert.equal(redactValues("nothing here", values), "nothing here")
  })

  test(`a value under ${REDACT_MIN_CHARS} characters stays: it would cut ordinary words`, () => {
    assert.equal(redactValues("abc is fine", values), "abc is fine")
  })
})
