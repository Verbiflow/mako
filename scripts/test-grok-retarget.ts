import assert from "node:assert/strict"
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import type { JsonValue } from "@mako/host/contracts/json"
import { createGrokAcpSource } from "@mako/host/harnesses/grok/acp"
import { relocateGrokSession, retargetGrokSession } from "@mako/host/harnesses/grok/session-source"
import { emitGrokSession } from "../packages/sessions/src/emit.ts"
import { GrokProvider } from "../packages/sessions/src/providers/grok.ts"
import { returnTrip } from "./lib/return-trip.ts"
import { seedThread } from "./lib/seed-readback.ts"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * A Grok session moved into another folder (`relocateGrokSession`) is told the new folder: every whole path under the
 * folder `summary.json` saved becomes the same path under the new one, in the context Grok replays to the model
 * (`chat_history.jsonl`'s `<user_info>` and the results that name paths) and in `summary.json`'s own folder. Its
 * transcript (`updates.jsonl`) keeps what happened, a sibling sharing the folder's start is left alone, both of macOS's
 * spellings of a temporary folder are taken, and paths are matched and written as JSON spells them.
 *
 * One that ran on a machine holding the folder at another path comes back into this device's folder, with its turns,
 * though the folder it was in here is still there (`prove-cloud-return.ts` has the real Grok open it).
 *
 *   npx tsx scripts/test-grok-retarget.ts
 */
const root = testScratch("mako-grok-retarget-")
const session = join(root, "session")
mkdirSync(session)
const main = "/private/tmp/project/main"
const to = '/private/tmp/project/work "tree"'
const userInfo = (path: string) => `<user_info>\nOS Version: macos\nWorkspace Path: ${path}\n</user_info>`
type Line = Record<string, string | Record<string, string> | { type: string; text: string }[]>
const line = (value: Line) => `${JSON.stringify(value)}\n`
const summary = { info: { id: "s1", cwd: main }, git_root_dir: `${main}/`, session_summary: "x" }
writeFileSync(join(session, "summary.json"), JSON.stringify(summary, null, 2))
writeFileSync(join(session, "chat_history.jsonl"), [
  line({ type: "system", content: "You are Grok." }),
  line({ type: "user", content: [{ type: "text", text: userInfo(main) }] }),
  line({ type: "tool", content: "read /tmp/project/main/notes.md and /private/tmp/project/main2/other.md" }),
].join(""))
const transcript = line({ sessionUpdate: "tool_call", rawInput: { path: `${main}/notes.md` } })
writeFileSync(join(session, "updates.jsonl"), transcript)

await retargetGrokSession(session, to)
const history = readFileSync(join(session, "chat_history.jsonl"), "utf8").split("\n").filter(Boolean).map((text) => JSON.parse(text))
assert.equal(history[1].content[0].text, userInfo(to), "the model is told the new folder")
assert.equal(history[2].content, `read ${to}/notes.md and /private/tmp/project/main2/other.md`, "both spellings of a path under it move, a sibling sharing its start doesn't")
const moved = JSON.parse(readFileSync(join(session, "summary.json"), "utf8"))
assert.deepEqual([moved.info.cwd, moved.git_root_dir, moved.session_summary], [to, `${to}/`, "x"], "the catalog lists it under the new folder, the rest as it was")
assert.equal(readFileSync(join(session, "updates.jsonl"), "utf8"), transcript, "the transcript keeps what happened")

// Again, or already there: nothing changes.
const before = readFileSync(join(session, "chat_history.jsonl"), "utf8")
await retargetGrokSession(session, to)
assert.equal(readFileSync(join(session, "chat_history.jsonl"), "utf8"), before)
// A session written by `cwd` with one line of context, moved to each folder in turn; what its context says after each.
const moves = (name: string, cwd: string, context: string, ...folders: string[]) => {
  const at = join(root, name)
  mkdirSync(at)
  writeFileSync(join(at, "summary.json"), JSON.stringify({ info: { cwd } }))
  writeFileSync(join(at, "chat_history.jsonl"), line({ type: "user", content: context }))
  return folders.reduce(async (said: Promise<string[]>, folder) => {
    const before = await said
    await retargetGrokSession(at, folder)
    return [...before, JSON.parse(readFileSync(join(at, "chat_history.jsonl"), "utf8")).content]
  }, Promise.resolve([]))
}
const context = (path: string) => `Workspace Path: ${path}\nread ${path}/x and ${path}/sub/y`

// Into a folder under the old one: a path already there stays, so nothing moves twice, a rerun after a crash
// changes nothing, and the move back takes the longer folder.
// A path already under the new folder counts as moved, so a rerun is safe; the cost is that /repo's own `sub` reads as
// the new folder, which is where the session now works anyway.
assert.deepEqual(await moves("under", "/repo", context("/repo"), "/repo/sub"), [
  "Workspace Path: /repo/sub\nread /repo/sub/x and /repo/sub/y",
], "everything under /repo moves under /repo/sub, and nothing twice")
assert.deepEqual(await moves("under-again", "/repo", "read /repo/sub/x", "/repo/sub", "/repo/sub"), ["read /repo/sub/x", "read /repo/sub/x"],
  "a path already under the new folder is never moved again, however many times it runs")
const rerun = join(root, "rerun")
mkdirSync(rerun)
// A crash after the context was written and before summary.json was: it still names the old folder.
writeFileSync(join(rerun, "summary.json"), JSON.stringify({ info: { cwd: "/repo" } }))
writeFileSync(join(rerun, "chat_history.jsonl"), line({ type: "user", content: "Workspace Path: /repo/sub\nread /repo/sub/x" }))
await retargetGrokSession(rerun, "/repo/sub")
assert.equal(JSON.parse(readFileSync(join(rerun, "chat_history.jsonl"), "utf8")).content, "Workspace Path: /repo/sub\nread /repo/sub/x", "the rerun moves nothing twice")
assert.deepEqual(await moves("there-and-back", "/repo", "read /repo/x", "/repo/sub", "/repo"), ["read /repo/sub/x", "read /repo/x"],
  "A to B under A and back: the way back takes /repo/sub, the longer folder, and lands where it began")

// A path inside a longer one is someone else's: only a path standing on its own moves.
assert.deepEqual(await moves("boundary", "/Users/k/main", "/Volumes/b/Users/k/main/f (/Users/k/main/g) cd=/Users/k/main:'/Users/k/main'<`/Users/k/main`", "/w"),
  ["/Volumes/b/Users/k/main/f (/w/g) cd=/w:'/w'<`/w`"])

// A link to a file under the old folder moves too, as a file:// URI spells a space.
assert.deepEqual(await moves("uri", "/Users/k/my repo", "see file:///Users/k/my%20repo/a.md and /Users/k/my repo/b.md, not file:///Users/k/my%20repo2/c.md", "/Users/k/my tree"),
  ["see file:///Users/k/my%20tree/a.md and /Users/k/my tree/b.md, not file:///Users/k/my%20repo2/c.md"])

// A session Windows wrote goes on under `/` with its paths whole. One folder is written many ways there: `\`, `/` or
// both, either case, Git Bash's `/c/`, the long-path prefix, a link, and doubled `\` in JSON a tool printed.
const win = "C:\\Users\\ana\\Größe 1\\app"
const work = "/work/acme/app"
const said = async (name: string, from: string, text: string, to: string) => (await moves(name, from, text, to))[0]
for (const [name, text, want] of [
  ["plain", `Workspace Path: ${win}\nread ${win}\\src\\a.ts`, `Workspace Path: ${work}\nread ${work}/src/a.ts`],
  ["slashes", "read C:/Users/ana/Größe 1/app/src/a.ts", `read ${work}/src/a.ts`],
  ["mixed", "read C:/Users/ana\\Größe 1/app\\src/lib\\a.ts", `read ${work}/src/lib/a.ts`],
  ["case", "read c:\\users\\ANA\\GRÖSSE 1\\app\\A.ts and c:\\users\\ANA\\GRÖßE 1\\App\\A.ts", `read c:\\users\\ANA\\GRÖSSE 1\\app\\A.ts and ${work}/A.ts`],
  ["bash", "$ pwd\n/c/Users/ana/Größe 1/app\n$ cat '/c/Users/ana/Größe 1/app/src/a.ts'", `$ pwd\n${work}\n$ cat '${work}/src/a.ts'`],
  ["long", `\\\\?\\${win}\\src\\a.ts`, `${work}/src/a.ts`],
  ["link", "see file:///C:/Users/ana/Gr%C3%B6%C3%9Fe%201/app/src/a%20b.ts and file:///c%3A/Users/ana/Gr%C3%B6%C3%9Fe%201/app", `see file://${work}/src/a%20b.ts and file://${work}`],
  ["printed", String.raw`{ "path": "C:\\Users\\ana\\Größe 1\\app\\src\\a.ts" } and "C:\\Users\\ana\\Größe 1\\app\nnext"`, String.raw`{ "path": "/work/acme/app/src/a.ts" } and "/work/acme/app\nnext"`],
  ["spaces", `"${win}\\my docs\\read me.md", then D:\\other\\x and \\\\server\\share\\y`, `"${work}/my docs/read me.md", then D:\\other\\x and \\\\server\\share\\y`],
  ["quoted", `Get-Content "${win}\\src\\a.ts" | Select-String "\\d+\\s"`, `Get-Content "${work}/src/a.ts" | Select-String "\\d+\\s"`],
  ["expression", `${win}\\a.ts matches \\d+`, `${work}/a.ts matches \\d+`],
  ["two", `${win}\\a.ts ${win}\\b\\c.ts`, `${work}/a.ts ${work}/b/c.ts`],
  ["folder", `in ${win}\\ or ${win}\\src\\.`, `in ${work}/ or ${work}/src/.`],
  ["others", `${win}2\\a.ts, ${win}.old\\a.ts, D:\\Users\\ana\\Größe 1\\app\\a.ts, C:\\Users\\ana\\b.ts`, `${win}2\\a.ts, ${win}.old\\a.ts, D:\\Users\\ana\\Größe 1\\app\\a.ts, C:\\Users\\ana\\b.ts`],
] as const) assert.equal(await said(`windows-${name}`, win, text, work), want, `from Windows: ${name}`)
assert.equal(await said("windows-share", "\\\\files\\team\\app", "read \\\\files\\team\\app\\src\\a.ts and //FILES/team/app/b.ts", work), `read ${work}/src/a.ts and ${work}/b.ts`, "from a share")
assert.equal(await said("windows-drive", "C:\\", "read C:\\src\\a.ts on C: drive", work), `read ${work}/src/a.ts on C: drive`, "a whole drive, whose name alone is no folder")

// A call's arguments are JSON inside a string of the line: their own escapes stay right.
const nested = join(root, "nested")
mkdirSync(nested)
writeFileSync(join(nested, "summary.json"), JSON.stringify({ info: { cwd: win }, git_root_dir: `${win}\\`, turns: 12345678901234567890n.toString() }, null, 2))
writeFileSync(join(nested, "chat_history.jsonl"), `{"type":"assistant","n":1.0,"tool_calls":[{"arguments":${JSON.stringify(JSON.stringify({ target_file: `${win}\\new\\a.ts`, text: "a\\nb" }))}}]}\n`)
await retargetGrokSession(nested, work)
const nestedLine = readFileSync(join(nested, "chat_history.jsonl"), "utf8")
assert.ok(nestedLine.startsWith('{"type":"assistant","n":1.0,'), "what named no path keeps its bytes")
assert.deepEqual(JSON.parse(JSON.parse(nestedLine).tool_calls[0].arguments), { target_file: `${work}/new/a.ts`, text: "a\\nb" })
const nestedSummary = JSON.parse(readFileSync(join(nested, "summary.json"), "utf8"))
assert.deepEqual([nestedSummary.info.cwd, nestedSummary.git_root_dir], [work, `${work}/`])

// Back to Windows, the paths the session wrote away are whole there too; and between two Windows folders each keeps its spelling.
assert.deepEqual(await moves("windows-round", win, `read ${win}\\src\\a.ts`, work, win), [`read ${work}/src/a.ts`, `read ${win}\\src\\a.ts`])
assert.equal(await said("windows-back", work, `read "${work}/new dir/b.ts" and file://${work}/a%20b.ts, ran ls /etc/hosts`, win), `read "${win}\\new dir\\b.ts" and file:///C:/Users/ana/Gr%C3%B6%C3%9Fe%201/app/a%20b.ts, ran ls /etc/hosts`)
assert.deepEqual(await moves("windows-both", "C:\\repo", "read C:\\repo\\a\\b.ts, C:/repo/c.ts and C:\\repo\\wt\\d.ts", "C:\\repo\\wt", "C:\\repo\\wt", "c:/repo"), [
  "read C:\\repo\\wt\\a\\b.ts, C:/repo/wt/c.ts and C:\\repo\\wt\\d.ts", "read C:\\repo\\wt\\a\\b.ts, C:/repo/wt/c.ts and C:\\repo\\wt\\d.ts", "read C:\\repo\\a\\b.ts, C:/repo/c.ts and C:\\repo\\d.ts",
], "Windows to Windows, a rerun and back")

// Only the path changes: the words after it, on the same line or in the same quotes, stay as they were said.
const pc = "C:\\work\\app"
const both = async (rows: readonly (readonly [text: string, want: string])[], from: string, to: string) => {
  for (const [text, want] of rows) assert.equal(await said(`row-${rowsRun++}`, from, text, to), want, `from ${from}: ${text}`)
}
let rowsRun = 0
await both([
  // What ends a path.
  [`cat ${work}/a.ts && ls src/lib`, `cat ${pc}\\a.ts && ls src/lib`],
  [`cat ${work}/src&&ls src/lib`, `cat ${pc}\\src&&ls src/lib`],
  [`cat ${work}/a.ts && sed -i s/a/b/ src/x.ts`, `cat ${pc}\\a.ts && sed -i s/a/b/ src/x.ts`],
  [`Edited ${work}/a.ts on 2026/12/27`, `Edited ${pc}\\a.ts on 2026/12/27`],
  [`${work}/a.ts and/or docs/readme.md`, `${pc}\\a.ts and/or docs/readme.md`],
  [`${work}/src and/or docs/readme.md`, `${pc}\\src and/or docs/readme.md`],
  [`cat ${work}/Makefile docs/a.md; cd ${work}/src; ls a/b`, `cat ${pc}\\Makefile docs/a.md; cd ${pc}\\src; ls a/b`],
  [`cd ${work}/src;s/a/b ${work}/src&&s/a/b ${work}#a/b`, `cd ${pc}\\src;s/a/b ${pc}\\src&&s/a/b ${pc}#a/b`],
  [`--files=${work}/a.ts,src/b.ts`, `--files=${pc}\\a.ts,src/b.ts`],
  [`$(cat ${work}/x)/y/z`, `$(cat ${pc}\\x)/y/z`],
  [`run('--in=${work}/a.ts','s/a/b/')`, `run('--in=${pc}\\a.ts','s/a/b/')`],
  [`'in ${work}/a.ts'+'/b/c'`, `'in ${pc}\\a.ts'+'/b/c'`],
  [`grep '${work}/a\\d/x' ${work}/a\\d/x`, `grep '${pc}\\a\\d/x' ${pc}\\a\\d/x`],
  [`'${work}/run | grep a/b' '${work}/run /tmp/x' '${work}/run; a/b'`, `'${pc}\\run | grep a/b' '${pc}\\run /tmp/x' '${pc}\\run; a/b'`],
  [`bash -lc '${work}/bin/run src/lib'`, `bash -lc '${pc}\\bin\\run src/lib'`],
  [`bash -c "${work}/bin/run && ls src/lib"`, `bash -c "${pc}\\bin\\run && ls src/lib"`],
  [`echo '${work}/a.ts src/lib' '${work}/run -o a/b' '${work}/run && a/b'`, `echo '${pc}\\a.ts src/lib' '${pc}\\run -o a/b' '${pc}\\run && a/b'`],
  [`"${work}/a.ts\\nsrc/lib"`, `"${pc}\\a.ts\\nsrc/lib"`],
  [`${work}/Ana's/a.ts and ${work}/a.ts's a/b`, `${pc}\\Ana's\\a.ts and ${pc}\\a.ts's a/b`],
  [`${work}/a.ts，b/c ${work}/a.ts→b/c`, `${pc}\\a.ts，b/c ${pc}\\a.ts→b/c`],
  // In backticks is mostly a command, and a quoted sentence or command says so by more than its options.
  [`\`${work}/.venv/bin/python scripts/run.py\` \`${work}/src and docs/a\` \`${work}/src/a.ts\``, `\`${pc}\\.venv\\bin\\python scripts/run.py\` \`${pc}\\src and docs/a\` \`${pc}\\src\\a.ts\``],
  [`"${work}/src and/or docs/readme" "${work}/run 'a/b' x" "${work}/run $HOME/x" "${work}/bin/run src/lib"`, `"${pc}\\src and/or docs/readme" "${pc}\\run 'a/b' x" "${pc}\\run $HOME/x" "${pc}\\bin\\run src/lib"`],
  [`"${work}/run * src/lib" "${work}/run *.ts src/lib" "${work}/run ? a/b"`, `"${pc}\\run * src/lib" "${pc}\\run *.ts src/lib" "${pc}\\run ? a/b"`],
  // Only a command's own folder is `bin`, and what it runs is right inside.
  [`"${work}/cabin/my docs/a.ts" "${work}/bin/sub/my docs/a.ts"`, `"${pc}\\cabin\\my docs\\a.ts" "${pc}\\bin\\sub\\my docs\\a.ts"`],
  // A link's query is no part of the path.
  [`"${work}/page?a.b-c=/a/b" "${work}/my page?q&next=/a/b"`, `"${pc}\\page?a.b-c=/a/b" "${pc}\\my page?q&next=/a/b"`],
  [`${work}/page?next=/a/b ${work}/page?q&next=/a/b "${work}/page?next=/a/b" '${work}/[id]?ids[]=a/b'`, `${pc}\\page?next=/a/b ${pc}\\page?q&next=/a/b "${pc}\\page?next=/a/b" '${pc}\\[id]?ids[]=a/b'`],
  // Each thing no one path holds ends it in quotes of either kind.
  ...[..."\"|`<>:\t\u001b"].filter((mark) => mark !== '"').map((mark) => [`'${work}/my run${mark}a/b'`, `'${pc}\\my run${mark}a/b'`] as const),
  [`'${work}/my run "a/b"' '${work}/my run -o a/b' '${work}/my run --out a/b' '${work}/my run /a/b' '${work}/my/ run a/b'`, `'${pc}\\my run "a/b"' '${pc}\\my run -o a/b' '${pc}\\my run --out a/b' '${pc}\\my run /a/b' '${pc}\\my\\ run a/b'`],
  [`"${work}/a.ts, src/b" "${work}/a.ts; src/b" "${work}/a.ts src/b"`, `"${pc}\\a.ts, src/b" "${pc}\\a.ts; src/b" "${pc}\\a.ts src/b"`],
  // The shells that take a command, however it's written.
  ...["cmd /c", "CMD /C", "cmd.exe /s /c", "pwsh -Command", "powershell -NoProfile -COMMAND", "sh -c", "bash -lc"].map((shell) => [`${shell} "${work}/tools/run src/lib"`, `${shell} "${pc}\\tools\\run src/lib"`] as const),
  [`run-c "${work}/my docs/a.ts"`, `run-c "${pc}\\my docs\\a.ts"`],
  // One path in quotes is whole, spaces and all, whichever quotes and however far they close.
  [`'${work}/my docs/a b/c.ts' "${work}/my docs/$id/c.ts" "${work}/my docs/*.ts" \\"${work}/my docs/a.ts\\"`, `'${pc}\\my docs\\a b\\c.ts' "${pc}\\my docs\\$id\\c.ts" "${pc}\\my docs\\*.ts" \\"${pc}\\my docs\\a.ts\\"`],
  [`"${work}/my ${"long ".repeat(40)}docs/a.ts"`, `"${pc}\\my ${"long ".repeat(40)}docs\\a.ts"`],
  [`"${work}/my docs/a\\" b/c"`, `"${pc}\\my docs\\a\\" b/c"`],
  // An escaped quote is closed by another, not by the quote around it.
  [`"in \\"${work}/my docs/a"`, `"in \\"${pc}\\my docs/a"`],
  // What doesn't.
  [`${work}/src/**/*.ts ${work}/packages/*/src/index.ts ${work}/a?/b.ts`, `${pc}\\src\\**\\*.ts ${pc}\\packages\\*\\src\\index.ts ${pc}\\a?\\b.ts`],
  [`${work}/{a,b}/x.ts ${work}/app/(group)/[id]/page.tsx`, `${pc}\\{a,b}\\x.ts ${pc}\\app\\(group)\\[id]\\page.tsx`],
  // Other folders beside it, and their copies.
  [`${work}-old/a.ts ${work}é/a.ts ${work}+x/a.ts ${work}@2/a.ts ${work}~1/a.ts ${work}(1)/a.ts ${work}%202/a.ts`, `${work}-old/a.ts ${work}é/a.ts ${work}+x/a.ts ${work}@2/a.ts ${work}~1/a.ts ${work}(1)/a.ts ${work}%202/a.ts`],
  ...["λ", "ж", "\u0301"].map((letter) => [`${work}${letter}/a.ts`, `${work}${letter}/a.ts`] as const),
  [`${work} copy/a.ts ${work} copy 2/a.ts ${work} 2/a.ts`, `${work} copy/a.ts ${work} copy 2/a.ts ${work} 2/a.ts`],
  [`在${work}目录 在 ${work}目录, run ${work} 2>&1 (${work})`, `在${work}目录 在 ${pc}目录, run ${pc} 2>&1 (${pc})`],
  // What's already there stays as it is.
  [`${work}/a.ts, c:/work/APP/src/b.ts`, `${pc}\\a.ts, c:/work/APP/src/b.ts`],
], work, pc)
await both([
  [`${pc}\\a.ts matches foo\\d+\\w and domain\\user`, `${work}/a.ts matches foo\\d+\\w and domain\\user`],
  [`${pc}\\src holds foo\\d+\\w`, `${work}/src holds foo\\d+\\w`],
  // A name ends at each character Windows allows in none.
  ...[..."\"|`<>:\t\u001b"].map((mark) => [`${pc}\\src${mark}x\\d`, `${work}/src${mark}x\\d`] as const),
  [`${pc}\\src\\**\\*.ts ${pc}\\packages\\*\\src\\index.ts ${pc}\\a?\\b.ts`, `${work}/src/**/*.ts ${work}/packages/*/src/index.ts ${work}/a?/b.ts`],
  // A `\` that spells a character or escapes a quote is no separator, whichever way the folder is written.
  [`bash -c "cat \\"C:/work/app/a.ts\\" && pwd"`, `bash -c "cat \\"${work}/a.ts\\" && pwd"`],
  [`bash -c "cat \\"${pc}\\a.ts\\" && pwd"`, `bash -c "cat \\"${work}/a.ts\\" && pwd"`],
  [`bash -c "cat \\"${pc}\\" 'C:/work/app\\' && pwd"`, `bash -c "cat \\"${work}\\" '${work}\\' && pwd"`],
  [`console.log("C:/work/app/a.ts\\nnext", "C:/work/app\\nnext", "C:/work/app/src\\nlib\\n", "${pc}\\a.ts\\nnext")`, `console.log("${work}/a.ts\\nnext", "${work}\\nnext", "${work}/src\\nlib\\n", "${work}/a.ts\\nnext")`],
  [`Output: {"path":"C:/work/app/a.ts\\nnext"}`, `Output: {"path":"${work}/a.ts\\nnext"}`],
  [`bash -c "echo \\"in ${pc}\\src\\"" && pwsh -c \\"${pc}\\src\\"`, `bash -c "echo \\"in ${work}/src\\"" && pwsh -c \\"${work}/src\\"`],
  [`cat C:/work/app/my\\ docs/a.ts C:/work/app/src\\x1b[0m C:/work/app/src\\0`, `cat ${work}/my\\ docs/a.ts ${work}/src\\x1b[0m ${work}/src\\0`],
  [`"C:/work/app/src\\u001b[0m" "C:/work/app/a.ts\\b"`, `"${work}/src\\u001b[0m" "${work}/a.ts\\b"`],
  // But a tool given `C:/…` goes on with `\`, and a folder may be named like either.
  [`C:/work/app/src\\tests\\a.ts:3 C:/work/app/Acme.Web\\lib\\b.ts ${pc}\\notes\\Acme.Web\\tests\\a.cs`, `${work}/src/tests/a.ts:3 ${work}/Acme.Web/lib/b.ts ${work}/notes/Acme.Web/tests/a.cs`],
  [`cd "${pc}\\" && cd "${pc}\\src\\"`, `cd "${work}/" && cd "${work}/src/"`],
  // A file in the folder, whose first letter spells a character after a `\`; but not what printed JSON says there.
  ...["tsconfig.json", "next.config.js", "requirements.txt", "tests.ts", "rollup.config.mjs"].map((file) => [`C:/work/app\\${file}:3: x C:/work/app\\${file} "C:/work/app\\${file}" C:/work/app/web\\${file}, x`, `${work}/${file}:3: x ${work}/${file} "${work}/${file}" ${work}/web/${file}, x`] as const),
  [`C:/work/app\\node_modules C:/work/app\\node_modules\\x\\a.js C:/work/app\\node_modules_old`, `${work}/node_modules ${work}/node_modules/x/a.js ${work}\\node_modules_old`],
  // What goes on right after such a name, or sits inside it, says it isn't one.
  ...["-x", "/x", "\\nx", "X", "_", ".Bak"].map((after) => [`C:/work/app\\tests.ts${after}`, `${work}\\tests.ts${after}`] as const),
  ...["/", ":", " ", ",", ";", "(", ")", "|", "'"].map((inside) => [`C:/work/app\\next${inside}x.ts`, `${work}\\next${inside}x.ts`] as const),
  [`C:/work/app\\tests.markdown C:/work/app\\node_modules.Old`, `${work}\\tests.markdown ${work}\\node_modules.Old`],
  ...["n", "r", "t"].map((letter) => [`"C:/work/app\\${letter}ext" "C:/work/app\\${letter}README.md" "C:/work/app\\${letter}a.json\\${letter}b.json\\${letter}" "C:/work/app/a.ts\\${letter}b.ts"`, `"${work}\\${letter}ext" "${work}\\${letter}README.md" "${work}\\${letter}a.json\\${letter}b.json\\${letter}" "${work}/a.ts\\${letter}b.ts"`] as const),
  ...["n", "r", "t"].map((letter) => [`"${pc}\\a.ts\\${letter}b.ts" ${pc}\\${letter}ext.ts`, `"${work}/a.ts\\${letter}b.ts" ${work}/${letter}ext.ts`] as const),
  [`\`${pc}\\bin\\run foo\\d+\` '${pc}\\my docs\\a.ts'`, `\`${work}/bin/run foo\\d+\` '${work}/my docs/a.ts'`],
  // Beside it, or inside another word.
  [`${pc}-old\\a.ts "${pc} - Copy\\a.ts" "${pc} - Copy" ${pc} (2)\\a.ts ${pc}é\\a.ts ${pc}~1\\a.ts`, `${pc}-old\\a.ts "${pc} - Copy\\a.ts" "${pc} - Copy" ${pc} (2)\\a.ts ${pc}é\\a.ts ${pc}~1\\a.ts`],
  [`abc:/work/app/a.ts x${pc}\\a.ts`, `abc:/work/app/a.ts x${pc}\\a.ts`],
  [`"a\\nC:/work/app/a.ts\\nC:/work/app/b.ts"`, `"a\\n${work}/a.ts\\n${work}/b.ts"`],
  [`"${pc}\\ src\\a.ts"`, `"${work}/ src\\a.ts"`],
], pc, work)
// A link to a share, and a path spelled as a link spells it but outside one.
assert.equal(await said("share-link", "\\\\files\\team\\app", "see file://files/team/app/a%20b.ts", "/work/my tree"), "see file:///work/my%20tree/a%20b.ts")
assert.equal(await said("encoded", win, "GET C%3A/Users/ana/Gr%C3%B6%C3%9Fe%201/app/a%20b.ts", "/work/my tree"), "GET /work/my%20tree/a%20b.ts")
assert.equal(await said("encoded-lower", win, "GET c%3a/Users/ana/Gr%C3%B6%C3%9Fe%201/app/a%20b.ts file:///c%3a/Users/ana/Gr%C3%B6%C3%9Fe%201/app", "/work/my tree"), "GET /work/my%20tree/a%20b.ts file:///work/my%20tree")
assert.equal(await said("encoded-letters", "C:\\Größe\\app", "GET C:/Gr%c3%b6%c3%9fe/app/a%20b.ts", "/work/my tree"), "GET /work/my%20tree/a%20b.ts")
assert.equal(await said("percent", "/w/a%20b", "read /w/a%20b/c.ts", "/w/my tree"), "read /w/my tree/c.ts", "a folder whose own name holds %20")
assert.equal(await said("drive-printed", "C:\\", String.raw`{"path":"C:\\src\\notes.md"} C:\notes.md`, work), `{"path":"${work}/src/notes.md"} ${work}/notes.md`, "a whole drive in printed JSON")
// The folder a session saved is read as any of its spellings; the same folder in another one is no move.
for (const [name, saved] of [["extended", `\\\\?\\${pc}`], ["ended", `${pc}\\`], ["slashed", "c:/work/app/"]] as const)
  assert.equal(await said(`saved-${name}`, saved, `read ${pc}\\src\\a.ts in ${pc}`, work), `read ${work}/src/a.ts in ${work}`, `saved as ${saved}`)
assert.equal(await said("same", "c:/WORK/app", `read ${pc}\\a.ts and c:/work/APP/b.ts`, pc), `read ${pc}\\a.ts and c:/work/APP/b.ts`, "one folder in another case")

/** Lines as Grok kept them under `cwd`, then in each folder in turn, as they are after the last. */
const linesMoved = async (name: string, cwd: string, lines: string, ...folders: string[]) => {
  const at = join(root, name)
  mkdirSync(at)
  writeFileSync(join(at, "summary.json"), JSON.stringify({ info: { cwd } }))
  writeFileSync(join(at, "chat_history.jsonl"), lines)
  for (const folder of folders) await retargetGrokSession(at, folder)
  return readFileSync(join(at, "chat_history.jsonl"), "utf8")
}
// A call's arguments stay valid on the way back too, and a value that is one path is read whole, its spaces with it.
const call = (args: Record<string, string | string[]>) => line({ type: "assistant", arguments: JSON.stringify(args) })
const asked = (folder: string, slash: string) => call({ target_file: `${folder}${slash}my docs${slash}a.ts`, command: `${folder}${slash}bin${slash}run src/lib a\\d`, path: `-f ${folder}${slash}bin${slash}run src/lib`, words: ["path", `${folder}${slash}bin${slash}run src/lib`] })
assert.equal(await linesMoved("arguments", work, asked(work, "/"), pc), asked(pc, "\\"), "from `/` to Windows")
assert.equal(await linesMoved("arguments-round", pc, asked(pc, "\\"), work, pc), asked(pc, "\\"), "from Windows and back")
// What names one path says so by the end of its own name, one or many, in either case.
for (const [key, one] of [
  ...["path", "file", "folder", "directory", "dir", "root", "cwd", "paths", "files", "dirs", "filePath", "FILE_PATH", "Cwd", "target_directory"].map((key) => [key, true] as const),
  ...["pathway", "rooted", "file_text", "command", "filer"].map((key) => [key, false] as const),
]) assert.equal(await linesMoved(`key-${rowsRun++}`, work, call({ [key]: `${work}/my docs/a b.ts` }), pc), call({ [key]: one ? `${pc}\\my docs\\a b.ts` : `${pc}\\my docs/a b.ts` }), `the value of ${key}`)
// Grok keeps what a command printed after `exit: 0`, so JSON there is never the whole text. Its `\n` is a line's end and
// its `\t` a column whatever they come before, and it's still JSON on the way back.
const ran = (output: string) => line({ type: "tool_result", tool_call_id: "c1", content: `exit: 0\n${output}\n` })
const json = (value: JsonValue, indent?: number) => JSON.stringify(value, null, indent)
for (const [name, printed] of [
  ["the last line", (folder) => json({ stdout: `${folder}\npackage.json` })],
  ["a middle line", (folder) => json({ stdout: `${folder}\npackage.json: ok\nREADME.md\ntests.ts passed\n` })],
  ["a tab column", (folder) => json({ stdout: `${folder}\ttsconfig.json` })],
  ["a list", (folder) => json([`${folder}\npackage.json`, 1])],
  ["a line for each", (folder, slash) => `${json({ path: `${folder}${slash}x${slash}a.ts` })}\n  ${json({ path: `${folder}${slash}my docs${slash}b.ts`, stdout: `${folder}\nb.ts` })}\r\ndone in ${folder}`],
  ["on many lines", (folder, slash) => `[INFO] in ${folder}\n${json({ paths: [`${folder}${slash}a b${slash}c.ts`], more: [{ stdout: `${folder}\npackage.json` }] }, 2)}\nand\n  [\n    ${json(`${folder}${slash}src${slash}a.ts`)}\n  ]\nok`],
  ["indented by tabs", (folder, slash) => `\t{\n\t\t"path": ${json(`${folder}${slash}a.ts`)},\n\t\t"stdout": ${json(`${folder}\npackage.json`)}\n\t}`],
  ["a line inside many", (folder, slash) => `[\n  ${json({ path: `${folder}${slash}a.ts` })},\n  ${json({ path: `${folder}${slash}b.ts` })}\n]`],
  ["after what isn't JSON", (folder, slash) => `{\n  run()\n  ${json({ path: `${folder}${slash}a.ts` })}\n}\n{\n[\n  ${json(`${folder}${slash}b.ts`)}\n]`],
] as const satisfies readonly (readonly [string, (folder: string, slash: string) => string])[]) {
  for (const [from, slash] of [["C:/work/app", "/"], [pc, "\\"]] as const)
    assert.equal(await linesMoved(`printed-${rowsRun++}`, pc, ran(printed(from, slash)), work), ran(printed(work, "/")), `JSON a command printed, ${name}, with ${slash}`)
  assert.equal(await linesMoved(`printed-${rowsRun++}`, work, ran(printed(work, "/")), pc), ran(printed(pc, "\\")), `JSON a command printed, ${name}, back to Windows`)
  assert.equal(await linesMoved(`printed-${rowsRun++}`, pc, ran(printed(pc, "\\")), work, pc), ran(printed(pc, "\\")), `JSON a command printed, ${name}, there and back`)
}
// A call's arguments over several lines are JSON as a whole, however the first begins.
const spread = (folder: string, slash: string) => line({ type: "assistant", arguments: `{ "path": ${json(`${folder}${slash}my docs${slash}a.ts`)},\n  "n": 1 }` })
assert.equal(await linesMoved("spread", work, spread(work, "/"), pc), spread(pc, "\\"))
// A bracket that nothing closes at its indent hides none at another.
const inside = (folder: string, slash: string) => `{\n  [\n  {\n    "path": ${json(`${folder}${slash}src${slash}a.ts`)}\n  }`
assert.equal(await linesMoved("unclosed", work, ran(inside(work, "/")), pc), ran(inside(pc, "\\")))
// Reading them takes time in step with the text, however many there are and however each is indented.
const indents = Array.from({ length: 70_000 }, (_, index) => `${index.toString(2).replaceAll("0", " ").replaceAll("1", "\t")}{\n`).join("")
const began = performance.now()
assert.equal(await linesMoved("indents", pc, ran(`${indents}C:/work/app/a.ts`), work), ran(`${indents}${work}/a.ts`))
assert.ok(performance.now() - began < 5_000, `70,000 open brackets took ${Math.round(performance.now() - began)} ms`)
// Beside other words on one line, a string of it still says so by what its quote follows; a search's results have none.
for (const [text, want] of [
  [String.raw`Output: {"stdout":"C:/work/app\npackage.json"}`, String.raw`Output: {"stdout":"/work/acme/app\npackage.json"}`],
  [String.raw`Output: {"all": ["C:/work/app\ttsconfig.json","in C:/work/app\npackage.json: ok"], "C:/work/app\nnext.config.js": 1} (2 ms)`, String.raw`Output: {"all": ["/work/acme/app\ttsconfig.json","in /work/acme/app\npackage.json: ok"], "/work/acme/app\nnext.config.js": 1} (2 ms)`],
  [String.raw`Output: {"C:/work/app\npackage.json":1}`, String.raw`Output: {"/work/acme/app\npackage.json":1}`],
  [String.raw`Output: {"say":"\"hi\" C:/work/app\npackage.json"}`, String.raw`Output: {"say":"\"hi\" /work/acme/app\npackage.json"}`],
  [`{"open":"\nC:/work/app\\package.json:3: C:/work/app\\tsconfig.json`, `{"open":"\n${work}/package.json:3: ${work}/tsconfig.json`],
  [`C:/work/app\\tsconfig.json:3: "a": "b" C:/work/app\\next.config.js`, `${work}/tsconfig.json:3: "a": "b" ${work}/next.config.js`],
  // Python prints a dict with single quotes, and Node an object, whose keys may have none.
  [String.raw`{'stdout': 'C:/work/app\npackage.json', 'files': ['C:/work/app\ttsconfig.json']}`, String.raw`{'stdout': '/work/acme/app\npackage.json', 'files': ['/work/acme/app\ttsconfig.json']}`],
  [String.raw`{ code: 0, stdout: 'C:/work/app\npackage.json', stderr: "don't: C:/work/app\nnext.config.js" }`, String.raw`{ code: 0, stdout: '/work/acme/app\npackage.json', stderr: "don't: /work/acme/app\nnext.config.js" }`],
  ["{\n  stdout: 'C:/work/app\\npackage.json',\n  path: C:/work/app\\tsconfig.json\n}", `{\n  stdout: '${work}\\npackage.json',\n  path: ${work}/tsconfig.json\n}`],
  [String.raw`{ error: 'C:/work/app\npackage.json' }`, String.raw`{ error: '/work/acme/app\npackage.json' }`],
  // The start of the output cut off, and a string closed before the path.
  [String.raw`done","stdout":"C:/work/app\npackage.json"} ["", ''] C:/work/app\tsconfig.json`, String.raw`done","stdout":"/work/acme/app\npackage.json"} ["", ''] /work/acme/app/tsconfig.json`],
  // What an error says before a path is no key.
  [String.raw`Error: "C:/work/app\tsconfig.json" not found, does not exist: 'C:/work/app\next.config.js'`, `Error: "${work}/tsconfig.json" not found, does not exist: '${work}/next.config.js'`],
  [String.raw`TypeError: 'C:/work/app\tsconfig.json' is no folder, nothing at its configurationDirectory: 'C:/work/app\next.config.js'`, `TypeError: '${work}/tsconfig.json' is no folder, nothing at its configurationDirectory: '${work}/next.config.js'`],
  // A comma in a shell's quotes: the one that closes it opens no string.
  [`cut -d',' -f1 C:/work/app\\tsconfig.json`, `cut -d',' -f1 ${work}/tsconfig.json`],
  [`IFS=',' read a < C:/work/app\\tsconfig.json`, `IFS=',' read a < ${work}/tsconfig.json`],
  // An apostrophe opens nothing, and a printed string may start inside a shell's quotes.
  [`it's 2, Ana's: C:/work/app\\tsconfig.json`, `it's 2, Ana's: ${work}/tsconfig.json`],
  [String.raw`echo '{"stdout":"C:/work/app\npackage.json"}' C:/work/app\tsconfig.json`, String.raw`echo '{"stdout":"/work/acme/app\npackage.json"}' /work/acme/app/tsconfig.json`],
  // Lines between brackets that aren't JSON are text, whichever way they were indented.
  ["{\n  cd C:/work/app/src\\lib\n}\n\t{\n\t\t\"p\": \"C:/work/app\\npackage.json\"\n\t}", `{\n  cd ${work}/src/lib\n}\n\t{\n\t\t"p": "${work}\\npackage.json"\n\t}`],
] as const) assert.equal(await linesMoved(`beside-${rowsRun++}`, pc, ran(text), work), ran(want), text)
// Wherever a shell or a sentence opens a quote, the one that closes it after a comma opens no string.
for (const words of ["cut -d ',' in", "split(',') in", "'a'+',' in", `echo 'a " b,' in`, "',' in"])
  assert.equal(await said(`words-${rowsRun++}`, pc, `${words} C:/work/app\\tsconfig.json`, work), `${words} ${work}/tsconfig.json`, words)
// Quotes of the other kind inside a printed string are what it says, whatever they follow: only its own ends it.
for (const text of [
  String.raw`Result: {"stdout":"args: ['build', 'x']\nC:/work/app\npackage.json"}`,
  String.raw`Result: {"stdout":"mode: 'dev'\nC:/work/app\ttsconfig.json 12"}`,
  String.raw`Result: {"stdout":"import a, 'b'\nC:/work/app/src\nindex.ts: 3"}`,
  String.raw`Result: {"stdout":"tr '[' ']'\nC:/work/app\npackage.json"}`,
  String.raw`Result: {'stdout': 'args: ["build", "x"]\nC:/work/app\npackage.json'}`,
  String.raw`Result: {'stdout': '{"mode": "dev"}\nC:/work/app\ttsconfig.json 12'}`,
  String.raw`{ code: 0, stdout: "['a', '['] don't\nC:/work/app\npackage.json", stderr: 'C:/work/app\nnext.config.js' }`,
]) {
  const there = text.replaceAll("C:/work/app", work)
  assert.equal(await linesMoved(`nested-${rowsRun++}`, pc, ran(text), work), ran(there), text)
  assert.equal(await linesMoved(`nested-${rowsRun++}`, pc, ran(text), work, pc), ran(text.replaceAll("C:/work/app/src", `${pc}\\src`).replaceAll("C:/work/app", pc)), `${text}, there and back`)
}
// Which quotes open a string a program printed, whose `\n` and `\t` are its characters, and which are a shell's or a sentence's.
for (const [text, want] of [
  // A stray quote first: the next of its kind is followed by what it holds, so it opens a string.
  [String.raw`oops " Result: ["C:/work/app\npackage.json"]`, String.raw`oops " Result: ["/work/acme/app\npackage.json"]`],
  [String.raw`'tis Result: ['C:/work/app\npackage.json']`, String.raw`'tis Result: ['/work/acme/app\npackage.json']`],
  [String.raw`5 " of { out: "/bin: C:/work/app\npackage.json"}`, String.raw`5 " of { out: "/bin: /work/acme/app\npackage.json"}`],
  [String.raw`oops " Result: ["Größe: C:/work/app\npackage.json"] C:/work/app\tsconfig.json`, String.raw`oops " Result: ["Größe: /work/acme/app\npackage.json"] /work/acme/app/tsconfig.json`],
  // One that closes a shell's or a script's words is followed by a space, a mark or the line's end.
  [String.raw`tr '[' ']' < C:/work/app\tsconfig.json`, `tr '[' ']' < ${work}/tsconfig.json`],
  [String.raw`bash -c "cut -d',' -f1 C:/work/app\tsconfig.json"`, `bash -c "cut -d',' -f1 ${work}/tsconfig.json"`],
  // A string of the words' own quote shows theirs was a stray one, so the strings after it open as they start.
  ["oops ' Result: ['a', '\"x\" C:/work/app\\npackage.json']", "oops ' Result: ['a', '\"x\" /work/acme/app\\npackage.json']"],
  [String.raw`oops ' Result: ["it's 1", '- C:/work/app\npackage.json']`, String.raw`oops ' Result: ["it's 1", '- /work/acme/app\npackage.json']`],
  [String.raw`awk -F':' '{print $1}' C:/work/app\tsconfig.json`, `awk -F':' '{print $1}' ${work}/tsconfig.json`],
  [String.raw`print(','.join(a), C:/work/app\tsconfig.json)`, `print(','.join(a), ${work}/tsconfig.json)`],
  [String.raw`echo '{"a":'"$A" C:/work/app\tsconfig.json`, `echo '{"a":'"$A" ${work}/tsconfig.json`],
  [`oops "\n${String.raw`["C:/work/app\npackage.json"] and`}`, `oops "\n${String.raw`["/work/acme/app\npackage.json"] and`}`],
  ...[...",;:.)]}|&+\"'"].map((mark) => [`f '['${mark} C:/work/app\\tsconfig.json`, `f '['${mark} ${work}/tsconfig.json`] as const),
  [String.raw`echo "["'x' C:/work/app\tsconfig.json`, `echo "["'x' ${work}/tsconfig.json`],
  // Words end at their own quote, with what's in them, and at the line's end. An escape is no quote.
  [String.raw`sed 's' of: ['.git C:/work/app\npackage.json']`, String.raw`sed 's' of: ['.git /work/acme/app\npackage.json']`],
  [String.raw`echo "it 's" | cut -d',' -f1 C:/work/app\tsconfig.json`, `echo "it 's" | cut -d',' -f1 ${work}/tsconfig.json`],
  [`oops '\n${String.raw`cut -d',' -f1 C:/work/app\tsconfig.json`}`, `oops '\ncut -d',' -f1 ${work}/tsconfig.json`],
  [String.raw`grep [\d] C:/work/app\tsconfig.json`, `grep [\\d] ${work}/tsconfig.json`],
  // A line before that ends as a key or a list does opens nothing on the next, where only an apostrophe follows.
  ...["Files:", "one,", "a [", "b {", "Files:\nthree"].map((before) => [`${before}\nit's ${String.raw`C:/work/app\tsconfig.json`}`, `${before}\nit's ${work}/tsconfig.json`] as const),
  [String.raw`Files:` + "\n" + String.raw`it's { stdout: 'C:/work/app\npackage.json' }`, String.raw`Files:` + "\n" + String.raw`it's { stdout: '/work/acme/app\npackage.json' }`],
  // A key's string on the line after it, as Node prints a long one.
  [`{ stdout:\n    ${String.raw`'C:/work/app\npackage.json'`} }`, `{ stdout:\n    ${String.raw`'/work/acme/app\npackage.json'`} }`],
  // Node prints a string that holds both quotes in backticks. Any other in backticks is code in a sentence.
  ["{ stdout: `it's \"x\" C:/work/app\\npackage.json` }", "{ stdout: `it's \"x\" /work/acme/app\\npackage.json` }"],
  ["[ `\"x\" isn't\\nC:/work/app\\npackage.json`, 'C:/work/app\\npackage.json' ]", "[ `\"x\" isn't\\n/work/acme/app\\npackage.json`, '/work/acme/app\\npackage.json' ]"],
  ["{ stdout: `it's \"x\"` } C:/work/app\\tsconfig.json", `{ stdout: \`it's "x"\` } ${work}/tsconfig.json`],
  ["Files: `C:/work/app\\tsconfig.json`, `it's C:/work/app\\tsconfig.json`, `\"x\" C:/work/app\\tsconfig.json`", `Files: \`${work}/tsconfig.json\`, \`it's ${work}/tsconfig.json\`, \`"x" ${work}/tsconfig.json\``],
  ["it's \"x\", ` C:/work/app\\tsconfig.json", `it's "x", \` ${work}/tsconfig.json`],
  ["one, `it's \"x\" C:/work/app\\tsconfig.json", `one, \`it's "x" ${work}/tsconfig.json`],
  ["run `it's \"x\" C:/work/app\\tsconfig.json`", `run \`it's "x" ${work}/tsconfig.json\``],
] as const) assert.equal(await said(`quotes-${rowsRun++}`, pc, text, work), want, text)
// A crash cut a line short: the lines after it still move.
for (const torn of ['{"type":"assistant","content":"half', '{"type":"assistant","content":"half\\', '{"type":"assistant","con'])
  assert.equal(await linesMoved(`torn-${torn.length}`, "/w/app", `${torn}\n${line({ type: "user", content: "Workspace Path: /w/app" })}`, "/w/tree"),
    `${torn}\n${line({ type: "user", content: "Workspace Path: /w/tree" })}`, `after ${torn}`)

// There and back, as a move to a cloud machine and its return carry it: the machine holds the folder at its own path.
const grok = createGrokAcpSource().resume
assert.ok(grok.kind === "native" && grok.refile)
for (const [name, here] of [["outside-home", "/Volumes/work/app"], ["from-windows", pc]] as const) {
  const there = "/home/mako/repos/acme/app"
  const trip = returnTrip(join(root, `trip-${name}`), (_stores, home) => new GrokProvider(home))
  const { device, machine } = trip
  const sessions = join(device.home, ".grok", "sessions")
  const thread = seedThread(here)
  const { sessionId, path } = await emitGrokSession(new NativeStores(false), { ...thread, entries: [...thread.entries, { type: "text", id: "a3", text: `It is ${here}.` }] }, { cwd: here, home: device.home })
  const arrived = await trip.carry("grok", sessionId, device, machine)
  const ran = await relocateGrokSession({ nativeId: sessionId, to: there, root: dirname(dirname(dirname(arrived))) })
  assert.ok(ran)
  // The machine's turn, as Grok adds one: to the transcript, and to what the model reads again.
  const lines = readFileSync(ran, "utf8").trimEnd().split("\n")
  appendFileSync(ran, `${lines.find((each) => each.includes("word second"))?.replaceAll("second", "third")}\n`)
  appendFileSync(join(dirname(ran), "chat_history.jsonl"), line({ type: "user", content: `Workspace Path: ${there}, word third` }))
  const came = await trip.carry("grok", sessionId, machine, device)
  assert.deepEqual(readdirSync(dirname(path)), [], "the folder it was in here is left, empty")
  assert.equal(await grok.refile({ nativeId: sessionId, path: came, cwd: here }), path, "it's back where it was")
  const again = createGrokAcpSource().resume
  assert.ok(again.kind === "native" && again.beforeLoad)
  await again.beforeLoad({ nativeId: sessionId, cwd: here, env: { GROK_HOME: join(device.home, ".grok") } })
  assert.deepEqual(readdirSync(sessions).filter((each) => existsSync(join(sessions, each, sessionId))), [encodeURIComponent(here)], "and nowhere else")
  const read = await new GrokProvider(device.home).read(path)
  assert.equal(read?.ref.cwd, here)
  const said = read?.entries.map((entry) => "text" in entry ? entry.text : "").join("\n") ?? ""
  for (const word of ["first", "second", "third"]) assert.ok(said.includes(`Remember the word ${word}`), `with its ${word} turn`)
  for (const file of ["chat_history.jsonl", "summary.json"]) assert.ok(!readFileSync(join(dirname(path), file), "utf8").includes(there), `${file} names the machine's folder nowhere`)
  await trip.stop()
}
// A leftover that isn't empty: the session takes its place, and what was in it goes along.
{
  const sessions = join(root, "leftover")
  const [from, into] = ["/home/mako/repos/acme/app", "/Volumes/work/app"].map((folder) => join(sessions, encodeURIComponent(folder), "s1"))
  for (const folder of [from!, into!]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(from!, "updates.jsonl"), "{}\n")
  writeFileSync(join(into!, "notes.txt"), "kept\n")
  assert.equal(await relocateGrokSession({ nativeId: "s1", to: "/Volumes/work/app", root: sessions }), join(into!, "updates.jsonl"))
  const [aside] = readdirSync(into!).filter((each) => each !== "updates.jsonl")
  assert.equal(readFileSync(join(into!, aside!, "notes.txt"), "utf8"), "kept\n")
  assert.ok(!existsSync(from!))
}

console.log("PASS: a moved Grok session's replayed context and summary name the new folder once, whatever the move, rerun or way back; only a path standing on its own, or a file:// link to it, moves; from Windows and back a path is whole in the new folder's style; its transcript, siblings and other fields stay; one a machine ran under another path comes back where it was, with every turn")
