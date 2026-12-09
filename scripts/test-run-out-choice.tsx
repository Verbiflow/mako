/** @jsxRuntime automatic */
/**
 * When a plan runs out mid-work (`docs/multiple-accounts.md`), with no window: the one two-way control, Ask me and
 * Wait for the reset, under Your models in Settings › Models on the desk (`RunOutRow`) and on the phone's Models page
 * (`ModelsGroup`); Ask me in effect until the person picks, a pick kept and put back if the host refuses it, the phone's
 * pick written to the account with the switch older builds read; and the line that offers the way back once the plan
 * reset ("Claude has room again", Back to Claude).
 */
import assert from "node:assert/strict"
import type { FinChoicesReading, RunOut } from "@mako/host/contracts/fin-tuning"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"

const bridge: Partial<MakoBridge> = {}
Object.defineProperty(globalThis, "window", { value: { mako: bridge }, configurable: true })
const { renderToStaticMarkup } = await import("react-dom/server")
const { RunOutRow } = await import("../src/components/settings/run-out")
const { chooseRunOut, finDefaultsStore } = await import("../src/state/fin-defaults")
const { ProducedNotice } = await import("../src/components/composer/composer-notices")
const { limitBackNotice } = await import("../src/components/composer/account-notice")
const { ModelsGroup } = await import("../src/web-client/models-settings")
const { webPreferencesStore } = await import("../src/web-client/account-preferences")
const { accountRunOut, RUN_OUT_TITLE, runOutPreferences, runOutWords } = await import("../src/lib/run-out-words")

function text(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1").trim()
}

// The desk: before Settings reads the Fin defaults there's nothing to choose from; with nothing chosen, as after an
// upgrade, Ask me is in effect until the person picks.
{
  const unread = renderToStaticMarkup(<RunOutRow />)
  assert.doesNotMatch(unread, /data-run-out="/, "unread, the row claims no choice")
  const unchosen: FinChoicesReading = { chosen: {}, used: {}, policy: { rules: [] }, onRunOut: "ask" }
  finDefaultsStore.set({ reading: unchosen })
  const row = renderToStaticMarkup(<RunOutRow />)
  assert.match(row, /data-run-out="ask"/)
  assert.match(text(row), /^When a model runs out.*Ask me.*Wait for the reset/)
  assert.equal(RUN_OUT_TITLE, "When a model runs out")
  // Ask me, picked: shown at once as the person's own choice, kept as the host answers.
  const sent: RunOut[] = []
  bridge.chooseRunOut = async (choice) => {
    sent.push(choice)
    return { ...unchosen, onRunOut: choice, onRunOutChosen: true }
  }
  await chooseRunOut("ask")
  assert.deepEqual(sent, ["ask"])
  assert.deepEqual([finDefaultsStore.get().reading?.onRunOut, finDefaultsStore.get().reading?.onRunOutChosen], ["ask", true])
  // A choice the host refuses is put back.
  bridge.chooseRunOut = async () => { throw new Error("The host is gone") }
  await assert.rejects(chooseRunOut("wait"))
  assert.equal(finDefaultsStore.get().reading?.onRunOut, "ask", "put back as it was")
}

// The phone: the same choice, written to the account, with the switch builds before the choice read turned off so
// they hold work too.
{
  assert.deepEqual(runOutPreferences("wait"), [["limits.onRunOut", "wait"], ["fins.moveOnLimit", false]])
  assert.deepEqual(runOutPreferences("ask"), [["limits.onRunOut", "ask"], ["fins.moveOnLimit", false]])
  assert.deepEqual(runOutPreferences("continue"), [["limits.onRunOut", "ask"], ["fins.moveOnLimit", false]], "an older build's continue is written as ask")
  assert.equal(accountRunOut({}, new Set(), undefined), "ask", "nothing held and no Mac: ask")
  assert.equal(accountRunOut({}, new Set(), { onRunOut: "wait" }), "wait", "nothing held: the Mac's reading")
  assert.equal(accountRunOut({ "limits.onRunOut": "wait", "fins.moveOnLimit": false }, new Set(["limits.onRunOut", "fins.moveOnLimit"]), { onRunOut: "ask" }), "wait", "the account's own choice stands over the Mac's")
  assert.equal(accountRunOut({ "fins.moveOnLimit": true }, new Set(["fins.moveOnLimit"])), "ask", "an older build's switch turned on reads as ask")
  // The page reads the account's choice from what it holds; what a press writes is `runOutPreferences`, above.
  const preferences = { set: async () => undefined }
  webPreferencesStore.set({ values: { "limits.onRunOut": "wait", "fins.moveOnLimit": false }, held: new Set(["limits.onRunOut", "fins.moveOnLimit"]), read: true })
  const page = renderToStaticMarkup(<ModelsGroup preferences={preferences} />)
  assert.match(page, /role="radiogroup" aria-label="When a model runs out" data-run-out="wait"/)
  assert.match(page, /role="radio" aria-checked="true"[^>]*><span[^>]*>Wait for the reset</)
  assert.ok(text(page).includes("Work waits quietly until the plan resets"), text(page))
  assert.equal(runOutWords("wait"), "Work waits quietly until the plan resets. One click still moves it to another account or harness.")
  assert.equal(runOutWords("continue"), runOutWords("ask"), "an older build's continue reads as ask")
}

// The way back: once the plan the Thread left has room, one line between turns offers it, and pressing it goes.
{
  let went = 0
  const line = renderToStaticMarkup(<ProducedNotice use={() => limitBackNotice({ label: "Claude", busy: false, go: () => { went += 1 } })} />)
  assert.match(line, /data-limit-back="Claude"/)
  assert.match(text(line), /Claude has room again.*Back to Claude/)
  const notice = limitBackNotice({ label: "Claude", busy: false, go: () => { went += 1 } })
  notice.actions?.[0]?.onClick?.()
  assert.equal(went, 1, "Back to Claude takes it back")
  assert.equal(limitBackNotice({ label: "Claude", busy: true, go: () => {} }).actions?.[0]?.disabled, true, "held while it goes")
}

console.log("Run out: Ask me until chosen, a choice kept or put back, the phone writes the account's, and the way back offered")
