// Explicit isolated fixture for background work as each harness's turn draws it; never imported by the application entry point.
import { createRoot } from "react-dom/client"
import { AcpPanel } from "@/components/viewer/acp-panel"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import { applyLiveSnapshot } from "@/state/live-recovery"
import { acpStore } from "@/state/acp"
import { asWindow } from "@/state/screen-origin"
import { threadsStore } from "@/state/thread-store"
import { store } from "@/state/session"
import type { LiveRequest, LiveSnapshot, NativeAgent } from "@/lib/types"
import { applyTheme } from "@/web-client/theme"
import { installBuiltins } from "@/desk/builtins"
import { fixtureHarnesses } from "./harness-fixtures"
import { installMockBridge } from "./mock-bridge"

/**
 * One harness's turn that left a command running, read it, stopped it and tried a native subagent, from its recorded
 * calls (`scripts/fixtures/background-rows/<harness>.json`), in the Mac's conversation: `?harness=antigravity`, or
 * another of its fixtures by name: `?fixture=antigravity-finished-kill`. `?theme=light` draws it light. The roster the turn left (`agents`) stands as the host would hold it.
 */

interface Fixture {
  harness: string
  entries: LiveSnapshot["blocks"]
  agents?: NativeAgent[]
}

const fixtures = import.meta.glob<Fixture>("../../scripts/fixtures/background-rows/*.json", { eager: true, import: "default" })
const search = new URLSearchParams(location.search)
const named = search.get("fixture")
const fixture = named
  ? Object.entries(fixtures).find(([path]) => path.endsWith(`/${named}.json`))?.[1]
  : fixtures[`../../scripts/fixtures/background-rows/${search.get("harness") ?? "claude"}.json`]
if (!fixture) throw new Error(`No background rows fixture ${named ?? search.get("harness")}`)
const harness = fixture.harness
await import("../index.css")
applyTheme(search.get("theme") === "light" ? "light" : "dark")

const mock = installMockBridge()
installBuiltins()
const conversation = "eeeeeeee-6666-4666-8666-666666666666"
const cwd = "/fixture/project"
const request = "00000000-0000-4000-8000-000000000001"
const prompt = "Run the ticks in the background, check them, stop them, then have a subagent list the files."
const requests: LiveRequest[] = [{ id: request, text: prompt, attachments: [], status: "dispatching" }]
const blocks: LiveSnapshot["blocks"] = [{ type: "user", text: prompt, requestId: request }, ...fixture.entries]

const snapshot: LiveSnapshot = {
  session: {
    id: conversation, harness, nativeId: "native-background-rows", cwd, title: "Background work",
    connection: "connected", status: "running",
    modes: [{ id: "agent", name: "Agent", access: "ask" }], currentMode: "agent", configOptions: [],
    settings: { model: "stand-in", options: {} },
  },
  revision: 1, epoch: "background-rows", createdAt: 1, base: null, permissions: [], requests, blocks,
  ...fixture.agents?.length && { nativeAgents: { agents: fixture.agents, limited: false } },
  control: { activeBindingId: conversation, bindings: [], merges: [], transfers: [], actions: [] },
}

threadsStore.set({ composerHarness: harness, descriptors: fixtureHarnesses })
store.set({ messages: [], stream: null })
mock.setLiveSnapshot(snapshot)
applyLiveSnapshot(snapshot)
// The page shows its fixture as it starts: the window's own doing.
asWindow(() => acpStore.set({ activeKey: conversation }))

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <WorkspaceFocusContext value={{ identity: `live:${conversation}`, cwd, title: snapshot.session.title, ready: true }}>
      <main className="agent-surface relative isolate flex h-screen min-w-0 flex-col overflow-hidden bg-surface text-foreground">
        <AcpPanel />
      </main>
    </WorkspaceFocusContext>
  </TooltipProvider>,
)
