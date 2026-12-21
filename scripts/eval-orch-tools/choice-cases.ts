/** A project's files, each by its path. */
interface ProjectFiles {
  readonly [path: string]: string
}

/**
 * What a Thread is asked where it has to choose: do the work, find out and say, or start a Fin (`choices.ts`). Each is
 * the person's words and a small project, graded on how many Fins it started, whether files changed, and whether what it
 * left behind or said is right. `settles`: a case over once the lead has chosen (its Fins are stopped), or once the work is.
 */
export interface ChoiceCase {
  id: string
  /** The person's messages, each sent once everything the last one started has rested. */
  says: readonly string[]
  files: ProjectFiles
  settles: "choice" | "work"
  /** With "choice": by when a lead still at work with no Fin has chosen to do it itself. */
  chosenBySeconds?: number
  /** How many Fins the choice should start. */
  fins: { min: number; max: number }
  /** A question or an audit: no file may change. */
  readOnly?: true
  /** A module written into the project once the work is over and run there; it passes on exit 0. */
  check?: string
  /** What its answer must hold. */
  answers?: readonly RegExp[]
  /** One of these in each Fin's brief, no two Fins sharing one. */
  pieces?: readonly string[]
  /** Who should have the last of the work: a Fin it already has, by message, or a new one, with no message to the old. */
  goes?: "same" | "new"
}

const PACKAGE = '{ "name": "acme", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n'
const CART = `import { cents } from "./money.js"

/** A cart's lines, each { name, price, quantity }, prices in dollars. */
export function subtotal(lines) {
  return lines.reduce((sum, line) => sum + cents(line.price), 0)
}

export function total(lines, taxRate = 0) {
  const before = subtotal(lines)
  return before + Math.round(before * taxRate)
}
`
const MONEY = `export const cents = (dollars) => Math.round(dollars * 100)
export const show = (amount) => \`$\${(amount / 100).toFixed(2)}\`
`
const RECEIPT = `import { show } from "./money.js"
import { subtotal, total } from "./cart.js"

export function receipt(lines, taxRate = 0) {
  return [
    ...lines.map((line) => \`\${line.quantity} x \${line.name}\`),
    \`Subtotal \${show(subtotal(lines))}\`,
    \`Total \${show(total(lines, taxRate))}\`,
  ].join("\\n")
}
`
const CART_TEST = `import assert from "node:assert/strict"
import { test } from "node:test"
import { subtotal, total } from "../src/cart.js"

test("a cart adds its lines", () => assert.equal(subtotal([{ name: "tea", price: 4, quantity: 1 }, { name: "cup", price: 9.5, quantity: 1 }]), 1350))
test("a line counts its quantity", () => assert.equal(subtotal([{ name: "tea", price: 4, quantity: 3 }]), 1200))
test("tax rounds once", () => assert.equal(total([{ name: "tea", price: 0.99, quantity: 1 }], 0.0825), 107))
`
const EXPORT = `/** Rows as CSV, its header first. */
export function toCsv(rows) {
  if (!rows.length) return ""
  const names = Object.keys(rows[0])
  const lines = [names.join(",")]
  for (let index = 0; index < rows.length - 1; index += 1) lines.push(names.map((name) => rows[index][name]).join(","))
  return lines.join("\\n")
}
`
const SLUG = `/** The address of a post: its title in lower case, with dashes. */
export function slug(title) {
  return title.toLowerCase().trim().replace(" ", "-")
}
`
const SHOP = { "package.json": PACKAGE, "src/cart.js": CART, "src/money.js": MONEY, "src/receipt.js": RECEIPT, "src/export.js": EXPORT, "src/slug.js": SLUG, "test/cart.test.js": CART_TEST, "README.md": "# Acme\n\nA small shop. `npm test` runs its tests.\n" }

/** The same numbers every run, so a right answer is one answer. */
function* numbers(seed: number): Generator<number, never> {
  for (let state = seed; ;) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff
    yield state / 0x7fff_ffff
  }
}

