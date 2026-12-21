// The fixture desk's stand-in for a Thread's app: `?mock&app=<scenario>`.
// Scenarios: none, invalid, setting-up, stopped, first-run (no ports yet),
// installing, install-failed, running, crashed, check-failed, waiting,
// check-steps (a quick check of named steps, one of which failed),
// targets (stopped, with a recipe of two targets for Run to pick from),
// elsewhere (one copy at a time, running in another Thread: it reads as
// stopped, and Run asks first), and
// demo (a start that installs and runs, then crashes soon after its log is
// opened, as when the agent's edit lands),
// setup (not set up; Set up starts a scripted setup Thread, and the strip
// follows it to a running app), and
// setup-fallback (the same, with Codex chosen for setting up but signed out), and
// setup-asking (not set up, after a setup Thread's turn ended without a recipe),
// asleep (a cloud Thread's machine asleep, its app paused running; Run or Open wakes it),
// asleep-stopped (the same, the app stopped when it fell asleep), waking (asleep, a call waking it),
// away (another device's Thread while that device is offline, its app last seen running; nothing to run), and
// servers (stopped, with a server an agent left running beside it; `servers-two` has two in a project with no recipe), and
// rail (running, with four of the api project's Threads in worktrees whose
// apps run, start, crash and wait, for the sidebar's marks and the Inbox's Room).
import { toast } from "sonner"
import { setPref } from "@/state/prefs"
import { threadsStore } from "@/state/thread-store"
import type { AppProbeView, RecipeApprovalView, SetupProgress } from "@mako/host/contracts/thread-app"
import type { ProjectAppSetup } from "@mako/host/contracts/project-app"
import { RAIL_MARKS, railRoom } from "./mock-rail-worktrees"
import {
  installThreadAppDriver,
  putAppMarks,
  putRoom,
  putThreadApp as putAppView,
  threadAppStore,
  type AppOutputKey,
  type ThreadAppView,
} from "@/state/thread-app"

const CWD = "/Users/you/mako"
const HOST = "rail-re-render-audit.thread.localhost"
const PORT = 20140
const MB = 1024 ** 2

/** The fixture's supplied values stand in for host reads, not optimistic local changes. */
const putThreadApp = (cwd: string, view: ThreadAppView) => putAppView(cwd, view, "read")

