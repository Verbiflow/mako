#!/usr/bin/env node
/**
 * Every Chromium the repository starts on a profile of its own passes the shared no-keychain flags,
 * `ownProfileChromiumFlags()` from `@mako/control-runtime/chromium-flags`, directly or through `HEADLESS_CHROME_ARGS`
 * (`scripts/lib/headless-chrome.ts`). Without them a scratch profile asks macOS for the "Chromium Safe Storage" item
 * and the person sees a keychain dialog. While that dialog is open, every agent's sign-in read from the keychain waits
 * behind it: on 2026-12-11 one benchmark's Chrome for Testing held it for over an hour, Fins failed as signed out and
 * Mako had to be restarted (docs/browser-and-computer-control.md, "Chromium and the keychain").
 *
 * Flagged: an array of arguments holding a Chromium launch flag (`--remote-debugging-port`, `--remote-debugging-pipe`,
 * `--user-data-dir=`, `--headless=new`) that doesn't also spread the shared flags, counting arrays nested in it through
 * spreads and conditionals; and an object with Playwright's `ignoreDefaultArgs`, which drops the no-keychain flags
 * Playwright adds itself, unless the same object passes the shared flags. A plain Playwright launch keeps Playwright's
 * own and passes. A list a test loops over (`for (const flag of [...])`) is not a launch.
 *
 *   node scripts/check-chromium-launch-flags.mjs              check
 *   node scripts/check-chromium-launch-flags.mjs --test       also show it flags and passes what it means to
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

/** Launches that rightly go without the shared flags, each with why. Never add a scratch or test Chromium here. */
const ALLOWED = new Map([
  ["packages/control-runtime/src/control-session.ts", "opens the person's own application on its own profile, whose saved data their real keychain guards"],
  ["packages/host/src/application/local-update-installer.ts", "starts Mako itself on macOS, passing --use-mock-keychain inline"],
  ["scripts/lib/packaged-app.mjs", "starts Mako itself, passing --use-mock-keychain inline"],
  ["scripts/test-packaged-startup.mjs", "starts Mako itself, passing --use-mock-keychain inline"],
  ["scripts/test-shared-runtime.mjs", "starts Mako itself; the full run signs a scratch home in through the real keychain on purpose"],
  ["scripts/smoke-windows-install.mjs", "Windows only, where Chromium keeps its key with DPAPI and never asks"],
  ["scripts/test-browser-windows.mjs", "Windows only, where Chromium keeps its key with DPAPI and never asks"],
])

const LAUNCH_FLAG = /^--(remote-debugging-(port|pipe)(=|$)|user-data-dir=|headless=)/
const SHARED = /\bownProfileChromiumFlags\s*\(|\bHEADLESS_CHROME_ARGS\b/

/** The text a string or template literal starts with, for matching a flag. */
function literalStart(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text
  return undefined
}

/** The outermost array `node` sits in, through arrays, spreads, conditionals and parentheses. */
function outermostArray(node) {
  let array
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isArrayLiteralExpression(at)) array = at
    else if (!(ts.isSpreadElement(at) || ts.isConditionalExpression(at) || ts.isParenthesizedExpression(at) || ts.isBinaryExpression(at))) break
  }
  return array
}

