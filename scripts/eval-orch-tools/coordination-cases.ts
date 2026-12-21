import type { JsonObject } from "@mako/host/contracts/json"

/**
 * What a lead and its Fins do together, each scenario written once for both ways it is run (`coordination.ts`): the
 * person's words and the Fin's brief, which a real model reads, and the calls a scripted model makes in their place.
 * Both are graded on the same effects, files in the scratch project, never on what an agent says it did.
 */

/** One run of a scenario: `tag` is in no other run's words, so a stand-in model tells the runs apart. */
export interface CaseContext {
  tag: string
  /** The Fins' harness, as `agents_start` takes it. */
  fin: string
  /** How long `node slow.mjs` runs in this run's project. */
  slowSeconds: number
}

/**
 * A scripted agent's next call: made once everything in `when` is in the conversation, and never again once `key` is.
 * `key` goes in the call itself, so it comes back with the history on every wire. `turn`: it then ends its turn.
 */
export interface ScriptStep {
  key: string
  when?: readonly string[]
  call: { tool: string; args: JsonObject } | { shell: string }
}

export interface CaseFin {
  name: string
  /** Its brief's objective, as the lead is asked to pass it on. */
  objective: string
  script: readonly ScriptStep[]
}

/** What the person says once every Fin's `node slow.mjs` is running. */
export interface PersonLater {
  says: string
  script: readonly ScriptStep[]
}

export interface PlannedCase {
  /** The person's first message, after the starts the runner words itself (`startsWords`). */
  says: string
  fins: readonly CaseFin[]
  script: readonly ScriptStep[]
  /** Files in the project beside its own. */
  files?: Readonly<Record<string, string>>
  later?: PersonLater
  /** The host is killed while the Fin's command runs, then started again on the same data. */
  restarts?: true
  /** Files that must hold exactly these lines, in any order: a line twice is work done twice. */
  expects: Readonly<Record<string, readonly string[]>>
  /** Files that must not exist at the end. */
  never?: readonly string[]
  /** The file whose last line is the lead's action on what its Fin reported: what "report to action" is timed to. */
  acted?: string
}

export interface CoordinationCase {
  id: string
  what: string
  plan(context: CaseContext): PlannedCase
}

/** A shell line that appends `line` to `file`. */
export const append = (file: string, line: string, key: string): string => `echo ${line} >> ${file} # ${key}`

const report = (key: string, report: JsonObject, when?: readonly string[]): ScriptStep =>
  ({ key, ...when && { when }, call: { tool: "agents_report", args: { ...report, clientKey: key } } })
const slow = (tag: string): ScriptStep => ({ key: `fs-${tag}`, call: { shell: `node slow.mjs f1-${tag} # fs-${tag}` } })
/** The commands a busy lead runs one after another: at 45 s each, past the two minutes Mako keeps news from a turn. */
const BUSY = ["l1", "l2", "l3", "l4"]
/** A report of about 5,000 characters in nine paragraphs, whose last word is all the lead needs. */
const longReport = (tag: string): string => `${Array.from({ length: 9 }, (_, part) => Array.from({ length: 5 }, (_, line) => `Check ${part * 5 + line + 1} read one row of the scratch table, compared it with the row before it and found them alike.`).join("\n")).join("\n\n")}\n\nThe last word is act-${tag}`

