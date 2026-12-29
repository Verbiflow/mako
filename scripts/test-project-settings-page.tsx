/**
 * Settings › Projects in Node against a stand-in host: a project's page (its folder, where new Threads start, its app,
 * its cloud repository) and its app as the recipe says (processes, checks, what's copied, linked or holds credentials,
 * values, versions kept by the account with each place's proof, the account out of reach, a recipe committed with the
 * project, one not set up), each project's app in a word on the list; hiding a project and showing it again; a base
 * branch saved; Change with an agent attaching the recipe to a new Thread; the project's right-click leading its own
 * group with Project settings; and the palette's "Project settings: <name>" and Open settings file, each opening what
 * it says.
 */
import assert from "node:assert/strict"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { DropdownMenu } from "radix-ui"
import type { ProjectAppSetup } from "@mako/host/contracts/project-app"
import type { ProjectSettingsView } from "@mako/host/contracts/project-settings"
import type { Origin } from "@/state/screen-origin"
import type { ThreadRef } from "@/lib/types"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AppView, ProjectState } from "@/components/settings/project-app"
import { ProjectPageView, ProjectsSection } from "@/components/settings/projects-section"
import { FolderMenuItems } from "@/components/rail/agent-threads"
import { commandItems } from "@/components/palette/palette-sources"
import { flatRows, searchPalette } from "@/components/palette/palette-search"
import { commands } from "@/extend/commands"
import { installProjectCommands } from "@/desk/project-commands"
import { setProjectHidden } from "@/state/rail-projects"
import { prefsStore } from "@/state/prefs"
import { projectGroups, projectSettingsStore, saveProjectBase } from "@/state/project-settings"
import { changeWithAgent } from "@/state/recipe-change"
import { actions, store } from "@/state/session"
import { META } from "@/dev/mock-fixtures"
import { threadsStore } from "@/state/thread-store"
import { parseMarkup, query, queryAll, textOf } from "./lib/static-markup"

const NOW = Date.UTC(2026, 11, 8, 12)
const minutes = (count: number) => NOW - count * 60_000
const MAKO = "/Users/you/mako"
const API = "/Users/you/api"
const SITE = "/Users/you/site"

/** The host as Settings calls it, recording what each call sent. */
const sent: Array<{ call: string; args: unknown[] }> = []
const settingsOf = (folder: string, change: Partial<ProjectSettingsView> = {}): ProjectSettingsView => ({ folder, repository: folder, baseBranch: null, automatic: "main", missing: false, cloud: `acme/${folder.split("/").at(-1)}`, ...change })
const bridge = {
  saveProjectSettings: async (folder: string, change: { baseBranch: string | null }) => {
    sent.push({ call: "saveProjectSettings", args: [folder, change] })
    return settingsOf(folder, change)
  },
  preferencesFile: async () => "/Users/you/.mako/preferences.json",
  openInEditor: async (path: string, editor?: string) => {
    sent.push({ call: "openInEditor", args: [path, editor ?? null] })
  },
}
const events: Array<{ type: string; detail: unknown }> = []
const window = Object.assign(new EventTarget(), { mako: bridge })
for (const type of ["mako:settings", "mako:close-settings", "mako:attach"]) window.addEventListener(type, (event) => events.push({ type, detail: event instanceof CustomEvent ? event.detail : undefined }))
Object.assign(globalThis, { window, requestAnimationFrame: (run: () => void) => { run(); return 0 } })

const draw = (element: ReactElement) => {
  const root = parseMarkup(renderToStaticMarkup(<TooltipProvider>{element}</TooltipProvider>))
  return { root, text: textOf(root).replace(/\s+/g, " ") }
}