/** Each launch in `source` that bypasses the shared flags, as `{ line, what }`. */
export function bypasses(source, name = "check.mjs") {
  const kind = name.endsWith(".tsx") ? ts.ScriptKind.TSX : name.endsWith(".ts") || name.endsWith(".mts") ? ts.ScriptKind.TS : ts.ScriptKind.JS
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, kind)
  const found = []
  const seen = new Set()
  const line = (node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
  const visit = (node) => {
    const text = literalStart(node)
    if (text !== undefined && LAUNCH_FLAG.test(text)) {
      const array = outermostArray(node)
      const looped = array && ts.isForOfStatement(array.parent) && array.parent.expression === array
      if (array && !looped && !seen.has(array) && !SHARED.test(array.getText(file))) {
        seen.add(array)
        found.push({ line: line(array), what: `starts Chromium with ${text.split("=")[0]} but not the shared no-keychain flags` })
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const ignores = node.properties.find((property) => property.name && ts.isIdentifier(property.name) && property.name.text === "ignoreDefaultArgs")
      if (ignores && !SHARED.test(node.getText(file))) found.push({ line: line(ignores), what: "drops Playwright's default arguments, its no-keychain flags with them, without passing the shared ones" })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

if (process.argv.includes("--test")) {
  const flagged = (source) => bypasses(source).length
  for (const bad of [
    // The launch that held the keychain: a scratch Chrome for Testing started by hand.
    "spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'])",
    "const args = [`--remote-debugging-port=${port}`, '--no-first-run']",
    "spawn(chrome, ['--no-first-run', ...(piped ? ['--remote-debugging-pipe'] : [])])",
    "spawn(chrome, ['--headless=new', '--screenshot', url])",
    "await chromium.launch({ ignoreDefaultArgs: true, args: ['--mute-audio'] })",
    "await chromium.launchPersistentContext(dir, { ignoreDefaultArgs: ['--use-mock-keychain'] })",
  ]) if (flagged(bad) !== 1) throw new Error(`missed: ${bad}`)
  for (const good of [
    "spawn(chrome, ['--headless=new', ...ownProfileChromiumFlags(), '--remote-debugging-port=0'])",
    "spawn(chrome, [...HEADLESS_CHROME_ARGS, '--remote-debugging-port=0', `--user-data-dir=${dir}`])",
    "spawn(chrome, ['--no-first-run', ...ownProfileChromiumFlags(), ...(piped ? ['--remote-debugging-pipe'] : [])])",
    "await chromium.launch({ args: ['--mute-audio'] })",
    "await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'], args: [...ownProfileChromiumFlags()] })",
    "for (const flag of ['--remote-debugging-pipe', '--enable-unsafe-extension-debugging']) assert.ok(args.includes(flag))",
    "assert.ok(args.includes('--remote-debugging-port=0'))",
    "const help = 'pass --headless to run it unseen'",
    // A Node child's own `--headless` mode is not Chromium's.
    "spawn(process.execPath, [entry, '--headless', JSON.stringify(spec)])",
  ]) if (flagged(good)) throw new Error(`flagged: ${good}`)
  if (bypasses("const a = 1\n\nspawn(c, ['--remote-debugging-port=0'])")[0]?.line !== 3) throw new Error("the line of a launch")
  console.log("Chromium launch flags --test: every launch that bypasses the shared flags is flagged, and every launch through them passes")
}

const files = execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((path) => path && !path.startsWith("ignore/") && !path.includes("node_modules/") && !path.endsWith(".d.ts") && path !== "scripts/check-chromium-launch-flags.mjs")
  .filter((path) => existsSync(join(root, path)))
const stale = [...ALLOWED.keys()].filter((path) => !existsSync(join(root, path)))
const problems = []
for (const path of files) {
  if (ALLOWED.has(path)) continue
  const source = readFileSync(join(root, path), "utf8")
  if (!/--(remote-debugging-(port|pipe)|user-data-dir=|headless=)|ignoreDefaultArgs/.test(source)) continue
  for (const { line, what } of bypasses(source, path)) problems.push(`${path}:${line}: ${what}. Spread ownProfileChromiumFlags() from @mako/control-runtime/chromium-flags into its arguments (or HEADLESS_CHROME_ARGS from scripts/lib/headless-chrome.ts)`)
}
for (const path of stale) problems.push(`${path}: allowed in check-chromium-launch-flags.mjs but gone; take it off ALLOWED`)
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`Chromium launch flags: every Chromium launch in ${files.length} source files passes the shared no-keychain flags (${ALLOWED.size} allowed with a reason)`)
