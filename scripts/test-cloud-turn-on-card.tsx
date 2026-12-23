import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { CarriedFilesView } from "@mako/host/contracts/cloud-carried-files"
import type { CloudTurnOn, TurnOnAgent, TurnOnProject, TurnOnStep } from "@mako/host/contracts/cloud-turn-on"
import { TurnOnCard, TurnOnDetails, TurnOnRailLine } from "@/components/settings/cloud-turn-on"
import { TooltipProvider } from "@/components/ui/tooltip"
import { carriedFilesStore } from "@/state/carried-files"
import { cloudTurnOn, cloudTurnOnStore } from "@/state/cloud-turn-on"
import { runPlaceStore } from "@/state/run-place"
import { actions } from "@/state/session"
import { threadsStore } from "@/state/thread-store"
import { fixtureHarnesses } from "../src/dev/harness-fixtures"
import { dropTags, unescapeMarkup } from "./lib/markup-text"

/**
 * Mako Cloud in Settings › Devices & sync and the sidebar (`cloud-turn-on.tsx`), rendered from the turn-on the host follows:
 * an account waiting for its invite (Check now asks the cloud), getting ready, ready with what's going said in plain
 * words, a machine warming for the first Thread, one thing at a time that needs the person (an agent signed out here,
 * a private project, the files Git leaves out), what Mako retries by itself only in Details, on with how it went, the
 * sidebar's line, Start making its machine ahead from a press, and Start opening the first Thread in the cloud.
 */
threadsStore.set({ descriptors: fixtureHarnesses })

// The bridge's calls each step makes, answered as the host does.
const calls: Array<[string, ...unknown[]]> = []
let checkAnswer: Promise<CloudTurnOn> | CloudTurnOn | undefined
let retryAnswer: CloudTurnOn | undefined
const page = Object.assign(new EventTarget(), {
  mako: {
    cloudTurnOnCheck: () => (calls.push(["check"]), checkAnswer),
    cloudTurnOnRetryBases: async () => (calls.push(["retry"]), retryAnswer),
    openUrl: async (url: string) => void calls.push(["open", url]),
    cloudPrepare: async (cwd: string) => (calls.push(["prepare", cwd]), "later"),
    cloudCarriedFiles: async () => undefined,
    getSettings: async () => ({}),
  },
})
Object.assign(globalThis, { window: page })

const since = Date.UTC(2026, 10, 2, 9)
const at = (seconds: number) => since + seconds * 1_000
const PROJECT = "/Users/you/mako"
const REPOSITORY = "https://github.com/acme/mako"
const API: TurnOnProject = { folder: "/Users/you/api", repository: "https://github.com/acme/api", base: { state: "ready", madeAt: new Date(since).toISOString() } }
const SITE: TurnOnProject = { folder: "/Users/you/site", repository: "https://github.com/acme/site", base: { state: "making", since: new Date(since).toISOString() } }
const agents = (states: Array<TurnOnAgent["state"]>): TurnOnAgent[] =>
  ["claude", "codex", "grok"].map((harness, index) => {
    const state = states[index] ?? "in-cloud"
    return state === "stuck" ? { harness, state, problem: "the provider refused the refresh token (400: invalid_grant)" } : { harness, state }
  })
const history = (inCloud: number, state: TurnOnStep["state"] = "working"): TurnOnStep => ({ id: "history", state, threads: 117, inCloud, today: { threads: 11, inCloud: 11 }, paused: false, failures: 0, correlationIds: [], ...(state === "done" && { at: at(41) }) })
const signedIn: TurnOnStep[] = [{ id: "account", state: "done", connection: "connected", at: since }, { id: "plan", state: "done", at: since }]
const agentsDone: TurnOnStep = { id: "agents", state: "done", sharing: true, agents: agents([]), at: at(2) }
const yours: TurnOnStep = { id: "thread", state: "yours", folder: PROJECT, repository: REPOSITORY, fix: "start-thread" }
const firstYours: TurnOnStep = { id: "thread", state: "yours", folder: API.folder, repository: API.repository, fix: "start-thread" }
const settingUp: TurnOnStep = { id: "projects", state: "working", projects: [{ folder: PROJECT, repository: REPOSITORY, base: { state: "making", since: new Date(since).toISOString() } }, API, SITE] }
const privateBase = (install?: string): TurnOnProject["base"] =>
  install
    ? { state: "waiting", message: "the clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled", reason: "no-access", install }
    : { state: "failed", message: "the clone failed: fatal: could not read Username for 'https://github.com': terminal prompts disabled", reason: "no-access" }
