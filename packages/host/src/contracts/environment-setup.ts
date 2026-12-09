import type { SetupStatus } from "@mako/protocol/setup-builds"
import type { ProjectAppSetup } from "./project-app.js"

/**
 * A project's setup as Settings › Projects & Git › Environment shows it: the recipe's setup, refresh and launchable entries
 * (`app`, the same view the App part reads), where this Mac's last refresh of the project stands, and the project's
 * cloud snapshot: which setup version built it, its builds and their logs, a rollback and a test build. Nothing in it
 * is a value.
 */
export type EnvironmentSetupView = {
  project: string
  root: string
  app: ProjectAppSetup
  /** The project's GitHub repository its snapshot is made from; null for a project the cloud can't run. */
  repository: string | null
  /** The published version a rollback would bring back, while the account or this Mac keeps one. */
  rollback?: { to: number; from: number }
  /** This Mac's last refresh of the project's main folder. */
  refresh?: { at: number; ok: boolean; ms: number; failed?: string }
  /**
   * The cloud snapshot: its status; or why there's none to show (`signed-out`, `no-cloud` for an account without the
   * cloud or a cloud that keeps no setup builds, `no-repository`); or what kept it from being read just now.
   */
  cloud: { status: SetupStatus } | { off: "signed-out" | "no-cloud" | "no-repository" } | { problem: string }
}