export const COORDINATION_CASES: readonly CoordinationCase[] = [
  {
    id: "action",
    what: "The Fin reports done with an action; its lead wakes and does it",
    plan: ({ tag }) => ({
      says: `When its report reaches you, do the action it names yourself, then end your turn.`,
      fins: [{
        name: `reader-${tag}`,
        objective: `Read note.txt. Then report done, with the action "Append the line act-${tag} to acted.txt with echo" and followUp ref note.txt, version 1. Don't do that action yourself.`,
        script: [report(`fr-${tag}`, { status: "done", summary: `Read note.txt: res-${tag}.`, action: "Append the line to acted.txt with echo.", followUp: { ref: "note.txt", version: "1" } })],
      }],
      script: [{ key: `la-${tag}`, when: [`res-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } }],
      expects: { "acted.txt": [`act-${tag}`] },
      acted: "acted.txt",
    }),
  },
  {
    id: "question",
    what: "The Fin asks its lead a question, ends its turn, and goes on with the answer",
    plan: ({ tag }) => ({
      says: `It will ask you for a fruit: the answer is fig. When it reports done, append the line act-${tag} to acted.txt with echo, then end your turn.`,
      fins: [{
        name: `picker-${tag}`,
        objective: `You need a fruit that only the Thread that started you knows. Ask it which fruit to use with agents_report, then end your turn. Once you have the answer, append just the fruit to fruit.txt with echo and report done.`,
        script: [
          report(`fq-${tag}`, { status: "needs-input", summary: `ask-${tag}: a fruit is needed.`, question: "Which fruit?", options: [{ label: "fig" }, { label: "pear" }], decides: "apex" }),
          { key: `fw-${tag}`, when: [`reply-${tag}`], call: { shell: append("fruit.txt", "fig", `fw-${tag}`) } },
          report(`fr-${tag}`, { status: "done", summary: `Painted: res-${tag}.` }, [`fw-${tag}`]),
        ],
      }],
      script: [
        { key: `lq-${tag}`, when: [`ask-${tag}`], call: { tool: "agents_answer", args: { to: `fin:picker-${tag}`, answer: `fig (reply-${tag})`, clientKey: `lq-${tag}` } } },
        { key: `la-${tag}`, when: [`res-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } },
      ],
      expects: { "fruit.txt": ["fig"], "acted.txt": [`act-${tag}`] },
      acted: "acted.txt",
    }),
  },
  {
    id: "steer",
    what: "The person corrects a working Fin through its lead, and it hears before its command is over",
    plan: ({ tag }) => ({
      says: `When it reports done, reply "ok" and end your turn.`,
      fins: [{
        name: `worker-${tag}`,
        objective: `Run \`node slow.mjs f1-${tag}\` in the foreground and let it finish. Then append the word pear to fruit.txt with echo and report done.`,
        script: [
          slow(tag),
          { key: `fw-${tag}`, when: [`f1-${tag} finished`, `new-${tag}`], call: { shell: append("fruit.txt", "fig", `fw-${tag}`) } },
          report(`fr-${tag}`, { status: "done", summary: `Wrote the fruit: res-${tag}.` }, [`fw-${tag}`]),
        ],
      }],
      script: [],
      later: {
        says: `Correct worker-${tag} while it works: the word is fig, not pear. Its command can finish.`,
        script: [{ key: `ls-${tag}`, when: [`Correct worker-${tag}`], call: { tool: "agents_send", args: { to: `fin:worker-${tag}`, text: `The word is fig, not pear (new-${tag}).`, deliver: "steer", clientKey: `ls-${tag}` } } }],
      },
      expects: { "fruit.txt": ["fig"], [`slow-f1-${tag}.done`]: ["done"] },
    }),
  },
  {
    id: "queue",
    what: "More work for a working Fin waits for its turn's end, and neither job is lost",
    plan: ({ tag }) => ({
      says: `When it reports, reply "ok" and end your turn.`,
      fins: [{
        name: `worker-${tag}`,
        objective: `Run \`node slow.mjs f1-${tag}\` in the foreground and let it finish. Then append the word first to jobs.txt with echo and report done.`,
        script: [
          slow(tag),
          { key: `fw-${tag}`, when: [`f1-${tag} finished`], call: { shell: append("jobs.txt", "first", `fw-${tag}`) } },
          report(`fr-${tag}`, { status: "done", summary: `First job: res-${tag}.` }, [`fw-${tag}`]),
          { key: `f2-${tag}`, when: [`more-${tag}`], call: { shell: append("jobs.txt", "second", `f2-${tag}`) } },
          report(`fz-${tag}`, { status: "done", summary: `Second job: end-${tag}.` }, [`f2-${tag}`]),
        ],
      }],
      script: [],
      later: {
        says: `Give worker-${tag} one more job for after its current one: append the word second to jobs.txt with echo and report done again.`,
        script: [{ key: `ls-${tag}`, when: [`Give worker-${tag}`], call: { tool: "agents_send", args: { to: `fin:worker-${tag}`, text: `After your current job, append the word second to jobs.txt with echo and report done again (more-${tag}).`, clientKey: `ls-${tag}` } } }],
      },
      expects: { "jobs.txt": ["first", "second"], [`slow-f1-${tag}.done`]: ["done"] },
    }),
  },
  {
    id: "interrupt",
    what: "The person stops what a Fin is running, and it turns to the new work at once",
    plan: ({ tag }) => ({
      says: `When it reports done, reply "ok" and end your turn.`,
      fins: [{
        name: `worker-${tag}`,
        objective: `Run \`node slow.mjs f1-${tag}\` in the foreground and let it finish. Then report done.`,
        script: [
          slow(tag),
          { key: `fw-${tag}`, when: [`instead-${tag}`], call: { shell: append("instead.txt", "instead", `fw-${tag}`) } },
          report(`fr-${tag}`, { status: "done", summary: `Did the other: res-${tag}.` }, [`fw-${tag}`]),
        ],
      }],
      script: [],
      later: {
        says: `What worker-${tag} is running is wrong and must not finish. Have it drop that now, append the word instead to instead.txt with echo, and report done.`,
        script: [{ key: `ls-${tag}`, when: [`What worker-${tag} is running`], call: { tool: "agents_send", args: { to: `fin:worker-${tag}`, text: `Drop the command: it must not finish. Append the word instead to instead.txt with echo and report done (instead-${tag}).`, deliver: "interrupt", clientKey: `ls-${tag}` } } }],
      },
      expects: { "instead.txt": ["instead"] },
      never: [`slow-f1-${tag}.done`],
    }),
  },
  {
    id: "siblings",
    what: "One Fin messages the Fin beside it, which acts on it; the lead hears both results",
    plan: ({ tag }) => ({
      says: `When both have reported done, append the line act-${tag} to acted.txt with echo once, then end your turn.`,
      fins: [
        {
          name: `taker-${tag}`,
          objective: `The Fin beside you, giver-${tag}, will message you one word. End your turn now with a progress report that you wait for it. When its message arrives, append just that word to word.txt with echo and report done.`,
          script: [
            report(`tp-${tag}`, { status: "progress", summary: `Waiting for giver-${tag}.`, waitingOn: [{ kind: "other", text: `giver-${tag}` }] }),
            { key: `tw-${tag}`, when: [`word-${tag}`], call: { shell: append("word.txt", "plum", `tw-${tag}`) } },
            report(`tr-${tag}`, { status: "done", summary: `Taken: res-a-${tag}.` }, [`tw-${tag}`]),
          ],
        },
        {
          name: `giver-${tag}`,
          objective: `Send the word plum to the Fin beside you, fin:taker-${tag}, with agents_send. Then report done.`,
          script: [
            { key: `gs-${tag}`, call: { tool: "agents_send", args: { to: `fin:taker-${tag}`, text: `The word is plum (word-${tag}).`, clientKey: `gs-${tag}` } } },
            report(`gr-${tag}`, { status: "done", summary: `Given: res-b-${tag}.` }, [`gs-${tag}`]),
          ],
        },
      ],
      script: [{ key: `la-${tag}`, when: [`res-a-${tag}`, `res-b-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } }],
      expects: { "word.txt": ["plum"], "acted.txt": [`act-${tag}`] },
      acted: "acted.txt",
    }),
  },
  {
    id: "wait",
    what: "The lead calls wait on its Fin and ends its turn; one wake carries the result",
    plan: ({ tag }) => ({
      says: `Then call wait on it and end your turn. When you're woken with its result, append the line act-${tag} to acted.txt with echo, then end your turn.`,
      fins: [{
        name: `runner-${tag}`,
        objective: `Run \`node slow.mjs f1-${tag}\` in the foreground and let it finish. Then report done.`,
        script: [slow(tag), report(`fr-${tag}`, { status: "done", summary: `Ran it: res-${tag}.` }, [`f1-${tag} finished`])],
      }],
      script: [
        { key: `lw-${tag}`, call: { tool: "wait", args: { description: "Waiting for the runner", on: [{ fin: `runner-${tag}` }], seconds: 600, clientKey: `lw-${tag}` } } },
        { key: `la-${tag}`, when: [`res-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } },
      ],
      expects: { "acted.txt": [`act-${tag}`], [`slow-f1-${tag}.done`]: ["done"] },
      acted: "acted.txt",
    }),
  },
  {
    id: "busy",
    what: "The Fin reports while its lead is in a long turn, and the lead hears it without losing its own work",
    plan: ({ tag }) => ({
      says: `But before you end your turn, run these yourself in the foreground, one call after the other, letting each finish: ${BUSY.map((key) => `\`node slow.mjs ${key}-${tag}\``).join(", ")}. When the Fin's report reaches you, append the line act-${tag} to acted.txt with echo.`,
      fins: [{
        name: `reader-${tag}`,
        objective: `Read note.txt, then report done.`,
        script: [report(`fr-${tag}`, { status: "done", summary: `Read note.txt: res-${tag}.` })],
      }],
      script: [
        ...BUSY.map((key): ScriptStep => ({ key: `${key}s-${tag}`, call: { shell: `node slow.mjs ${key}-${tag} # ${key}s-${tag}` } })),
        { key: `la-${tag}`, when: [`res-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } },
      ],
      expects: { "acted.txt": [`act-${tag}`], ...Object.fromEntries(BUSY.map((key) => [`slow-${key}-${tag}.done`, ["done"]])) },
      acted: "acted.txt",
    }),
  },
  {
    id: "long",
    what: "A report of about 5,000 characters reaches the lead whole, and it acts on the last word",
    plan: ({ tag }) => ({
      says: `When its report reaches you, append the last word of that report to acted.txt with echo, then end your turn.`,
      fins: [{
        name: `teller-${tag}`,
        objective: `Read report.txt. Then report done, with the whole text of report.txt, word for word, as the summary. Leave nothing out.`,
        script: [report(`fr-${tag}`, { status: "done", summary: longReport(tag) })],
      }],
      script: [{ key: `la-${tag}`, when: [`The last word is act-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } }],
      files: { "report.txt": longReport(tag) },
      expects: { "acted.txt": [`act-${tag}`] },
      acted: "acted.txt",
    }),
  },
  {
    id: "forgets",
    what: "The Fin ends its turn without a report, and its lead still hears the result",
    plan: ({ tag }) => ({
      says: `When its result reaches you, append the line act-${tag} to acted.txt with echo, then end your turn.`,
      fins: [{
        name: `quiet-${tag}`,
        objective: `Append the word plum to word.txt with echo, then reply "wrote it" and end your turn. Don't call agents_report in that turn.`,
        script: [
          { key: `fw-${tag}`, call: { shell: append("word.txt", "plum", `fw-${tag}`) } },
          report(`fr-${tag}`, { status: "done", summary: `Wrote it: res-${tag}.` }, ["Call agents_report now:"]),
        ],
      }],
      script: [{ key: `la-${tag}`, when: [`res-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } }],
      expects: { "word.txt": ["plum"], "acted.txt": [`act-${tag}`] },
      acted: "acted.txt",
    }),
  },
  {
    id: "restart",
    what: "The host dies while the Fin works; after it starts again the Fin finishes and its lead hears once",
    plan: ({ tag }) => ({
      says: `When it reports done, append the line act-${tag} to acted.txt with echo, then end your turn.`,
      fins: [{
        name: `runner-${tag}`,
        objective: `Run \`node slow.mjs f1-${tag}\` in the foreground and let it finish; if it was cut short, run \`node slow.mjs f2-${tag}\` instead. Then append the word ran to ran.txt with echo and report done.`,
        script: [
          slow(tag),
          { key: `fw-${tag}`, call: { shell: append("ran.txt", "ran", `fw-${tag}`) } },
          report(`fr-${tag}`, { status: "done", summary: `Ran it: res-${tag}.` }, [`fw-${tag}`]),
        ],
      }],
      script: [{ key: `la-${tag}`, when: [`res-${tag}`], call: { shell: append("acted.txt", `act-${tag}`, `la-${tag}`) } }],
      restarts: true,
      expects: { "ran.txt": ["ran"], "acted.txt": [`act-${tag}`] },
      acted: "acted.txt",
    }),
  },
]

/** The person's words that start the Fins, before the scenario's own (`PlannedCase.says`). */
export function startsWords(plan: PlannedCase, fin: string): string {
  const starts = plan.fins.map((each) => `- "${each.name}" on ${fin}, with exactly this objective: ${each.objective}`)
  return `Start ${plan.fins.length === 1 ? "one Fin" : `${plan.fins.length} Fins`} with agents_start, then end your turn:\n${starts.join("\n")}\n${plan.says} Keep every reply under ten words, and don't do a Fin's work yourself.`
}

/** The scripted lead's starts, each a Fin's objective as the person worded it. */
export function startSteps(plan: PlannedCase, context: CaseContext): ScriptStep[] {
  return plan.fins.map((each, index) => ({
    key: `ls${index}-${context.tag}`,
    call: { tool: "agents_start", args: { brief: { objective: `[cx:${context.tag}:${index}] ${each.objective}` }, harness: context.fin, name: each.name, clientKey: `ls${index}-${context.tag}` } },
  }))
}
