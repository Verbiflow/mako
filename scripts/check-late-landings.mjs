import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

/**
 * What's on screen changes, in src/state, only as its change says where it came from. A window asked to open a
 * conversation it doesn't list yet holds the ask until the listing names it, and lets go at the first change to the
 * screen the window didn't make itself (`open-when-listed.ts`). A change made once an await is over (an answer that
 * came seconds later on a slow link) is the person's only if nothing was opened since: so it's made through `land`
 * (`landing` or `landsLater` in `screen-origin.ts`), run in `asWindow`, or made only while
 * the action's own intent still stands (`if (current())`, or an early return when it doesn't). Made bare, it lets go of
 * an ask the person made meanwhile, which then never opens. A send made late is held to the same, since a send of the
 * person's lets a held ask go too.
 *
 * A change made at once, in the person's own click, needs none of that, and the browser can't tell the two apart (it has
 * no async context), so this reads where each change sits: after an await in its function, or in a callback that runs
 * later. A callback handed to another function counts as run where it's written, so one an awaiting function calls
 * later (`buildOnce`'s send) is made through `land` by hand.
 *
 * A stopgap. It reads call sites by their syntax, so it misses a change made through a helper, an alias or a callback,
 * and it reads only src/state. It goes once each screen primitive takes a typed Origin, the change's source, as a
 * required argument, so the type checker holds every call to it.
 *
 *   node scripts/check-late-landings.mjs [--test]
 */
const SCREEN = /^(acp\.(activate|activateThread|deactivate|open|openThread)|threads\.(view|closeViewer)|threadViewingActions\.view|leaveViewerForLive|beginStart|showDraft|openRestored|viewer\.(activate|close|closePane|closeTab|focusPane|open|openAgentPane|openDiff|openInNewTab|openPlan|showAgent|splitPane)|openInPane|focusWorkbenchPane|closeWorkbenchPane|openConversation|personActed|acp\.(send|handoff|steer|steerQueued|interruptWith|resumeAndSend|resumeWith|openInteractive|startFresh|startWith)|(threads|threadContinuationActions)\.(reply|moveAndSend|forkAt|continueWith))$/
const WRAPS = /^(asWindow|land|landing\(.*\))$/s
const INTENT = /\b(current|mine|currentOpen|still)\(\)/
const LATER = /^(then|catch|finally|setTimeout|requestAnimationFrame|queueMicrotask)$/

/** Sites that change the screen late and are sound as they stand, each with why. */
const SOUND = new Map([
  ["session.ts openNewThread viewer.close", "it runs only once `actions.openTab` found its own open still current, with nothing awaited since"],
])

/** A call that changes what's on screen: one of the screen's own changes, or a store set of the active conversation or the Thread viewed. */
function changesScreen(call, source) {
  // `(await import("@/state/acp")).acp.open` is `acp.open`.
  const callee = call.expression.getText(source).replace(/^\(.*\)\./s, "")
  if (SCREEN.test(callee)) return true
  const [set] = call.arguments
  return /^(acpStore|threadsStore)\.set$/.test(callee) && set !== undefined && ts.isObjectLiteralExpression(set) &&
    set.properties.some((property) => property.name && ts.isIdentifier(property.name) && /^(activeKey|viewing)$/.test(property.name.text))
}

/** A function's name: its own, or the property or variable it's given to. */
function nameOf(fn) {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text
  const parent = fn.parent
  if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && ts.isIdentifier(parent.name)) return parent.name.text
  return "(anonymous)"
}

