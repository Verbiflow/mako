import { readFileSync, readdirSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import ts from "typescript"

/**
 * A person's origin is taken where the person acts, never once an await is over. Every change to the screen takes an
 * `Origin` (`src/state/screen-origin.ts`), and the type checker holds that one is passed, but not when it was taken:
 * `await x(); acp.activate(personNow(), k)` compiles, and claims the person's newer intent for an older action. Made on
 * a slow link, it opens over what the person opened meanwhile and lets go of an ask held for its listing, which then
 * never opens. The same goes for moving the intent late (`moveIntent`, the Inbox's, Automations' or Pulls' panes) and
 * for a raw store write of the active conversation or the Thread viewed made late outside its action's origin.
 *
 * The browser has no async context, so this reads where each one sits, across all of src: after an await in its
 * function, or in a callback that runs later (`then`, `catch`, `finally`, a timer, a frame, a microtask). A function
 * that takes an origin itself at once (as `showAutomation` does) is read the same way where it's called, through every
 * function that calls it at once, by name or by a name it's given (`const back = backToApex`), across files; so is one
 * handed to a later callback by reference. A store's `subscribe` callback runs later, at whatever changes the store.
 * A callback handed to any other function (`forEach`, `startTransition`) runs as late as where it's written. A change
 * made inside `asWindow` or `by.apply` is marked, as one is under a check that the action's own intent still stands
 * (`if (by.mine())`, or an early return when it doesn't).
 *
 *   node scripts/check-late-origins.mjs [--test]
 */
const TAKES = /(^|\.)(personNow|claimOpen|moveIntent|inboxView\.(pendingOpen|beginOpen|open|close|toggle)|automationsPane\.(open|close)|pullsPane\.(open|close))$/
const STORES = /^(acpStore|threadsStore|viewerStore)\.set$/
const WRAPS = /^(asWindow|[\w.]+\.apply)$/
const INTENT = /\b(current|mine|currentOpen|still)\(\)/
const LATER = /^(then|catch|finally|setTimeout|requestAnimationFrame|queueMicrotask|subscribe)$/

/**
 * Sites that take an origin late and are sound as they stand, each with why. A key is the file, the function and the
 * call, as the check prints them.
 */
const SOUND = new Map([
  ["src/components/automations/automation-editor.tsx leave automationsBack", "what it awaits is the confirm dialog, and what ends the wait is the person's own Discard: the page goes back in their press"],
  ["src/components/shell/app-shell.tsx (anonymous) bootHost", "the window's start, in a microtask queued as the shell mounts: no event of the person's runs before a microtask, so the intent it notes is the one the window started under"],
])

/** The callee as it's named: `(await import("m")).acp.open` is `acp.open`. */
function calleeOf(call, source) {
  return call.expression.getText(source).replace(/^\(.*\)\./s, "").replace(/\?\./g, ".")
}

/** A store write that changes the active conversation, the Thread viewed or the pane in focus. */
function writesScreen(call, source) {
  const [set] = call.arguments
  return STORES.test(calleeOf(call, source)) && set !== undefined && ts.isObjectLiteralExpression(set) &&
    set.properties.some((property) => property.name !== undefined && ts.isIdentifier(property.name) && /^(activeKey|viewing|focusedPaneId)$/.test(property.name.text))
}

/** A function's names: its own, or the variable or property it's given to, and `object.name` for an object's method. */
function namesOf(fn) {
  const own = fn.name && ts.isIdentifier(fn.name) ? fn.name.text : undefined
  const parent = fn.parent
  const given = parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && ts.isIdentifier(parent.name) ? parent.name.text : undefined
  const name = own ?? given
  if (!name) return []
  const holder = ts.isMethodDeclaration(fn) || (parent && ts.isPropertyAssignment(parent)) ? (ts.isMethodDeclaration(fn) ? fn.parent : parent.parent) : undefined
  const object = holder && ts.isObjectLiteralExpression(holder) && holder.parent && ts.isVariableDeclaration(holder.parent) && ts.isIdentifier(holder.parent.name) ? holder.parent.name.text : undefined
  return object ? [`${object}.${name}`] : [name]
}

/** Whether a statement always leaves, so the awaits in it don't make what follows it late. */
function leaves(statement) {
  const last = statement && ts.isBlock(statement) ? statement.statements.at(-1) : statement
  if (last && ts.isBlock(last)) return leaves(last)
  return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last))
}

