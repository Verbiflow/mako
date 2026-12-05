// Whether a cloud machine runs each harness is one declaration (`HarnessDefinition.cloud`), and every place that puts
// work in the cloud reads it: the contract and its words, a Thread's continue in the cloud, an automation's cloud run,
// the web client's and the phone's cloud start, and the desk's composer, whose Cloud choice says one quiet line and
// offers the switch that fixes it. Fins (`test-fins-cloud.ts`) and moves (`test-cloud-moves.ts`) read it too.
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { cloudAvailable, cloudMakoLacks, cloudStartRefusal, cloudUnavailableLine, harnessCloudRefusal, nearestCloudHarness, runsInCloud, type CloudStanding } from "@mako/host/contracts/cloud-placement"
import { harnessCloud as hostCloud } from "@mako/host/harnesses/harness-descriptors"
import { createHarnessHost, detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { planAutomationStart, type AutomationStartPorts } from "@mako/host/workspaces/automation-start"
import { continueRefusal, continueRefusalText } from "@mako/protocol/continues"
import { ListedSessionSchema, quietDevice, type ListedSession } from "@mako/protocol/thread-listing"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { harnessCloud } from "../src/dev/harness-cloud"
import { harnessDescriptors } from "../src/dev/harness-descriptors"
import { cloudBlockWords, cloudHarnessBlock } from "../src/state/cloud-harness"
import { CloudHarnessLine } from "../src/components/composer/cloud-start-line"
import { cloudCatalog } from "../src/web-client/start"
import type { HarnessDescriptor } from "../src/lib/types"
import { threadsStore } from "../src/state/thread-store"

const host = createHarnessHost(detachedHarnessContext(new NativeStores(false)))
const label = (harness: string) => harnessDescriptors.find((descriptor) => descriptor.provider === harness)?.displayName ?? harness

// Every harness declares it, and its contract reads the declaration: Cursor is the gap, named with why.
{
  const installed = host.harnesses.list()
  assert.ok(installed.length >= 7)
  for (const { provider, cloud, contract } of installed) {
    assert.ok(cloud.kind === "available" ? cloud.via.trim() && cloud.verified.trim() : cloud.reason.trim(), `${provider} says how or why`)
    assert.equal(contract.cloud.state === "implemented", cloud.kind === "available", `${provider}'s contract entry reads its declaration`)
    assert.deepEqual(hostCloud(host, provider), cloud, "the host's one lookup is the declaration")
    assert.equal(harnessCloud[provider]?.kind, cloud.kind, "the clients' generated table is the declaration too")
  }
  const cursor = hostCloud(host, "cursor")
  assert.equal(cursor.kind, "unavailable")
  assert.ok(cursor.kind === "unavailable" && cursor.lacks === "mako" && /Cursor's own service/.test(cursor.reason), "unproven, so Mako's gap, with why")
  assert.deepEqual(installed.filter((each) => each.cloud.kind === "available").map((each) => each.provider).sort(), ["antigravity", "claude", "codex", "devin", "grok", "opencode"])
  assert.equal(hostCloud(host, "nonesuch").kind, "unavailable", "a harness this Mako doesn't install never runs there")
  console.log("declarations: every harness says whether a cloud machine runs it; Cursor doesn't yet, with why")
}

// The words and the nearest harness, as every surface says them.
{
  const of = (harness: string): CloudStanding | undefined => harnessCloud[harness]
  assert.equal(nearestCloudHarness(["cursor", "codex", "claude"], of, "cursor"), "codex", "the person's order first")
  assert.equal(nearestCloudHarness(["cursor"], of, "cursor"), undefined)
  assert.equal(nearestCloudHarness(["cursor", "codex", "claude"], of, "cursor", (harness) => harness !== "codex"), "claude", "only one that fits")
  assert.ok(runsInCloud(cloudAvailable("a", "b")) && !runsInCloud(cloudMakoLacks("x")) && !runsInCloud(undefined))
  const lacks = cloudMakoLacks("Not proven.")
  assert.equal(cloudUnavailableLine("Cursor"), "Cursor can't run in the cloud yet")
  assert.equal(cloudStartRefusal("Cursor", lacks, "Claude Code"), "Cursor can't run in the cloud yet: Not proven. Choose Claude Code, or run it on this Mac.")
  assert.equal(cloudStartRefusal("Cursor", lacks, undefined), "Cursor can't run in the cloud yet: Not proven. Run it on this Mac.")
  assert.equal(harnessCloudRefusal("Cursor", lacks, { harness: "claude", label: "Claude Code" }), "Cursor can't run in the cloud yet: Not proven. Tell the person, and offer Claude Code in the cloud (harness: claude) or Cursor on this device (leave place out).")
  assert.equal(harnessCloudRefusal("Cursor", lacks, undefined), "Cursor can't run in the cloud yet: Not proven. Tell the person, and offer Cursor on this device (leave place out).")
  console.log("words: one line, why, and the nearest harness that runs there or a device; never a bare refusal")
}

// Continue in the cloud: a Thread with a Session on a harness a machine doesn't run continues only on its device.
{
  const device = "00000000-0000-4000-8000-0000000000d1"
  const row = (harness: string, session: string): ListedSession => ListedSessionSchema.parse({
    session, thread: "00000000-0000-4000-8000-0000000000a1", harness, state: "idle", runsOn: { kind: "device", deviceId: device },
    conversation: "00000000-0000-4000-8000-0000000000c1", nativeId: "n-1", folder: "/work/app", worktree: { branch: "mako/fix" },
    repository: { url: "https://github.com/acme/app", branch: "mako/fix" },
    createdAt: "2026-12-04T09:00:00.000Z", activityAt: "2026-12-04T09:30:00.000Z", listedAt: "2026-12-04T09:30:00.000Z", generation: 1,
  })
  const quiet = [quietDevice(device, "2026-12-04T10:00:00.000Z", true)]
  const runs = (harness: string) => runsInCloud(harnessCloud[harness])
  const codex = row("codex", "00000000-0000-4000-8000-0000000000e1")
  assert.equal(continueRefusal(codex, [codex], quiet, runs), undefined, "a Thread on a harness that runs there continues")
  const cursor = row("cursor", "00000000-0000-4000-8000-0000000000e2")
  assert.equal(continueRefusal(codex, [codex, cursor], quiet, runs), "harness", "a tab on Cursor keeps the whole Thread on its device")
  assert.equal(continueRefusal(codex, [codex, cursor], quiet), undefined, "a caller without the declarations (the gateway before it reads them) says nothing new")
  assert.equal(continueRefusalText("harness", "Studio"), "Its harness can't run in the cloud yet, so it continues only on Studio.")
  console.log("continue: a Thread with a Session on a harness a machine doesn't run continues only on its device")
}

// An automation's cloud run: a harness named that doesn't run there is refused with why; "first with room" passes it over.
{
  const ports = (harnesses: string[]): AutomationStartPorts => ({
    harnesses: () => harnesses,
    modes: () => [{ id: "edits", name: "Edits", access: "edits" }],
    profile: async (harness) => ({ id: harness, label: harness, available: true, transport: "sdk", models: [{ id: "m", label: "m", options: [] }] }),
    reading: () => ({ chosen: {}, used: {}, policy: { rules: [] }, onRunOut: "continue" }),
    label,
    cloud: (harness) => harnessCloud[harness] ?? cloudMakoLacks("unknown"),
  })
  const start = { cwd: "/w", title: "Nightly", conversationId: "c", requestId: "r", text: "Do it." }
  await assert.rejects(planAutomationStart(ports(["cursor", "claude"]), { ...start, start: { harness: "cursor", access: "edits" } }), /^Error: Cursor can't run in the cloud yet: .*Cursor's own service.* Name a harness that does for this automation, or run it on a device\.$/)
  assert.equal((await planAutomationStart(ports(["cursor", "claude"]), { ...start, start: { access: "edits" } })).harness, "claude", "first with room is one that runs there")
  const { cloud: _cloud, ...here } = ports(["cursor", "claude"])
  assert.equal((await planAutomationStart(here, { ...start, start: { harness: "cursor", access: "edits" } })).harness, "cursor", "on a device, Cursor runs as before")
  console.log("automations: a cloud run never starts on a harness a machine doesn't run, and says why when one is named")
}

// The web client and the phone: the cloud's harnesses, Cursor listed with why and the switch, never started there.
{
  const catalog = cloudCatalog(["claude", "codex", "cursor"], { harnesses: [], order: ["cursor", "claude", "codex"] })
  const cursor = catalog.harnesses.find((each) => each.harness === "cursor")
  assert.deepEqual([cursor?.available, cursor?.instead], [false, "claude"], "unavailable, offering the nearest in the person's order")
  assert.match(cursor?.error ?? "", /^Cursor can't run in the cloud yet: /)
  assert.ok(catalog.harnesses.filter((each) => each.harness !== "cursor").every((each) => each.available))
  console.log("web: a cloud start lists Cursor with why and offers the nearest harness, and never starts it there")
}

// The desk's composer: Cloud with Cursor chosen says one quiet line, its reason on hover, and the switch.
{
  const descriptors: HarnessDescriptor[] = harnessDescriptors.map((descriptor) => ({ ...descriptor, live: true }))
  threadsStore.set({ descriptors })
  const block = cloudHarnessBlock(descriptors, "cursor", ["cursor", "codex", "claude"], label)
  assert.deepEqual(block && { harness: block.harness, line: block.line, instead: block.instead }, { harness: "cursor", line: "Cursor can't run in the cloud yet", instead: "codex" })
  assert.equal(cloudHarnessBlock(descriptors, "claude", [], label), undefined, "nothing to say of one that runs there")
  assert.match(cloudBlockWords(block!, label), /^Cursor can't run in the cloud yet: .* Choose Codex, or run it on this Mac\.$/)
  const markup = renderToStaticMarkup(<CloudHarnessLine block={block!} />)
  assert.match(markup, /data-cloud-start="harness"/)
  assert.match(markup, />Cursor can&#x27;t run in the cloud yet</)
  assert.match(markup, /data-cloud-start-act="use"[^>]*>Use Codex</)
  const none = renderToStaticMarkup(<CloudHarnessLine block={{ harness: "cursor", line: "Cursor can't run in the cloud yet", reason: "Not proven." }} />)
  assert.match(none, /data-cloud-start-act="run-here"/, "with nothing that runs there, the way back to this Mac: never a dead end")
  console.log("composer: Cloud with Cursor says one quiet line with its reason and offers the nearest harness, or this Mac")
}

console.log("PASS: every cloud place reads the one declaration of whether a harness runs there")
