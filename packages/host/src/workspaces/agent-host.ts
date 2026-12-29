import type { Git } from "@mako/git"
import { PEER_WORKSPACE_CHANGED } from "../contracts/host-connection.js"
import { hostWarn } from "../base/host-log.js"
import type { GitRemoteInput, GitRemoteResult, FileContents, GitCommitEntry, GitDiff, GitFile, GitCommitFile, GitStatus, SearchOptions, SearchResults, StagedFile, WorkspaceFile } from "../contracts/git-workspace-search.js"
import { homedir } from "node:os"
import { ensureChatsRoot } from "../threads/index.js"
import { type GitTab, WorkspaceGit } from "../git/index.js"
import { searchWorkspace } from "./search.js"
import type { FileFindResults, FileFolders, FileFoldersOptions, FileGrepOptions, FileGrepResults } from "../contracts/file-index.js"
import { WorkspaceFiles } from "./files.js"
import { stageBytes, stagePart, stagePath } from "./staging.js"
import type { ArtifactPreviews } from "./artifact-previews.js"
import type { ElsewhereFolder } from "./elsewhere.js"
import { decodeRuntimeValue } from "../contracts/runtime-value.js"
import { z } from "zod"
import { watchTree, type TreeWatch } from "./tree-watcher.js"
import type { WatchBackend } from "./watch-backend.js"
import { watchOutsideGitDir, type GitDirWatch } from "./git-dir-watch.js"
import type { Capabilities } from "../contracts/mcp-skills-integrations.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { ModelInfo, SessionMeta, SessionState, SessionSummary, ThinkingLevel } from "../contracts/conversation-session.js"
import { onLinux } from "../base/platform.js"

const EMPTY_CAPABILITIES: Capabilities = { tools: [], commands: [], skills: [] }

function unavailable(operation: string): never {
  throw new Error(
    `${operation} belongs to the removed built-in runtime. Choose a provider session instead.`
  )
}

/**
 * How long a background tab keeps hearing its folder. Linux builds a watch
 * by reading the whole tree and adding one inotify watch per folder, so a
 * tab coming back within this reuses it; on macOS a watch is an FSEvents
 * stream that starts without reading anything, and a stream nobody reads is
 * better closed.
 */
const BACKGROUND_WATCH_MS = onLinux() ? 5 * 60_000 : 0

/** What every tab on a host shares. */
export interface TabServices {
  git: Git
  previews: ArtifactPreviews
  /** Hears each tab's folder; one watcher child serves them all. */
  watch: WatchBackend
  /** Where a prompt's attachments are staged: the user root's (`HostEnvironment.userRoot`), which an isolated host keeps its own. */
  attachments: string
}

/** Another host's `mako:git-status`, from this same contract: checked for the fields a window reads it by. */
const ElsewhereGitStatusSchema = z.custom<GitStatus>((value) => z.object({ cwd: z.string(), ahead: z.number(), behind: z.number(), files: z.array(z.unknown()) }).loose().safeParse(value).success)

// The window calls the folder directly, while stream activity calls it through pushGit.
// Both must stop scheduling status on a stale opening. An explicit read or selection
// still goes to the owner and only the latest answer can change that decision.
function watchGit(folder: ElsewhereFolder): ElsewhereFolder {
  let changed = false
  let version = 0
  return {
    ...folder,
    gitRefused: () => changed || !!folder.gitRefused?.(),
    async call(channel, args, how) {
      if (channel !== "mako:git-status" && channel !== "mako:git-select-repository") return folder.call(channel, args, how)
      const read = ++version
      try {
        const answer = await folder.call(channel, args, how)
        if (read === version) changed = false
        return answer
      } catch (error) {
        if (read === version && error instanceof Error && error.message.endsWith(PEER_WORKSPACE_CHANGED)) changed = true
        throw error
      }
    },
  }
}