/** Whether `node` sits inside a marked change, or under a check that its action's intent still stands. */
function marked(node, fn, source) {
  for (let at = node; at && at !== fn; at = at.parent) {
    const parent = at.parent
    if (!parent) break
    if (ts.isCallExpression(parent) && parent.arguments.includes(at) && WRAPS.test(calleeOf(parent, source))) return true
    if (ts.isIfStatement(parent) && parent.thenStatement === at && INTENT.test(parent.expression.getText(source))) return true
    if (ts.isConditionalExpression(parent) && parent.whenTrue === at && INTENT.test(parent.condition.getText(source))) return true
    if (ts.isBinaryExpression(parent) && parent.right === at && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && INTENT.test(parent.left.getText(source))) return true
    if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      for (const statement of parent.statements) {
        if (statement === at) break
        if (ts.isIfStatement(statement) && INTENT.test(statement.expression.getText(source)) && leaves(statement.thenStatement)) return true
      }
    }
  }
  return false
}

/** The file a module specifier names among `files`, or nothing for a package's. */
function moduleFile(from, specifier, files) {
  const base = specifier.startsWith("@/") ? `src/${specifier.slice(2)}` : specifier.startsWith(".") ? join(dirname(from), specifier) : undefined
  if (base === undefined) return undefined
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => `${base}${end}`).find((path) => files.has(path))
}

/** The module an `import("m")`, awaited or not, reads. */
function importOf(node) {
  const call = ts.isAwaitExpression(node) ? node.expression : node
  return ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword && call.arguments[0] && ts.isStringLiteral(call.arguments[0]) ? call.arguments[0].text : undefined
}

/**
 * Reads one file: each function's calls made at once and whether it takes an origin at once, and every call made late,
 * each by the function it names (`file#name`, or `file#object.name` for an object's method), to be judged once every
 * file's functions are known.
 */
