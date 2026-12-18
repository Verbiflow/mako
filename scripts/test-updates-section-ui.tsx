import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { testScratch } from "./lib/test-scratch.mjs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { renderToStaticMarkup } from "react-dom/server"
import { Git } from "@mako/git"
import { Updates } from "@mako/host/application/updates"
import { resolveHostEnvironment } from "@mako/host/base/host-environment"
import { store } from "../src/state/session"
import { buildUncommitted, readUncommitted } from "../packages/host/src/application/local-update-source"
import { buildMetadataAt } from "../packages/host/src/base/build-identity"
import type { BuildIdentity, CheckoutStanding, RevisionChanges, UncommittedChanges, UpdateInstallation, UpdateSource, UpdateSourcePlan } from "../packages/host/src/contracts/app-lifecycle"
import { buildRevisionText, missingDependenciesText, updateSourceText } from "../packages/host/src/contracts/update-source-text"
import { UpdatesSection } from "../src/components/settings/updates-section"
import { applicationStore, sayAutomaticInstall } from "../src/state/application"
import { UpdatePill } from "../src/components/shell/update-pill"
import { updatesStore } from "../src/state/updates"

/**
 * Settings › Maintenance for a locally signed install says what Build will take
 * before it runs: the upstream's new changes and the one click that builds
 * them clean without touching the checkout, beside it the checkout as it is
 * with every uncommitted file and who changed it, or the revision already
 * installed. After a build, the revisions on either side, where it came
 * from, how long it took and what changed; after a failure, whose it is and
 * what to do.
 */

