#!/usr/bin/env node
/**
 * No UI check waits a fixed time for something to happen. A check that sleeps 300 ms and then reads the page passes
 * where the page is quick and fails where it isn't: a busy runner, a slowed shard (`MAKO_UI_CPU_THROTTLE`), a page
 * that does more than it did. The audit of December 2026 found the UI suites' failures were mostly such races, and the
 * rest layout shifts under a press (`press` in `scripts/lib/test-window.mjs`). A check waits on what it means: a DOM
 * state, an event, a frame, the page saying it settled.
 *
 * Flagged: an awaited fixed wait, `await wait(300)` (any helper called `wait`, `pause`, `sleep` or `delay`),
 * `await new Promise((done) => setTimeout(done, 300))`, `await setTimeout(300)` (`node:timers/promises`), and either
 * inside an awaited `Promise.all`. Allowed: the same inside a `for`, `while` or `do` loop of the same function, where a
 * short wait between reads of a condition is a poll, not a sleep; and a `setTimeout` racing a real wait
 * (`Promise.race`), which only bounds it.
 *
 * The UI test scripts read: `scripts/test-*-ui*.{mjs,tsx}` and `scripts/lib/*-ui.mjs`.
 *
 *   node scripts/check-ui-sleeps.mjs              check
 *   node scripts/check-ui-sleeps.mjs --test       also show it flags and passes what it means to
 */
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

/**
 * Files that still sleep, as of 2026-12-08: every UI check but the thirteen kept on pull requests (moves-ui,
 * phone-open-ui, phone-composer-ui, queued-edit-ui, clipboard-ui, composer-undo-ui, follow-ui, limit-notice-ui,
 * inbox-ui, lazy-pieces-ui, page-fit-ui, checkpoints-ui and workspace-ui), which are being cut, moved to the nightly
 * run (`NIGHTLY` in `ci-suites.mjs`, reviewed on 2027-01-05) or rewritten as Node tests. A file here that no longer
 * exists is skipped. Take a file off once it waits on what it means; never add one.
 */
const ALLOWED = new Set([
  "scripts/test-account-kinds-ui.mjs",
  "scripts/test-agent-ask-ui.mjs",
  "scripts/test-agent-load-ui.mjs",
  "scripts/test-apex-dialog-ui.mjs",
  "scripts/test-apex-folders-ui.mjs",
  "scripts/test-apex-handoff-ui.mjs",
  "scripts/test-apex-proposal-ui.mjs",
  "scripts/test-apex-suggestions-ui.mjs",
  "scripts/test-appshot-ui.mjs",
  "scripts/test-ask-steps-ui.mjs",
  "scripts/test-automation-routing-ui.mjs",
  "scripts/test-browser-settings-ui.mjs",
  "scripts/test-capability-menu-ui.mjs",
  "scripts/test-carried-history-ui.mjs",
  "scripts/test-changes-steps-ui.mjs",
  "scripts/test-cloud-spend-ui.mjs",
  "scripts/test-cloud-turn-on-ui.mjs",
  "scripts/test-commit-ui.mjs",
  "scripts/test-fin-pips-ui.mjs",
  "scripts/test-fin-view-keeps-ui.mjs",
  "scripts/test-folder-hold-ui.mjs",
  "scripts/test-fork-opening-ui.mjs",
  "scripts/test-git-workbench-ui.mjs",
  "scripts/test-harness-install-ui.mjs",
  "scripts/test-history-ui.mjs",
  "scripts/test-image-markup-ui.mjs",
  "scripts/test-kept-session-ui.mjs",
  "scripts/test-led-apex-notes-ui.mjs",
  "scripts/test-live-history-ui.mjs",
  "scripts/test-model-connections-ui.mjs",
  "scripts/test-needs-you-ui.mjs",
  "scripts/test-opening-send-ui.mjs",
  "scripts/test-orch-ui.mjs",
  "scripts/test-phone-rail-ui.mjs",
  "scripts/test-phone-scroll-ui.mjs",
  "scripts/test-placed-fin-ui.mjs",
  "scripts/test-provider-ui.mjs",
  "scripts/test-pulls-ui.mjs",
  "scripts/test-question-card-ui.mjs",
  "scripts/test-rail-calm-ui.mjs",
  "scripts/test-rail-health-ui.mjs",
  "scripts/test-rail-stable-ui.mjs",
  "scripts/test-rail-ui.mjs",
  "scripts/test-recipe-approval-ui.mjs",
  "scripts/test-recovery-notice-ui.mjs",
  "scripts/test-reload-selection-ui.mjs",
  "scripts/test-review-ui.mjs",
  "scripts/test-run-out-ui.mjs",
  "scripts/test-sent-attachment-ui.mjs",
  "scripts/test-session-picker-ui.mjs",
  "scripts/test-settings-rows-ui.mjs",
  "scripts/test-shared-thread-ui.tsx",
  "scripts/test-shiver-card-ui.mjs",
  "scripts/test-side-ui.mjs",
  "scripts/test-stage-panes-ui.mjs",
  "scripts/test-terminal-ui.mjs",
  "scripts/test-tool-rows-ui.mjs",
  "scripts/test-transcript-events-ui.mjs",
  "scripts/test-transcript-send-ui.mjs",
  "scripts/test-turn-fold-ui.mjs",
  "scripts/test-turn-wait-ui.mjs",
  "scripts/test-web-desk-ui.mjs",
])

const SLEEPS = new Set(["wait", "pause", "sleep", "delay"])

