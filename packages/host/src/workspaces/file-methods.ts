import { watch, type FSWatcher } from "node:fs"
import type { AgentHost } from "./agent-host.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { SearchOptions } from "../contracts/git-workspace-search.js"
import type { FileFoldersOptions, FileGrepOptions } from "../contracts/file-index.js"
import type { MethodTable } from "../base/methods.js"
import type { MachineCapability } from "../base/machine.js"
import { WorkspaceLog } from "../base/workspace-log.js"
import { GATEWAY_CLIENT, hostClient } from "../base/host-client.js"

export interface FileMethodsDeps {
  withHost<TResult>(
    operation: (host: AgentHost) => TResult | Promise<TResult>
  ): Promise<TResult>
  emit(event: HostEvent): void
  machine: MachineCapability
}

/** Returns what stops the open file's watch. */
/** The file a client watches, between `mako:watch-file` and the host stopping. */
export interface WatchedFile {
  stop(): void
}

export function declareFileMethods(methods: MethodTable, context: FileMethodsDeps): WatchedFile {
  const workspaceLog = new WorkspaceLog()
  const { emit, withHost, machine } = context
  let fileWatcher: FSWatcher | null = null
  let fileChanged: NodeJS.Timeout | null = null
  const unwatch = (): void => {
    fileWatcher?.close()
    fileWatcher = null
    if (fileChanged) clearTimeout(fileChanged)
    fileChanged = null
  }
  methods.handle(
    "mako:create-workspace-text",
    (cwd: string, path: string, text: string) =>
      withHost((host) => host.createWorkspaceText(cwd, path, text))
  )
  methods.handle("mako:list-files", () => withHost((host) => host.listFiles()))
  methods.handle("mako:files-folders", (paths: string[], options?: FileFoldersOptions) => withHost((host) => host.filesFolders(paths, options)))
  methods.handle("mako:files-find", (query: string, limit?: number) => withHost((host) => host.filesFind(query, limit)))
  methods.handle("mako:files-grep", (query: string, options?: FileGrepOptions) => withHost((host) => host.filesGrep(query, options)))
  methods.handle("mako:read-file", (path: string) =>
    withHost(async (host) => {
      // Another device reads only this workspace's folders, through the file it verified; a sheet's picture is made
      // from its path, so it's this Mac's windows' alone.
      const remote = hostClient().startsWith(GATEWAY_CLIENT)
      if (remote) return workspaceLog.file("workspace", () => host.readWorkspaceFile(path, true))
      const file = await host.readWorkspaceFile(path, false)
      if (file.media !== "spreadsheet") return file
      if (machine.kind === "absent") return file
      const absolute = await host.resolvePath(path)
      const thumbnail = await machine.thumbnail(absolute, 1200).catch(() => null)
      if (thumbnail) file.thumbnailUrl = `data:image/png;base64,${thumbnail.toString("base64")}`
      return file
    })
  )
  /**
   * Watch the one file the viewer has open. An agent mid-edit rewrites it
   * every few seconds; the viewer should breathe with it, not wait for a
   * manual reopen. One watcher, replaced on every call, dropped on unwatch.
   */
  methods.handle("mako:watch-file", (path: string) => {
    unwatch()
    try {
      fileWatcher = watch(path, () => {
        if (fileChanged) clearTimeout(fileChanged)
        fileChanged = setTimeout(() => emit({ type: "file-changed", path }), 120)
      })
    } catch {
      // A file that cannot be watched simply does not live-update.
    }
  })
  methods.handle("mako:unwatch-file", unwatch)
  methods.handle("mako:search", (query: string, options?: SearchOptions) =>
    withHost((host) => host.search(query, options))
  )
  methods.handle("mako:stage-file", (name: string, base64: string) =>
    withHost((host) => host.stageFile(name, base64))
  )
  methods.handle("mako:stage-file-part", (name: string, base64: string, into?: { path: string; offset: number }) =>
    withHost((host) => host.stageFilePart(name, base64, into))
  )
  methods.handle("mako:stage-file-path", (sourcePath: string) =>
    withHost((host) => host.stageFilePath(sourcePath))
  )
  return { stop: unwatch }
}