export class AgentHost implements GitTab {
  readonly id: string
  private readonly git: Git
  private emit: (event: HostEvent) => void
  private readonly watch: WatchBackend
  private readonly attachments: string
  private readonly workspaceGit: WorkspaceGit
  private readonly workspaceFiles: WorkspaceFiles
  private foreground = true
  private workspaceWatcher: TreeWatch | null = null
  private gitDirWatch: GitDirWatch | null = null
  private workspaceWatcherGeneration = 0
  private gitPushGeneration = 0
  private gitRefreshTimer: NodeJS.Timeout | null = null
  private backgroundStop: NodeJS.Timeout | null = null
  private sessionId = crypto.randomUUID()
  private sessionName: string | undefined
  /** Set while this tab's folder is a conversation's on another host: nothing of it is read or watched here. */
  private elsewhereFolder: ElsewhereFolder | undefined
  private changedDuring: ReturnType<NonNullable<ElsewhereFolder["gitPending"]>>

  constructor(id: string, emit: (event: HostEvent) => void, services: TabServices) {
    const cwd = homedir()
    this.id = id
    this.emit = (event) => emit({ ...event, tabId: id })
    this.git = services.git
    this.workspaceGit = new WorkspaceGit(services.git, cwd, () => { if (this.foreground) void this.pushGit() })
    this.workspaceFiles = new WorkspaceFiles(cwd, this.workspaceGit, services.previews)
    this.watch = services.watch
    this.attachments = services.attachments
  }

  get ready(): boolean {
    return true
  }

  get workspace(): string {
    return this.workspaceFiles.cwd
  }

  /** The conversation's folder on another host this tab shows, if it shows one. */
  get elsewhere(): ElsewhereFolder | undefined {
    return this.elsewhereFolder
  }

  get sessionFile(): string | undefined {
    return undefined
  }

  setForeground(value: boolean): void {
    if (this.foreground === value) return
    this.foreground = value
    if (this.backgroundStop) clearTimeout(this.backgroundStop)
    this.backgroundStop = null
    if (value) {
      this.startWorkspaceWatcher()
      this.pushState()
      void this.pushGit()
    } else if (BACKGROUND_WATCH_MS) {
      this.backgroundStop = setTimeout(() => {
        this.backgroundStop = null
        if (!this.foreground) this.stopWorkspaceWatcher()
      }, BACKGROUND_WATCH_MS)
      this.backgroundStop.unref()
    } else {
      this.stopWorkspaceWatcher()
    }
  }

  async start(cwd = this.workspace): Promise<void> {
    await this.setWorkspace(cwd)
  }

  private async setWorkspace(cwd: string): Promise<void> {
    this.stopWorkspaceWatcher()
    this.workspaceGit.setCwd(cwd)
    this.workspaceFiles.setCwd(cwd)
    if (this.foreground) this.startWorkspaceWatcher()
    // A caller may write immediately after start or a folder change resolves.
    await Promise.all([this.workspaceWatcher?.ready, this.gitDirWatch?.ready])
  }

  private startWorkspaceWatcher(): void {
    if (this.workspaceWatcher || this.elsewhereFolder) return
    const generation = ++this.workspaceWatcherGeneration
    this.workspaceWatcher = watchTree(
      this.git,
      this.watch,
      this.workspace,
      (paths) => {
        if (this.workspaceWatcherGeneration !== generation) return
        let moves = false
        for (const path of paths) if (this.workspaceGit.noteChange(path)) moves = true
        this.workspaceFiles.index.noteChanges(paths)
        // A background tab only notes what changed; coming forward reads Git once.
        if (moves && this.foreground) this.scheduleGitRefresh(generation)
      },
      () => {
        if (this.workspaceWatcherGeneration === generation) this.stopWorkspaceWatcher()
      },
      () => {
        if (this.workspaceWatcherGeneration !== generation) return
        this.workspaceGit.noteChange(undefined)
        this.workspaceFiles.index.noteChanges(undefined)
        if (this.foreground) this.scheduleGitRefresh(generation)
      }
    ) ?? null
    if (!this.workspaceWatcher) return
    this.workspaceGit.trackChanges(true)
    this.workspaceFiles.index.feed(true)
    this.gitDirWatch = watchOutsideGitDir(this.workspace, () => {
      if (this.workspaceWatcherGeneration !== generation) return
      this.workspaceGit.noteChange(undefined, "this checkout's index or HEAD changed in its Git folder")
      if (this.foreground) this.scheduleGitRefresh(generation)
    }, this.watch)
  }

