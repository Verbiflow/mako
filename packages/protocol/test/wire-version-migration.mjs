import assert from "node:assert/strict"
import { describe, test } from "node:test"
import * as migrationForms from "../dist/live-form.js"
import { BorrowPushSchema } from "../dist/borrow.js"
import { SESSION_ORDER_VERSION, ADVERTISE_LINK_VERSION, LEND_LINK_VERSION, QUIET_PROJECT_LINK_VERSION, QUIET_OTHERS_LINK_VERSION, EPHEMERAL_LIVE_VERSION, PASSING_THREAD_VERSION, THREAD_MARKS_VERSION, TREE_NOTICES_LINK_VERSION, APEX_LISTED_VERSION, PROJECTLESS_BORROWER_LINK_VERSION, GRANTS_PUSH_LINK_VERSION, APEX_DESCRIPTION_VERSION, APEX_MAIL_LINK_VERSION, APEX_TREE_MOVE_LINK_VERSION, APEX_CLOUD_CONTROL_LINK_VERSION, DEVICE_CONTROL_LINK_VERSION, LOST_TURN_LINK_VERSION, DISPLAY_REVISION_VERSION, PROJECT_IDENTITY_VERSION, PORT_SOCKET_LINK_VERSION, CLOUD_PLACE_LINK_VERSION, lendableAt, pushableAt, LINK_VERSION, PROTOCOL_VERSION, SUPPORTED_VERSIONS, negotiate, decodeRuntimeFrame, encodeRuntimeFrame, WireError, serveRuntime } from "../dist/index.js"
import { ReportedSessionSchema, ListedSessionSchema, LISTED_PLAN_CHARS, newerApex, rowsForLink, sameListed } from "../dist/thread-listing.js"
import { createFakeGateway } from "../dist/fake-gateway.js"
describe("Session order and borrowing version migration", () => {
  const row = { session: "00000000-0000-4000-8000-000000000001", thread: "00000000-0000-4000-8000-000000000002", conversation: "wire-migration", harness: "codex", state: "idle", createdAt: "2026-11-09T00:00:00.000Z", activityAt: "2026-11-09T00:00:00.000Z", generation: 1, order: 0 }
  test("landed Session order keeps 22; advertisements and lending each have their own later gate", () => {
    assert.equal(SESSION_ORDER_VERSION, 22)
    assert.equal(ADVERTISE_LINK_VERSION, 23)
    assert.equal(LEND_LINK_VERSION, 24)
    assert.equal(QUIET_PROJECT_LINK_VERSION, 25)
    assert.equal(QUIET_OTHERS_LINK_VERSION, 26)
    assert.equal(EPHEMERAL_LIVE_VERSION, 27)
    assert.equal(PASSING_THREAD_VERSION, 28)
    assert.equal(THREAD_MARKS_VERSION, 29)
    assert.equal(TREE_NOTICES_LINK_VERSION, 30)
    assert.equal(APEX_LISTED_VERSION, 31)
    assert.equal(PROJECTLESS_BORROWER_LINK_VERSION, 32)
    assert.equal(GRANTS_PUSH_LINK_VERSION, 33)
    assert.equal(APEX_DESCRIPTION_VERSION, 34)
    assert.equal(APEX_MAIL_LINK_VERSION, 35)
    assert.equal(APEX_TREE_MOVE_LINK_VERSION, 36)
    assert.equal(APEX_CLOUD_CONTROL_LINK_VERSION, 37)
    assert.equal(DEVICE_CONTROL_LINK_VERSION, 38)
    assert.equal(LOST_TURN_LINK_VERSION, 39)
    assert.equal(DISPLAY_REVISION_VERSION, 42)
    assert.equal(PROJECT_IDENTITY_VERSION, 43)
    assert.equal(PORT_SOCKET_LINK_VERSION, 44)
    assert.equal(migrationForms.BASE_PATCH_LIVE_VERSION, 45)
    assert.equal(CLOUD_PLACE_LINK_VERSION, 47)
    assert.equal(LINK_VERSION, 48)
    assert.equal(PROTOCOL_VERSION, 1)
    assert.equal(SUPPORTED_VERSIONS.min, 1)
    for (const maximum of [20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48]) assert.equal(negotiate(SUPPORTED_VERSIONS, { min: 1, max: maximum }), maximum)
  })
  test("only links that understand an explicit Done carry its request", () => {
    const doneRequest = "08b4ed15-f523-4aaf-a35b-2da29aa110b1"
    const marked = { ...row, workStatus: "done", doneRequest }
    assert.equal(ReportedSessionSchema.parse(marked).doneRequest, doneRequest)
    assert.equal(rowsForLink([marked], 46)[0].doneRequest, doneRequest)
    assert.equal(rowsForLink([marked], 45)[0].doneRequest, undefined)
    assert.equal(rowsForLink([marked], 45)[0].workStatus, "done")
  })
  test("a project's identity reaches only a link that knows it, and the row stands without it on one that doesn't", () => {
    const named = { ...row, project: { folder: "/Users/someone/shop", identity: "github.com/acme/shop" } }
    for (const version of [12, 41, 42, 43]) {
      const listed = rowsForLink([named], version)
      const sent = decodeRuntimeFrame(encodeRuntimeFrame({ type: "sessions", report: { listed, gone: [] } }))
      assert.equal(sent.report.listed[0].project?.identity, version >= PROJECT_IDENTITY_VERSION ? "github.com/acme/shop" : undefined)
      assert.equal(sent.report.listed[0].project?.folder, "/Users/someone/shop")
    }
    assert.equal(sameListed(named, { ...named, project: { folder: "/Users/someone/shop" } }), false, "a row that learns its identity is listed again")
  })
  test("a journal revision changes the listing at the same activity time only on a supporting link", () => {
    const edited = { ...row, displayRevision: 7 }
    for (const version of [5, 30, 31, 34, 41, 42]) {
      const listed = rowsForLink([edited], version)
      const sent = decodeRuntimeFrame(encodeRuntimeFrame({ type: "sessions", report: { listed, gone: [] } }))
      assert.equal(Object.hasOwn(sent.report.listed[0], "displayRevision"), version >= DISPLAY_REVISION_VERSION)
    }
    const first = { ...edited, listedAt: row.activityAt, runsOn: { kind: "device", deviceId: row.thread } }
    assert.equal(sameListed(first, { ...first, displayRevision: 8 }), false)
    assert.equal(sameListed(first, { ...first, listedAt: new Date().toISOString() }), true)
    assert.equal(ReportedSessionSchema.safeParse({ ...edited, displayRevision: -1 }).success, false)
  })
  test("order survives strict row, report and wire parsing from 22, and is stripped before 22 without mutating the owner", () => {
    for (const version of [20, 21, 22, 23, 24]) {
      const rows = rowsForLink([row], version)
      assert.equal(Object.hasOwn(rows[0], "order"), version >= 22)
      assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "sessions", report: { listed: rows, gone: [] } })).report.listed, rows)
    }
    assert.equal(row.order, 0)
    assert.equal(ReportedSessionSchema.parse(row).order, 0)
  })
  test("Thread marks survive strict parsing from 29, and are stripped before 29 without mutating the owner", () => {
    const marked = { ...row, workStatus: "in-review", workStatusAt: 1_700_000_000_000, markedUnread: true }
    assert.deepEqual(ReportedSessionSchema.parse(marked), marked)
    for (const version of [22, 28, 29]) {
      const [sent] = rowsForLink([marked], version)
      for (const field of ["workStatus", "workStatusAt", "markedUnread"]) assert.equal(Object.hasOwn(sent, field), version >= 29, `${field} at ${version}`)
      assert.equal(Object.hasOwn(sent, "order"), true)
      assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "sessions", report: { listed: [sent], gone: [] } })).report.listed, [sent])
    }
    assert.equal(marked.workStatus, "in-review")
    for (const workStatus of ["blocked", "", 3]) assert.equal(ReportedSessionSchema.safeParse({ ...row, workStatus }).success, false)
    assert.equal(ReportedSessionSchema.safeParse({ ...row, markedUnread: false }).success, false)
    const listed = { ...row, runsOn: { kind: "device", deviceId: "00000000-0000-4000-8000-000000000003" }, listedAt: row.createdAt }
    assert.equal(sameListed(listed, { ...listed, workStatus: "done" }), false)
    assert.equal(sameListed(listed, { ...listed, markedUnread: true }), false)
  })
  test("a deliberate Apex survives strict parsing from 31, is stripped before 31 without mutating the owner, and the newer of two is kept", () => {
    const apex = { name: "Release", purpose: "Ships 6.2", seenAt: 1_700_000_000_000, plan: "## Now\n- [ ] Cut the branch\n## Waiting on you\n- [ ] Approve the notes\n", at: 1_700_000_100_000 }
    const listedApex = { ...row, workStatus: "in-progress", apex }
    assert.deepEqual(ReportedSessionSchema.parse(listedApex), listedApex)
    for (const version of [29, 30, 31]) {
      const [sent] = rowsForLink([listedApex], version)
      assert.equal(Object.hasOwn(sent, "apex"), version >= 31, `apex at ${version}`)
      assert.equal(sent.workStatus, "in-progress", `what 29 knows stays at ${version}`)
      assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "sessions", report: { listed: [sent], gone: [] } })).report.listed, [sent])
    }
    assert.deepEqual(listedApex.apex, apex)
    assert.equal(ReportedSessionSchema.safeParse({ ...row, apex: { ...apex, plan: "x".repeat(LISTED_PLAN_CHARS + 1) } }).success, false, "a row carries at most LISTED_PLAN_CHARS of a plan")
    assert.equal(ReportedSessionSchema.safeParse({ ...row, apex: { ...apex, rules: "the Apex's own rules" } }).success, false, "its rules stay with its owner")
    assert.equal(ReportedSessionSchema.safeParse({ ...row, apex: { ...apex, at: undefined } }).success, false, "it says when it changed")
    const listed = { ...row, runsOn: { kind: "device", deviceId: "00000000-0000-4000-8000-000000000003" }, listedAt: row.createdAt, apex }
    assert.equal(sameListed(listed, { ...listed, apex: { ...apex } }), true)
    assert.equal(sameListed(listed, { ...listed, apex: { ...apex, plan: `${apex.plan}- [ ] One more\n`, at: apex.at + 1 } }), false, "a plan that moved is news")
    assert.equal(sameListed(listed, { ...listed, apex: undefined }), false, "and so is a Thread that's no longer an Apex")
    const newer = ListedSessionSchema.parse({ ...listed, apex: { ...apex, at: "later" } })
    assert.equal(newer.apex, undefined, "an Apex said in a way this build can't read is passed over")
    assert.equal(newer.session, row.session, "and the row is read all the same")
    const later = { ...apex, plan: "## Now\n- [x] Cut the branch\n", at: apex.at + 5 }
    assert.equal(newerApex(later, apex), later, "one that arrives late never replaces what came after it")
    assert.equal(newerApex(apex, later), later)
    assert.equal(newerApex(apex, undefined), undefined, "a report saying none takes it off")
    assert.equal(newerApex(undefined, apex), apex)
  })
  test("a listed Apex's whole description goes from 34; before it the Apex goes with its line alone, the owner's row untouched", () => {
    const apex = { name: "Mobile", purpose: "The iOS and Android apps", description: "The iOS and Android apps\nCovers: apps/mobile.\nNot: the API (Backend).", at: 1_700_000_100_000 }
    const described = { ...row, apex }
    assert.deepEqual(ReportedSessionSchema.parse(described), described)
    assert.deepEqual(rowsForLink([described], APEX_DESCRIPTION_VERSION)[0].apex, apex)
    const [older] = rowsForLink([described], APEX_DESCRIPTION_VERSION - 1)
    assert.deepEqual(older.apex, { name: "Mobile", purpose: "The iOS and Android apps", at: apex.at })
    assert.deepEqual(decodeRuntimeFrame(encodeRuntimeFrame({ type: "sessions", report: { listed: [older], gone: [] } })).report.listed, [older])
    assert.equal(described.apex.description, apex.description, "the owner's row keeps it")
    assert.equal(ReportedSessionSchema.safeParse({ ...row, apex: { ...apex, description: "x".repeat(742) } }).success, false, "at most 741 characters")
  })
  test("wire schemas keep refusing unknown fields, invalid order and unknown frames", () => {
    for (const order of [-1, 1.5, 100001, "0", null]) assert.equal(ReportedSessionSchema.safeParse({ ...row, order }).success, false)
    for (const extra of [{ unknown: true }, { token: "not-a-credential" }]) assert.equal(ReportedSessionSchema.safeParse({ ...row, ...extra }).success, false)
    assert.throws(() => decodeRuntimeFrame(JSON.stringify({ type: "sessions", report: { listed: [{ ...row, unknown: true }], gone: [] } })), WireError)
    assert.throws(() => decodeRuntimeFrame(JSON.stringify({ type: "future-unknown-frame" })), WireError)
  })
  test("a changed owner order is a changed listed row", () => {
    const listed = { ...row, runsOn: { kind: "device", deviceId: "00000000-0000-4000-8000-000000000003" }, listedAt: row.createdAt }
    assert.equal(sameListed(listed, { ...listed }), true)
    assert.equal(sameListed(listed, { ...listed, order: 1 }), false)
    assert.equal(sameListed({ ...listed, order: undefined }, listed), false)
  })
  test("older row filtering preserves the existing Fin, capture and report gates", () => {
    const rich = { ...row, fins: [{ thread: "00000000-0000-4000-8000-000000000004", name: "fin", harness: "codex", state: { kind: "queued", reason: "place-full", ahead: 2 }, startedAt: row.createdAt }], waitingFor: "approval", waitingOn: "Approve: test" }
    assert.deepEqual(rowsForLink([rich], 21)[0].fins, rich.fins)
    assert.deepEqual(rowsForLink([rich], 20)[0].fins, rich.fins)
    assert.equal(rowsForLink([rich], 18)[0].fins, undefined)
    assert.equal(rowsForLink([rich], 9)[0].waitingFor, undefined)
    assert.equal(rowsForLink([{ ...row, capture: "terminal" }], 5).length, 0)
  })
  test("window roster and page patch forms survive, and the gateway's link carries them from link version 45", () => {
    assert.equal(migrationForms.ROSTER_LIVE_FORM, 3)
    assert.equal(migrationForms.BASE_PATCH_LIVE_FORM, 4)
    assert.equal(migrationForms.WINDOW_LIVE_FORM, 5)
    assert.equal(migrationForms.LIVE_FORM, 5)
    assert.equal(migrationForms.saidLiveForm("3"), 3, "a window or host from before page patches keeps reading rosters")
    assert.equal(migrationForms.saidLiveForm("4"), 4)
    assert.equal(migrationForms.saidLiveForm("9"), 5, "a newer reader reads the newest form this build writes")
    assert.equal(migrationForms.saidLiveForm("2"), 2, "a client of the gateway from before page patches")
    assert.equal(migrationForms.saidLiveForm(null), 1)
    assert.equal(migrationForms.declaredLiveForm(new URL("https://example.invalid?live=4")), 4)
    assert.equal(migrationForms.linkLiveForm(4, 44), 2, "a runtime on link version 44 is never told a form its gateway frames refuse")
    assert.equal(migrationForms.linkLiveForm(4, 45), 4)
    assert.equal(migrationForms.readsLiveForm(3, 2), true)
  })
  test("listed readers still strip future fields while keeping the known owner order", () => {
    const listed = { ...row, runsOn: { kind: "device", deviceId: "00000000-0000-4000-8000-000000000003" }, listedAt: row.createdAt }
    const read = ListedSessionSchema.parse({ ...listed, futureField: true })
    assert.equal(Object.hasOwn(read, "futureField"), false)
    assert.equal(read.order, 0)
  })
  test("this build's runtime keeps working with a link-28 gateway: it enrolls at 28 and its rows carry no Thread marks", async () => {
    // A gateway that speaks up to 28 (production's, until it takes 29) and reads rows as 28 knew them, strictly.
    const Row28 = ReportedSessionSchema.omit({ workStatus: true, workStatusAt: true, markedUnread: true }).strict()
    const marked = { ...row, workStatus: "done", workStatusAt: 1_700_000_000_000, markedUnread: true }
    for (const gatewayMax of [28, 29]) {
      const gateway = createFakeGateway({ versions: { min: 1, max: gatewayMax } })
      try {
        const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: `marks-${gatewayMax}`, build: "wire-migration", versions: SUPPORTED_VERSIONS, handle: async () => assert.fail("no operation expected") })
        try {
          assert.equal(runtime.version, gatewayMax, "this build settles on what the gateway speaks")
          assert.equal(runtime.sessions({ listed: rowsForLink([marked], runtime.version), gone: [] }), true)
          await new Promise((resolve) => setImmediate(resolve))
          const [sent] = gateway.reports(`marks-${gatewayMax}`).at(-1).listed
          if (gatewayMax === 28) {
            assert.equal(Row28.safeParse(sent).success, true, "a link-28 gateway takes the row")
            assert.equal(Object.hasOwn(sent, "workStatus") || Object.hasOwn(sent, "markedUnread"), false, "the marks stay on the Mac")
          } else assert.deepEqual([sent.workStatus, sent.markedUnread], ["done", true], "a link-29 gateway hears them")
        } finally { runtime.close(); await runtime.done }
      } finally { await gateway.close() }
    }
    // A row from a link-28 owner (no marks) is a whole row to every reader.
    assert.equal(ReportedSessionSchema.safeParse(row).success, true)
  })
  test("actual runtime senders and the gateway lending path honor 21/22/23/24 separately", async () => {
    const gateway = createFakeGateway()
    try {
      for (const version of [21, 22, 23, 24]) {
        const heard = []
        const runtime = await serveRuntime(await gateway.connectRuntime(), { runtimeId: `v${version}`, build: "wire-migration", versions: { min: 1, max: version }, lending: { asked: () => heard.push("asked"), lent: () => heard.push("lent"), ended: () => heard.push("ended") }, handle: async () => assert.fail("no operation expected") })
        try {
          assert.equal(runtime.version, version)
          assert.equal(runtime.advertise({ capabilities: [], slots: { used: 0, of: 1 }, at: 1 }), version >= 23)
          assert.equal(runtime.beat("lease"), version >= 24)
          assert.equal(gateway.lend(`v${version}`, { type: "lent-ended", lease: "lease", why: "revoked" }), version >= 24)
          await new Promise(resolve => setImmediate(resolve))
          assert.equal(gateway.advertisements(`v${version}`).length, version >= 23 ? 1 : 0)
          assert.equal(gateway.beats(`v${version}`).length, version >= 24 ? 1 : 0)
          assert.deepEqual(heard, version >= 24 ? ["ended"] : [])
        } finally { runtime.close(); await runtime.done }
      }
    } finally { await gateway.close() }
  })
})