const INSTALLED = "9a7a5c0c4c9be872bbbbab91721f326d461fa830"
const UPSTREAM = "079f9b315af4593fec599bf9926fad1797dbec64"
const LOCAL = "4be1d02a7e93c5f18a0d6b2c97e4f3a1d8c0b5e6"
const CHANGES: RevisionChanges = {
  from: INSTALLED,
  count: 21,
  titles: ["Proofs and tests run harnesses in a home of their own (#189)", "Sync the last 30 days whole (#188)"],
}
const build: BuildIdentity = { id: "b9c5c96a71e04f0d", builtAt: "2026-10-28T08:22:00.000Z", revision: INSTALLED, dirty: false }
type Checkout = Extract<UpdateSource, { kind: "checkout" }>
const plan = (recommended: UpdateSourcePlan["recommended"], standing: CheckoutStanding, installed: { upstream?: boolean | null; checkout?: boolean } = {}): UpdateSourcePlan => ({
  recommended,
  upstream: installed.upstream === null ? null : { installed: installed.upstream ?? false },
  checkout: { standing, installed: installed.checkout ?? false },
})
const reading = (overrides: Partial<Checkout> = {}): Checkout => ({
  kind: "checkout",
  head: INSTALLED,
  branch: "main",
  upstream: { name: "origin/main", commit: UPSTREAM, branch: "main" },
  ahead: 0,
  behind: 21,
  changed: 0,
  untracked: 0,
  uncommitted: { count: 0, files: [] },
  fetch: { kind: "fetched" },
  plan: plan("upstream", "behind"),
  target: UPSTREAM,
  changes: CHANGES,
  readAt: "2026-10-28T08:20:00.000Z",
  ...overrides,
})
updatesStore.set({ version: "0.0.1", status: "unsupported" })
const draw = (installation: Partial<UpdateInstallation>) => {
  applicationStore.set({
    installation: { distribution: "local", build, source: "/Users/developer/Projects/mako", local: { kind: "idle" }, checkout: null, reading: false, installed: null, ...installation },
    lifecycle: { revision: "r", operation: { kind: "idle" }, work: [] },
    busy: false,
    error: null,
  })
  return renderToStaticMarkup(<UpdatesSection />).replaceAll("&#x27;", "'")
}
const ENTITIES = new Map([["&lt;", "<"], ["&gt;", ">"], ["&quot;", '"'], ["&#x27;", "'"], ["&amp;", "&"]])
/** Text as the page reads it: each entity decoded once, in one pass. */
const decode = (text: string) => text.replace(/&(?:lt|gt|quot|#x27|amp);/g, (entity) => ENTITIES.get(entity) ?? entity)
/**
 * Each button's label, read tag by tag. React escapes `<` and `>` in every
 * text node and attribute value it renders, so in its markup each `<` opens
 * a tag and the next `>` closes it; the text between tags inside a button is
 * its label.
 */
function buttons(page: string): string[] {
  // The update's own controls: About's links at the foot (`data-about-mako`) are read by `aboutButtons`.
  const foot = page.indexOf("data-about-mako")
  const html = foot === -1 ? page : page.slice(0, page.lastIndexOf("<", foot))
  const labels: string[] = []
  let label: string | null = null
  for (let at = 0; at < html.length; ) {
    if (html[at] === "<") {
      const end = html.indexOf(">", at)
      assert.notEqual(end, -1, "every tag React renders closes")
      const tag = html.slice(at + 1, end)
      if (tag === "/button") {
        if (label !== null) labels.push(decode(label).trim())
        label = null
      } else if (tag === "button" || tag.startsWith("button ")) label = ""
      at = end + 1
    } else {
      const next = html.indexOf("<", at)
      const stop = next === -1 ? html.length : next
      if (label !== null) label += html.slice(at, stop)
      at = stop
    }
  }
  return labels
}

// The day this was written: 21 merged pull requests on origin/main, the checkout clean and behind.
const behind = draw({ checkout: reading() })
assert.match(behind, /data-testid="update-title"[^>]*>21 new changes on origin\/main</)
assert.match(behind, /Mako builds origin\/main at 079f9b31 in a clean copy of its own and leaves your checkout exactly as it is\. main is 21 commits behind origin\/main\./)
assert.deepEqual(buttons(behind), ["Change…", "Update to origin/main 079f9b31 (21 new changes)", "Build main 9a7a5c0c as it is", "Check again"])
assert.match(behind, /main at 9a7a5c0c · origin\/main at 079f9b31/)
assert.match(behind, /Revision <span[^>]*>9a7a5c0c<\/span> · Build <span[^>]*>b9c5c96a71e04f0d/, "the installed revision is on the page, not in a tooltip")
assert.match(behind, /Proofs and tests run harnesses in a home of their own \(#189\)/)
assert.match(behind, /and 19 more/)

// Already installed: no build to start.
const current = draw({ build: { ...build, revision: UPSTREAM }, checkout: reading({ head: UPSTREAM, behind: 0, plan: plan(null, "level", { upstream: true, checkout: true }), changes: { from: UPSTREAM, count: 0, titles: [] } }) })
assert.match(current, /You're already on 079f9b31/)
assert.match(current, /Your installed app was built from origin\/main at its newest commit\./)
assert.deepEqual(buttons(current), ["Change…", "Check again"])
// About folded in at the foot: its links, once, after the update's controls.
{
  const at = current.indexOf("data-about-mako")
  assert.notEqual(at, -1, "Updates ends with what About said")
  const foot = current.slice(current.lastIndexOf("<", at))
  for (const link of ["GitHub", "Report an issue", "Elastic License 2.0"]) assert.ok(foot.includes(link), `the foot offers ${link}`)
}

// Behind with another session's uncommitted files, the day three updates built old code: Build takes the upstream
// clean and leaves them out, naming each and who changed it; the checkout as it is, with them, stands beside it.
const dirty = draw({ checkout: reading({ changed: 3, untracked: 1, uncommitted: { count: 4, files: [{ path: "packages/git/src/run.ts", change: "edited", by: ["Speed up the Git runner"] }, { path: "notes.md", change: "untracked", by: ["you"] }] } }) })
assert.match(dirty, /21 new changes on origin\/main/)
assert.match(decode(dirty), /main is 21 commits behind origin\/main, and it has uncommitted changes in 3 files and 1 untracked file, changed by “Speed up the Git runner” and you, that this build leaves out\./)
assert.deepEqual(buttons(dirty), ["Change…", "Update to origin/main 079f9b31 (21 new changes)", "Build main 9a7a5c0c with 4 uncommitted changes", "Check again"])
assert.match(dirty, /<summary[^>]*>.*Leaves out 4 uncommitted changes<\/summary>/)
assert.match(dirty, />packages\/git\/src\/run\.ts<\/span><span[^>]*>Edited · Speed up the Git runner</)
assert.match(dirty, /aria-label="Uncommitted changes this build leaves out"/)
assert.match(dirty, /Mako never moves or changes the checkout\./)

// Every uncommitted file Build takes is named before it runs: a count on the card, the files behind it.
const SHARED: UncommittedChanges = {
  count: 41,
  files: [
    { path: "packages/host/src/conversations/live-runtime.ts", change: "edited" },
    { path: "src/components/settings/sync-status.tsx", change: "renamed", from: "src/components/settings/sync-section.tsx" },
    { path: "packages/host/src/base/heap-watch.ts", change: "untracked" },
  ],
}
const taking = draw({ checkout: reading({ head: LOCAL, ahead: 1, behind: 0, changed: 39, untracked: 2, uncommitted: SHARED, plan: plan("checkout", "ahead"), target: LOCAL }) })
assert.match(taking, /<summary[^>]*>.*Includes 41 uncommitted changes<\/summary>/)
assert.match(taking, /aria-label="Uncommitted changes Build takes"/)
assert.match(taking, /packages\/host\/src\/conversations\/live-runtime\.ts<\/span><span[^>]*>Edited</)
assert.match(taking, />src\/components\/settings\/sync-status\.tsx<\/span><span[^>]*>Renamed from src\/components\/settings\/sync-section\.tsx</)
assert.match(taking, />packages\/host\/src\/base\/heap-watch\.ts<\/span><span[^>]*>Untracked</)
assert.match(taking, /and 38 more/)
assert.doesNotMatch(draw({ checkout: reading() }), /data-testid="uncommitted"/, "a clean checkout says nothing of them")
// Already installed, nothing to build: nothing taken either.
assert.doesNotMatch(draw({ checkout: reading({ head: UPSTREAM, behind: 0, uncommitted: SHARED, plan: plan(null, "level", { upstream: true, checkout: true }) }) }), /Uncommitted changes Build takes/)

// Another branch behind the upstream: named, never switched, offered beside the upstream.
const branch = draw({ checkout: reading({ head: LOCAL, branch: "approval-bar", ahead: 2, plan: plan("upstream", "branch") }) })
assert.match(branch, /The checkout is on approval-bar, not main/)
assert.deepEqual(buttons(branch), ["Change…", "Update to origin/main 079f9b31 (21 new changes)", "Build approval-bar 4be1d02a as it is", "Check again"])
const branchInstalled = draw({ build: { ...build, revision: LOCAL }, checkout: reading({ head: LOCAL, branch: "approval-bar", plan: plan("upstream", "branch", { checkout: true }) }) })
assert.deepEqual(buttons(branchInstalled), ["Change…", "Update to origin/main 079f9b31 (21 new changes)", "Check again"], "the installed revision isn't offered again")
// The checkout's own commits on top of the upstream: built as it is, the upstream offered instead.
const ahead = draw({ checkout: reading({ head: LOCAL, ahead: 2, behind: 0, plan: plan("checkout", "ahead"), target: LOCAL }) })
assert.match(ahead, /main has 2 commits origin\/main doesn't\. Mako builds main as it is, at 4be1d02a\./)
assert.deepEqual(buttons(ahead), ["Change…", "Build main 4be1d02a", "Build origin/main 079f9b31 instead", "Check again"])

// Diverged.
const diverged = draw({ checkout: reading({ head: LOCAL, ahead: 2, plan: plan("upstream", "diverged") }) })
assert.match(diverged, /main has 2 commits origin\/main doesn't and is 21 commits behind it/)

// Offline: said once, and what the reading compared with instead.
const offline = draw({ checkout: reading({ fetch: { kind: "failed", reason: "origin didn't answer in 15 seconds" } }) })
assert.match(offline, /Couldn't reach origin: origin didn't answer in 15 seconds\. This compares with what was fetched from it before\./)
assert.deepEqual(buttons(offline), ["Change…", "Update to origin/main 079f9b31 (21 new changes)", "Build main 9a7a5c0c as it is", "Check again"], "what was fetched before still updates")

// Reading: the checkout row says so while the fetch runs.
const checking = draw({ reading: true })
assert.match(checking, /Checking your checkout/)
assert.match(checking, /aria-label="Checking"/)
assert.match(buttons(checking).join("|"), /Checking…/)

// A folder Git can't read: no build to offer.
const unreadable = draw({ checkout: { kind: "unreadable", reason: "/Users/developer/Projects/mako isn't a Git checkout, so Mako can't tell which revision it holds." } })
assert.match(unreadable, /Mako can't read the checkout/)
assert.deepEqual(buttons(unreadable), ["Change…", "Check again"])

// Building names where from and the revision it builds.
const building = draw({ checkout: reading({ head: UPSTREAM, behind: 0, plan: plan("upstream", "level") }), local: { kind: "building", phase: "packaging", from: "upstream", revision: UPSTREAM } })
const progress = building.match(/<ol[^>]*aria-label="Build progress"[^>]*>(.*?)<\/ol>/)?.[1] ?? ""
assert.equal(progress.replace(/<[^>]*>/g, ""), "PrepareBuildPackageVerify")
assert.match(progress, /<li aria-current="step"[^>]*><div[^>]*><\/div><span[^>]*>Package<\/span><\/li>/)
assert.match(building, /Building origin\/main 079f9b31/)
assert.match(building, /Building in a clean copy of Mako's own; your checkout isn't touched\./)
assert.deepEqual(buttons(building), ["Change…", "Building…"])

// The upstream's package-lock.json lists more than the copy holds: the build installs it there first, and says so, on the Prepare step.
const installing = draw({
  checkout: reading({ head: UPSTREAM, behind: 0, plan: plan("upstream", "level") }),
  local: { kind: "building", phase: "installing", revision: UPSTREAM, dependencies: { count: 4, names: ["@mako/web-client", "esbuild", "vite"] } },
})
assert.match(installing, /data-testid="update-title"[^>]*>Installing dependencies…</)
assert.match(installing, /package-lock\.json lists 4 packages the checkout hasn't installed: @mako\/web-client, esbuild, vite and 1 more\. Mako is running npm install in its own copy before it builds\. Your checkout, installed app and agents stay as they are\./)
assert.match(installing, /<li aria-current="step"[^>]*><div[^>]*><\/div><span[^>]*>Prepare<\/span><\/li>/, "installing is part of Prepare")
assert.deepEqual(buttons(installing), ["Change…", "Building…"])
// Once it's installed, the build names its revision again.
assert.match(draw({ local: { kind: "building", phase: "copying", revision: UPSTREAM } }), /Building 079f9b31/)
// Refused: the checkout's own edits to package-lock.json, and what to run.
const refusal = "The update couldn't install dependencies: package-lock.json lists a package the checkout hasn't installed: @mako/web-client. The checkout has uncommitted changes to package-lock.json, so Mako won't run npm install there for you. Commit or discard them, or run npm install yourself, then build again. Your installed app and agents were not changed."
const command = "cd '/Users/developer/Projects/mako' && npm install"
const refused = draw({ checkout: reading({ head: LOCAL, ahead: 1, behind: 0, changed: 1, plan: plan("checkout", "ahead"), target: LOCAL }), local: { kind: "error", message: refusal, command } })
assert.ok(decode(refused).includes(`<p>${refusal}</p>`), "the refusal is said whole")
assert.ok(decode(refused).includes(`data-testid="update-command">${command}</code>`), "and the command to run by hand stands apart, to copy whole")
assert.doesNotMatch(draw({ local: { kind: "error", message: "The update failed during packaging: x" } }), /update-command/, "a failure with no command to run shows none")
assert.deepEqual(buttons(refused), ["Change…", "Build 4be1d02a with local changes", "Build origin/main 079f9b31 instead", "Check again"], "and Build is there to try again once it's resolved")
// A failure the build could word: whose it is, what to do, and what the command printed behind it.
const codeFailure = { step: "checking" as const, blame: "code" as const, what: "Checking (test:application) failed on origin/main at 079f9b31.", next: "It fails the same way for anyone on this commit, so wait for a fix on origin/main, then build again.", details: "AssertionError: with nobody to choose, unsure fails" }
const failedOnCode = decode(draw({ checkout: reading(), local: { kind: "error", message: `${codeFailure.what} ${codeFailure.next} Your installed app and agents were not changed.`, failure: codeFailure } }))
assert.match(failedOnCode, /data-testid="update-failure"><p><span[^>]*>The code:<\/span> Checking \(test:application\) failed on origin\/main at 079f9b31\.<\/p><p[^>]*>It fails the same way for anyone on this commit/)
assert.match(failedOnCode, /What it printed<\/summary><pre[^>]*>AssertionError: with nobody to choose, unsure fails<\/pre>/)
const machineFailure = { step: "compiling" as const, blame: "machine" as const, what: "Compiling failed: the Mac ran out of open files.", next: "This is the Mac, not the code. Wait for agents and builds to finish, then build again." }
assert.match(decode(draw({ checkout: reading(), local: { kind: "error", message: "x", failure: machineFailure } })), /<span[^>]*>This Mac:<\/span> Compiling failed: the Mac ran out of open files\./)
assert.equal(missingDependenciesText({ count: 1, names: ["dep"] }), "package-lock.json lists a package the checkout hasn't installed: dep.")
assert.equal(missingDependenciesText({ count: 2, names: ["a", "b"] }), "package-lock.json lists 2 packages the checkout hasn't installed: a and b.")
assert.equal(missingDependenciesText({ count: 3, names: ["a", "b", "c"] }), "package-lock.json lists 3 packages the checkout hasn't installed: a, b and c.")

// Ready: both revisions, where it came from and how long it took, and what changed.
const ready = draw({ checkout: reading(), local: { kind: "ready", build: { ...build, id: "c41e7d2f9a0b3e65", revision: UPSTREAM }, changes: CHANGES, from: "upstream", took: { ms: 312_000, steps: {} } } })
assert.match(ready, /data-testid="update-transition"[^>]*><span[^>]*>9a7a5c0c<\/span>.*079f9b31.*· 21 changes.*Signature verified/)
assert.match(ready, /Built in 5 min from origin\/main in a clean copy; your checkout wasn't touched\./)

// A Mac too busy to time the update: never "failed"; Retry measures again rather than building again, and it installs
// anyway on request. Measuring again rebuilds nothing.
const level = reading({ head: UPSTREAM, behind: 0, plan: plan("upstream", "level") })
const busyMac = draw({ checkout: level, local: { kind: "ready", build: { ...build, id: "c41e7d2f9a0b3e65", revision: UPSTREAM }, changes: CHANGES, from: "upstream", took: { ms: 312_000, steps: {} }, performance: { rows: ["merge/merge large (same): +43% beside 9a7a5c0c, between −4% and +71%, 15 rounds, 12 busy"], machine: "other work 12.6 of 14 cores, load average 26.7, memory normal", busy: ["other work kept 12.6 of 14 cores busy"], measuredAt: "2026-10-28T09:01:00.000Z" } } })
assert.match(busyMac, /data-testid="update-performance"/)
assert.match(decode(busyMac), /other work kept 12\.6 of 14 cores busy/)
assert.doesNotMatch(busyMac, /role="alert"/, "a Mac too busy to measure isn't a failed update")
assert.doesNotMatch(busyMac, /failed/)
assert.ok(buttons(busyMac).includes("Retry") && buttons(busyMac).includes("Install anyway"), `Retry and Install anyway: ${buttons(busyMac)}`)
assert.ok(!buttons(busyMac).includes("Build again"), "Retry measures again instead")
const remeasuring = draw({ checkout: level, local: { kind: "building", phase: "checking", remeasuring: true, revision: UPSTREAM } })
assert.match(remeasuring, /data-testid="update-title"[^>]*>Measuring performance again</)
assert.doesNotMatch(remeasuring, /aria-label="Build progress"/, "measuring again rebuilds nothing")
const slowerFailure = { step: "checking" as const, blame: "code" as const, what: "The performance check found a timing clearly slower than the code before it, measured beside it on this Mac: merge/merge large (same): +61% beside 9a7a5c0c, between +48% and +77%, 7 rounds, 0 busy.", next: "That's the code, not the Mac: a Mac too busy to tell reads as unsure, never slower. Build again once a fix lands." }
assert.match(decode(draw({ checkout: level, local: { kind: "error", message: `${slowerFailure.what} ${slowerFailure.next}`, failure: slowerFailure } })), /<span[^>]*>The code:<\/span> The performance check found a timing clearly slower than the code before it/)
const installFailure = { step: "installing" as const, blame: "machine" as const, what: "npm install didn't finish within 10 minutes, so Mako stopped it. Run npm install yourself to see the whole error, then build again.", next: "This is the network or the Mac, not the code. Build again when it's back." }
const installFailed = decode(draw({ checkout: level, local: { kind: "error", message: `${installFailure.what} ${installFailure.next}`, failure: installFailure, command } }))
assert.match(installFailed, /npm install didn't finish within 10 minutes/)
assert.ok(installFailed.includes(`data-testid="update-command">${command}</code>`), "with the command to run by hand")

// A build with uncommitted files says so on the way in, and lists the ones it took, read from the build itself.
const readyDirty = draw({ local: { kind: "ready", build: { ...build, id: "c41e7d2f9a0b3e65", revision: UPSTREAM, dirty: true, uncommitted: SHARED }, changes: CHANGES } })
assert.match(readyDirty, /data-testid="update-transition"[^>]*>.*079f9b31<\/span><span[^>]*>with 41 uncommitted changes<\/span>/)
assert.match(readyDirty, /aria-label="Uncommitted changes in this update"/)
assert.doesNotMatch(readyDirty, /Uncommitted changes Build takes/, "once built, the build's own list replaces the reading's")

// Installed from Settings: what this build brought, under its revision.
const installed = draw({ build: { ...build, id: "c41e7d2f9a0b3e65", revision: UPSTREAM }, installed: CHANGES, checkout: reading({ head: UPSTREAM, behind: 0, plan: plan(null, "level", { upstream: true, checkout: true }), changes: { from: UPSTREAM, count: 0, titles: [] } }) })
assert.match(installed, /Updated from <span[^>]*>9a7a5c0c<\/span> · 21 changes in this build/)
assert.match(installed, /aria-label="Changes in this build"/)

// The installed app's own metadata, end to end: Settings reads a checkout's uncommitted files as it takes its copy,
// hands them to packaging, package-mac.mjs stamps them into the bundle's makoBuild, and the installed app's host reads
// its bundle and Settings lists them under the installed revision.
const scratch = testScratch("mako-updates-metadata-")
const git = new Git()
try {
  // Running the compiled desk from source is still a checkout, even without a Vite server.
  const previous = store.get()
  store.set({ platform: "win32", machine: { fileManager: "file-manager", chooseFolder: true } })
  await writeFile(join(scratch, "package.json"), JSON.stringify({ name: "mako", version: "0.0.1" }))
  const host = (env: NodeJS.ProcessEnv, appRoot = scratch) => new Updates({
    git, environment: resolveHostEnvironment({ env, platform: "win32", home: scratch, appRoot }), emit: () => {},
    desktop: { state: () => undefined, check: async () => assert.fail("no public feed"), install: async () => assert.fail("no installer") },
  })
  const updater = host({ MAKO_PROD: "1" })
  const checkout = updater.installation()
  assert.equal(checkout.distribution, "development")
  assert.equal(checkout.source, scratch)
  assert.equal(checkout.defaultCheckout, true)
  assert.throws(() => updater.assertReady(), /Prepare and verify/)
  const source = decode(draw(checkout))
  assert.match(source, /git clone --branch main --single-branch https:\/\/github.com\/Verbiflow\/mako.git mako-next/)
  assert.match(source, /npm\.cmd ci --ignore-scripts/)
  assert.match(source, /npm\.cmd run build/)
  assert.ok(source.includes(String.raw`.\node_modules\.bin\electron.cmd . --mako-prod`))
  assert.match(source, /reopen the original checkout/)
  assert.doesNotMatch(source, /git pull|git reset|public update feed|Preparing an update|Install update/)
  assert.deepEqual(buttons(source), ["Review and build", "Open checkout", "View commits", "Copy rebuild steps", "Quit when idle"])
  applicationStore.set({ lifecycle: { revision: "waiting", work: [], operation: { kind: "waiting", action: "quit" } } })
  assert.ok(buttons(renderToStaticMarkup(<UpdatesSection />)).includes("Cancel quit"))
  for (const env of [{}, { MAKO_PROD: "1", MAKO_PROFILE: "test" }, { MAKO_PROD: "1", MAKO_DATA_ROOT: join(scratch, "custom") }]) {
    const custom = draw(host(env).installation())
    assert.doesNotMatch(custom, /--mako-prod|Review and build|Switch when idle/)
    assert.match(custom, /same profile and environment/)
  }
  store.set({ machine: { fileManager: null, chooseFolder: false } })
  assert.ok(!buttons(draw(checkout)).includes("Open checkout"), "no folder action without a file manager")
  const bundle = join(scratch, "resources", "app")
  await mkdir(bundle, { recursive: true })
  const packaged = async (makoDistribution: "signed" | "unsigned") => {
    await writeFile(join(bundle, "package.json"), JSON.stringify({ name: "mako", version: "0.0.1", makoDistribution }))
    const install = host({}, bundle).installation()
    assert.equal(install.source, null)
    assert.equal(install.defaultCheckout, undefined)
    return install
  }
  const unsigned = await packaged("unsigned")
  const installer = draw(unsigned)
  assert.match(installer, /Mako-Setup-x64.exe/)
  assert.match(installer, /SHA256SUMS-windows.txt/)
  assert.deepEqual(buttons(installer), ["Windows builds"])
  assert.doesNotMatch(installer, /git clone|public update feed|Install update/)
  const release = await packaged("signed")
  assert.deepEqual(buttons(draw(release)), ["Check for updates"])
  updatesStore.set({ version: "0.0.1", status: "ready", available: "0.0.2" })
  assert.deepEqual(buttons(draw(release)), ["Install update", "Check for updates"])
  for (const other of [checkout, unsigned]) assert.ok(!buttons(draw(other)).includes("Install update"), "a stale release state gives no install action")
  updatesStore.set({ version: "0.0.1", status: "unsupported" })
  store.set({ platform: "darwin" })
  assert.deepEqual(buttons(draw(unsigned)), [])
  store.set({ platform: previous.platform, machine: previous.machine })

  const repo = join(scratch, "checkout")
  const gitIn = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@example.invalid", GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@example.invalid" } })
  execFileSync("git", ["init", "-q", "-b", "main", repo])
  await writeFile(join(repo, "app.ts"), "one\n")
  await writeFile(join(repo, "old name.ts"), "two\n")
  gitIn("add", ".")
  gitIn("commit", "-qm", "First")
  await writeFile(join(repo, "app.ts"), "someone's edit\n")
  gitIn("mv", "old name.ts", "new name.ts")
  await writeFile(join(repo, "draft.md"), "not added\n")
  const uncommitted = await readUncommitted(git, repo)
  // As LocalUpdates passes it to the packaging step, and package-mac.mjs stamps it.
  const taken = await buildUncommitted({ MAKO_BUILD_UNCOMMITTED: JSON.stringify(uncommitted), MAKO_BUILD_DIRTY: "1" }, async () => assert.fail("read again"))
  const app = join(scratch, "app")
  execFileSync("mkdir", ["-p", app])
  await writeFile(join(app, "package.json"), JSON.stringify({ name: "mako", makoBuild: { ...build, ...taken } }))
  const stamped = buildMetadataAt(app).makoBuild
  assert.deepEqual(stamped?.uncommitted, { count: 3, files: [{ path: "app.ts", change: "edited" }, { path: "new name.ts", change: "renamed", from: "old name.ts" }, { path: "draft.md", change: "untracked" }] })
  const installedDirty = decode(draw({ build: stamped }))
  assert.match(installedDirty, /Revision <span[^>]*>9a7a5c0c<\/span> with 3 uncommitted changes · Build/)
  assert.match(installedDirty, /aria-label="Uncommitted changes in the installed app"/)
  assert.match(installedDirty, />app\.ts<\/span><span[^>]*>Edited</)
  assert.match(installedDirty, />new name\.ts<\/span><span[^>]*>Renamed from old name\.ts</)
  assert.match(installedDirty, />draft\.md<\/span><span[^>]*>Untracked</)
  assert.equal(buildRevisionText(stamped!), "9a7a5c0c with 3 uncommitted changes", "the CLI says it in the same words")
  // A build stamped before the list, or by an updater that passed only that it was dirty, says only that.
  const unnamed = draw({ build: { ...build, dirty: true } })
  assert.match(unnamed, /Revision <span[^>]*>9a7a5c0c<\/span> with uncommitted changes · Build/)
  assert.doesNotMatch(unnamed, /data-testid="uncommitted"/)
  const clean = draw({ build })
  assert.doesNotMatch(clean, /data-testid="uncommitted"/, "a clean build lists none")
  assert.match(clean, /Revision <span[^>]*>9a7a5c0c<\/span> · Build/, "and says none")
} finally {
  await git.close()
  await rm(scratch, { recursive: true, force: true })
}

// Building and installing by itself: a switch under the source, what it does now, and how the installed app was made.
{
  const auto = { on: true, step: { kind: "watching" as const }, lookedAt: null, nextAt: null, failed: null }
  const watching = decode(draw({ checkout: reading(), auto }))
  assert.match(watching, /data-testid="update-automatic"/)
  assert.match(watching, /Builds and installs itself when agents are quiet/)
  assert.match(watching, /role="switch" aria-label="Build and install updates by itself" aria-checked="true"/)
  assert.match(watching, /Builds origin\/main in a clean copy when it moves, never your uncommitted files, and installs once agents are quiet or at a safe point\./)
  const off = decode(draw({ checkout: reading(), auto: { ...auto, on: false, step: { kind: "off" } } }))
  assert.match(off, /aria-checked="false"/)
  assert.match(off, /Off\. Mako builds and installs only when you choose\./)
  const waiting = decode(draw({ checkout: reading(), auto: { ...auto, step: { kind: "waiting", revision: UPSTREAM, for: "turns", since: "2026-10-28T08:20:00.000Z", safeAt: "2026-10-28T09:20:00.000Z" } }, local: { kind: "ready", build: { ...build, revision: UPSTREAM, from: "upstream", automatic: true }, changes: CHANGES, from: "upstream", automatic: true } }))
  assert.match(waiting, /Built origin\/main at 079f9b31; it installs once no agent has worked for a while, and Mako reopens by itself\./)
  assert.match(waiting, /Mako built it by itself and installs it once agents are quiet or at a safe point\./)
  assert.match(waiting, /If agents are still working at [^,]+, it installs once you(&#x27;|’|')re away: their turns pause and go on after it\./)
  const elsewhere = decode(draw({ checkout: reading(), auto: { ...auto, step: { kind: "unavailable", why: "This copy of Mako runs from outside /Applications/Mako.app, so it doesn't update itself." } } }))
  assert.match(elsewhere, /role="switch"[^>]*disabled=""/)
  assert.match(elsewhere, /runs from outside \/Applications\/Mako\.app/)
  assert.doesNotMatch(decode(draw({ source: null, auto })), /update-automatic/, "nothing to say before a checkout is chosen")
  const selfBuilt = decode(draw({ build: { ...build, from: "upstream", automatic: true } }))
  assert.match(selfBuilt, /Revision <span[^>]*>9a7a5c0c<\/span> built by itself · Build/)
}

// The title bar says Restart to update for any ready build, a local one as much as a release, and keeps saying it until
// it installs: before 2026-12-10 a local build showed only in Settings, so a build that waited all evening went unseen.
{
  const pill = (installation: Partial<UpdateInstallation>) => {
    draw(installation)
    return renderToStaticMarkup(<UpdatePill />)
  }
  assert.equal(pill({}), "", "nothing ready, nothing said")
  const ready = pill({ local: { kind: "ready", build: { ...build, revision: UPSTREAM, from: "upstream", automatic: true }, changes: CHANGES, from: "upstream", automatic: true } })
  assert.match(ready, /data-testid="restart-to-update"/)
  assert.match(ready, />Restart to update</)
  assert.match(ready, /Restart into 079f9b31\./)
  updatesStore.set({ version: "0.0.1", status: "ready", available: "0.0.2" })
  assert.match(pill({}), /Restart into 0\.0\.2\./, "a downloaded release says the same")
  updatesStore.set({ version: "0.0.1", status: "unsupported" })
}

// Mako says its own install once, in the first window that hears it.
{
  const said = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => said.get(key) ?? null, setItem: (key: string, value: string) => void said.set(key, value) } })
  const installation = (at: string): UpdateInstallation => ({ distribution: "local", build, source: null, local: { kind: "idle" }, checkout: null, reading: false, installed: null, auto: { on: true, step: { kind: "watching" }, lookedAt: null, nextAt: null, failed: null, installed: { revision: UPSTREAM, at, handedOff: 2 } } })
  sayAutomaticInstall(installation("2026-10-28T09:20:00.000Z"))
  assert.deepEqual([...said.values()], [`${UPSTREAM}@2026-10-28T09:20:00.000Z`])
  sayAutomaticInstall(installation("2026-10-29T09:20:00.000Z"))
  assert.deepEqual([...said.values()], [`${UPSTREAM}@2026-10-29T09:20:00.000Z`], "a later install is said again")
  Reflect.deleteProperty(globalThis, "localStorage")
}

// The CLI reads the same words.
const text = updateSourceText(reading())
assert.equal(text.action, "Update to origin/main 079f9b31 (21 new changes)")
assert.equal(updateSourceText(reading({ behind: 1, changes: { from: INSTALLED, count: 1, titles: ["One"] } })).action, "Update to origin/main 079f9b31 (1 new change)")
assert.equal(updateSourceText(reading({ upstream: null, behind: 0, plan: plan("checkout", "no-upstream", { upstream: null }), target: INSTALLED })).action, "Build main 9a7a5c0c")
assert.match(updateSourceText(reading({ branch: null, plan: plan("upstream", "detached") })).detail, /The checkout's HEAD isn't on a branch\./)

console.log("Updates section: says what Build will take before it runs (the upstream clean by default when behind or dirty, the checkout as it is beside it, already installed, another branch, ahead, diverged, offline, unreadable), names every uncommitted file and who changed it, names where from and the revision it builds, says when it installs dependencies first and why it won't, says whose a failure is and what to do, and shows both revisions, where it came from, how long it took, the changes and the uncommitted files once built and once installed")