function read(path, text, files) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true)
  const functions = []
  const late = []
  const local = new Set()
  /**
   * The names this file gives a function that's named elsewhere (`const back = backToApex`), by the block they're
   * declared in, each with what it names: a use reads the nearest one around it, as the language does, so the same
   * name given another function elsewhere in the file neither adds a finding nor hides one.
   */
  const aliases = new Map()
  /** The block, function or file a declaration made at `node` belongs to. */
  const scopeOf = (node) => {
    let at = node.parent
    while (at && !(ts.isBlock(at) || ts.isSourceFile(at) || ts.isModuleBlock(at) || ts.isCaseBlock(at) || ts.isFunctionLike(at))) at = at.parent
    return at
  }
  /**
   * What a name stands for once every alias around it is followed: `back` in `const go = back; const back = open`
   * is `open`. A chain that comes back on itself (code the type checker refuses) stops where it would repeat.
   */
  const unalias = (node) => {
    const seen = new Set()
    let at = node
    while (ts.isIdentifier(at) && !seen.has(at)) {
      seen.add(at)
      let named
      for (let scope = at.parent; scope && !named; scope = scope.parent) named = aliases.get(scope)?.get(at.text)
      if (!named) break
      at = named
    }
    return at
  }
  /** A name this file binds to another module's export (`*` for the module itself). */
  const imported = new Map()
  const bind = (pattern, module) => {
    const file = moduleFile(path, module, files)
    if (!file) return
    if (ts.isIdentifier(pattern)) imported.set(pattern.text, { file, name: "*" })
    else if (ts.isObjectBindingPattern(pattern)) {
      for (const element of pattern.elements) {
        const name = element.propertyName ?? element.name
        if (ts.isIdentifier(element.name) && ts.isIdentifier(name)) imported.set(element.name.text, { file, name: name.text })
      }
    }
  }
  const at = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const visit = (node, fn, state, own) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.importClause?.namedBindings) {
      const file = moduleFile(path, node.moduleSpecifier.text, files)
      const bindings = node.importClause.namedBindings
      if (file && ts.isNamespaceImport(bindings)) imported.set(bindings.name.text, { file, name: "*" })
      else if (file) for (const element of bindings.elements) imported.set(element.name.text, { file, name: (element.propertyName ?? element.name).text })
      return
    }
    if (ts.isVariableDeclaration(node) && node.initializer && importOf(node.initializer)) bind(node.name, importOf(node.initializer))
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isIdentifier(node.initializer) || ts.isPropertyAccessExpression(node.initializer))) {
      const scope = scopeOf(node)
      aliases.set(scope, (aliases.get(scope) ?? new Map()).set(node.name.text, node.initializer))
    }
    if (ts.isFunctionLike(node) && node !== fn && "body" in node && node.body) {
      const call = node.parent && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node) ? node.parent : undefined
      const later = call !== undefined && LATER.test(ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText(source))
      // `import("m").then(({ show }) => show())`
      if (later && ts.isPropertyAccessExpression(call.expression) && importOf(call.expression.expression) && node.parameters[0]) bind(node.parameters[0].name, importOf(call.expression.expression))
      // A function run later than it's written is part of the one it's written in only as a late call; any other is its
      // own function, run when it's called, and also part of the one it's written in when it's handed straight on.
      const names = namesOf(node)
      for (const name of names) local.add(name)
      const record = { names: names.map((name) => `${path}#${name}`), takes: false, calls: [] }
      functions.push(record)
      // What's taken inside a marked change (`asWindow`, `by.apply`) is that change's, and takes nothing of the person's.
      const handedOn = call !== undefined && !later && !WRAPS.test(calleeOf(call, source))
      ts.forEachChild(node, (child) => visit(child, node, { late: later || (handedOn && state.late) }, handedOn && !state.late ? [record, ...own] : [record]))
      return
    }
    if (ts.isIfStatement(node)) {
      visit(node.expression, fn, state, own)
      const before = state.late
      let after = before
      for (const branch of [node.thenStatement, node.elseStatement]) {
        if (!branch) continue
        state.late = before
        visit(branch, fn, state, own)
        if (!leaves(branch)) after ||= state.late
      }
      state.late = after
      return
    }
    if (ts.isSwitchStatement(node)) {
      visit(node.expression, fn, state, own)
      // A clause begins as late as the switch did, or as the clause it falls into from; one that always leaves takes
      // its awaits with it, and one that breaks takes them past the switch.
      const before = state.late
      let after = before
      let falling = false
      for (const clause of node.caseBlock.clauses) {
        state.late = before || falling
        for (const statement of clause.statements) visit(statement, fn, state, own)
        const last = clause.statements.at(-1)
        const left = leaves(last)
        const broke = last !== undefined && (ts.isBreakStatement(last) || (ts.isBlock(last) && ts.isBreakStatement(last.statements.at(-1) ?? last)))
        falling = !left && !broke && state.late
        if (!left) after ||= state.late
      }
      state.late = after
      return
    }
    if (ts.isAwaitExpression(node)) {
      ts.forEachChild(node, (child) => visit(child, fn, state, own))
      state.late = true
      return
    }
    if (ts.isCallExpression(node)) {
      const callee = calleeOf(node, source)
      const taking = TAKES.test(callee) || (ts.isIdentifier(node.expression) && TAKES.test(calleeOf({ expression: unalias(node.expression) }, source)))
      const where = namesOf(fn)[0] ?? "(anonymous)"
      if (state.late) {
        if (!marked(node, fn, source)) late.push({ line: at(node), call: callee, target: node.expression, in: where, direct: taking || writesScreen(node, source) })
      } else {
        for (const record of own) {
          if (taking) record.takes = true
          else record.calls.push(node.expression)
        }
      }
      // A function handed by name to a callback that runs later is called late.
      const name = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(source)
      if (LATER.test(name)) {
        for (const argument of node.arguments) {
          if (ts.isIdentifier(argument) || ts.isPropertyAccessExpression(argument)) late.push({ line: at(argument), call: argument.getText(source), target: argument, in: where, direct: false })
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, fn, state, own))
  }
  visit(source, source, { late: false }, [{ names: [], takes: false, calls: [] }])
  /** The function a callee names: one of this file's, or an import's. */
  const resolve = (callee) => {
    let target = callee
    while (ts.isParenthesizedExpression(target) || ts.isNonNullExpression(target)) target = target.expression
    if (ts.isIdentifier(target)) {
      if (local.has(target.text)) return `${path}#${target.text}`
      const named = unalias(target)
      if (named !== target) return resolve(named)
      const from = imported.get(target.text)
      return from && from.name !== "*" ? `${from.file}#${from.name}` : undefined
    }
    if (!ts.isPropertyAccessExpression(target)) return undefined
    let object = target.expression
    while (ts.isParenthesizedExpression(object)) object = object.expression
    const method = target.name.text
    const module = importOf(object)
    if (module) {
      const file = moduleFile(path, module, files)
      return file && `${file}#${method}`
    }
    if (!ts.isIdentifier(object)) return undefined
    const from = imported.get(object.text)
    if (from) return from.name === "*" ? `${from.file}#${method}` : `${from.file}#${from.name}.${method}`
    return `${path}#${object.text}.${method}`
  }
  for (const record of functions) record.calls = record.calls.map(resolve).filter(Boolean)
  for (const site of late) site.target = resolve(site.target)
  return { functions, late }
}

