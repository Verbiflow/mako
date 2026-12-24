import { getMako, hasBridge } from "@/lib/bridge"
import type {
  CuaDriverStatus,
  MakoComputerPermissions,
  BrowserControlStatus,
  McpListChange,
  McpRegistrySnapshot,
  McpSyncPreview,
  McpSyncTarget,
} from "@/lib/types"
import { createHook, createStore } from "@/state/store"
import { mend, type Mend } from "@/lib/mend"

interface McpState {
  status: "idle" | "loading" | "ready" | "syncing" | "error"
  snapshot: McpRegistrySnapshot | null
  previews: Record<string, McpSyncPreview[]>
  permissions?: MakoComputerPermissions
  driver?: CuaDriverStatus
  updatingDriver: boolean
  /** The last read or write that didn't finish, with the action that tries it again. */
  failure?: Mend
  browsers: BrowserControlStatus[]
  browserSetup?: Awaited<
    ReturnType<ReturnType<typeof getMako>["prepareBrowserExtension"]>
  >
  selectingBrowser: boolean
  preparingBrowser: boolean
}

export const mcpStore = createStore<McpState>({
  status: "idle",
  snapshot: null,
  previews: {},
  browsers: [],
  selectingBrowser: false,
  preparingBrowser: false,
  updatingDriver: false,
})
export const useMcp = createHook(mcpStore)