  private scheduleGitRefresh(generation: number): void {
    if (this.gitRefreshTimer) clearTimeout(this.gitRefreshTimer)
    this.gitRefreshTimer = setTimeout(() => {
      this.gitRefreshTimer = null
      if (this.workspaceWatcherGeneration === generation)
        void this.pushGit()
    }, 180)
  }

  private stopWorkspaceWatcher(): void {
    if (this.backgroundStop) clearTimeout(this.backgroundStop)
    this.backgroundStop = null
    this.workspaceWatcherGeneration += 1
    this.workspaceGit.trackChanges(false)
    this.workspaceFiles.index.feed(false)
    this.workspaceWatcher?.close()
    this.workspaceWatcher = null
    this.gitDirWatch?.close()
    this.gitDirWatch = null
    if (this.gitRefreshTimer) clearTimeout(this.gitRefreshTimer)
    this.gitRefreshTimer = null
  }

  meta(): SessionMeta {
    return {
      sessionId: this.sessionId,
      sessionName: this.sessionName,
      cwd: this.workspace,
      leafId: null,
      thinkingLevel: "off",
      thinkingLevels: ["off"],
      isStreaming: false,
      isIdle: true,
      isCompacting: false,
      isRetrying: false,
      isBashRunning: false,
      autoCompaction: false,
      queued: { steering: [], followUp: [] },
      cost: 0,
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      messageCount: 0,
    }
  }

  state(): SessionState {
    return { meta: this.meta(), messages: [], tree: [] }
  }

  pushState(): void {
    if (this.foreground) this.emit({ type: "session", session: this.state() })
  }

  capabilities(): Capabilities {
    return EMPTY_CAPABILITIES
  }

  async listSessions(
    cwd = this.workspace,
    scope: "workspace" | "all" = "workspace"
  ): Promise<SessionSummary[]> {
    void cwd
    void scope
    return []
  }

  async newSession(): Promise<void> {
    this.sessionId = crypto.randomUUID()
    this.sessionName = undefined
    this.pushState()
  }

  async openSession(path: string): Promise<void> {
    void path
    unavailable("Opening a built-in session")
  }

  /** `elsewhere`: the folder is a conversation's on another host, read and changed there. */
  async setCwd(cwd: string, elsewhere?: ElsewhereFolder): Promise<void> {
    // Reopening the same watched folder keeps its current Git status and file index.
    if (!elsewhere && !this.elsewhereFolder && this.workspaceWatcher && cwd === this.workspace) {
      await Promise.all([this.workspaceWatcher.ready, this.gitDirWatch?.ready])
      return
    }
    this.gitPushGeneration += 1
    this.elsewhereFolder = elsewhere && watchGit(elsewhere)
    await this.setWorkspace(cwd)
    this.pushState()
    // The window reads status after the bind. An earlier push can arrive while the old folder still owns the window.
  }

  setName(name: string): void {
    this.sessionName = name.trim() || undefined
    this.pushState()
  }

  async prompt(
    text: string,
    mode?: "steer" | "followUp",
    images?: Array<{ mimeType: string; data: string }>
  ): Promise<void> {
    void text
    void mode
    void images
    unavailable("Prompting the built-in runtime")
  }

  async abort(): Promise<void> {}
  clearQueue(): void {}

  async fork(
    entryId: string,
    position: "before" | "at" = "before"
  ): Promise<{ cancelled: true } | { cancelled: false; text?: string }> {
    void entryId
    void position
    unavailable("Forking a built-in session")
  }

  async navigateTree(targetId: string): Promise<void> {
    void targetId
    unavailable("Navigating a built-in session tree")
  }

  async compact(instructions?: string): Promise<void> {
    void instructions
    unavailable("Compacting a built-in session")
  }

  setAutoCompaction(enabled: boolean): void {
    void enabled
  }

  async listModels(): Promise<ModelInfo[]> {
    return []
  }

  async setModel(provider: string, id: string): Promise<void> {
    void provider
    void id
    unavailable("Selecting a built-in model")
  }

  setThinking(level: ThinkingLevel): void {
    void level
    unavailable("Selecting built-in reasoning")
  }