const privateProjects = (install?: string): TurnOnStep => ({ id: "projects", state: "done", projects: [{ folder: PROJECT, repository: REPOSITORY, base: privateBase(install) }, API, { ...SITE, base: API.base }], at: at(9.8) })
const SCENES = {
  waiting: {
    phase: "no-cloud",
    steps: [
      { id: "account", state: "done", connection: "connected" },
      { id: "plan", state: "yours", fix: "check-plan" },
      { id: "agents", state: "later", sharing: true, agents: [] },
      { id: "projects", state: "later", projects: [] },
      { id: "history", state: "later", threads: 0, inCloud: 0, today: { threads: 0, inCloud: 0 }, paused: false, failures: 0, correlationIds: [] },
      { id: "thread", state: "later" },
    ],
  },
  starting: { phase: "turning-on", since, steps: [...signedIn, { id: "agents", state: "working", sharing: true, agents: agents(["sending", "sending", "sending"]) }, settingUp, history(0), yours] },
  ready: { phase: "ready", since, readyAt: at(2), steps: [...signedIn, agentsDone, settingUp, history(41), yours] },
  warming: { phase: "ready", since, readyAt: at(2), steps: [...signedIn, agentsDone, settingUp, history(41), { ...yours, machine: "warming" }] },
  // An agent signed out on this Mac: the one thing to ask. Behind it, a base given up and Sessions retrying, which Mako
  // handles by itself and so says only in Details.
  stuck: {
    phase: "ready",
    since,
    readyAt: at(2.6),
    steps: [
      ...signedIn,
      { id: "agents", state: "stuck", sharing: true, agents: agents(["stuck"]), fix: "sign-in-agent" },
      { id: "projects", state: "stuck", projects: [{ folder: PROJECT, repository: REPOSITORY, base: API.base }, { ...API, base: { state: "failed", message: "the clone took more than 10 minutes" } }, SITE], problem: "the clone took more than 10 minutes", fix: "retry-bases" },
      { id: "history", state: "stuck", threads: 117, inCloud: 96, today: { threads: 11, inCloud: 11 }, paused: false, failures: 2, problem: "The archive's storage couldn't be read; try again (POST /sessions/with-chunks answered 503, 4 tries, correlation 6f1c2d3e)", correlationIds: ["6f1c2d3e"], fix: "copy-details" },
      yours,
    ],
  },
  private: { phase: "ready", since, readyAt: at(2), steps: [...signedIn, agentsDone, privateProjects(), history(117, "done"), firstYours] },
  privateAccess: { phase: "ready", since, readyAt: at(2), steps: [...signedIn, agentsDone, privateProjects("https://github.com/apps/mako/installations/new"), history(117, "done"), firstYours] },
  none: { phase: "ready", since, readyAt: at(2), steps: [...signedIn, { id: "agents", state: "done", sharing: true, agents: [], at: at(1.6) }, { id: "projects", state: "done", projects: [], at: at(0.9) }, history(41), { id: "thread", state: "yours" }] },
  on: {
    phase: "on",
    since,
    readyAt: at(2),
    onAt: at(83),
    steps: [...signedIn, agentsDone, { id: "projects", state: "done", projects: [{ folder: PROJECT, repository: REPOSITORY, base: API.base }, API, { ...SITE, base: API.base }], at: at(11.2) }, history(117, "done"), { id: "thread", state: "done", at: at(83) }],
  },
} satisfies Record<string, CloudTurnOn>

/** What the card says, without the copy of a working line's words its sweep's crest shows (`Shimmer`, aria-hidden). */
const text = (html: string) =>
  unescapeMarkup(dropTags(html.replace(/<span aria-hidden="true" class="shimmer-crest">[^]*?<\/span><\/span>/g, "").replace(/<\/(p|h3|button|dt|dd|span)>/g, "\n")))
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \n]*/g, "\n")
    .trim()
const draw = (turnOn: CloudTurnOn | undefined, node: "card" | "rail" | "details" = "card") => {
  cloudTurnOnStore.set({ turnOn })
  return renderToStaticMarkup(<TooltipProvider>{node === "card" ? <TurnOnCard /> : node === "rail" ? <TurnOnRailLine /> : <TurnOnDetails turnOn={turnOn!} />}</TooltipProvider>)
}
const noJargon = (html: string) => {
  for (const word of [/\bbase\b/i, /copy of/i, /ready to start fast/i, /sign(?:ing)? in again on this Mac; the cloud follows/i, /needs signing in/i]) assert.doesNotMatch(text(html), word, `no jargon: ${word}`)
  assert.doesNotMatch(html, /data-turn-on-marks/, "no row of status dots")
}

