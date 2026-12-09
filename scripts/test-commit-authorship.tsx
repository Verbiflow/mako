import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { CommitAuthor, GitHubAuthorship } from "@mako/host/contracts/github-authorship"
import type { GitHubTokens } from "@/state/github-token"
import {
  AUTHORSHIP_UNAVAILABLE,
  AUTHORSHIP_UNCONFIRMED,
  AUTHORSHIP_UNREAD,
  authorshipLine,
  chooseAuthorship,
  fallbackOffered,
  FALLBACK_WORDS,
  pullRequestsAsMeWords,
  readAuthorship,
  TOKEN_KEPT_WORDS,
  touchPullRequestsWords,
  type AuthorshipStep,
  type GitHubAuthorshipPhase,
  type GitHubAuthorships,
} from "@/state/github-authorship"
import { CommitAuthorship, PullRequestsAsMe } from "@/components/settings/pull-requests-as-me"
import { TouchPullRequests } from "@/web-client/settings"
import { TooltipProvider } from "@/components/ui/tooltip"

/**
 * Who cloud commits and pull requests are authored as (Settings › Projects & Git on the desktop, and the web client's Settings in
 * a laptop's browser and on a phone, which say it in the same words): As you by default; under As you with no token,
 * one line that Mako's App opens pull requests until one is added, pointing at "Open pull requests as me"; under As
 * Mako, one line that commits name Mako's bot with the person as co-author. A cloud without the setting says so
 * plainly with no control to press, and one that can't read or save it says what to do, never a raw error.
 */
const RAW = /remote method|answered \d{3}|^Error/
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim()
const you: GitHubAuthorship = { as: "you", pullRequests: "mako-fallback", login: null }
const ready = (as: CommitAuthor): GitHubAuthorshipPhase => ({ kind: "ready", authorship: { ...you, as, pullRequests: as === "mako" ? "mako" : "mako-fallback" } })

// The words under the choice, on every form.
assert.equal(authorshipLine(ready("you"), false), "Commits name you.")
assert.equal(authorshipLine(ready("you"), true), "Commits name you, and pull requests open with your GitHub token.")
assert.equal(authorshipLine(ready("mako"), false), "Commits name Mako's bot, with you as co-author.")
assert.equal(authorshipLine({ kind: "unavailable" }, false), AUTHORSHIP_UNAVAILABLE)
assert.equal(authorshipLine({ kind: "failed" }, false), AUTHORSHIP_UNREAD)
assert.equal(authorshipLine({ kind: "loading" }, false), undefined, "nothing said before it's known")
for (const words of [AUTHORSHIP_UNAVAILABLE, AUTHORSHIP_UNREAD, AUTHORSHIP_UNCONFIRMED, FALLBACK_WORDS]) assert.doesNotMatch(words, RAW)
assert.equal(FALLBACK_WORDS, "Pull requests are opened by Mako by Verbiflow until you add a token in Open pull requests as me.")
assert.equal(AUTHORSHIP_UNAVAILABLE, "This choice isn't on Mako Cloud yet. It will appear here after Mako Cloud's next update, and there's nothing you need to do.")
assert.equal(AUTHORSHIP_UNREAD, "Mako couldn't read this from Mako Cloud. Check your connection, then try again.")
assert.equal(AUTHORSHIP_UNCONFIRMED, "Mako couldn't confirm that choice, so this shows what Mako Cloud has now. Check your connection, then choose again if you need to.")

// The App's fallback line: As you with no token, until its form opens; never under As Mako, nor with a token.
assert.equal(fallbackOffered(ready("you"), false, false), true)
assert.equal(fallbackOffered(ready("you"), false, true), false, "the line gives way to the token's form")
assert.equal(fallbackOffered(ready("you"), true, false), false, "a token: pull requests are theirs")
assert.equal(fallbackOffered(ready("you"), undefined, false), false, "not before the token's state is known")
assert.equal(fallbackOffered(ready("mako"), false, false), false, "As Mako: no fallback")
assert.equal(fallbackOffered({ kind: "unavailable" }, false, false), false)

// "Open pull requests as me" under each choice: As Mako keeps a saved token unused, on the desk as on the phone.
assert.equal(pullRequestsAsMeWords("mako", false), "Used once commits and pull requests are as you.")
assert.equal(pullRequestsAsMeWords("mako", true), TOKEN_KEPT_WORDS)
assert.equal(TOKEN_KEPT_WORDS, "Your token is kept, but not used while commits and pull requests are as Mako.")
assert.match(pullRequestsAsMeWords("you", true), /so GitHub shows you as the author\.$/)
assert.equal(touchPullRequestsWords("mako", true), TOKEN_KEPT_WORDS, "the phone's row says what its footer does")
assert.equal(touchPullRequestsWords("you", true), "GitHub shows you as the author")
assert.equal(touchPullRequestsWords("you", false), "From cloud Threads")

// The desk's group as each phase draws it: As you pressed by default with the fallback and its Add token; As Mako's
// one line; a cloud without the setting or one that can't be read, no choice to press, and Try again only for the read.
const desk = (phase: GitHubAuthorshipPhase, hasToken: boolean | undefined, error?: string) =>
  renderToStaticMarkup(<TooltipProvider><CommitAuthorship authorship={{ phase, saving: false, error, choose: async () => undefined, read: () => undefined }} hasToken={hasToken} asking={false} onAddToken={() => undefined} /></TooltipProvider>)