  setActiveTools(names: string[]): void {
    void names
  }

  async runCommand(name: string, args = ""): Promise<void> {
    void name
    void args
    unavailable("Running a built-in extension command")
  }

  get gitWorkspace(): string { return this.workspaceGit.target }

  async selectGitRepository(cwd: string, root: string): Promise<GitStatus> {
    this.gitPushGeneration += 1
    return this.workspaceGit.selectRepository(cwd, root)
  }

  async gitStatus(): Promise<GitStatus> {
    const answered = await this.elsewhereFolder?.call("mako:git-status", [])
    if (answered && answered !== "here") return ElsewhereGitStatusSchema.parse(decodeRuntimeValue(answered.value))
    return this.workspaceGit.status()
  }

  /** Its folder elsewhere may have changed (its conversation's agent worked): its Git is read again, there. */
  elsewhereChanged(conversation: string): void {
    const folder = this.elsewhereFolder
    if (folder?.conversation !== conversation || !this.foreground || folder.gitRefused?.()) return
    const pending = folder.gitPending?.()
    if (!pending) return void this.pushGit()
    // Coalesce activity behind a slow peer read. Its completion must not refresh
    // a different tab or resurrect a refused request.
    if (this.changedDuring === pending) return
    this.changedDuring = pending
    const generation = this.gitPushGeneration
    void pending.then(() => {
      if (generation === this.gitPushGeneration && this.elsewhereFolder === folder) void this.pushGit()
    }, () => {}).finally(() => {
      if (this.changedDuring === pending) this.changedDuring = undefined
    })
  }

  async listFiles(): Promise<WorkspaceFile[]> {
    return this.workspaceFiles.list()
  }

  /** The Files view's folders, as the index holds them now. */
  filesFolders(paths: string[], options?: FileFoldersOptions): Promise<FileFolders> {
    return this.workspaceFiles.index.folders(paths, options)
  }

  filesFind(query: string, limit?: number): Promise<FileFindResults> {
    return this.workspaceFiles.index.find(query, limit)
  }

  filesGrep(query: string, options?: FileGrepOptions): Promise<FileGrepResults> {
    return this.workspaceFiles.index.grep(query, options)
  }

  async stageFile(name: string, base64: string): Promise<StagedFile> {
    return stageBytes(this.attachments, name, base64)
  }

  async stageFilePart(name: string, base64: string, into?: { path: string; offset: number }): Promise<StagedFile> {
    return stagePart(this.attachments, name, base64, into)
  }

  async stageFilePath(sourcePath: string): Promise<StagedFile> {
    return stagePath(this.attachments, sourcePath)
  }

  async search(
    query: string,
    options: SearchOptions = {}
  ): Promise<SearchResults> {
    return searchWorkspace(
      this.workspace,
      this.workspaceGit,
      async () => [],
      query,
      {
        ...options,
        threads: false,
      }
    )
  }

  async createWorkspaceText(
    cwd: string,
    path: string,
    text: string
  ): Promise<string> {
    return this.workspaceFiles.createText(cwd, path, text)
  }

  /** `confined`: another device's read, through the gateway: only this workspace's folders (`openConfined`). */
  async readWorkspaceFile(path: string, confined = false): Promise<FileContents> {
    return this.workspaceFiles.read(path, confined ? { confined } : undefined)
  }

  readStaged(path: string): Promise<FileContents> {
    return this.workspaceFiles.readStaged(this.attachments, path)
  }

  async resolvePath(path: string): Promise<string> {
    return this.workspaceFiles.resolvePath(path)
  }

  async gitDiff(path: string): Promise<GitDiff> {
    return this.workspaceGit.diff(path)
  }

  async gitDiffAll(): Promise<{ diffs: GitDiff[]; truncated: number }> {
    return this.workspaceGit.diffAll()
  }

  async gitCommitFiles(hash: string): Promise<GitCommitFile[]> {
    return this.workspaceGit.commitFiles(hash)
  }

  async gitCommitDiffAll(
    hash: string
  ): Promise<{ diffs: GitDiff[]; truncated: number }> {
    return this.workspaceGit.commitDiffAll(hash)
  }