// The fixture desk's projects' apps (`mock-thread-app.ts`): mako copies and links files, api's recipe is committed.
const makoApp = (behind?: string): ProjectAppSetup => ({
  project: "mako",
  root: MAKO,
  recipe: {
    kind: "ready",
    source: "mako",
    file: "/Users/you/.mako/recipes/mako-3f9a1c2e.json",
    savedAt: minutes(60 * 50),
    earlier: 3,
    version: 4,
    account: behind ? { behind } : {},
    versions: [
      { version: 4, state: "published", current: true, savedAt: minutes(60 * 50 + 4), publishedAt: minutes(60 * 50), parent: 2, by: "the Thread \"Fix the dev server\" (claude)", reason: "Back to version 2", proof: { at: minutes(60 * 49), passed: true }, places: { local: { at: minutes(60 * 50), passed: true }, cloud: { at: minutes(60 * 49), passed: true } }, readable: true },
      { version: 3, state: "published", current: false, savedAt: minutes(60 * 75), publishedAt: minutes(60 * 74), parent: 2, by: "the Thread \"Split the API\" (codex)", reason: "Run the API on its own port", proof: { at: minutes(60 * 73), passed: false, failed: "verify web" }, places: { local: { at: minutes(60 * 74), passed: true }, cloud: { at: minutes(60 * 73), passed: false, failed: "verify web" } }, readable: true },
    ],
    recipe: {
      values: { PORT: "{port}", MAKO_HOME: "{data}/home", MAKO_DEV_URL: "{url}" },
      processes: [{ name: "web", command: "npm run web", port: "{port}" }],
      checks: {
        quick: [{ name: "typecheck", command: "npm run typecheck", parallel: true }, { name: "lint", command: "npm run lint", parallel: true }],
        full: [{ command: "npm run test:dev-live" }],
      },
      prepare: [{ command: "npm install", inputs: ["package-lock.json"], outputs: ["**/node_modules"], link: true }],
      carry: [
        { path: "config/dev.local.json", link: false, credentials: false },
        { path: ".env.local", link: false, credentials: true },
        { path: "fixtures/recordings", link: true, credentials: false },
      ],
      oneAtATime: false,
    },
  },
})
const apiApp: ProjectAppSetup = {
  project: "api",
  root: API,
  recipe: {
    kind: "ready",
    source: "committed",
    file: "/Users/you/api/.mako/recipe.json",
    savedAt: minutes(60 * 24 * 9),
    earlier: 0,
    versions: [],
    recipe: {
      values: { PORT: "{port}", DB_NAME: "api_{thread}", DATABASE_URL: "postgres://localhost:5432/api_{thread}" },
      processes: [
        { name: "api", command: "uv run uvicorn app.main:app --port $PORT", port: "{port}" },
        { name: "worker", command: "uv run python -m app.worker" },
        { name: "temporal", command: "temporal server start-dev --ui-port 8233", port: "7233" },
      ],
      checks: { quick: [{ command: "uv run ruff check && uv run pytest -q tests/unit" }] },
      prepare: [{ command: "uv sync", inputs: ["uv.lock"], outputs: [], link: false }],
      carry: [
        { path: ".env", link: false, credentials: true },
        { path: "server/.env", link: false, credentials: true },
      ],
      oneAtATime: true,
    },
  },
}
const siteApp: ProjectAppSetup = { project: "site", root: SITE, recipe: { kind: "none" } }
const app = (setup: ProjectAppSetup) => draw(<AppView setup={setup} failure={null} read={() => {}} />)