/** Every function that takes an origin at once, itself or through one it calls at once. */
function takers(files) {
  const all = files.flatMap((file) => file.functions)
  const taking = new Set(all.filter((fn) => fn.takes).flatMap((fn) => fn.names))
  for (let grew = true; grew;) {
    grew = false
    for (const fn of all) {
      if (fn.names.every((name) => taking.has(name)) || !fn.calls.some((call) => taking.has(call))) continue
      for (const name of fn.names) taking.add(name)
      grew = true
    }
  }
  return taking
}

/** Every origin taken late across `sources` (path to text): its file, line, call and function. */
export function lateOrigins(sources) {
  const files = [...sources].map(([path, text]) => ({ path, ...read(path, text, sources) }))
  const taking = takers(files)
  return files.flatMap((file) => file.late
    .filter((site) => site.direct || (site.target !== undefined && taking.has(site.target)))
    .map((site) => ({ path: file.path, line: site.line, call: site.call, in: site.in })))
}

if (process.argv.includes("--test")) {
  const { default: assert } = await import("node:assert/strict")
  const said = (text, more = {}) => lateOrigins(new Map([["a.ts", text], ...Object.entries(more)])).map((site) => `${site.line}: ${site.call}`)
  assert.deepEqual(said("async function f() { await x(); acp.activate(personNow(), k) }"), ["1: personNow"])
  assert.deepEqual(said("async function f() { const by = personNow(); await x(); acp.activate(by, k) }"), [], "taken at once")
  assert.deepEqual(said("async function f() { await x(); inboxView.beginOpen() }"), ["1: inboxView.beginOpen"])
  assert.deepEqual(said("async function f() { await x(); pullsPane.close() }"), ["1: pullsPane.close"], "the intent moved late")
  assert.deepEqual(said("function f() { x().then(() => acp.open(personNow(), k)) }"), ["1: personNow"], "a callback that runs later")
  assert.deepEqual(said("function f() { setTimeout(() => moveIntent(), 0) }"), ["1: moveIntent"])
  assert.deepEqual(said("function f() { list(() => acp.open(personNow(), k)) }"), [], "a callback run where it's written")
  assert.deepEqual(said("async function f() { await x(); if (by.mine()) acp.open(personNow(), k) }"), [], "under the intent's check")
  assert.deepEqual(said("async function f() { await x(); if (!by.mine()) return\n acp.open(personNow(), k) }"), [])
  assert.deepEqual(said("async function f() { await x(); asWindow(() => acpStore.set({ activeKey: k })) }"), [])
  assert.deepEqual(said("async function f() { await x(); by.apply(() => acpStore.set({ activeKey: k })) }"), [])
  assert.deepEqual(said("async function f() { await x(); acpStore.set({ activeKey: k }) }"), ["1: acpStore.set"], "a raw write late")
  assert.deepEqual(said("async function f() { await x(); acpStore.set({ conversations: c }) }"), [], "a write that changes nothing on screen")
  assert.deepEqual(said("async function f() { if (a) { await x(); return } acp.open(personNow(), k) }"), [], "an await in a branch that returns")
  assert.deepEqual(said("async function f() { if (a) await x()\n acp.open(personNow(), k) }"), ["2: personNow"], "an await in a branch that goes on")
  assert.deepEqual(said("async function f(k) { switch (k) { case 1: await x(); return\n case 2: personNow() } }"), [], "a case after one that returns")
  assert.deepEqual(said("async function f(k) { switch (k) { case 1: await x()\n case 2: personNow() } }"), ["2: personNow"], "a case one falls into")
  assert.deepEqual(said("async function f(k) { switch (k) { case 1: { await x(); return }\n case 2: { personNow() } } }"), [], "a case after a block that returns")
  assert.deepEqual(said("async function f(k) { switch (k) { case 1: await x(); break\n case 2: personNow() }\n personNow() }"), ["3: personNow"], "past a case that breaks")
  assert.deepEqual(said("async function f() { await x(); const g = () => personNow() }"), [], "a function made late runs when it's called")
  assert.deepEqual(said("function open() { acp.open(personNow(), k) }\nasync function f() { await x(); open() }"), ["2: open"], "a function that takes one, called late")
  assert.deepEqual(said("async function open() { await y(); acp.open(personNow(), k) }\nasync function f() { await x(); open() }"), ["1: personNow"], "one that takes it late is flagged inside")
  assert.deepEqual(said("function open() { acp.open(personNow(), k) }\nfunction g() { open() }\nasync function f() { await x(); g() }"), ["3: g"], "through one that calls it")
  assert.deepEqual(said("const views = { show() { personNow() } }\nasync function f() { await x(); views.show() }"), ["2: views.show"], "an object's method")
  assert.deepEqual(said("function f() { import(\"./m\").then(({ show }) => show()) }", { "m.ts": "export function show() { personNow() }" }), ["1: show"], "one from another file")
  assert.deepEqual(said("import { show } from \"./m\"\nasync function f() { await x(); show() }", { "m.ts": "export function show() { personNow() }" }), ["2: show"], "an import")
  assert.deepEqual(said("import { actions } from \"./m\"\nasync function f() { await x(); actions.go() }", { "m.ts": "export const actions = { go() { pullsPane.close() } }" }), ["2: actions.go"], "an imported object's method")
  assert.deepEqual(said("async function f() { await x(); settle() }", { "m.ts": "function settle() { personNow() }" }), [], "another file's function of the same name")
  assert.deepEqual(said("async function f() { await x(); (await import(\"./m\")).show() }", { "m.ts": "export function show() { personNow() }" }), ["1: show"], "a module read in first")
  assert.deepEqual(said("function open() { list(() => personNow()) }\nasync function f() { await x(); open() }"), ["2: open"], "taken in a callback run at once")
  assert.deepEqual(said("function open(by) { by.apply(() => inboxView.close()) }\nasync function f() { await x(); open(by) }"), [], "the intent moved inside its origin's change")
  assert.deepEqual(said("function show() { personNow() }\nfunction f() { x().then(show) }"), ["2: show"], "one handed to a later callback")
  assert.deepEqual(said("function open(by) { acp.open(by, k) }\nasync function f() { const by = personNow(); await x(); open(by) }"), [], "one that takes its origin")
  assert.deepEqual(said("async function f() { await x(); [k].forEach((key) => acp.open(personNow(), key)) }"), ["1: personNow"], "a callback handed on late")
  assert.deepEqual(said("function back() { personNow() }\nasync function f() { await x(); [k].forEach(() => back()) }"), ["2: back"], "one that takes it, called in a callback handed on late")
  assert.deepEqual(said("function back() { personNow() }\nasync function f() { const go = back; await x(); go() }"), ["2: go"], "one that takes it, by another name")
  assert.deepEqual(said("async function f() { const take = personNow; await x(); acp.open(take(), k) }"), ["1: take"], "personNow by another name")
  assert.deepEqual(said("function back() { personNow() }\nasync function f() { const go = back; const again = go; await x(); again() }"), ["2: again"], "through a chain of names")
  assert.deepEqual(said("async function f() { const p1 = p2; const p2 = p1; await x(); p1() }"), [], "names that alias each other, which the type checker refuses, end")
  assert.deepEqual(said("function back() { personNow() }\nfunction quiet() {}\nasync function f() { const go = back; await x(); go() }\nfunction g() { const go = quiet; go() }"), ["3: go"], "a name given another function in another scope hides nothing")
  assert.deepEqual(said("function back() { personNow() }\nfunction quiet() {}\nfunction g() { const go = back; go() }\nasync function f() { const go = quiet; await x(); go() }"), [], "nor adds a finding")
  assert.deepEqual(said("function f() { store.subscribe(() => acp.open(personNow(), k)) }"), ["1: personNow"], "a store's subscriber")
  assert.deepEqual(said("async function f() { await x(); viewerStore.set({ focusedPaneId: p }) }"), ["1: viewerStore.set"], "the pane in focus written raw, late")
}

const root = new URL("..", import.meta.url).pathname
const walk = (folder) => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)])
const sources = new Map(walk(join(root, "src")).filter((path) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts")).map((path) => [relative(root, path), readFileSync(path, "utf8")]))
let failures = 0
const unused = new Set(SOUND.keys())
for (const site of lateOrigins(sources)) {
  const key = `${site.path} ${site.in} ${site.call}`
  unused.delete(key)
  if (SOUND.has(key)) continue
  failures++
  console.log(`${site.path}:${site.line}: ${site.call} in ${site.in} takes the person's origin after an await; take it where they act and pass it on`)
}
for (const key of unused) {
  failures++
  console.log(`check-late-origins.mjs names a sound site that's gone: ${key}`)
}
if (failures) process.exitCode = 1
else console.log("Every origin in src is taken where the person acts")