/** The node a call or expression is awaited by, through parentheses, `Promise.all([...])` and `a ? b : c`. */
function awaitedBy(node) {
  let at = node
  for (;;) {
    const parent = at.parent
    if (!parent) return undefined
    if (ts.isParenthesizedExpression(parent) || (ts.isConditionalExpression(parent) && parent.condition !== at)) at = parent
    else if (ts.isArrayLiteralExpression(parent) && ts.isCallExpression(parent.parent) && promiseCall(parent.parent) === "all") at = parent.parent
    else if (ts.isAwaitExpression(parent)) return parent
    else return undefined
  }
}

/** `all`, `allSettled` or `race` for `Promise.<that>(…)`. */
function promiseCall(call) {
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression) || callee.expression.text !== "Promise") return undefined
  return callee.name.text === "allSettled" ? "all" : callee.name.text
}

/** Whether `node` is a fixed wait: a sleep helper's call, `setTimeout(ms)` from timers/promises, or a promise a timer resolves. */
function fixedWait(node) {
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    const name = node.expression.text
    if (SLEEPS.has(name) && node.arguments.length >= 1) return `${name}(${node.arguments[0].getText()})`
    if (name === "setTimeout" && node.arguments.length >= 1 && !isFunction(node.arguments[0])) return `setTimeout(${node.arguments[0].getText()})`
    return undefined
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Promise" && node.arguments?.length === 1) {
    const executor = node.arguments[0]
    if (!isFunction(executor) || !executor.parameters.length) return undefined
    const resolve = executor.parameters[0].name.getText()
    // The executor does nothing but start a timer that settles it.
    const body = ts.isBlock(executor.body) ? (executor.body.statements.length === 1 && ts.isExpressionStatement(executor.body.statements[0]) ? executor.body.statements[0].expression : undefined) : executor.body
    if (!body || !ts.isCallExpression(body) || !ts.isIdentifier(body.expression) || body.expression.text !== "setTimeout") return undefined
    const [callback, ms] = body.arguments
    const settles = callback && (callback.getText() === resolve || (isFunction(callback) && callback.getText().includes(`${resolve}(`)))
    return settles ? `new Promise(… setTimeout(${resolve}, ${ms?.getText() ?? ""}))` : undefined
  }
  return undefined
}

const isFunction = (node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node)

/** Whether `node` sits in a `for`, `while` or `do` loop of its own function: its body, condition or step. */
function inPoll(node) {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isFunctionLike(at)) return false
    if (ts.isForStatement(at) || ts.isWhileStatement(at) || ts.isDoStatement(at)) return true
  }
  return false
}

/** Each fixed wait `source` awaits outside a poll, as `{ line, what }`. */
export function sleeps(source, name = "check.mjs") {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.JS)
  const found = []
  const visit = (node) => {
    const what = fixedWait(node)
    if (what && awaitedBy(node) && !inPoll(node)) found.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, what })
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

if (process.argv.includes("--test")) {
  // Each a module, as every check is: in a script, `await (x)` is a call of a function named `await`.
  const flagged = (source) => sleeps(`export {}\n${source}`).length
  for (const bad of [
    "await wait(300)",
    "const f = async () => { await pause(WATCH_MS) }",
    "await new Promise((done) => setTimeout(done, 200))",
    "await new Promise(resolve => { setTimeout(resolve, 50) })",
    "await new Promise((done) => setTimeout(() => done(true), 80))",
    "await (sleep(100))",
    "await Promise.all([burst ? evaluate('x') : wait(300), during?.()])",
    "import { setTimeout } from 'node:timers/promises'\nawait setTimeout(500)",
    "for (const each of list) { await delay(30) }",
    "while (true) { const later = async () => { await wait(10) } }",
  ]) if (flagged(bad) !== 1) throw new Error(`missed: ${bad}`)
  for (const good of [
    "while (!(await evaluate(code))) await new Promise((done) => setTimeout(done, 30))",
    "for (const end = Date.now() + 1_000; Date.now() < end; await wait(20)) read()",
    "do { await sleep(16) } while (!ready())",
    "for (;;) { if (await done()) break; await pause(50) }",
    "await Promise.race([loading, new Promise((_, fail) => setTimeout(() => fail(new Error('slow')), 30_000))])",
    "await Promise.race([animations, new Promise((done) => setTimeout(done, 800))])",
    "const wait = (ms) => new Promise((done) => setTimeout(done, ms))",
    "const watchdog = setTimeout(() => app.exit(1), 180_000)",
    "await evaluate('new Promise((done) => setTimeout(done, 300))')",
    "wait(300).then(go)",
  ]) if (flagged(good)) throw new Error(`flagged: ${good}`)
  if (sleeps("const a = 1\n\nawait wait(5)")[0]?.line !== 3) throw new Error("the line of a sleep")
  console.log("UI sleeps --test: every kind it means to flag is flagged, and every poll, race and in-page timer passes")
}

const files = [
  ...readdirSync(join(root, "scripts")).filter((name) => /^test-.*-ui.*\.(mjs|tsx)$/.test(name)).map((name) => join("scripts", name)),
  ...readdirSync(join(root, "scripts/lib")).filter((name) => name.endsWith("-ui.mjs")).map((name) => join("scripts/lib", name)),
].sort()
const allowed = [...ALLOWED].filter((path) => existsSync(join(root, path)))
const problems = files.filter((path) => !ALLOWED.has(path)).flatMap((path) => sleeps(readFileSync(join(root, path), "utf8"), path).map(({ line, what }) => `${path}:${line}: awaits a fixed ${what}. Wait on what it means instead: a DOM state, an event, a frame, the page saying it settled (a short wait between reads in a loop is a poll and passes)`))
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`UI sleeps: none of the ${files.length - allowed.length} UI test scripts checked awaits a fixed wait outside a poll${allowed.length ? ` (${allowed.length} leaving pull requests are allowed, ${relative(root, fileURLToPath(import.meta.url))}'s ALLOWED)` : ""}`)