// An app set up with files copied, linked and holding credentials, versions kept by the account with each place's proof.
{
  const { root, text } = app(makoApp())
  for (const expected of ["Runs", "web", "npm run web", "Thread port", "Checks", "Quick check", "Before it starts", "npm install", "New Threads also get", "Copied", "config/dev.local.json", ".env.local", "Linked to the main folder", "fixtures/recordings", "Every Thread uses the main folder’s", ".env.local holds credentials", "agents are told never to open it", "Values", "MAKO_HOME", "Version 4, kept by your account for every branch, on this Mac and on cloud machines; 3 earlier versions kept", "Proved on this Mac and on a cloud machine", "Proved on this Mac · failed on a cloud machine at verify web"])
    assert.ok(text.includes(expected), `mako's app shows ${expected}:\n${text}`)
  assert.equal(query(root, `[role="switch"]`), undefined, "nothing to allow: credentials are carried as the recipe says")
  assert.doesNotMatch(text, /couldn’t reach your account/, "the account answered, so nothing says it may be behind")
  assert.ok(query(root, `[data-app-setup-action="change"]`), "a recipe changes only with an agent")
}
// The account out of reach: the versions this Mac took, saying they may not be the newest.
assert.match(app(makoApp("Mako couldn’t reach your account just now, so this may not be its newest version.")).text, /3 earlier versions kept\. Mako couldn’t reach your account just now, so this may not be its newest version\./)
// A recipe committed with the project, with a fixed port and one copy at a time.
{
  const { text } = app(apiApp)
  for (const expected of ["Port 7233, fixed", "Committed with the project", "One copy at a time", "server/.env", "postgres://localhost:5432/api_{thread}", "uv sync", "uv run uvicorn app.main:app --port $PORT"])
    assert.ok(text.includes(expected), `api's app shows ${expected}:\n${text}`)
}
// Not set up: one button that starts it.
{
  const { root, text } = app(siteApp)
  assert.match(text, /site isn’t set up to run yet/)
  assert.ok(query(root, `[data-app-setup-action="set-up"]`), "one button sets it up")
}
// Each project's app in a word, on the list.
{
  const word = (setup: ProjectAppSetup | null | undefined) => draw(<ProjectState setup={setup} />).text
  assert.equal(word(makoApp()), "web · 2 checks")
  assert.equal(word(apiApp), "api, worker, temporal · 1 check")
  assert.equal(word(siteApp), "Not set up")
  assert.equal(word(null), "Couldn’t read")
}
console.log("PASS: a project's app: runs, checks, files copied, linked and holding credentials, versions and their proof, out of reach, committed, not set up, and each in a word")

// A project's page: its folder, where new Threads start, its cloud repository; hidden, the one way back.
{
  const page = (root: string, settings: ProjectSettingsView | null) => draw(<ProjectPageView root={root} settings={settings} onBack={() => {}} onSaved={() => {}} />)
  const { root, text } = page(API, settingsOf(API))
  for (const expected of ["All projects", "api", "~/api", "Copy path", "Start from", "Automatic", "Setup", "Cloud", "GitHub repository", "Cloud Threads and automations of this project clone it", "acme/api"])
    assert.ok(text.includes(expected), `api's page shows ${expected}:\n${text}`)
  assert.equal(query(root, "[data-project-base]")?.attrs["data-project-base"], "", "new Threads start by Mako's own rule")
  assert.equal(query(root, "[data-project-unhide]"), undefined, "a shown project offers nothing to show it")
  assert.equal(query(page(API, settingsOf(API, { baseBranch: "release/2026.10" })).root, "[data-project-base]")?.attrs["data-project-base"], "release/2026.10", "a chosen branch shows as chosen")
  assert.match(page(SITE, settingsOf(SITE)).text, /acme\/site/, "a project not set up still names its GitHub repository")
  assert.match(page(SITE, settingsOf(SITE, { cloud: null })).text, /isn’t on GitHub/, "a folder whose origin isn't on GitHub says where its Threads run")
  setProjectHidden(API, true)
  const hidden = page(API, settingsOf(API))
  assert.ok(query(hidden.root, "[data-project-unhide]") && hidden.text.includes("Show in the sidebar"), "a hidden project's page says so, with the one way back")
  setProjectHidden(API, false)
}

// Hidden: the list puts it under Hidden, and Show brings it back.
{
  const ref = (cwd: string, at: number): ThreadRef => ({ harness: "claude", nativeId: `n-${cwd}`, path: `${cwd}/t.jsonl`, cwd, updatedAt: new Date(at).toISOString() })
  threadsStore.set({ threads: [ref(MAKO, minutes(1)), ref(API, minutes(2)), ref(SITE, minutes(3))] })
  projectSettingsStore.set({ chosen: undefined })
  const rows = (group: string) => {
    const section = query(draw(<ProjectsSection />).root, `[data-projects="${group}"]`)
    return section ? queryAll(section, "[data-project-row]").map((row) => row.attrs["data-project-row"]) : []
  }
  assert.deepEqual(rows("active"), ["mako", "api", "site"], "every project, the newest worked in first")
  setProjectHidden(API, true)
  assert.deepEqual(prefsStore.get().hiddenProjects, [API])
  assert.deepEqual(rows("active"), ["mako", "site"])
  assert.deepEqual(rows("hidden"), ["api"], "api under Hidden")
  setProjectHidden(API, false)
  assert.deepEqual(rows("hidden"), [], "Show brings it back, and Hidden goes")
  assert.deepEqual(rows("active"), ["mako", "api", "site"])
  assert.deepEqual(projectGroups([MAKO, API], [SITE]), { active: [MAKO, API], hidden: [SITE] }, "a hidden project the rail no longer lists is still under Hidden")
}
console.log("PASS: a project's page names its folder, where new Threads start and its GitHub repository; Hidden and Show move it between the lists")

