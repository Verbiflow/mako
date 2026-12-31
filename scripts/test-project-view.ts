import assert from "node:assert/strict"
import { test } from "node:test"
import { automationsPane, inboxView, inboxViewStore, pullsPane, standalonePage } from "../src/state/inbox-view"
import { parseRoute, routeHref } from "../src/web-client/route"

test("a project survives web navigation without putting its folder in the address", () => {
  const project = { kind: "project", anchor: "t-0000000000000001" } as const
  const address = routeHref(project, "/app/")
  assert.equal(address, "/app/project/t-0000000000000001")
  assert.deepEqual(parseRoute(address, "", "/app/"), project)
  assert.deepEqual(parseRoute("/app/project/", "", "/app/"), { kind: "list" })
})

test("opening a project supersedes a pending open and yields to every other page", () => {
  const project = { cwd: "/fixture/tools", name: "Tools" }
  for (const leave of [inboxView.open, automationsPane.open, pullsPane.open, inboxView.beginOpen]) {
    const pending = inboxView.pendingOpen()
    inboxView.project(project)
    const state = inboxViewStore.get()
    assert.equal(standalonePage(state), true)
    assert.equal(state.open || state.automations || state.pulls, false)
    assert.equal(inboxView.leaveFor(pending), false)
    assert.equal(inboxViewStore.get().project, project)
    leave()
    assert.equal(inboxViewStore.get().project, undefined)
  }
  assert.equal(standalonePage(inboxViewStore.get()), false)
})

test("a combined failure needs a passing retest of every member on the same base", async () => {
  const { projectBatches } = await import("../src/lib/project-batches")
  const base = "a".repeat(40)
  const batch = "00000000-0000-4000-8000-000000000001"
  const together = { base, batch, ids: ["a", "b"], result: "fail" as const }
  const a = { base, batch, ids: ["a"], result: "pass" as const }
  const b = { ...a, ids: ["b"] }
  assert.equal(projectBatches([together, a, b])[0]?.interaction, true)
  assert.equal(projectBatches([together, a, a])[0]?.interaction, false)
  assert.equal(projectBatches([together, a, { ...b, base: "b".repeat(40) }])[0]?.interaction, false)
  assert.equal(projectBatches([together, a, { ...b, result: "conflict" }])[0]?.interaction, false)
  assert.equal(projectBatches([together, a, { ...b, batch: "another" }]).length, 2)
})

test("the queue explains a split failure once and keeps every commit inside disclosures", async () => {
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { ProjectQueueView } = await import("../src/components/project/project-queue")
  const { splitQueue } = await import("../src/dev/mock-rail-worktrees")
  const queue = splitQueue("main", "Alpha blending", "Edge smoothing")
  assert.ok(queue)
  const page = renderToStaticMarkup(createElement(ProjectQueueView, { queue, stale: true }))
  assert.match(page, /Queue status may have changed/)
  assert.equal(page.match(/passed separately but failed together/g)?.length, 1)
  assert.match(page, /Review test results/)
  assert.doesNotMatch(page, /<details[^>]* open/)
  assert.match(page, /Copy commit/)
  const summary = page.replace(/<details.*?<\/details>/gs, "")
  assert.match(summary, /Alpha blending and Edge smoothing/)
  assert.doesNotMatch(summary, /Copy commit|[0-9a-f]{8}/)
})

test("structured evidence links only a current project member at the cited revision", async () => {
  const { projectSource } = await import("../src/lib/project-source")
  const thread = "e93c80dc-ce7f-4ef6-a3d7-de8cc908d6a2"
  const members = new Map([[thread, "Render edges"]])
  const revision = "a".repeat(64)
  const pointer = { kind: "evidence", thread, project: "b".repeat(64), revision, artifact: "64de7c82-be14-46c0-96fd-fa96952bcc61" }
  const source = JSON.stringify(pointer)
  assert.deepEqual(projectSource(source, revision, members), { label: "Thread excerpt", thread })
  assert.equal(projectSource(source, revision, new Map()).thread, undefined)
  assert.equal(projectSource(source, "c".repeat(64), members).thread, undefined)
  for (const invalid of ["{", JSON.stringify({ ...pointer, project: "other" }), JSON.stringify({ ...pointer, kind: "decision" })]) {
    assert.deepEqual(projectSource(invalid, revision, members), { label: "Source unavailable" })
  }
  assert.equal(projectSource("Test output", revision, members).label, "Test output")
})

test("shared queue results name the change without exposing a batch identifier", async () => {
  const { projectSource } = await import("../src/lib/project-source")
  const batch = "e93c80dc-ce7f-4ef6-a3d7-de8cc908d6a2"
  const read = (name: string) => projectSource(`queue/release%2Fnext/${batch}/${name}`, "a".repeat(40), new Map())
  assert.deepEqual(read("Alpha%20blending"), { label: "Alpha blending · release/next", queue: true })
  assert.equal(read("%").label, "Source unavailable")
})

test("project details keeps failed runs out of requests and shows recent failures first", async () => {
  const { createElement } = await import("react")
  const { renderToStaticMarkup } = await import("react-dom/server")
  const { ProjectView } = await import("../src/components/project/project-view")
  const title = "Compare the latest build with the previous release across every supported device"
  const page = renderToStaticMarkup(createElement(ProjectView, {
    name: "Tools", onThread() {}, onBack() {}, onNew() {},
    work: [
      ...[1, 2, 3, 4].map(day => ({
        id: String(day), title: `Run ${day}`, status: "failed" as const, failure: "Missing fixture", activityAt: Date.UTC(2025, 1, day),
      })),
      { id: "active", title, status: "working", fin: true },
      { id: "ask", title: "Release", status: "waiting", request: "Which platform?" },
    ],
  }))
  assert.match(page, /Needs you.*Which platform\?.*In progress.*Fin · Working.*Failed runs.*Run 4.*Missing fixture.*Run 3.*Run 2.*Show 1 more/s)
  assert.ok(page.includes(title))
  assert.doesNotMatch(page, /Run 1/)
})