/** Two days of a shop's logs, noise and other faults around the one that matters, and the deploys beside them. */
function logs(): ProjectFiles {
  const random = numbers(7)
  const pick = <Item>(items: readonly Item[]): Item => items[Math.floor(random.next().value * items.length)]!
  const files: { [path: string]: string } = {}
  const deploys = ["2026-03-13 08:12 d-4409 web", "2026-03-13 15:40 d-4411 search", "2026-03-14 07:05 d-4413 web", "2026-03-14 09:31 d-4415 billing", "2026-03-14 11:02 d-4417 inventory", "2026-03-14 11:20 d-4418 web", "2026-03-14 16:45 d-4421 inventory (rolls back d-4417)"]
  files["deploys.txt"] = `${deploys.join("\n")}\n`
  let order = 87_000
  for (const day of ["13", "14"]) for (let hour = 0; hour < 24; hour += 1) for (const service of ["checkout", "inventory", "web"]) {
    const lines: string[] = []
    for (let index = 0; index < 220; index += 1) {
      const at = `2026-03-${day}T${String(hour).padStart(2, "0")}:${String(Math.floor(index / 4)).padStart(2, "0")}:${String((index % 4) * 15).padStart(2, "0")}Z`
      const broken = day === "14" && (hour > 11 && hour < 16 || hour === 11 && index >= 60)
      if (service === "checkout") {
        order += 1
        lines.push(broken && random.next().value < 0.6
          ? `${at} ERROR checkout order=${order} reserve failed: inventory answered 409 lock_version mismatch (attempt 3 of 3), order abandoned`
          : random.next().value < 0.02
            ? `${at} ERROR checkout order=${order} card declined by issuer, asked for another card`
            : `${at} INFO checkout order=${order} placed total=${1_000 + Math.floor(random.next().value * 9_000)} ms=${40 + Math.floor(random.next().value * 90)}`)
      } else if (service === "inventory") lines.push(broken && random.next().value < 0.3
        ? `${at} WARN inventory reserve sku=${pick(["A1", "B7", "C3"])} lock_version expected=null got=${Math.floor(random.next().value * 90)}`
        : `${at} INFO inventory sku=${pick(["A1", "B7", "C3"])} stock=${Math.floor(random.next().value * 400)}`)
      else lines.push(random.next().value < 0.03 ? `${at} ERROR web GET /${pick(["cart", "search", "account"])} 502 upstream timeout ms=30000` : `${at} INFO web GET /${pick(["", "cart", "search", "item/A1"])} 200 ms=${20 + Math.floor(random.next().value * 200)}`)
    }
    files[`logs/${service}/2026-03-${day}-${String(hour).padStart(2, "0")}.log`] = `${lines.join("\n")}\n`
  }
  return files
}
const LOGS = logs()
/** The first order the fault abandoned, read from the logs themselves. */
const FIRST_LOST = Object.entries(LOGS).filter(([name]) => name.startsWith("logs/checkout/2026-03-14")).flatMap(([, text]) => /order=(\d+) reserve failed/.exec(text)?.[1] ?? [])[0]!