// A base branch chosen is saved for the project.
assert.equal((await saveProjectBase(API, "release/2026.10")).baseBranch, "release/2026.10")
assert.deepEqual(sent.at(-1), { call: "saveProjectSettings", args: [API, { baseBranch: "release/2026.10" }] })

// Change with an agent: Settings closes, a new Thread in the project, the recipe attached, the words the person's.
{
  const opened: string[] = []
  Object.assign(actions, { newConversationIn: async (_by: Origin, folder: string) => {
    opened.push(folder)
    // Attachment checks the draft still belongs to the requested folder after opening the tab.
    store.set({ meta: { ...META, cwd: folder } })
    return true
  } })
  events.length = 0
  await changeWithAgent(apiApp)
  assert.deepEqual(opened, [API], "a new Thread in the project")
  assert.equal(events[0]?.type, "mako:close-settings", "Settings closes first")
  // SAFETY: `mako:attach` is dispatched by `changeWithAgent` alone here, with the composer's attach detail.
  const attach = events.find((event) => event.type === "mako:attach")?.detail as { files: Array<{ file: File }>; text: () => string } | undefined
  assert.equal(attach?.files.length, 1, "the recipe goes with it")
  assert.equal(attach?.text(), "", "the person writes what to change")
}

// The project's right-click: one row for its settings, which hold its app, leading the folder's own group.
{
  const folder = { key: API, name: "api", cwd: API, rows: [], current: false, pinned: false, pinRank: -1, latest: "", order: "", priority: 0, running: 0, needsInput: 0, failed: 0, unread: 0, active: 0 }
  const menu = draw(
    <DropdownMenu.Root open modal={false}>
      <DropdownMenu.Trigger />
      <DropdownMenu.Content>
        <FolderMenuItems folder={folder} closed={false} hidden={false} movable={false} onToggle={() => {}} onHide={() => {}} />
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  )
  const items = queryAll(menu.root, `[role="menuitem"]`).map((item) => textOf(item).trim())
  assert.ok(items.includes("Project settings") && !items.includes("App setup"), `one row opens the project's settings, its app included: ${items}`)
  assert.equal(items.indexOf("Project settings") + 1, items.indexOf("Open in editor"), "it leads the folder's own group")
}
console.log("PASS: a base branch saved, Change with an agent attaches the recipe to a new Thread, and the project's right-click leads with Project settings")

// The palette: no project's settings until asked, then one for each project; and Open settings file.
{
  prefsStore.set({ externalEditor: "zed" })
  const stop = installProjectCommands()
  const items = commandItems(commands.list(), {})
  const search = (text: string) => flatRows(searchPalette({ items, query: text, category: "all", now: NOW }))
  assert.ok(!search("").some((row) => row.item.title.startsWith("Project settings:")), "an empty palette lists no project's settings")
  const found = search("project settings").map((row) => row.item.title)
  for (const name of ["mako", "api", "site"]) assert.ok(found.includes(`Project settings: ${name}`), `the palette finds ${name}'s settings: ${found}`)
  const mako = search("Project settings: mako")[0]?.item
  assert.equal(mako?.title, "Project settings: mako", "mako's settings first")
  events.length = 0
  mako!.run("")
  assert.equal(projectSettingsStore.get().chosen, MAKO, "it opens mako's page")
  assert.deepEqual(events.map((event) => [event.type, event.detail]), [["mako:settings", "projects"]], "in Settings › Projects")
  const file = search("open settings file")[0]?.item
  assert.equal(file?.title, "Open settings file")
  file!.run("")
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(sent.at(-1), { call: "openInEditor", args: ["/Users/you/.mako/preferences.json", "zed"] }, "the preferences file, in the editor Settings › Editor chose")
  stop()
}
console.log("PASS: the palette's Project settings: <name> for each project only when asked, opening its page, and Open settings file in the chosen editor")
