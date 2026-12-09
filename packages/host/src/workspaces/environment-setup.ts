import type { MethodTable } from "../base/methods.js"
import type { EnvironmentSetupView } from "../contracts/environment-setup.js"
import type { ProjectAppSetup } from "../contracts/project-app.js"
import type { SetupRepository, SetupStatus } from "@mako/protocol/setup-builds"
import { failedWords, type SetupRun } from "./setup-runs.js"

/** The account's setup builds, as this Mac's device reaches them (`CloudAccounts.setupBuilds`). */
export interface SetupBuildsStore {
  status(repository: SetupRepository): Promise<SetupStatus | null>
  log(repository: SetupRepository, build: string): Promise<string>
  rebuild(repository: SetupRepository): Promise<SetupStatus>
  test(repository: SetupRepository, ref: string): Promise<SetupStatus>
}

/** The account's builds as this Mac reaches them, or why it can't. */
export type SetupCloud = { kind: "on"; store: SetupBuildsStore } | { kind: "off"; why: "signed-out" | "no-cloud" }

export interface EnvironmentSetupDeps {
  /** The project's recipe written out (`DeskApp.setup`). */
  app(folder: string): Promise<ProjectAppSetup>
  rollbackTarget(folder: string): Promise<{ from: number; to: number } | undefined>
  rollback(folder: string): Promise<{ from: number; to: number; version: number }>
  /** The project's GitHub repository and branch, which its snapshot is made from; undefined for one that has none. */
  repository(folder: string): Promise<SetupRepository | undefined>
  /** The account's builds, or why there are none: signed out, or an account without the cloud. */
  cloud(): Promise<SetupCloud>
  /** This Mac's last refresh of a checkout (`RecipeRefresh.last`). */
  lastRefresh(checkout: string): Promise<SetupRun | undefined>
}

/** Settings › Projects & Git › Environment's Setup part: the recipe's setup, this Mac's refresh, and the cloud snapshot's builds. */
export class EnvironmentSetups {
  readonly #deps: EnvironmentSetupDeps

  constructor(deps: EnvironmentSetupDeps) {
    this.#deps = deps
  }

  async view(folder: string): Promise<EnvironmentSetupView> {
    const app = await this.#deps.app(folder)
    const [repository, rollback, refresh, cloud] = await Promise.all([
      this.#deps.repository(app.root).catch(() => undefined),
      this.#deps.rollbackTarget(app.root).catch(() => undefined),
      this.#deps.lastRefresh(app.root).catch(() => undefined),
      this.#deps.cloud(),
    ])
    const view: EnvironmentSetupView = { project: app.project, root: app.root, app, repository: repository?.url ?? null, cloud: { off: "no-repository" } }
    if (rollback) view.rollback = rollback
    if (refresh) {
      const failed = failedWords(refresh)
      view.refresh = { at: refresh.at, ok: refresh.ok, ms: refresh.ms }
      if (failed) view.refresh.failed = failed
    }
    if (cloud.kind === "off") view.cloud = { off: cloud.why }
    else if (repository) {
      try {
        const status = await cloud.store.status(repository)
        view.cloud = status ? { status } : { off: "no-cloud" }
      } catch (error) {
        view.cloud = { problem: error instanceof Error ? error.message : String(error) }
      }
    }
    return view
  }

  async #store(folder: string): Promise<{ store: SetupBuildsStore; repository: SetupRepository }> {
    const cloud = await this.#deps.cloud()
    if (cloud.kind === "off") throw new Error(cloud.why === "signed-out" ? "Sign in to Mako to build the project's cloud snapshot." : "This account doesn't have Mako Cloud.")
    const app = await this.#deps.app(folder)
    const repository = await this.#deps.repository(app.root)
    if (!repository) throw new Error("This project has no GitHub repository, so the cloud can't build it.")
    return { store: cloud.store, repository }
  }

  async log(folder: string, build: string): Promise<string> {
    const { store, repository } = await this.#store(folder)
    return store.log(repository, build)
  }

  /** Brings back the previous published version, then makes the snapshot again with it. */
  async rollback(folder: string): Promise<EnvironmentSetupView> {
    await this.#deps.rollback(folder)
    const cloud = await this.#deps.cloud()
    const app = await this.#deps.app(folder)
    const repository = cloud.kind === "on" ? await this.#deps.repository(app.root).catch(() => undefined) : undefined
    // The snapshot is made again with the version brought back; one that can't be asked now is made at its next use.
    if (cloud.kind === "on" && repository) await cloud.store.rebuild(repository).catch(() => undefined)
    return this.view(folder)
  }

  async rebuild(folder: string): Promise<EnvironmentSetupView> {
    const { store, repository } = await this.#store(folder)
    await store.rebuild(repository)
    return this.view(folder)
  }

  async test(folder: string, ref: string): Promise<EnvironmentSetupView> {
    const { store, repository } = await this.#store(folder)
    await store.test(repository, ref)
    return this.view(folder)
  }
}

/** What the window asks of a project's setup in Settings. */
export function declareEnvironmentSetupMethods(methods: MethodTable, setups: EnvironmentSetups | undefined) {
  const unavailable = () => Promise.reject(new Error("This Mako can't show a project's setup."))
  methods.handle("mako:environment-setup", (folder: string): Promise<EnvironmentSetupView> => setups?.view(folder) ?? unavailable())
  methods.handle("mako:environment-setup-log", (folder: string, build: string): Promise<string> => setups?.log(folder, build) ?? unavailable())
  methods.handle("mako:environment-setup-rollback", (folder: string): Promise<EnvironmentSetupView> => setups?.rollback(folder) ?? unavailable())
  methods.handle("mako:environment-setup-rebuild", (folder: string): Promise<EnvironmentSetupView> => setups?.rebuild(folder) ?? unavailable())
  methods.handle("mako:environment-setup-test", (folder: string, ref: string): Promise<EnvironmentSetupView> => setups?.test(folder, ref) ?? unavailable())
}
