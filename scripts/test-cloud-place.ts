import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { mkdirSync, realpathSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { CloudFinFolderSchema } from "@mako/protocol/cloud-fins"
import { ThreadFileHistorySchema } from "@mako/protocol/attribution"
import { historyFor } from "@mako/host/attribution/thread-history"
import { cloudRootOf } from "@mako/host/contracts/cloud-folder"
import { hereOf, mapHere, mapThere, placedInCloud, placesHere, sessionFoldersThere, sessionThere, thereOf, type CloudPlace } from "@mako/host/conversations/cloud-place"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * Where a cloud machine holds a Thread's checkout (`cloudRootOf`), and the two ways between that folder and this
 * device's (`cloud-place.ts`). A path says its own style, so Windows folders are read here as they are there.
 */

const repository = "https://github.com/Acme/Web.App"
const place = (folder: string, project?: string): CloudPlace => {
  const at = { folder, ...project !== undefined && { project } }
  const cloudRoot = cloudRootOf({ ...at, repository })
  return cloudRoot === (project ?? folder) ? at : { ...at, cloudRoot }
}

test("a folder a machine can make keeps its own path", () => {
  for (const folder of ["/Users/ana/web", "/home/ana/work/Größe 1/web", "/Users/ana/.mako/worktrees/web/fix"]) {
    assert.equal(cloudRootOf({ folder, repository }), folder)
    assert.equal(thereOf(place(folder), folder), folder)
    assert.deepEqual([mapThere(place(folder)), mapHere(place(folder))], [[], []])
  }
  assert.equal(cloudRootOf({ folder: "/Users/ana/shop/web", project: "/Users/ana/shop", repository }), "/Users/ana/shop")
})

test("any other folder goes where its repository's name says, however this device spells it", () => {
  for (const folder of ["C:\\Users\\ana\\web", "c:/Users/ana/web", "\\\\?\\C:\\Users\\ana\\web", "D:\\Größe 1\\app", "D:\\", "\\\\server\\share\\web", "/Volumes/work/web", "/srv/web", "/home/node/web", "/root/web"]) {
    const at = place(folder)
    assert.equal(at.cloudRoot, "/home/mako/repos/acme/web.app", folder)
    assert.equal(thereOf(at, folder), "/home/mako/repos/acme/web.app", folder)
    assert.ok(CloudFinFolderSchema.safeParse(thereOf(at, folder)).success, "a folder the cloud takes")
  }
  assert.equal(cloudRootOf({ folder: "C:\\web", repository: "https://github.com/acme/web.app" }), cloudRootOf({ folder: "/srv/other", repository }), "two devices, one place")
  assert.throws(() => cloudRootOf({ folder: "C:\\web", repository: "https://example.com/acme/web" }), /GitHub/)
  for (const name of ["../web", "acme/..", "./web"]) assert.throws(() => cloudRootOf({ folder: "C:\\web", repository: `https://github.com/${name}` }), /GitHub/, "no way out of the folder")
})

test("a saved move without its place in the cloud gets it again, and one with it keeps it", () => {
  const saved: CloudPlace & { repository: { url: string } } = { folder: "C:\\web", repository: { url: repository } }
  assert.equal(placedInCloud(saved).cloudRoot, "/home/mako/repos/acme/web.app")
  assert.equal(placedInCloud({ ...saved, folder: "C:\\shop\\web", project: "C:\\shop" }).cloudRoot, "/home/mako/projects/acme/web.app")
  assert.equal(placedInCloud({ ...saved, cloudRoot: "/home/mako/repos/acme/before-its-rename" }).cloudRoot, "/home/mako/repos/acme/before-its-rename")
  for (const own of [{ ...saved, folder: "/Users/ana/web" }, { ...saved, to: { device: "pc" } }, { ...saved, repository: { url: "https://example.com/acme/web" } }])
    assert.equal(placedInCloud(own), own)
})

test("a project's repositories keep their places in it, both ways", () => {
  for (const [project, members, there] of [
    ["C:\\shop", ["c:/shop/web", "C:\\SHOP\\Größe 1\\api"], ["web", "Größe 1/api"]],
    ["\\\\?\\C:\\shop", ["C:\\shop\\web", "\\\\?\\C:\\shop\\api"], ["web", "api"]],
    ["/Volumes/work/shop", ["/Volumes/work/shop/web", "/Volumes/work/shop/a\\b"], ["web", "a\\b"]],
  ] as const) {
    const at = place(members[0], project)
    assert.deepEqual(members.map((member) => thereOf(at, member)), there.map((rest) => `/home/mako/projects/acme/web.app/${rest}`))
    assert.equal(thereOf(at, project), "/home/mako/projects/acme/web.app")
    const here = placesHere(at, members)
    for (const member of members) assert.equal(here.get(thereOf(at, member)), member, "back as this device spells it")
    const inside = there[1] + "/src/a.ts"
    assert.equal(hereOf(at, `/home/mako/projects/acme/web.app/${inside}`), project.startsWith("/") ? `${project}/${inside}` : `C:\\shop\\${inside.replaceAll("/", "\\")}`, "the copy here of a file there")
    for (const path of ["/home/mako/projects/acme/web.app-2/a", "/etc/hosts", "relative.ts"]) assert.equal(hereOf(at, path), path)
  }
  assert.throws(() => thereOf(place("C:\\shop\\web", "C:\\shop"), "C:\\shopping"), /outside this Thread's folder/)
})

test("a Session's folder goes as the disk spells it, inside a repository as the Thread names that", () => {
  const root = realpathSync(testScratch("mako-place-"))
  const project = join(root, "Shop")
  const web = join(project, "Web")
  mkdirSync(join(web, "Src", "Größe 1"), { recursive: true })
  symlinkSync(project, join(root, "link"))
  const at = place(web, project)
  const there = "/home/mako/projects/acme/web.app"
  assert.equal(sessionThere(at, [web], join(web, "Src", "Größe 1")), `${there}/Web/Src/Größe 1`)
  assert.equal(sessionThere(at, [web], join(root, "link", "Web", "Src")), `${there}/Web/Src`, "through a link")
  assert.equal(sessionThere(at, [web], project), there)
  mkdirSync(join(root, "elsewhere", "Src"), { recursive: true })
  symlinkSync(join(root, "elsewhere"), join(project, "Api"))
  assert.equal(sessionThere(at, [web, join(project, "Api")], join(root, "elsewhere", "Src")), `${there}/Api/Src`, "in a repository the project links to")
  assert.deepEqual(mapThere(place(join(root, "link"))).map((each) => each.from), [join(root, "link"), project], "what was written under either of its names")
  assert.equal(sessionThere(at, [web], join(web, "gone")), `${there}/Web/gone`, "a folder deleted since keeps its name")
  // A Windows disk, and most Macs', opens a folder in any case. The machine's clone has only the one Git named.
  if (process.platform === "darwin") assert.equal(sessionThere(at, [web], join(root, "shop", "WEB", "sRC")), `${there}/Web/Src`)
  // Nothing here has a `C:\`, so this one is read by its text alone.
  assert.equal(sessionThere(place("C:\\web"), ["C:\\web"], "c:/web/src"), "/home/mako/repos/acme/web.app/src")
})

test("each Session is named by where the machine opens it, as this disk spells it", () => {
  const root = realpathSync(testScratch("mako-place-"))
  const [main, trees] = [join(root, "Shop"), join(root, "trees")]
  for (const each of ["Web/Src", "Api/Größe 1"]) for (const top of [main, trees]) mkdirSync(join(top, each), { recursive: true })
  const anyCase = process.platform === "darwin" ? [join(root, "shop", "WEB", "sRC"), "Web/Src"] as const : [join(main, "Web", "Src"), "Web/Src"] as const
  const there = "/home/mako/projects/acme/web.app"
  const at = (...cwds: string[]) => cwds.map((cwd, index) => ({ session: String(index), cwd }))
  // A repository linked in from elsewhere, in both checkouts.
  mkdirSync(join(root, "elsewhere", "Src"), { recursive: true })
  for (const top of [main, trees]) symlinkSync(join(root, "elsewhere"), join(top, "Lib"))
  // Working in its project's folder still: read against that, whose worktrees aren't made yet.
  const planned = { ...place(join(root, "later", "Api"), join(root, "later")), projectFrom: main, repositories: [{ root: join(main, "Api") }, { root: join(main, "Lib") }, { root: join(main, "Web") }] }
  assert.deepEqual(sessionFoldersThere(planned, at(main, anyCase[0], join(main, "Api", "Größe 1"), join(root, "elsewhere", "Src"))), { 0: there, 1: `${there}/${anyCase[1]}`, 2: `${there}/Api/Größe 1`, 3: `${there}/Lib/Src` })
  // In one repository's main checkout, the machine's folder is that repository's.
  const one = { ...place(join(root, "later")), repositories: [{ root: join(main, "Web") }] }
  assert.deepEqual(sessionFoldersThere(one, at(anyCase[0])), { 0: "/home/mako/repos/acme/web.app/Src" })
  // In its own worktrees.
  const own = { ...place(join(trees, "Api"), trees), projectFrom: trees, others: [join(trees, "Web"), join(trees, "Lib")] }
  assert.deepEqual(sessionFoldersThere(own, at(join(trees, "Web", "Src"), join(root, "elsewhere", "Src"))), { 0: `${there}/Web/Src`, 1: `${there}/Lib/Src` })
  assert.deepEqual(sessionFoldersThere(own, at(join(root, "elsewhere-2"), trees)), { 1: there }, "one outside the checkout has no place there, and the rest are named")
  // On a Windows disk that isn't here, nothing resolves a `..`: it's read by its name, and never sent.
  const away = place("Q:\\web")
  assert.deepEqual(sessionFoldersThere(away, at("Q:\\web\\src\\..\\lib", "Q:\\web\\..\\..\\Users", "Q:\\web\\..", "q:/web/./src"), (path) => path), { 0: "/home/mako/repos/acme/web.app/lib", 3: "/home/mako/repos/acme/web.app/src" })
  assert.equal(sessionThere(away, ["Q:\\web"], "Q:\\web\\src\\..\\lib"), "/home/mako/repos/acme/web.app/lib")
  assert.throws(() => sessionThere(away, ["Q:\\web"], "Q:\\web\\..\\..\\Users"), /outside this Thread's folder/)
  // A repository at the very top of a network share: Git names it without a `\` at its end, and Node with one.
  const share = place("\\\\srv\\share")
  assert.deepEqual(["\\\\srv\\share", "\\\\srv\\share\\", "\\\\srv\\share\\src"].map((path) => thereOf(share, path)), ["", "", "/src"].map((under) => share.cloudRoot + under))
  assert.deepEqual(mapThere(share)[0], { from: "\\\\srv\\share", to: share.cloudRoot }, "a moved Thread's history finds its root there")
  assert.deepEqual(mapThere(place("D:\\"))[0], { from: "D:\\", to: place("D:\\").cloudRoot }, "a whole drive keeps the one it can't be named without")
  assert.deepEqual(sessionFoldersThere({ ...own, cloudRoot: undefined }, at(trees)), {}, "a folder both places share is named by its row")
})

test("a Thread's file history leaves a Windows device with no Windows path in it", () => {
  const web = "C:\\Users\\ana\\web"
  const thread = "0b4c7f2e-5d0a-4c55-9d0e-6a4f1f1f0001"
  const inside = (path: string) => `${web}\\${path}`
  const history = ThreadFileHistorySchema.parse({
    format: 1, thread, from: "0b4c7f2e-5d0a-4c55-9d0e-6a4f1f1f0002",
    choices: [{ spelling: "a.ts", path: inside("src\\a.ts"), at: 1 }, { spelling: inside("src\\a.ts"), path: inside("src\\a.ts"), at: 1 }, { spelling: "b.ts", path: "D:\\b.ts", at: 1 }],
    parts: [{
      journal: "0b4c7f2e-5d0a-4c55-9d0e-6a4f1f1f0002", device: "pc", through: 1, at: 1,
      roots: [{ path: web, repository: true }, { path: "D:\\", repository: false }],
      activity: [
        { session: "s", kind: "call", id: "in", start: 1, end: 2, checkout: web, cwd: inside("src"), named: [inside("src\\a.ts"), "D:\\b.ts"], effects: [
          { kind: "rename", from: inside("a"), to: inside("b") }, { kind: "rename", from: inside("a"), to: "D:\\b" }, { kind: "write", path: "D:\\c" }, { kind: "write", path: "/tmp/c" },
          { kind: "command", cwd: "D:\\", named: [inside("a"), "D:\\b"] }] },
        { session: "s", kind: "turn", id: "out", start: 1, end: 2, checkout: "D:\\", cwd: "D:\\", named: [] },
      ],
      writes: [{ seq: 1, at: 1, path: inside("a") }, { seq: 2, at: 1, path: "D:\\b" }],
      names: [{ seq: 1, at: 1, path: inside("a"), to: inside("b") }, { seq: 2, at: 1, path: inside("c"), to: "D:\\c" }, { seq: 3, at: 1, path: "D:\\d" }],
    }],
  })
  const there = "/home/mako/repos/acme/web.app"
  const sent = historyFor(history, mapThere(place(web)))
  assert.deepEqual(ThreadFileHistorySchema.parse(sent), {
    ...history,
    choices: [{ spelling: "a.ts", path: `${there}/src/a.ts`, at: 1 }],
    parts: [{
      ...history.parts[0],
      roots: [{ path: there, repository: true }],
      activity: [
        { session: "s", kind: "call", id: "in", start: 1, end: 2, checkout: there, cwd: `${there}/src`, named: [`${there}/src/a.ts`], effects: [
          { kind: "rename", from: `${there}/a`, to: `${there}/b` }, { kind: "write", path: "/tmp/c" }, { kind: "command", named: [`${there}/a`] }] },
        { session: "s", kind: "turn", id: "out", start: 1, end: 2, named: [] },
      ],
      writes: [{ seq: 1, at: 1, path: `${there}/a` }],
      names: [{ seq: 1, at: 1, path: `${there}/a`, to: `${there}/b` }],
    }],
  })
})