test("a lending frame naming a Thread in no project goes only to a link that reads one", () => {
  const borrower = { account: "acct", thread: "t-1", place: { kind: "machine", machine: "m1" } }
  const ask = { type: "source-ask", ask: { borrower } }
  const lent = { type: "lent", lease: { borrower } }
  for (const frame of [ask, lent]) {
    assert.equal(lendableAt(PROJECTLESS_BORROWER_LINK_VERSION - 1, frame), false)
    assert.equal(lendableAt(PROJECTLESS_BORROWER_LINK_VERSION, frame), true)
  }
  assert.equal(lendableAt(PROJECTLESS_BORROWER_LINK_VERSION - 1, { type: "lent", lease: { borrower: { ...borrower, repository: "acme/web" } } }), true)
  assert.equal(lendableAt(PROJECTLESS_BORROWER_LINK_VERSION - 1, { type: "lent-ended" }), true)
})

test("a push that a Thread's grants changed goes only to a link that reads one; every other push goes as before", () => {
  assert.deepEqual(BorrowPushSchema.parse({ push: "grants" }), { push: "grants" })
  assert.equal(pushableAt(GRANTS_PUSH_LINK_VERSION - 1, { push: "grants" }), false)
  assert.equal(pushableAt(GRANTS_PUSH_LINK_VERSION, { push: "grants" }), true)
  assert.equal(pushableAt(GRANTS_PUSH_LINK_VERSION - 1, { push: "ended" }), true)
})
