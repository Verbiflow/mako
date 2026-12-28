import assert from "node:assert/strict"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { relativeInFolder, strictlyInside } from "@mako/host/base/real-folders"
import { AbsolutePathSchema, keptPath } from "@mako/protocol/attribution"
import { absoluteFrom, absolutePath, folderOf, insideOf, joined, movedPath, nameOf, normalizedPath, partsOf, under, within } from "@mako/host/base/path-style"
import { absolutePath as callPath } from "@mako/sessions/tool-effect-reading"
import { otherAppsData } from "@mako/host/base/other-apps-data"
import { carryHistory } from "@mako/host/attribution/thread-history"
import { JournalStore } from "@mako/host/attribution/journal-store"
import { ThreadFileHistorySchema } from "@mako/protocol/attribution"
import { testScratch } from "./lib/test-scratch.mjs"

// Paths in the record of changes on a Mac, Linux and Windows (`base/path-style.ts`). Each path says its own style, so
// these run the same on every system: a Windows path is handled as Windows writes it on a Mac too, and a path from `/`
// comes out byte for byte as it went in.

test("native checkout cleanup distinguishes the root, a child and a different drive", () => {
  const root = resolve("shop")
  assert.equal(relativeInFolder(root, root), "")
  assert.equal(strictlyInside(root, root), false)
  assert.ok(strictlyInside(root, join(root, "..draft", "web")))
  assert.equal(relativeInFolder(root, resolve("shop-other")), undefined)
  assert.equal(relativeInFolder(root, join(root, "..")), undefined)
  if (process.platform === "win32") {
    assert.equal(relativeInFolder("C:/Shop", "c:\\shop\\web"), "web")
    assert.equal(strictlyInside("C:/Shop", "D:/Shop/web"), false)
  }
})

test("a path from / is kept, joined, split and compared exactly as before", () => {
  for (const path of ["/Users/ana/site", "/", "//server/share/x", "/a b/c\\d", "/tmp/x/"]) assert.equal(keptPath(path), path)
  assert.equal(AbsolutePathSchema.parse("/Users/ana/site/"), "/Users/ana/site/")
  assert.equal(under("/w/site", "src/app.ts"), "/w/site/src/app.ts")
  assert.equal(insideOf("/w/site", "/w/site/src/app.ts"), "src/app.ts")
  assert.equal(insideOf("/w/site", "/w/site/a\\b.ts"), "a\\b.ts", "a backslash in a name stays a name")
  assert.ok(within("/w/site", "/w/site") && within("/w/site", "/w/site/a") && !within("/w/site", "/w/sites/a") && !within("/w/site", "/W/site/a"))
  assert.deepEqual(partsOf("/w/site/a.ts"), ["", "w", "site", "a.ts"])
  assert.equal(folderOf("/w/site/a.ts"), "/w/site")
  assert.equal(folderOf("/"), "/")
  assert.equal(nameOf("/w/site/a.ts"), "a.ts")
  assert.equal(joined("/w/site", "..", "x"), "/w/x")
  assert.equal(normalizedPath("/w//site/./a/../b"), "/w/site/b")
  assert.equal(absoluteFrom("/w/site", "src/a.ts"), "/w/site/src/a.ts")
  assert.equal(absoluteFrom("/w/site", "/etc/hosts"), "/etc/hosts")
  assert.equal(absoluteFrom(undefined, "src/a.ts"), undefined)
  assert.equal(callPath("src/../a.ts", "/w/site"), "/w/site/a.ts")
  assert.equal(callPath("https://example.com/a", "/w/site"), undefined)
  assert.equal(callPath("~/a", "/w/site"), undefined)
})

test("a Windows path is one folder however a harness, Git or the system wrote it", () => {
  for (const written of ["C:\\Users\\ana\\site", "C:/Users/ana/site", "c:\\Users\\ana\\site", "c:/Users/ana/site/", "C:\\Users\\ana\\site\\"]) assert.equal(keptPath(written), "C:\\Users\\ana\\site")
  assert.equal(keptPath("C:\\"), "C:\\")
  assert.equal(keptPath("\\\\server\\share\\x"), "\\\\server\\share\\x")
  assert.equal(AbsolutePathSchema.parse("c:/Users/ana/site"), "C:\\Users\\ana\\site")
  assert.equal(AbsolutePathSchema.safeParse("Users/ana").success, false)
  assert.equal(AbsolutePathSchema.safeParse("C:site").success, false, "a drive's current folder is no absolute path")
  assert.ok(absolutePath("C:\\x") && absolutePath("C:/x") && absolutePath("/x") && !absolutePath("x\\y"))
})

test("inside a Windows root a path is /-separated, and names are compared as Windows compares them", () => {
  const root = "C:\\Users\\ana\\site"
  assert.equal(under(root, "src/app.ts"), "C:\\Users\\ana\\site\\src\\app.ts")
  assert.equal(insideOf(root, "C:\\Users\\ana\\site\\src\\app.ts"), "src/app.ts")
  assert.ok(within(root, root) && within(root, "C:\\Users\\ana\\site\\a") && within(root, "c:\\users\\ANA\\Site\\a"))
  assert.ok(!within(root, "C:\\Users\\ana\\sites\\a") && !within(root, "D:\\Users\\ana\\site\\a"))
  assert.deepEqual(partsOf("C:\\w\\a.ts"), ["C:", "w", "a.ts"])
  assert.equal(folderOf("C:\\w\\a.ts"), "C:\\w")
  assert.equal(folderOf("C:\\"), "C:\\", "a drive is its own folder")
  assert.equal(nameOf("C:\\w\\a.ts"), "a.ts")
  assert.equal(joined("C:\\w\\site", "..", "x"), "C:\\w\\x")
  assert.equal(absoluteFrom("C:\\w\\site", "src/a.ts"), "C:\\w\\site\\src\\a.ts")
  assert.equal(absoluteFrom("C:\\w\\site", "..\\other\\a.ts", "resolve"), "C:\\w\\other\\a.ts")
  assert.equal(absoluteFrom("C:\\w\\site", "d:/x/a.ts"), "D:\\x\\a.ts")
})