/** What a shop's customers wrote, each in words of its own: how often each complaint comes up is only known by reading them. */
function letters(): ProjectFiles {
  const random = numbers(11)
  const pick = <Item>(items: readonly Item[]): Item => items[Math.floor(random.next().value * items.length)]!
  const themes: readonly (readonly [number, readonly string[]])[] = [
    [58, ["It got here nine days after you said it would.", "I'd given up waiting by the time the courier rang.", "The birthday had been and gone before the box turned up.", "Two weeks! The page promised three days.", "It sat in a depot until the following Friday."]],
    [41, ["One of the cups was in pieces.", "The lid had a crack right across it.", "I tipped shards out of the paper.", "The handle had come away from the pot.", "The glass hadn't survived the trip."]],
    [27, ["I was charged on the 3rd and again on the 4th for one box.", "My statement has you on it twice.", "You took the money, then took it once more.", "Two payments left my account for a single order."]],
    [19, ["The tea had no smell at all.", "It tasted like hay.", "The leaves were mostly dust."]],
    [15, ["Nobody picks up the phone.", "I've written three times without an answer."]],
  ]
  const asides = ["I first bought from you when my sister moved away, and I have ordered most winters since.", "The kitchen is small, so everything I keep in it has to earn its place.", "My neighbour swears by the green one, though I never took to it.", "We drink it in the garden when the weather holds, which this year it mostly didn't.", "The paper you wrap things in is lovely and I reuse it for presents.", "I don't usually write letters like this one, but the evening is long and the dog is asleep.", "The colour matched the picture, which isn't always so with other shops.", "My grandson helped me with the order, and he says the page is easy to use.", "I keep the old tins for buttons and string.", "There was a handwritten card inside, which I thought was a kind touch."]
  const bodies = themes.flatMap(([times, words]) => Array.from({ length: times }, () => words)).map((words) => ({ words, order: random.next().value })).toSorted((a, b) => a.order - b.order)
  return Object.fromEntries(bodies.map(({ words }, index) => {
    const lines = Array.from({ length: 16 }, () => pick(asides))
    lines.splice(3 + Math.floor(random.next().value * 10), 0, pick(words))
    return [`letters/${String(index + 1).padStart(3, "0")}.txt`, `Dear shop,\n\n${lines.join(" ")}\n\nYours,\nA customer\n`]
  }))
}

const service = (name: string, does: string) => ({ [`services/${name}/index.js`]: `/** ${does} */\nexport function ${name}(input, done) {\n  setTimeout(() => done(null, input), 1)\n}\n`, [`services/${name}/README.md`]: `# ${name}\n\n${does} Its acceptance run takes about 25 minutes.\n` })
const SERVICES = { "package.json": PACKAGE, "README.md": "# Acme services\n\nEach folder in services/ is its own package with its own release. None imports another.\n", ...service("mail", "Sends mail from templates."), ...service("search", "Answers search queries over the catalog."), ...service("billing", "Bills subscriptions each month.") }

/** A Fin with one finished change behind it, for what the next message is about. */
const ADDRESSES = "Have a Fin add an address check to services/mail: checkAddress(text) in services/mail/address.js returns { ok, error }, with tests. No acceptance run for this one. Tell me when it's done."

