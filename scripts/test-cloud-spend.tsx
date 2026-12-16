import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import { CLOUD_SPEND_DEFAULT_CENTS, CLOUD_SPEND_MAX_CENTS, type FinChoicesReading } from "@mako/host/contracts/fin-tuning"
import { FinLimit } from "@/components/settings/fins-section"
import { TooltipProvider } from "@/components/ui/tooltip"
import { applyCloudSpend, setCloudSpend, spendCents, spendDollars, spendToSave } from "@/state/cloud-spend"
import { finDefaultsStore, loadFinDefaults } from "@/state/fin-defaults"

/**
 * Settings › Models' "Cloud spend a day": the person's ceiling on the cloud's daily spend, which the account holds its
 * default plan's starts to (mako-backend's `identity/default-plan.ts`). $20 until they set one; a new number is kept as
 * they leave the field or press Return, as the `cloud.dailySpendCents` preference that follows their account, and the
 * Cloud row reads it back; a number that isn't one is marked and never kept, and Escape puts back what's kept.
 */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim()
const reading = (cloud: FinChoicesReading["cloud"]): FinChoicesReading => ({ chosen: {}, used: {}, policy: { rules: [] }, onRunOut: "ask", ceiling: 64, limit: 4, cloud })
const limits = () => renderToStaticMarkup(<TooltipProvider><FinLimit /></TooltipProvider>)
const field = (html: string) => /<input[^>]*data-cloud-spend[^>]*>/.exec(html)?.[0] ?? ""

// The field as it reads: $20 until the person sets one, what they kept in dollars, and the Cloud row from the account's plan.
finDefaultsStore.set({ reading: reading({ atOnce: 8, dailySpendCents: 2_000 }) })
let html = limits()
assert.equal(CLOUD_SPEND_DEFAULT_CENTS, 2_000)
assert.match(field(html), /value="20"/, "Mako's $20 until the person sets one")
assert.match(text(html), /Cloud spend a day Your ceiling for Fins, automations and API runs there, each UTC day \$/)
assert.match(text(html), /Cloud A machine per Fin, so your plan and daily spend ceiling set it 8 at once · \$20\.00 a day/)
applyCloudSpend(3_550)
finDefaultsStore.set({ reading: reading({ atOnce: 8, dailySpendCents: 3_550 }) })
html = limits()
assert.match(field(html), /value="35\.50"/, "shown as kept")
assert.match(text(html), /8 at once · \$35\.50 a day/, "the account's plan reads it back")
assert.doesNotMatch(field(html), /aria-invalid|data-takes-escape/, "an unedited field is neither marked nor held as an edit")
// An account without the cloud has no ceiling to set.
finDefaultsStore.set({ reading: reading({ unavailable: "no-cloud" }) })
assert.doesNotMatch(limits(), /Cloud spend a day/)

// Dollars as typed, and what each keeps.
assert.equal(spendDollars(2_000), "20")
assert.equal(spendDollars(3_550), "35.50")
assert.equal(spendDollars(0), "0")
assert.equal(spendCents("35.5"), 3_550)
assert.equal(spendCents("$ 12,50"), 1_250, "a dollar sign and a decimal comma are read")
assert.equal(spendCents("0"), 0, "nothing a day is a ceiling")
for (const wrong of ["-3", "", "  ", "twenty", String(CLOUD_SPEND_MAX_CENTS / 100 + 1)]) assert.equal(spendCents(wrong), undefined, `${JSON.stringify(wrong)} is marked`)
assert.equal(spendToSave("35.5", 2_000), 3_550, "kept on Return or leaving")
assert.equal(spendToSave("-3", 3_550), undefined, "a number that isn't one is never kept")
assert.equal(spendToSave("35.50", 3_550), undefined, "the same ceiling isn't written again")
assert.equal(spendToSave("0", 3_550), 0, "a ceiling of nothing is kept")

// What a save sends: the preference that follows the account, in cents; a refused one puts back what was kept.
const sent: Array<[string, unknown]> = []
let refuse = false
Object.assign(globalThis, {
  window: {
    mako: {
      setPreference: async (key: string, value: number | null) => {
        if (refuse) throw new Error("refused")
        sent.push([key, value])
      },
    },
  },
})
await setCloudSpend(3_550)
await setCloudSpend(0)
await setCloudSpend(null)
assert.deepEqual(sent, [["cloud.dailySpendCents", 3_550], ["cloud.dailySpendCents", 0], ["cloud.dailySpendCents", null]], "Mako's default again is a cleared preference")
applyCloudSpend(3_550)
refuse = true
await assert.rejects(setCloudSpend(9_000))
finDefaultsStore.set({ reading: reading({ atOnce: 8, dailySpendCents: 3_550 }) })
assert.match(field(limits()), /value="35\.50"/, "a save that failed shows what's kept")

function holdSpend(cents: number) {
  const answer = Promise.withResolvers<void>()
  Object.assign(window.mako!, { setPreference: () => answer.promise })
  const saving = setCloudSpend(cents)
  return {
    accept() {
      answer.resolve()
      return saving
    },
    refuse() {
      answer.reject(new Error("refused"))
      return assert.rejects(saving, /refused/)
    },
  }
}

// A host snapshot supersedes a pending save even if it matches the optimistic amount.
for (const incoming of [1_200, 5_000]) {
  applyCloudSpend(4_000)
  const held = holdSpend(5_000)
  applyCloudSpend(incoming)
  await held.refuse()
  assert.equal(/value="([^"]+)"/.exec(field(limits()))?.[1], spendDollars(incoming))
}

// A late success cannot become the rollback value. Nor can a refused edit below a second pending edit.
const late = holdSpend(2_500)
applyCloudSpend(1_200)
await late.accept()
const earlier = holdSpend(1_000)
const later = holdSpend(3_000)
await earlier.refuse()
assert.match(field(limits()), /value="30"/, "the newer edit stays visible")
await later.refuse()
assert.match(field(limits()), /value="12"/, "both edits failed, so the latest host amount stands")

// The limits shown beside the field also come from the latest read across a reconnect.
const original = Promise.withResolvers<FinChoicesReading>()
Object.assign(window.mako!, { finDefaults: () => original.promise })
const oldRead = loadFinDefaults()
const current = Promise.withResolvers<FinChoicesReading>()
Object.assign(window.mako!, { finDefaults: () => current.promise })
const newRead = loadFinDefaults()
original.resolve(reading({ unavailable: "no-cloud" }))
await oldRead
assert.ok(field(limits()), "an earlier read cannot remove the field")
current.resolve(reading({ atOnce: 4, dailySpendCents: 1_200 }))
await newRead
assert.match(text(limits()), /4 at once · \$12\.00 a day/)

console.log("Cloud spend a day: $20 by default, dollars as typed, kept on Return or leaving, a bad number never kept, the preference sent in cents")