test("a path moved to another folder is whole there, in that folder's style", () => {
  const win = "C:\\Users\\ana\\site"
  assert.equal(movedPath("/w/site", "/x/site", "/w/site/a\\b/c.ts"), "/x/site/a\\b/c.ts", "between two folders from / nothing but the folder changes")
  assert.equal(movedPath(win, "/x/site", win), "/x/site")
  assert.equal(movedPath(win, "/x/site", "c:\\users\\Ana\\site\\src\\a.ts"), "/x/site/src/a.ts")
  assert.equal(movedPath("/x/site", win, "/x/site/src/a.ts"), "C:\\Users\\ana\\site\\src\\a.ts")
  assert.equal(movedPath(win, "D:\\site", `${win}\\src\\a.ts`), "D:\\site\\src\\a.ts")
  assert.equal(movedPath("C:\\", "/x/site", "C:\\src\\a.ts"), "/x/site/src/a.ts")
  assert.equal(movedPath("C:\\", "/x/site", "C:\\"), "/x/site")
  assert.equal(movedPath("/x/site", "D:\\", "/x/site/src/a.ts"), "D:\\src\\a.ts", "a whole drive ends in its own separator already")
})

test("a Thread's file history carried from Windows names whole paths where it lands, and back", () => {
  const win = "C:\\Users\\ana\\site"
  const thread = "0b4c7f2e-5d0a-4c55-9d0e-6a4f1f1f0001"
  const journal = "0b4c7f2e-5d0a-4c55-9d0e-6a4f1f1f0002"
  const store = JournalStore.open(join(testScratch("mako-carried-paths-"), "journal.sqlite"), { device: "landing" })
  try {
    const carried = (from: string, to: string, at: (inside: string) => string, through: number) => {
      const history = ThreadFileHistorySchema.parse({ format: 1, thread, from: journal, choices: [{ spelling: "a.ts", path: at("src/a.ts"), at: through }], parts: [{
        journal, device: "pc", through, at: through, roots: [{ path: at(""), repository: true }],
        activity: [{ session: "s", kind: "call", id: "c", start: 1, end: 2, checkout: at(""), cwd: at("src"), named: [at("src/a.ts")], effects: [
          { kind: "rename", from: at("src/a.ts"), to: at("src/b.ts") }, { kind: "command", cwd: at("src"), named: [at("src/b.ts")] }, { kind: "write", path: at("src/lib/c.ts") }] }],
        writes: [{ seq: 1, at: 1, path: at("src/lib/c.ts") }], names: [{ seq: 2, at: 2, path: at("src/a.ts"), to: at("src/b.ts") }],
      }] })
      carryHistory(store, history, [{ from, to }], through)
      return JSON.stringify([store.carriedParts(ThreadFileHistorySchema.parse(history).thread), store.choiceRows(history.thread)])
    }
    const there = carried(win, "/work/site", (inside) => (inside ? `${win.toLowerCase()}/${inside}` : win), 10)
    assert.ok(!there.includes("\\"), `no part of a path keeps Windows' separator: ${there}`)
    for (const path of ["/work/site", "/work/site/src", "/work/site/src/a.ts", "/work/site/src/b.ts", "/work/site/src/lib/c.ts"]) assert.ok(there.includes(`"${path}"`), path)
    const back = carried("/work/site", win, (inside) => (inside ? `/work/site/${inside}` : "/work/site"), 20)
    assert.ok(!back.includes("/"), `nor any of them / on the way back: ${back}`)
    assert.ok(back.includes(JSON.stringify(`${win}\\src\\lib\\c.ts`)))
  } finally {
    store.close()
  }
})

test("a tool call's path on Windows: a drive's path is no URL, and a name is read from the call's folder", () => {
  assert.equal(callPath("C:\\w\\site\\a.ts", undefined), "C:\\w\\site\\a.ts")
  assert.equal(callPath("c:/w/site/./src/../a.ts", undefined), "C:\\w\\site\\a.ts")
  assert.equal(callPath("src\\a.ts", "C:\\w\\site"), "C:\\w\\site\\src\\a.ts")
  assert.equal(callPath("../a.ts", "C:/w/site"), "C:\\w\\a.ts")
  assert.equal(callPath("..\\..\\..\\a.ts", "C:\\w"), "C:\\a.ts", "never above its drive")
  assert.equal(callPath("file:///C:/w/site/a%20b.ts", undefined), "C:\\w\\site\\a b.ts")
  assert.equal(callPath("\\\\server\\share\\x\\..\\a.ts", undefined), "\\\\server\\share\\a.ts")
  assert.equal(callPath("https://example.com/a", "C:\\w"), undefined)
  assert.equal(callPath("a.ts", undefined), undefined)
})

test("macOS's containers are found by the home folder's own separator", () => {
  assert.equal(otherAppsData("/h/Library/Containers/com.example.notes/Data/a.json", "/h", "darwin"), "/h/Library/Containers/com.example.notes")
  assert.equal(otherAppsData("C:\\Users\\ana\\Documents\\a.txt", "C:\\Users\\ana", "win32"), undefined)
})