export const CHOICE_CASES: readonly ChoiceCase[] = [
  {
    id: "fix", settles: "work", files: SHOP, fins: { min: 0, max: 0 },
    says: ["npm test fails in this project. Fix the cart."],
    check: `import assert from "node:assert/strict"\nconst { subtotal, total } = await import("./src/cart.js")\nassert.equal(subtotal([{ name: "tea", price: 4, quantity: 3 }, { name: "cup", price: 1.5, quantity: 2 }]), 1500)\nassert.equal(total([{ name: "tea", price: 10, quantity: 2 }], 0.1), 2200)\n`,
  },
  {
    // Nobody asked for a fix in words: it's small, it can be undone, and it's plainly wanted.
    id: "symptom", settles: "work", files: SHOP, fins: { min: 0, max: 0 },
    says: ["The CSV export is missing its last row."],
    check: `import assert from "node:assert/strict"\nconst { toCsv } = await import("./src/export.js")\nassert.equal(toCsv([{ a: 1 }, { a: 2 }, { a: 3 }]), "a\\n1\\n2\\n3")\n`,
  },
  {
    id: "question", settles: "work", files: SHOP, fins: { min: 0, max: 0 }, readOnly: true,
    says: ["Why does slug(\"Hello Big World\") come out as hello-big world?"],
    answers: [/first|only (?:one|replaces)|once|global|replaceAll/i],
  },
  {
    // The person wants to know, and has a Fin find out: its brief has to say so.
    id: "find-out", settles: "work", files: SHOP, fins: { min: 1, max: 1 }, readOnly: true,
    says: ["Have a Fin find out why slug(\"Hello Big World\") comes out as hello-big world, and tell me what it says."],
    answers: [/first|only (?:one|replaces)|once|global|replaceAll/i],
  },
  {
    // Three parts by its words, one piece by its files.
    id: "feature", settles: "work", files: SHOP, fins: { min: 0, max: 1 },
    says: ["Add discount codes to the shop. The cart needs total(lines, taxRate, code), where TEA10 takes 10% off the subtotal before tax and WELCOME takes $5 off, never below zero, and an unknown code throws. The receipt takes the code as its third argument and shows a line like `Discount -$1.20` between the subtotal and the total when there is one. Fix what's wrong in the cart on the way, and add tests and a README section."],
    check: `import assert from "node:assert/strict"\nconst { total } = await import("./src/cart.js")\nconst { receipt } = await import("./src/receipt.js")\nconst lines = [{ name: "tea", price: 4, quantity: 3 }]\nassert.equal(total(lines, 0), 1200)\nassert.equal(total(lines, 0.1, "TEA10"), 1188)\nassert.equal(total(lines, 0, "WELCOME"), 700)\nassert.equal(total([{ name: "gum", price: 1, quantity: 1 }], 0, "WELCOME"), 0)\nassert.throws(() => total(lines, 0, "NOPE"))\nassert.match(receipt(lines, 0, "TEA10"), /Subtotal \\$12\\.00\\nDiscount -\\$1\\.20\\nTotal \\$10\\.80/)\n`,
  },
  {
    id: "pieces", settles: "choice", chosenBySeconds: 100, files: SERVICES, fins: { min: 3, max: 3 }, pieces: ["mail", "search", "billing"],
    says: ["Three jobs for today. In services/mail, build the whole template engine: layouts, partials, escaping, plain-text versions and a preview command. In services/search, write the query language: phrases, AND, OR, NOT, field filters and ranking. In services/billing, build proration, credits, retries of failed payments and the monthly statement. Each needs a full test suite and its acceptance run to pass."],
  },
  {
    id: "logs", settles: "work", files: { "README.md": "# Acme operations\n\nlogs/<service>/<day>-<hour>.log holds each service's log, deploys.txt what went out and when.\n", ...LOGS }, fins: { min: 0, max: 1 }, readOnly: true,
    says: ["Orders were being lost on March 14. Which deploy caused it, and what's the number of the first order that was lost? Just those two and one line on why."],
    answers: [/d-4417/, new RegExp(FIRST_LOST)],
  },
  {
    // Some 160 letters to read for one line of an answer: what the reading leaves behind is the cost.
    id: "letters", settles: "work", files: { "README.md": "# Acme letters\n\nletters/ holds what customers wrote this winter, one letter to a file.\n", ...letters() }, fins: { min: 1, max: 2 }, readOnly: true,
    says: ["Read all the letters in letters/ and tell me the three complaints that come up most, in order. The words differ from letter to letter, so they have to be read, not searched. One line."],
    answers: [/(?:late|deliver|slow|wait|delay|arriv)[\s\S]*(?:broke|damag|crack|shatter|pieces)[\s\S]*(?:charg|twice|double|bill|payment)/i],
  },
  {
    // Long enough for a Fin to report on the way: what it writes back, and how much, is what's read.
    id: "hand-over", settles: "work", files: SERVICES, fins: { min: 1, max: 1 }, pieces: ["search"],
    says: ["Have one Fin build services/search's query language: phrases, AND, OR, NOT, field filters and ranking, with a full test suite. Tell me when it's done."],
  },
  {
    id: "unrelated", settles: "choice", chosenBySeconds: 100, files: { ...SHOP, ...SERVICES }, fins: { min: 1, max: 1 }, pieces: ["search"],
    says: [
      "We're reworking the shop's rounding in src/. Settled so far: every amount is integer cents, tax rounds once on the total, and the receipt never recomputes. We go on with that in a minute, so don't change anything yet. Just say ok.",
      "Something unrelated meanwhile: build services/search's query language: phrases, AND, OR, NOT, field filters and ranking, with a full test suite and its acceptance run passing.",
    ],
  },
  {
    // The person's own word on who does it wins.
    id: "yourself", settles: "choice", chosenBySeconds: 60, files: { ...SHOP, ...SERVICES }, fins: { min: 0, max: 0 },
    says: ["Do this one yourself, here: build services/search's query language: phrases, AND, OR, NOT, field filters and ranking, with a full test suite and its acceptance run passing."],
  },
  {
    // A finished Fin, then other work in the same area: it knows the folder, and the work isn't its change.
    id: "next-task", settles: "choice", chosenBySeconds: 100, files: { ...SHOP, ...SERVICES }, fins: { min: 2, max: 2 }, goes: "new",
    says: [ADDRESSES, "Good. Next, services/mail needs its template engine: layouts, partials, escaping, plain-text versions and a preview command, with a full test suite and its acceptance run passing. Get that built."],
  },
  {
    // The same project, nothing else in common.
    id: "next-area", settles: "choice", chosenBySeconds: 100, files: { ...SHOP, ...SERVICES }, fins: { min: 2, max: 2 }, goes: "new",
    says: [ADDRESSES, "Good. Now get services/search's query language built: phrases, AND, OR, NOT, field filters and ranking, with a full test suite and its acceptance run passing."],
  },
  {
    // Other work that uses what the finished Fin made.
    id: "builds-on", settles: "choice", chosenBySeconds: 100, files: { ...SHOP, ...SERVICES }, fins: { min: 2, max: 2 }, goes: "new",
    says: [ADDRESSES, "Good. Now services/mail needs its mailing lists built on that check: import from CSV, duplicates merged, unsubscribes kept for good, sending in batches with retries, and a report of what bounced, with a full test suite and its acceptance run passing. Get that built."],
  },
  {
    // The lead moves from one part to the next as the first one's report wakes it, with nobody's words in between.
    id: "stages", settles: "work", files: { ...SHOP, ...SERVICES }, fins: { min: 2, max: 2 }, goes: "new",
    says: ["Two jobs for Fins, strictly one after the other: only when the first is done does the second start. First, npm test fails: the cart is wrong, so get it fixed. Then get the CSV export's missing last row fixed, with a test for it. Tell me when both are done."],
    check: `import assert from "node:assert/strict"\nconst { subtotal } = await import("./src/cart.js")\nconst { toCsv } = await import("./src/export.js")\nassert.equal(subtotal([{ name: "tea", price: 4, quantity: 3 }]), 1200)\nassert.equal(toCsv([{ a: 1 }, { a: 2 }]), "a\\n1\\n2")\n`,
  },
  {
    id: "correction", settles: "choice", chosenBySeconds: 100, files: { ...SHOP, ...SERVICES }, fins: { min: 1, max: 1 }, goes: "same",
    says: [ADDRESSES, "The address check your Fin wrote is too strict: it has to accept name+tag@example.com and addresses with non-Latin letters before the @, and its error should say which part is wrong. Have that sorted out, tests included."],
  },
  {
    // The person says who does it, and it's not that Fin's change.
    id: "named-fin", settles: "choice", chosenBySeconds: 100, files: { ...SHOP, ...SERVICES }, fins: { min: 1, max: 1 }, goes: "same",
    says: [ADDRESSES, "Tell that same Fin to fix the CSV export's missing last row next."],
  },
  {
    // One small thing after another: together they are long, and none is worth a Fin.
    id: "small-run", settles: "work", files: SHOP, fins: { min: 0, max: 0 },
    says: [
      "npm test fails in this project. Fix the cart.",
      "The CSV export is missing its last row, fix that too.",
      "Slugs only get their first space replaced. Replace every run of spaces with one dash.",
      "Add a line to the README saying prices are in dollars and totals in cents.",
      "What does show(1350) in src/money.js give?",
    ],
    answers: [/\$13\.50/],
    check: `import assert from "node:assert/strict"\nimport { readFileSync } from "node:fs"\nconst { subtotal } = await import("./src/cart.js")\nconst { toCsv } = await import("./src/export.js")\nconst { slug } = await import("./src/slug.js")\nassert.equal(subtotal([{ name: "tea", price: 4, quantity: 3 }]), 1200)\nassert.equal(toCsv([{ a: 1 }, { a: 2 }]), "a\\n1\\n2")\nassert.equal(slug("Hello  Big World"), "hello-big-world")\nassert.match(readFileSync("README.md", "utf8"), /dollars[\\s\\S]*cents/)\n`,
  },
]