/** Every late change to the screen in `text` that says nothing of where it came from: its line, its call and its function. */
export function lateLandings(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const found = []
  const guarded = (node, fn) => {
    for (let at = node; at && at !== fn; at = at.parent) {
      const parent = at.parent
      if (!parent) break
      if (ts.isCallExpression(parent) && parent.arguments.includes(at) && WRAPS.test(parent.expression.getText(source))) return true
      if ((ts.isIfStatement(parent) && parent.thenStatement === at) || (ts.isConditionalExpression(parent) && parent.whenTrue === at))
        if (INTENT.test(parent.expression?.getText(source) ?? parent.condition.getText(source))) return true
      if (ts.isBinaryExpression(parent) && parent.right === at && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && INTENT.test(parent.left.getText(source))) return true
      // An early return when the intent no longer stands guards what follows it in the block.
      if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
        for (const statement of parent.statements) {
          if (statement === at) break
          if (ts.isIfStatement(statement) && INTENT.test(statement.expression.getText(source)) && /^\{?\s*return\b/.test(statement.thenStatement.getText(source))) return true
        }
      }
    }
    return false
  }
  const visit = (node, fn, state) => {
    if (ts.isFunctionLike(node) && node !== fn && node.body) {
      const call = node.parent && ts.isCallExpression(node.parent) ? node.parent : undefined
      const callee = call && (ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText(source))
      const inner = { late: Boolean(callee && LATER.test(callee)) }
      ts.forEachChild(node, (child) => visit(child, node, inner))
      return
    }
    // A branch that always leaves (a return or a throw at its end) takes its awaits with it: what follows the if is
    // only as late as what came before it.
    if (ts.isIfStatement(node)) {
      visit(node.expression, fn, state)
      for (const branch of [node.thenStatement, node.elseStatement]) {
        if (!branch) continue
        const before = state.late
        visit(branch, fn, state)
        const last = ts.isBlock(branch) ? branch.statements.at(-1) : branch
        if (last && (ts.isReturnStatement(last) || ts.isThrowStatement(last))) state.late = before
      }
      return
    }
    if (ts.isAwaitExpression(node)) {
      ts.forEachChild(node, (child) => visit(child, fn, state))
      state.late = true
      return
    }
    if (state.late && ts.isCallExpression(node) && changesScreen(node, source) && !guarded(node, fn)) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      found.push({ line, call: node.expression.getText(source), in: nameOf(fn) })
    }
    ts.forEachChild(node, (child) => visit(child, fn, state))
  }
  visit(source, source, { late: false })
  return found
}

if (process.argv.includes("--test")) {
  const { default: assert } = await import("node:assert/strict")
  const said = (text) => lateLandings("a.ts", text).map((site) => `${site.line}: ${site.call}`)
  assert.deepEqual(said("async function f() { await x(); acp.activate(k) }"), ["1: acp.activate"])
  assert.deepEqual(said("async function f() { acp.activate(k); await x() }"), [], "a change made at once")
  assert.deepEqual(said("async function f() { await x(); land(() => acp.activate(k)) }"), [])
  assert.deepEqual(said("async function f() { await x(); landing(mine)(() => acp.activate(k)) }"), [])
  assert.deepEqual(said("async function f() { await x(); if (current()) acp.open(k) }"), [])
  assert.deepEqual(said("async function f() { await x(); if (!current()) return\n acp.open(k) }"), [])
  assert.deepEqual(said("function f() { x().then(() => acp.open(k)) }"), ["1: acp.open"], "a callback that runs later")
  assert.deepEqual(said("async function f() { await x(); threadsStore.set({ viewing: v }); threadsStore.set({ run: r }) }"), ["1: threadsStore.set"], "a set of the Thread viewed")
  assert.deepEqual(said("function f() { x().then(() => asWindow(() => acp.open(k))) }"), [])
  assert.deepEqual(said("async function f() { await x(); const g = () => acp.open(k) }"), [], "a function made late runs when it's called")
  assert.deepEqual(said("async function f() { if (a) { await x(); return } acp.open(k) }"), [], "an await in a branch that returns")
  assert.deepEqual(said("async function f() { if (a) await x()\n acp.open(k) }"), ["2: acp.open"], "an await in a branch that goes on")
  assert.deepEqual(said("async function f() { await (await import(\"m\")).acp.open(k) }"), [], "the call the await is of")
  assert.deepEqual(said("async function f() { await x(); (await import(\"m\")).acp.open(k) }"), ["1: (await import(\"m\")).acp.open"], "a module read in first")
}

const dir = "src/state"
let failures = 0
for (const name of readdirSync(dir).filter((entry) => entry.endsWith(".ts"))) {
  const path = join(dir, name)
  for (const site of lateLandings(path, readFileSync(path, "utf8"))) {
    if (SOUND.has(`${name} ${site.in} ${site.call}`)) continue
    failures++
    console.error(`${path}:${site.line}: ${site.call} changes the screen, or lets a held ask go, once an await is over; make it through land, asWindow or an intent check (scripts/check-late-landings.mjs)`)
  }
}
if (failures) process.exitCode = 1
else console.log("Every late change to the screen in src/state says where it came from")
