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