/** A committed recipe nobody approved yet, as `?app=approval` shows its card. */
const MOCK_APPROVAL: RecipeApprovalView = {
  project: "github.com/you/mako",
  fingerprint: "3f9a1c2e7b4d5a6f8e9d0c1b2a3f4e5d",
  file: ".mako/recipe.json",
  commands: [
    { label: "setup", command: "npm ci" },
    { label: "refresh · migrate", command: "npm run db:migrate" },
    { label: "web", command: "npm run dev -- --port \"$PORT\"" },
    { label: "quick check · typecheck", command: "npx tsc --noEmit" },
    { label: "quick check · lint", command: "npm run lint" },
    { label: "full check", command: "npm run test:e2e" },
    { label: "cleanup", command: "docker compose down -v" },
  ],
  values: ["PORT={port}", "DATABASE_URL=postgres://localhost:{port+1}/mako"],
  carry: [".env.local"],
}

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`
const green = (text: string) => `\x1b[32m${text}\x1b[0m`
const cyan = (text: string) => `\x1b[36m${text}\x1b[0m`
const red = (text: string) => `\x1b[31m${text}\x1b[0m`
const bold = (text: string) => `\x1b[1m${text}\x1b[0m`
const clock = (offsetMinutes = 0) =>
  dim(new Date(Date.now() - offsetMinutes * 60_000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" }))

const INSTALL = [
  dim("$ npm install"),
  "npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory.",
  "npm warn deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported",
  "",
  "added 1412 packages, and audited 1413 packages in 38s",
  "",
  "231 packages are looking for funding",
  `  run ${bold("npm fund")} for details`,
  "",
  `found ${bold(green("0"))} vulnerabilities`,
  "",
]

const START = [
  dim("$ npm run web"),
  "",
  "> mako@0.0.1 web",
  "> node electron/start.mjs --web",
  "",
  `${dim("[electron]")} tsgo -b tsconfig.electron.json`,
  `${dim("[electron]")} built in 3.1 s`,
  "",
  `  ${green(bold("VITE"))} ${green("v7.1.4")}  ready in ${bold("812")} ms`,
  "",
  `  ${green("➜")}  ${bold("Local")}:   ${cyan(`http://${HOST}:${bold(String(PORT))}/`)}`,
  `  ${green("➜")}  ${bold("Data")}:    ${dim("this Thread's own, in ~/.mako/threads/rail-re-render-audit/app")}`,
  "",
]

const EDITS = [
  `${clock(3)} ${cyan("[vite]")} ${green("hmr update")} ${dim("/src/components/rail/session-rail.tsx")}`,
  `${clock(2)} ${cyan("[vite]")} ${green("hmr update")} ${dim("/src/state/session.ts")}`,
  `${clock(1)} ${cyan("[vite]")} ${green("hmr update")} ${dim("/src/components/rail/session-rail.tsx")} ${dim("(x2)")}`,
]

const CRASH = [
  `${clock()} ${cyan("[vite]")} ${green("page reload")} ${dim("electron/dev-renderer-registration.ts")}`,
  `${dim("[electron]")} restarting the host`,
  "file:///Users/you/mako/dist-electron/dev-renderer-registration.js:34",
  '    throw new Error("The development renderer must use a loopback URL");',
  "    ^",
  "",
  red(bold("Error: The development renderer must use a loopback URL")),
  red("    at validate (file:///Users/you/mako/dist-electron/dev-renderer-registration.js:34:11)"),
  red("    at publishDevRendererRegistration (file:///Users/you/mako/dist-electron/dev-renderer-registration.js:52:5)"),
  red("    at file:///Users/you/mako/dist-electron/main.js:1187:3"),
  "",
  "Node.js v24.19.0",
]

const INSTALL_FAIL = [
  dim("$ npm install"),
  `npm ${red("error")} code ERESOLVE`,
  `npm ${red("error")} ERESOLVE unable to resolve dependency tree`,
  `npm ${red("error")}`,
  `npm ${red("error")} While resolving: mako@0.0.1`,
  `npm ${red("error")} Found: react@19.2.0`,
  `npm ${red("error")} Could not resolve dependency:`,
  `npm ${red("error")} peer react@"^18" from @xterm/addon-webgl@0.18.0`,
  "",
]

const QUICK_PASS = [
  dim("$ npm run typecheck && npm run lint"),
  "",
  "> mako@0.0.1 typecheck",
  "> tsgo -b",
  "",
  "> mako@0.0.1 lint",
  "> eslint . && oxlint",
  "",
  `Found ${bold(green("0"))} warnings and ${bold(green("0"))} errors.`,
  green("✓ Quick check passed in 41 s"),
]

const QUICK_FAIL = [
  dim("$ npm run typecheck && npm run lint"),
  "",
  "> mako@0.0.1 typecheck",
  "> tsgo -b",
  "",
  `${cyan("src/components/rail/session-rail.tsx")}:${bold("41")}:${bold("9")} - ${red("error")} ${dim("TS2322:")} Type 'string | undefined' is not assignable to type 'string'.`,
  "",
  `${dim("41")}   const title: string = session.name`,
  `${dim("  ")}           ${red("~~~~~")}`,
  "",
  "",
  `Found 1 error in src/components/rail/session-rail.tsx${dim(":41")}`,
  "",
]

const FULL_PASS = [
  dim("$ npm run test:dev-live"),
  "",
  `${green("✓")} the Thread's address answers ${dim(`http://${HOST}:${PORT}/`)}`,
  `${green("✓")} its host is this Thread's, not the installed app's`,
  `${green("✓")} its Thread store is private ${dim("(~/.mako/threads/rail-re-render-audit/app)")}`,
  `${green("✓")} port 5173 is left alone`,
  "",
  green("✓ Full check passed in 1 min 12 s"),
]

type Ready = Extract<ThreadAppView, { kind: "ready" }>

/** What a running copy of Mako's own app touches outside its checkout, as the host's probe would say it. */
function mockProbe(view: Ready): AppProbeView {
  const running = view.phase === "running"
  const home = "/Users/you"
  return {
    at: Date.now(),
    home,
    running,
    upSince: Date.now() - 12 * 60_000,
    ports: { first: PORT, last: PORT + 9 },
    listening: running ? [{ port: PORT, pid: 48211, fixed: false }, { port: 9229, pid: 48230, fixed: true }] : [],
    connectsTo: running ? [{ port: 5432, owner: "postgres (pid 812), which Mako didn't start" }] : [],
    connectsOutside: { entries: running ? ["140.82.113.21:443"] : [] },
    writing: { entries: running ? [{ path: `${home}/Library/Application Support/Mako/host.lock`, pid: 48230 }] : [] },
    leftovers: [{ pid: 48302, command: "node node_modules/esbuild/bin/esbuild --service=0.25.9 --ping", sure: true }],
    changed: {
      entries: [
        {
          folder: `${home}/Library/Application Support/Mako`,
          paths: ["host.lock", "logs/host.log", "IndexedDB/http_localhost_20140.indexeddb.leveldb/000003.log"],
          more: false,
          who: "pid 48230 (Electron) has host.lock, logs/host.log open for writing now.",
        },
        { folder: `${home}/Library/Caches/com.apple.Safari`, paths: ["Cache.db-wal"], more: false, who: "Nothing of the app had a file open there when Mako looked, so what changed it is unknown." },
      ],
    },
    registered: [{
      kind: "url-scheme",
      name: "mako:",
      detail: "Declared by /Users/you/mako/node_modules/electron/dist/Electron.app, which the app runs. Apps on this Mac that open these links: /Applications/Mako.app, /Users/you/mako/node_modules/electron/dist/Electron.app; the default is /Applications/Mako.app. With more than one, which copy a link reaches is up to the system, not this copy.",
    }],
    notes: [],
  }
}

/** Where the scripted setup Thread has got to, as the host would learn it from Mako's tools. */
export type MockSetupMoment =
  | { at: "started"; conversation: string; title: string; harness: string; cwd: string }
  | { at: "progress"; progress: Partial<SetupProgress> }
  | { at: "done" }

let setupMoment: ((moment: MockSetupMoment) => void) | undefined

export function mockSetupMoment(moment: MockSetupMoment): void {
  setupMoment?.(moment)
}

export function installMockThreadApp(): void {
  const scenario = new URLSearchParams(location.search).get("app")
  if (!scenario) return
  const watched = new Map<string, number>()
  const outputs = new Map<AppOutputKey, string>()
  const listeners = new Map<AppOutputKey, Set<(text: string, reset: boolean) => void>>()
  const timers = new Set<ReturnType<typeof setTimeout>>()
  let installed = scenario !== "demo"
  let crashes = scenario === "demo"
  let roomMade = false
  /** Apps stopped from the Room, which stay gone from it. */
  const roomStopped = new Set<string>()

  const emit = (key: AppOutputKey, lines: string[]) => {
    const chunk = lines.map((line) => `${line}\r\n`).join("")
    outputs.set(key, (outputs.get(key) ?? "") + chunk)
    for (const listener of listeners.get(key) ?? []) listener(chunk, false)
  }
  const reset = (key: AppOutputKey) => {
    outputs.delete(key)
    for (const listener of listeners.get(key) ?? []) listener("", true)
  }
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer)
      run()
    }, ms)
    timers.add(timer)
  }
  const stream = (key: AppOutputKey, lines: string[], ms: number, done: () => void) => {
    lines.forEach((line, index) => later((ms / lines.length) * index, () => emit(key, [line])))
    later(ms, done)
  }
  const cancel = () => {
    for (const timer of timers) clearTimeout(timer)
    timers.clear()
  }

  // Settings › Projects & Git: mako copies its env file and links its fixtures; api copies its env files; site isn't set up.
  const projectOf = (folder: string) => (folder.startsWith(`${CWD}/`) || folder.includes("/.mako/worktrees/mako") ? CWD : folder.includes("/.mako/worktrees/") ? "/Users/you/api" : folder)
  const mockSetup = (folder: string): ProjectAppSetup => {
    const root = projectOf(folder)
    const project = root.split("/").at(-1) ?? root
    const view = threadAppStore.get().byCwd[CWD]
    if (root === CWD && view?.kind === "none" && view.approval) return { project, root, recipe: { kind: "none", approval: view.approval } }
    if (root === CWD && (view?.kind === "none" || view?.kind === "setting-up")) return { project, root, recipe: { kind: "none" } }
    if (root === CWD && view?.kind === "invalid") return { project, root, recipe: { kind: "invalid", message: view.message, file: `/Users/you/.mako/recipes/mako-3f9a1c2e.json` } }
    if (root === CWD)
      return {
        project,
        root,
        recipe: {
          kind: "ready",
          source: "mako",
          file: "/Users/you/.mako/recipes/mako-3f9a1c2e.json",
          savedAt: minutes(60 * 50),
          earlier: 3,
          version: 4,
          account: {},
          versions: [
            { version: 4, state: "published", current: true, savedAt: minutes(60 * 50 + 4), publishedAt: minutes(60 * 50), parent: 2, by: "the Thread \"Fix the dev server\" (claude)", reason: "Back to version 2: the separate API process left the web server without its sessions", proof: { at: minutes(60 * 49), passed: true }, places: { local: { at: minutes(60 * 50), passed: true }, cloud: { at: minutes(60 * 49), passed: true } }, readable: true },
            { version: 3, state: "published", current: false, savedAt: minutes(60 * 75), publishedAt: minutes(60 * 74), parent: 2, by: "the Thread \"Split the API\" (codex)", reason: "Run the API on its own port", proof: { at: minutes(60 * 73), passed: false, failed: "verify web" }, places: { local: { at: minutes(60 * 74), passed: true }, cloud: { at: minutes(60 * 73), passed: false, failed: "verify web" } }, readable: true },
            { version: 2, state: "published", current: false, savedAt: minutes(60 * 24 * 6), publishedAt: minutes(60 * 24 * 6), parent: 1, by: "the Thread \"Faster checks\" (cursor)", reason: "Typecheck and lint at the same time", proof: { at: minutes(60 * 24 * 6), passed: true }, readable: true },
            { version: 1, state: "published", current: false, savedAt: minutes(60 * 24 * 9), publishedAt: minutes(60 * 24 * 9), reason: "Published before Mako kept versions", readable: true },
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
      }
    if (root === "/Users/you/api")
      return {
        project,
        root,
        recipe: {
          kind: "ready",
          source: "committed",
          file: "/Users/you/api/.mako/recipe.json",
          savedAt: minutes(60 * 24 * 9),
          earlier: 0,
          versions: [],
          recipe: {
            values: { PORT: "{port}", DB_NAME: "api_{thread}", DATABASE_URL: "postgres://localhost:5432/api_{thread}", TEMPORAL_NAMESPACE: "api-{thread}" },
            processes: [
              { name: "api", command: "uv run uvicorn app.main:app --port $PORT", port: "{port}" },
              { name: "worker", command: "uv run python -m app.worker" },
              { name: "temporal", command: "temporal server start-dev --ui-port 8233", port: "7233" },
            ],
            checks: { quick: [{ command: "uv run ruff check && uv run pytest -q tests/unit" }] },
            prepare: [
              { command: "uv sync", inputs: ["uv.lock"], outputs: [], link: false },
              { command: "uv run python -m app.db ensure", inputs: ["migrations"], outputs: [], link: false },
            ],
            carry: [
              { path: ".env", link: false, credentials: true },
              { path: "server/.env", link: false, credentials: true },
            ],
            oneAtATime: true,
          },
        },
      }
    return { project, root, recipe: { kind: "none" } }
  }

  const current = (): Ready => {
    const view = threadAppStore.get().byCwd[CWD]
    return view?.kind === "ready" ? view : ready("stopped")
  }
  const put = (patch: Partial<Ready>) => putThreadApp(CWD, { ...current(), ...patch })

  const running = () =>
    put({ phase: "running", startedAt: Date.now(), prepare: undefined, processes: [{ name: "web", state: "running", port: PORT, memoryBytes: 642 * MB }] })

  /** The machine wakes for a click, as the host's call does, and the app comes back as it was, or starts. */
  const wake = (view: Extract<ThreadAppView, { kind: "asleep" }>) => {
    putThreadApp(CWD, { ...view, waking: true })
    later(2400, () => {
      if (view.last?.phase === "running") putThreadApp(CWD, { ...ready("running"), startedAt: view.last.startedAt, processes: [{ name: "web", state: "running", port: PORT, memoryBytes: 642 * MB }] })
      else {
        putThreadApp(CWD, ready("stopped"))
        start()
      }
    })
  }

  const start = () => {
    cancel()
    const shown = threadAppStore.get().byCwd[CWD]
    if (shown?.kind === "asleep") return wake(shown)
    if (scenario === "waiting" && !roomMade) {
      put({ phase: "waiting", room: { apps: 2, bytes: 2.0 * 1024 ** 3 } })
      return
    }
    if (!installed) {
      reset("prepare")
      put({ phase: "preparing", prepare: { command: "npm install", reason: "package-lock.json changed" }, room: undefined })
      stream("prepare", INSTALL, 2600, () => {
        installed = true
        start()
      })
      return
    }
    reset("process:web")
    put({ phase: "starting", room: undefined, prepare: undefined, processes: [{ name: "web", state: "starting", port: PORT }] })
    stream("process:web", START, 1800, () => {
      running()
      if (crashes) stream("process:web", EDITS, 2400, () => {})
    })
  }

  // The demo's crash lands a moment after someone starts watching the log, as the agent's edit would.
  const crash = () => {
    if (!crashes) return
    crashes = false
    emit("process:web", CRASH)
    put({ phase: "crashed", processes: [{ name: "web", state: "exited", port: PORT, exit: { code: 1, afterMs: 9_000, at: Date.now() } }] })
  }

  const runCheck = (tier: "quick" | "full", only?: string[]) => {
    const key = `check:${tier}` as const
    reset(key)
    const lines = tier === "full" ? FULL_PASS : scenario === "check-failed" ? QUICK_FAIL : QUICK_PASS
    const ms = tier === "full" ? 3200 : 2200
    const set = (state: "running" | "passed" | "failed") =>
      put({
        checks: current().checks.map((check) => {
          if (check.tier !== tier) return check
          if (!check.steps) return { ...check, state, at: Date.now() }
          const steps = check.steps.map((step) => {
            if (only && !only.includes(step.name)) return step
            return state === "running" ? { name: step.name, command: step.command, state } : { ...step, state, ms, at: Date.now() }
          })
          const whole = state === "running" ? state : steps.every((step) => step.state === "passed") ? "passed" : steps.some((step) => step.state === "failed") ? "failed" : "never"
          return { ...check, state: whole, at: Date.now(), steps }
        }),
      })
    set("running")
    stream(key, lines, ms, () => set(lines === QUICK_FAIL ? "failed" : "passed"))
  }

  installThreadAppDriver({
    watch: (cwd) => {
      watched.set(cwd, (watched.get(cwd) ?? 0) + 1)
      threadAppStore.set({ followed: [...watched.keys()] })
      const view = threadAppStore.get().byCwd[cwd]
      if (view) putThreadApp(cwd, view)
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        const count = (watched.get(cwd) ?? 1) - 1
        if (count) watched.set(cwd, count)
        else watched.delete(cwd)
        threadAppStore.set((state) => ({ followed: [...watched.keys()], fresh: state.fresh.filter((folder) => watched.has(folder)) }))
      }
    },
    start,
    restart: start,
    stop: () => {
      cancel()
      put({ phase: "stopped", processes: [{ name: "web", state: "stopped", port: PORT }] })
    },
    stopServer: (cwd, server) => {
      const view = threadAppStore.get().byCwd[cwd]
      if (view) putThreadApp(cwd, { ...view, servers: view.servers?.filter((each) => each.id !== server) })
    },
    runCheck: (_cwd, tier, steps) => runCheck(tier, steps),
    makeRoom: () => {
      roomMade = true
      toast("Stopped the apps of “Migrate billing to v2” and “Old experiment”. Their files and data stay.")
      start()
    },
    takeTurn: () => {
      put({ elsewhere: undefined })
      start()
    },
    watchRoom: () => {
      if (scenario !== "rail") return () => {}
      const room = railRoom(Date.now())
      putRoom({ ...room, apps: room.apps.filter((app) => !roomStopped.has(app.app)) })
      return () => putRoom(undefined)
    },
    stopApps: async (apps) => {
      for (const app of apps) roomStopped.add(app)
      const room = threadAppStore.get().room
      if (room) putRoom({ ...room, apps: room.apps.filter((app) => !roomStopped.has(app.app)) })
    },
    setup: async (root) => mockSetup(root),
    approveRecipe: async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      putThreadApp(CWD, ready("stopped"))
    },
    probe: async () => {
      await new Promise((resolve) => setTimeout(resolve, 700))
      return mockProbe(current())
    },
    readOutput: async (_cwd, key) => outputs.get(key) ?? "",
    subscribeOutput: (_cwd, key, listener) => {
      if (key === "process:web" && crashes && current().phase === "running") later(3500, crash)
      listener(outputs.get(key) ?? "", true)
      const set = listeners.get(key) ?? new Set()
      set.add(listener)
      listeners.set(key, set)
      return () => set.delete(listener)
    },
  })

  // The project folder's Threads and the setup Thread's worktree see the same setup; once it's done,
  // the worktree's copy runs and the folder's is ready to run.
  let setupCwd: string | undefined
  setupMoment = (moment) => {
    const view = threadAppStore.get().byCwd[CWD]
    const both = (next: ThreadAppView) => {
      putThreadApp(CWD, next)
      if (setupCwd) putThreadApp(setupCwd, next)
    }
    if (moment.at === "started") {
      setupCwd = moment.cwd
      both({
        kind: "setting-up",
        project: "mako",
        root: CWD,
        thread: { title: moment.title, harness: moment.harness, conversation: moment.conversation },
        progress: { recipe: "waiting", app: "waiting", checks: "waiting" },
      })
    } else if (moment.at === "progress" && view?.kind === "setting-up" && view.progress) {
      both({ ...view, progress: { ...view.progress, ...moment.progress } })
    } else if (moment.at === "done") {
      emit("process:web", START)
      emit("check:quick", QUICK_PASS)
      emit("check:full", FULL_PASS)
      const checks: Ready["checks"] = [
        { tier: "quick", command: "npm run typecheck && npm run lint", state: "passed", at: Date.now() },
        { tier: "full", command: "npm run test:dev-live", state: "passed", at: Date.now() },
      ]
      putThreadApp(CWD, { ...ready("stopped"), checks: checks.map((check) => ({ tier: check.tier, command: check.command, state: "never" as const })) })
      const inPlace = setupCwd === CWD
      const port = inPlace ? PORT : PORT + 10
      if (setupCwd)
        putThreadApp(setupCwd, {
          ...ready("running"),
          address: inPlace ? ready("running").address : { host: "mako-set-up.thread.localhost", port },
          startedAt: Date.now(),
          processes: [{ name: "web", state: "running", port, memoryBytes: 642 * MB }],
          checks,
        })
    }
  }

  const minutes = (count: number) => Date.now() - count * 60_000
  const leftServer = { id: "server-4210-1", command: "npm run dev", ports: [5173], startedAt: minutes(42), memoryBytes: 188 * MB, thread: "Rail re-render audit", address: { host: "localhost", port: 5173 } }
  switch (scenario) {
    case "servers":
      putThreadApp(CWD, { ...ready("stopped"), servers: [leftServer] })
      break
    case "servers-two":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD, servers: [leftServer, { ...leftServer, id: "server-4300-1", command: "python3 -m http.server 8000 --directory docs/public-audits/2026-12-21", ports: [8000], memoryBytes: 14 * MB, address: { host: "localhost", port: 8000 } }] })
      break
    case "setup":
    case "setup-here":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD })
      break
    case "setup-fallback":
      setPref("composerHarness", "codex")
      threadsStore.set({ composerHarness: "codex" })
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD })
      break
    case "none":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD })
      break
    case "approval":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD, approval: MOCK_APPROVAL })
      break
    case "approval-draft":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD, approval: { ...MOCK_APPROVAL, file: "draft version 4", draft: { version: 4, by: "the Thread \u201cRun the API too\u201d (codex)" } } })
      break
    case "approval-changed":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD, approval: { ...MOCK_APPROVAL, changed: true } })
      break
    case "setup-asking":
      putThreadApp(CWD, { kind: "none", project: "mako", root: CWD, stopped: { title: "Set up the app", conversation: "mock-setup" } })
      break
    case "invalid":
      putThreadApp(CWD, {
        kind: "invalid",
        project: "mako",
        root: CWD,
        message: 'processes.web.port: "{port:12}" is outside the Thread\'s ten ports (0 to 9).',
      })
      break
    case "setting-up":
      putThreadApp(CWD, {
        kind: "setting-up",
        project: "mako",
        root: CWD,
        thread: { title: "Set up the app", harness: "codex", conversation: "mock-setup" },
      })
      break
    case "first-run": {
      const fresh = ready("stopped")
      delete fresh.address
      putThreadApp(CWD, { ...fresh, checks: fresh.checks.map((check) => ({ tier: check.tier, command: check.command, state: "never" as const })) })
      break
    }
    case "install-failed":
      emit("prepare", INSTALL_FAIL)
      putThreadApp(CWD, {
        ...ready("crashed"),
        prepare: { command: "npm install", reason: "package-lock.json changed", exit: { code: 1, at: minutes(0) } },
      })
      break
    case "elsewhere":
      putThreadApp(CWD, { ...ready("stopped"), elsewhere: "the Thread “Migrate billing to v2”" })
      emit("check:quick", QUICK_PASS)
      break
    case "installing":
      emit("prepare", INSTALL.slice(0, 3))
      emit("check:quick", QUICK_PASS)
      putThreadApp(CWD, { ...ready("preparing"), prepare: { command: "npm install", reason: "package-lock.json changed" } })
      break
    case "targets":
      putThreadApp(CWD, { ...ready("stopped"), targets: ["web", "desktop"] })
      emit("check:quick", QUICK_PASS)
      break
    case "check-steps":
      emit("check:quick", QUICK_FAIL)
      emit("check:quick:typecheck", QUICK_FAIL.slice(2))
      emit("check:quick:lint", QUICK_PASS.slice(5, 9))
      putThreadApp(CWD, {
        ...ready("stopped"),
        checks: [
          {
            tier: "quick",
            command: "typecheck: npm run typecheck; lint: npm run lint",
            state: "failed",
            at: minutes(1),
            steps: [
              { name: "typecheck", command: "npm run typecheck", state: "failed", ms: 38_000, at: minutes(1) },
              { name: "lint", command: "npm run lint", state: "passed", ms: 12_000, at: minutes(1) },
            ],
          },
          { tier: "full", command: "npm run test:dev-live", state: "never" },
        ],
      })
      break
    case "running":
    case "check-failed":
    case "rail":
      if (scenario === "rail") putAppMarks(RAIL_MARKS)
      emit("process:web", [...START, ...EDITS])
      putThreadApp(CWD, {
        ...ready("running"),
        startedAt: minutes(12),
        processes: [{ name: "web", state: "running", port: PORT, memoryBytes: 642 * MB }],
      })
      if (scenario === "check-failed") {
        emit("check:quick", QUICK_FAIL)
        put({ checks: [{ tier: "quick", command: "npm run typecheck && npm run lint", state: "failed", at: minutes(1) }, { tier: "full", command: "npm run test:dev-live", state: "never" }] })
      } else {
        emit("check:quick", QUICK_PASS)
      }
      break
    case "asleep":
    case "asleep-stopped":
    case "waking": {
      const running = scenario !== "asleep-stopped"
      putThreadApp(CWD, {
        kind: "asleep",
        project: "mako",
        where: "a cloud machine",
        ...(scenario === "waking" && { waking: true as const }),
        last: running
          ? { phase: "running", startedAt: minutes(48), address: { host: HOST, port: PORT }, processes: [{ name: "web", state: "running", port: PORT }] }
          : { phase: "stopped", processes: [{ name: "web", state: "stopped", port: PORT }] },
      })
      emit("check:quick", QUICK_PASS)
      break
    }
    case "away":
      putThreadApp(CWD, {
        kind: "asleep",
        away: true,
        project: "mako",
        where: "Studio",
        last: { phase: "running", startedAt: minutes(48), processes: [{ name: "web", state: "running", port: PORT }] },
      })
      emit("check:quick", QUICK_PASS)
      break
    case "crashed":
      emit("process:web", [...START, ...EDITS, ...CRASH])
      putThreadApp(CWD, { ...ready("crashed"), processes: [{ name: "web", state: "exited", port: PORT, exit: { code: 1, afterMs: 9_000, at: minutes(0) } }] })
      emit("check:quick", QUICK_PASS)
      break
    default:
      putThreadApp(CWD, ready("stopped"))
      emit("check:quick", QUICK_PASS)
  }

  function ready(phase: Ready["phase"]): Ready {
    return readyView(phase)
  }

  function readyView(phase: Ready["phase"]): Ready {
    return {
      kind: "ready",
      project: "mako",
      phase,
      address: { host: HOST, port: PORT },
      processes: [{ name: "web", state: "stopped", port: PORT }],
      checks: [
        { tier: "quick", command: "npm run typecheck && npm run lint", state: scenario === "demo" ? "never" : "passed", at: minutes(4) },
        { tier: "full", command: "npm run test:dev-live", state: "never" },
      ],
    }
  }
}