const pressed = (html: string) => [...html.matchAll(/<button[^>]*aria-pressed="true"[^>]*>([^<]*)</g)].map((match) => match[1])
let html = desk(ready("you"), false)
assert.deepEqual(pressed(html), ["As you"], "As you by default")
assert.match(text(html), /Commits name you\./)
assert.ok(text(html).includes(FALLBACK_WORDS) && text(html).includes("Add token"))
html = desk(ready("mako"), false)
assert.deepEqual(pressed(html), ["As Mako"])
assert.ok(text(html).includes("Commits name Mako's bot, with you as co-author.") && !text(html).includes(FALLBACK_WORDS))
html = desk({ kind: "unavailable" }, false)
assert.ok(text(html).includes(AUTHORSHIP_UNAVAILABLE) && !text(html).includes("Try again"))
assert.doesNotMatch(html, /aria-label="Commits and pull requests"/, "no choice to press")
html = desk({ kind: "failed" }, false)
assert.ok(text(html).includes(AUTHORSHIP_UNREAD) && text(html).includes("Try again"))
assert.doesNotMatch(html, /aria-label="Commits and pull requests"/, "no choice to press")
html = desk({ kind: "loading" }, false, AUTHORSHIP_UNCONFIRMED)
assert.deepEqual(pressed(html), [], "As you isn't said before it's known")
assert.match(html, /role="alert">Mako couldn&#x27;t confirm that choice/)

// Before anything is read, a laptop's and a phone's forms draw the group with neither choice said.
const tokens: GitHubTokens = { read: () => new Promise(() => undefined), save: () => new Promise(() => undefined), remove: async () => undefined, openUrl: () => undefined }
const unread: GitHubAuthorships = { read: () => new Promise(() => undefined), save: () => new Promise(() => undefined) }
for (const form of [<PullRequestsAsMe key="desk" tokens={tokens} authorships={unread} />, <TouchPullRequests key="phone" tokens={tokens} authorships={unread} />]) {
  html = renderToStaticMarkup(<TooltipProvider>{form}</TooltipProvider>)
  assert.match(html, /aria-label="Commits and pull requests"/)
  assert.doesNotMatch(html, /aria-(pressed|checked)="true"/, "neither choice said while it's read")
}

// Reading it: a cloud without the setting, and one that fails, never a raw error.
const cloud = (behaviour: "answers" | "missing" | "failed" | "refused" | "unanswered" | "gone"): GitHubAuthorships & { saves: CommitAuthor[] } => {
  let as: CommitAuthor = "you"
  let lost = false
  const saves: CommitAuthor[] = []
  return {
    saves,
    read: async () => {
      if (lost || behaviour === "failed") throw new Error("Error invoking remote method 'mako:github-authorship': GET answered 500")
      return behaviour === "missing" ? null : { ...you, as }
    },
    save: async (next) => {
      saves.push(next)
      if (behaviour === "unanswered") as = next
      lost = behaviour === "gone"
      if (behaviour === "refused" || behaviour === "unanswered" || lost) throw new Error("Error invoking remote method 'mako:github-authorship-save': PUT answered 500")
      as = next
      return { ...you, as }
    },
  }
}
assert.deepEqual(await readAuthorship(cloud("answers")), ready("you"))
assert.deepEqual(await readAuthorship(cloud("missing")), { kind: "unavailable" })
assert.deepEqual(await readAuthorship(cloud("failed")), { kind: "failed" })

// Choosing: shown at once, then what the save answers; one with no answer is read back, whichever way it went.
const choose = async (behaviour: Parameters<typeof cloud>[0], as: CommitAuthor) => {
  const steps: AuthorshipStep[] = []
  const account = cloud(behaviour)
  await chooseAuthorship(account, you, as, (step) => steps.push(step))
  return { steps, saves: account.saves, last: steps.at(-1) }
}
let chosen = await choose("answers", "mako")
assert.deepEqual(chosen.saves, ["mako"], "the save sends the choice")
assert.deepEqual(chosen.steps[0], { phase: { kind: "ready", authorship: { ...you, as: "mako" } } }, "the choice shows at once")
assert.deepEqual(chosen.last, { phase: { kind: "ready", authorship: { ...you, as: "mako" } } }, "saved, nothing more said")
chosen = await choose("answers", "you")
assert.deepEqual(chosen.steps, [], "choosing what's chosen saves nothing")
chosen = await choose("refused", "mako")
assert.deepEqual(chosen.last, { phase: { kind: "ready", authorship: you }, error: AUTHORSHIP_UNCONFIRMED }, "a save that didn't land reads back as it was")
chosen = await choose("unanswered", "mako")
assert.deepEqual(chosen.last, { phase: { kind: "ready", authorship: { ...you, as: "mako" } }, error: AUTHORSHIP_UNCONFIRMED }, "one that landed with its answer lost reads back as landed")
assert.ok(chosen.steps.some((step) => step.phase.kind === "loading"), "neither choice claimed while it's read back")
chosen = await choose("gone", "mako")
assert.deepEqual(chosen.last, { phase: { kind: "failed" } }, "losing the cloud mid-save: nothing claimed, the read's Try again, and no unconfirmed word")

console.log("Commit authorship: As you by default, the App's fallback line until a token, As Mako's line, a cloud without it or unread said plainly, a save read back whichever way it went")