  async gitCommitFileDiff(hash: string, path: string): Promise<GitDiff> {
    return this.workspaceGit.commitFileDiff(hash, path)
  }

  async gitStage(paths: string[]): Promise<void> {
    await this.workspaceGit.stage(paths)
    await this.pushGit("index")
  }

  async gitUnstage(paths: string[]): Promise<void> {
    await this.workspaceGit.unstage(paths)
    await this.pushGit("index")
  }

  async gitDiscard(paths: string[]): Promise<{ stash: string }> {
    try { return await this.workspaceGit.discard(paths) }
    finally { await this.pushGit("index") }
  }

  async gitRestoreDiscarded(stash: string): Promise<void> {
    try { await this.workspaceGit.restoreDiscarded(stash) }
    finally { await this.pushGit("index") }
  }

  async gitChangedSince(ref: string): Promise<{ base: string; files: GitFile[] } | null> {
    return this.workspaceGit.changedSince(ref)
  }

  async gitDefaultBranch(): Promise<string | null> {
    return this.workspaceGit.defaultBranch()
  }

  async gitSinceDiff(base: string, path: string): Promise<GitDiff> {
    return this.workspaceGit.sinceDiff(base, path)
  }

  async gitStageAll(): Promise<void> {
    await this.workspaceGit.stageAll()
    await this.pushGit("index")
  }

  async gitUnstageAll(): Promise<void> {
    await this.workspaceGit.unstageAll()
    await this.pushGit("index")
  }

  /** Makes the workspace's folder a repository, then reads its status afresh: a folder Git had said was in none. */
  async gitInit(): Promise<void> {
    await this.workspaceGit.init()
    this.workspaceGit.noteChange(undefined, "the folder became a Git repository")
    await this.pushGit()
  }

  async gitCommit(
    message: string,
    options: { amend?: boolean } = {}
  ): Promise<void> {
    await this.workspaceGit.commit(message, options)
    await this.pushGit()
    this.emit({ type: "notice", level: "success", message: "Committed" })
  }

  async gitRemote(input: GitRemoteInput): Promise<GitRemoteResult> {
    if (this.gitWorkspace !== input.cwd) throw new Error("Select this repository before continuing.")
    try { return await this.workspaceGit.remote(input) }
    finally { await this.pushGit("index") }
  }

  async gitPush(expectedBranch?: string): Promise<void> {
    const { branch, output } = await this.workspaceGit.push(expectedBranch)
    await this.pushGit("index")
    this.emit({
      type: "notice",
      level: "success",
      message: output.trim().split("\n").at(-1) || `Pushed ${branch}`,
    })
  }

  async gitLog(limit = 60): Promise<GitCommitEntry[]> {
    return this.workspaceGit.log(limit)
  }

  async pushGit(cause: "index" | "workspace" = "workspace"): Promise<void> {
    if (!this.foreground || this.elsewhereFolder?.gitRefused?.()) return
    const generation = ++this.gitPushGeneration
    const workspace = this.workspace
    try {
      const git = await this.gitStatus()
      if (generation === this.gitPushGeneration && this.workspace === workspace && this.foreground) this.emit({ type: "git", git, cause, elsewhere: this.elsewhereFolder?.conversation })
    } catch (error) {
      if (generation !== this.gitPushGeneration || this.workspace !== workspace || !this.foreground) return
      // Transient failures can try again on the next change. A refusal waits for an access check.
      hostWarn("git", "the workspace's status couldn't be read", { error: error instanceof Error ? error.message : String(error) })
    }
  }

  async dispose(): Promise<void> {
    this.stopWorkspaceWatcher()
    this.workspaceFiles.index.close()
  }
}

/**
 * Where the first tab opens: the folder Mako was started from, when that's a
 * folder someone chose. An app opened from the Dock or Finder is started in
 * `/`, and neither that nor the home folder is a project, so those open the
 * Chats folder, where a Thread's first send makes it a folder of its own.
 */
export function defaultWorkspace(): string {
  const cwd = process.cwd()
  if (cwd && cwd !== "/" && cwd !== homedir()) return cwd
  return ensureChatsRoot()
}