// 1. Signed in, no cloud yet: the invite, with Check now; the sidebar says nothing to an account without the cloud.
let html = draw(SCENES.waiting)
assert.match(text(html), /^Mako Cloud\nInvite-only for now\. Once you're invited, it turns on by itself\.\nCheck for invite/)
assert.match(html, /data-turn-on-mark="waiting"/)
assert.equal(draw(SCENES.waiting, "rail"), "", "the sidebar says nothing to an account without the cloud")
// Check now asks the cloud, says it's checking until it answers, and takes what it heard.
let answer!: (turnOn: CloudTurnOn) => void
checkAnswer = new Promise((resolve) => (answer = resolve))
const checking = cloudTurnOn.checkPlan()
html = draw(SCENES.waiting)
assert.match(html, /<button[^>]*disabled=""[^>]*data-turn-on-fix="check-plan"[^>]*>.*Checking</, "Check now says it's checking")
answer(SCENES.starting)
await checking
assert.deepEqual(calls.splice(0), [["check"]])
assert.equal(cloudTurnOnStore.get().turnOn?.phase, "turning-on", "the grant heard")

// 2. Getting ready: its agents coming over, no Start until a Thread can run.
html = draw(SCENES.starting)
assert.match(text(html), /^Getting your cloud ready\nBringing your agents over from this Mac…/)
assert.doesNotMatch(html, /data-turn-on-fix="start-thread"/, "Start waits until a Thread can run")
assert.match(html, /data-turn-on-mark="working"/)
noJargon(html)

// 3. Ready, with what's going said in plain words; a machine warming for the first Thread.
html = draw(SCENES.ready)
assert.match(text(html), /^Mako Cloud is ready\nSetting up your projects and syncing your last 7 days\. Today's are already in\.\nStart a cloud Thread\nDetails$/)
noJargon(html)
assert.match(text(draw(SCENES.warming)), /Warming up a machine for mako…/)

// 4. Stuck: the one thing that needs the person, worded as what to do; what Mako retries by itself is only in Details.
html = draw(SCENES.stuck)
assert.match(text(html), /Claude Code is signed out on this Mac\nCloud Threads use the same sign-in as this Mac, so signing in here is all it takes\.\nSign in/)
assert.doesNotMatch(text(html), /didn't go up|couldn't be made|retry/i, "what Mako retries by itself isn't on the surface")
assert.equal(html.match(/data-turn-on-needs=/g)?.length, 1, "one thing at a time")
assert.match(html, /data-turn-on-fix="start-thread"/)
noJargon(html)
let details = text(draw(SCENES.stuck, "details"))
assert.match(details, /2 Sessions retrying/)
assert.match(details, /Try again/)
// Try again asks the cloud for the bases again.
retryAnswer = { ...SCENES.stuck, steps: SCENES.stuck.steps.map((step) => (step.id === "projects" ? { ...step, state: "working" as const, problem: undefined, fix: undefined, projects: step.projects.map((project) => ({ ...project, base: { state: "making" as const, since: new Date(since).toISOString() } })) } : step)) }
await cloudTurnOn.retryBases()
assert.deepEqual(calls.splice(0), [["retry"]])
assert.doesNotMatch(draw(cloudTurnOnStore.get().turnOn, "details"), /data-turn-on-fix="retry-bases"/, "asked again")

// 5. No recent project on GitHub: what to do, with nothing to press.
html = draw(SCENES.none)
assert.match(text(html), /None of your recent projects is on GitHub\nCloud Threads start from a GitHub repository\. Open one here, choose Cloud beside the composer, and send\./)

// 6. On, and how it went, in Details.
html = draw(SCENES.on)
assert.match(text(html), /^Mako Cloud is on\nYour agents, projects and last 7 days are in the cloud\.\nDetails$/)
assert.match(html, /data-turn-on-mark="on"/)
details = text(draw(SCENES.on, "details"))
assert.match(details, /Agents\nClaude Code, Codex and Grok, from this Mac\n2s/)
assert.match(details, /Last 7 days\n117 of 117 Threads\n41s/)
assert.match(details, /First cloud Thread\nRunning\n1m 23s/)

// 7. A private project: never only "stays on this Mac". Where the person's own access is missing, the repository on
// GitHub; where Mako's GitHub App is, its page; either way asked again by itself as the person comes back.
html = draw(SCENES.private)
assert.match(text(html), /mako is private\nA cloud machine reads it as your GitHub account, which can't read mako yet\. Once it can, cloud Threads clone it\. Your first cloud Thread starts in api instead\.\nOpen on GitHub/)
assert.match(html, /data-turn-on-fix="open-on-github"/)
cloudTurnOn.giveAccess(REPOSITORY)
html = draw(SCENES.privateAccess)
assert.match(text(html), /Let cloud Threads work in mako\nmako is private\. Give Mako's GitHub App access to it on GitHub, and cloud Threads clone, push and open pull requests there\.\nGive access/)
assert.match(html, /data-turn-on-fix="give-access"/)
cloudTurnOn.giveAccess("https://github.com/apps/mako/installations/new")
await Promise.resolve()
assert.deepEqual(calls.splice(0), [["open", REPOSITORY], ["open", "https://github.com/apps/mako/installations/new"]], "each page, in the browser")
retryAnswer = { ...SCENES.privateAccess, steps: SCENES.privateAccess.steps.map((step) => (step.id === "projects" ? { ...step, projects: step.projects.map((project) => ({ ...project, base: API.base })) } : step)) }
page.dispatchEvent(new Event("focus"))
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(calls.splice(0), [["retry"]], "asked again on coming back, once however many pages were opened")
assert.doesNotMatch(draw(cloudTurnOnStore.get().turnOn), /data-turn-on-needs="private"/, "the row gone")

// 8. The first project's files Git leaves out, asked once while the rest goes.
const carried: CarriedFilesView = {
  project: PROJECT,
  repository: REPOSITORY,
  decision: "unasked",
  files: [{ path: ".env.local", bytes: 312, credentials: true, cloud: null, kept: false }, { path: "config/dev.local.json", bytes: 1_840, credentials: false, cloud: null, kept: false }],
  staying: [{ path: "fixtures/recordings", why: "linked to the main folder, not copied" }],
}
carriedFilesStore.set({ byFolder: { [PROJECT]: carried } })
html = draw(SCENES.ready)
assert.match(text(html), /Bring \.env\.local and config\/dev\.local\.json to the cloud\?\nGit leaves them out of mako\./)
assert.match(html, /data-carried-files-answer="yes"/)
carriedFilesStore.set({ byFolder: { [PROJECT]: { ...carried, decision: "allowed" } } })
assert.doesNotMatch(draw(SCENES.ready), /data-turn-on-needs="carried"/, "answered once")
carriedFilesStore.set({ byFolder: {} })

// 9. The sidebar's line, while it gets ready, once ready, and when something needs the person; gone once it's on.
assert.match(draw(SCENES.starting, "rail"), /data-turn-on-rail="turning-on"/)
assert.match(text(draw(SCENES.stuck, "rail")), /Mako Cloud is ready\nClaude Code is signed out/)
assert.match(text(draw(SCENES.ready, "rail")), /Mako Cloud is ready\nStart your first cloud Thread/)
assert.equal(draw(SCENES.on, "rail"), "", "gone once it's on")

// 10. Start pressed makes its machine ahead; the host's "later" (a few made ahead went unused) lets the next ask come
// shortly, as it does for the composer, rather than holding it off half a minute.
cloudTurnOn.warm(PROJECT)
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(calls.splice(0), [["prepare", PROJECT]], "pressing Start makes its machine ahead")
const { prepareCloudNow } = await import("@/state/prewarm")
const laterAt = Date.now() + 120_000
prepareCloudNow("/Users/me/later", laterAt)
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(calls.splice(0), [["prepare", "/Users/me/later"]], "the first ask")
prepareCloudNow("/Users/me/later", laterAt + 1_000)
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(calls.splice(0), [], "not again at once")
prepareCloudNow("/Users/me/later", laterAt + 2_500)
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(calls.splice(0), [["prepare", "/Users/me/later"]], "asked again shortly after \"later\"")

// 11. Start opens the first Thread in the project with Cloud chosen, Settings closed, its machine made ahead.
const opened: string[] = []
let closed = 0
page.addEventListener("mako:close-settings", () => closed++)
Object.assign(actions, { newConversationIn: async (folder: string) => (opened.push(folder), true) })
await cloudTurnOn.startThread(API.folder)
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(opened, [API.folder])
assert.equal(closed, 1, "Settings closed")
assert.equal(runPlaceStore.get().cloud, true, "Cloud chosen for the new Thread")

console.log("Cloud turn-on: the invite and Check now, getting ready, ready in plain words, a machine warming, one thing at a time that needs the person, retries only in Details, on with how it went, the sidebar line, Start's machine ahead and its first cloud Thread")