export const mcp = {
  /** Load once per workspace; the composer calls this when its menu opens. */
  ensure(cwd: string) {
    const state = mcpStore.get()
    if (state.status === "loading" || state.status === "syncing") return
    if (state.snapshot && (!cwd || state.snapshot.cwd === cwd)) return
    void mcp.loadServers()
  },

  /**
   * The servers alone, which is all the composer's menu lists. Settings reads the rest with `load`: the computer's
   * grants, its browsers and its driver are browser and computer use's to say, and asking loads that into a host that
   * hadn't needed it.
   */
  async loadServers() {
    if (!hasBridge()) return
    mcpStore.set({ status: "loading", failure: undefined })
    try {
      mcpStore.set({ status: "ready", snapshot: await getMako().discoverMcp(), previews: {} })
    } catch (error) {
      mcpStore.set({ status: "error", failure: mend("MCP servers weren't read", error, "Read again", () => void mcp.loadServers()) })
    }
  },

  async prepareBrowser() {
    if (mcpStore.get().preparingBrowser) return
    mcpStore.set({ preparingBrowser: true, failure: undefined })
    try {
      mcpStore.set({ browserSetup: await getMako().prepareBrowserExtension() })
    } catch (error) {
      mcpStore.set({ failure: mend("The browser extension wasn't prepared", error, "Try again", () => void mcp.prepareBrowser()) })
    } finally {
      mcpStore.set({ preparingBrowser: false })
    }
  },
  async refreshBrowsers() {
    try {
      mcpStore.set({ browsers: await getMako().browserControlStatus() })
    } catch (error) {
      mcpStore.set({ failure: mend("Browsers weren't read", error, "Read again", () => void mcp.refreshBrowsers()) })
    }
  },
  async load() {
    if (!hasBridge()) return
    mcpStore.set({ status: "loading", failure: undefined })
    try {
      const [snapshot, permissions, browsers, driver] = await Promise.all([
        getMako().discoverMcp(),
        getMako().computerPermissions(),
        getMako().browserControlStatus(),
        getMako().computerDriver(),
      ])
      mcpStore.set({
        status: "ready",
        snapshot,
        permissions,
        browsers,
        driver,
        previews: {},
      })
    } catch (error) {
      mcpStore.set({ status: "error", failure: mend("MCP servers weren't read", error, "Read again", () => void mcp.load()) })
    }
  },

  async preferBrowser(browser: string | null) {
    if (mcpStore.get().selectingBrowser) return
    mcpStore.set({ selectingBrowser: true, failure: undefined })
    try {
      mcpStore.set({ browsers: await getMako().preferBrowser(browser) })
    } catch (error) {
      mcpStore.set({ failure: mend("The browser choice wasn't saved", error, "Try again", () => void mcp.preferBrowser(browser)) })
    } finally {
      mcpStore.set({ selectingBrowser: false })
    }
  },
  async connectBrowser(browser: string) {
    try {
      mcpStore.set({
        failure: undefined,
        browsers: await getMako().connectBrowser(browser),
      })
    } catch (error) {
      mcpStore.set({ failure: mend("The browser wasn't connected", error, "Try again", () => void mcp.connectBrowser(browser)) })
    }
  },
  async disconnectBrowser(browser: string) {
    try {
      mcpStore.set({ browsers: await getMako().disconnectBrowser(browser) })
    } catch (error) {
      mcpStore.set({ failure: mend("The browser wasn't disconnected", error, "Try again", () => void mcp.disconnectBrowser(browser)) })
    }
  },

  /** Mako's grants as macOS says them now; quietly, as a refresh keeps the last reading on a failure. */
  async refreshPermissions() {
    if (!hasBridge()) return
    const permissions = await getMako().computerPermissions().catch(() => undefined)
    if (permissions) mcpStore.set({ permissions })
  },

  async requestComputerPermissions() {
    if (!hasBridge()) return
    try {
      const permissions = await getMako().requestComputerPermissions()
      mcpStore.set({ permissions })
    } catch (error) {
      mcpStore.set({ failure: mend("Computer use wasn't granted", error, "Ask again", () => void mcp.requestComputerPermissions()) })
    }
  },

  /** Take away what Mako put on a Linux desktop for computer use. */
  async revokeComputerPermissions() {
    if (!hasBridge()) return
    try {
      mcpStore.set({ permissions: await getMako().revokeComputerPermissions() })
    } catch (error) {
      mcpStore.set({ failure: mend("Computer use wasn't removed", error, "Try again", () => void mcp.revokeComputerPermissions()) })
    }
  },

  async updateComputerDriver() {
    if (!hasBridge() || mcpStore.get().updatingDriver) return
    mcpStore.set({ updatingDriver: true, failure: undefined })
    try {
      mcpStore.set({ driver: await getMako().updateComputerDriver() })
    } catch (error) {
      mcpStore.set({ failure: mend("The computer-use driver wasn't updated", error, "Try again", () => void mcp.updateComputerDriver()) })
    } finally {
      mcpStore.set({ updatingDriver: false })
    }
  },

  /** A change to Mako's own list, which every harness gets; false when it didn't land, with why in `failure`. */
  async changeList(change: McpListChange): Promise<boolean> {
    if (!hasBridge()) return false
    mcpStore.set({ status: "syncing", failure: undefined })
    try {
      mcpStore.set({ status: "ready", snapshot: await getMako().changeMcpList(change), previews: {} })
      return true
    } catch (error) {
      mcpStore.set({ status: "error", failure: mend("Mako's servers weren't changed", error, "Try again", () => void mcp.changeList(change)) })
      return false
    }
  },

  /** Try again on a stdio server that waits after failed starts: its failures are forgotten, so the next launch starts it. */
  async retry(server: string) {
    if (!hasBridge()) return
    try {
      await getMako().retryMcpServer(server)
      mcpStore.set({ status: "ready", snapshot: await getMako().discoverMcp() })
    } catch (error) {
      mcpStore.set({ failure: mend(`${server} wasn't tried again`, error, "Try again", () => void mcp.retry(server)) })
    }
  },

  async preview(serverId: string, targets: McpSyncTarget[]) {
    if (!hasBridge() || targets.length === 0) return
    mcpStore.set({ status: "syncing", failure: undefined })
    try {
      const previews = await Promise.all(
        targets.map((target) => getMako().previewMcpSync(serverId, target))
      )
      mcpStore.set((state) => ({
        status: "ready",
        previews: { ...state.previews, [serverId]: previews },
      }))
    } catch (error) {
      mcpStore.set({ status: "error", failure: mend("The preview didn't finish", error, "Preview again", () => void mcp.preview(serverId, targets)) })
    }
  },

  async apply(serverId: string) {
    if (!hasBridge()) return
    const previews = mcpStore.get().previews[serverId] ?? []
    const actionable = previews.filter(
      (preview) => preview.action === "add" || preview.action === "replace"
    )
    if (actionable.length === 0) return
    mcpStore.set({ status: "syncing", failure: undefined })
    try {
      let snapshot = mcpStore.get().snapshot
      for (const preview of actionable) {
        snapshot = await getMako().applyMcpSync(serverId, preview.target)
      }
      mcpStore.set((state) => ({
        status: "ready",
        snapshot,
        previews: { ...state.previews, [serverId]: [] },
      }))
    } catch (error) {
      mcpStore.set({ status: "error", failure: mend("The server wasn't written", error, "Try again", () => void mcp.apply(serverId)) })
    }
  },
}
