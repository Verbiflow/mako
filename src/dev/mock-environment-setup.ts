import type { EnvironmentSetupView } from "@mako/host/contracts/environment-setup"
import type { SetupBuild, SetupStatus } from "@mako/protocol/setup-builds"

/**
 * A project's setup in Settings › Projects & Git › Environment, for `?mock`: a recipe with two setup steps and a refresh, its
 * snapshot built with version 4, an earlier failed test and a passing one. `setup=building` shows a build under way,
 * `setup=behind` a snapshot built with an older version than the one published, `setup=failed` a last build that failed,
 * `setup=none` a project with no recipe, `setup=off` an account without the cloud.
 */
export function mockEnvironmentSetup() {
  const params = new URLSearchParams(globalThis.location?.search)
  const scene = params.get("setup")
  const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000
  let published = scene === "behind" ? 5 : 4
  const logs = {
    b7: "$ setup 1: npm install\nadded 812 packages, and audited 813 packages in 41s\n\n142 packages are looking for funding\n  run `npm fund` for details\n\nfound 0 vulnerabilities\n$ setup 2: npx prisma generate\nEnvironment variables loaded from .env\nPrisma schema loaded from prisma/schema.prisma\n✔ Generated Prisma Client (v6.2.1) to ./node_modules/@prisma/client in 212ms\n",
    t6: "$ setup 1: npm install\nadded 812 packages in 38s\n$ setup 2: npx prisma generate\nError: Could not find Prisma Schema that is required for this command.\nChecked following paths:\n\nschema.prisma: file not found\nprisma/schema.prisma: file not found\n\nExited with 1.\n",
    t5: "$ setup 1: npm install\nadded 809 packages in 40s\n$ setup 2: npx prisma generate\n✔ Generated Prisma Client (v6.2.1) in 198ms\n",
  } satisfies Record<string, string>
  const logOf = (build: string) => Object.entries(logs).find(([id]) => id === build)?.[1] ?? ""
  const builds: SetupBuild[] = [
    { id: "b7", kind: "base", ref: "main", commit: "9f2c4e1a7b", startedAt: minutesAgo(124), finishedAt: minutesAgo(121), ms: 168_000, ok: true, setup: { source: "account", version: 4, ok: true, ms: 47_300 }, steps: [{ name: "setup 1", ok: true, code: 0, ms: 41_100 }, { name: "setup 2", ok: true, code: 0, ms: 6_200 }] },
    { id: "t6", kind: "test", ref: "move-schema", commit: "c41d09e2f3", startedAt: minutesAgo(60 * 20 + 4), finishedAt: minutesAgo(60 * 20), ms: 151_000, ok: false, setup: { source: "account", version: 4, ok: false, ms: 39_800 }, steps: [{ name: "setup 1", ok: true, code: 0, ms: 38_200 }, { name: "setup 2", ok: false, code: 1, ms: 1_600 }] },
    { id: "t5", kind: "test", ref: "main", commit: "77ab2d0c91", startedAt: minutesAgo(60 * 26 + 3), finishedAt: minutesAgo(60 * 26), ms: 162_000, ok: true, setup: { source: "account", version: 3, ok: true, ms: 46_000 }, steps: [{ name: "setup 1", ok: true, code: 0, ms: 40_000 }, { name: "setup 2", ok: true, code: 0, ms: 6_000 }] },
  ]
  const failedBuild: SetupBuild = { id: "b8", kind: "base", ref: "main", commit: "a1b2c3d4e5", startedAt: minutesAgo(30), finishedAt: minutesAgo(27), ms: 160_000, ok: false, setup: { source: "account", version: 4, ok: false, ms: 39_000 }, steps: [{ name: "setup 1", ok: true, code: 0, ms: 38_000 }, { name: "setup 2", ok: false, code: 1, ms: 1_000 }], failed: "setup 2 exited with 1" }
  const status: SetupStatus = { state: "ready", current: { madeAt: minutesAgo(121), commit: "9f2c4e1a7b", setup: { source: "account", version: 4, ok: true } }, builds }
  const failedStatus: SetupStatus = { ...status, builds: [failedBuild, ...builds] }
  const view = (folder: string): EnvironmentSetupView => {
    const project = folder.split("/").filter(Boolean).at(-1) ?? "shop"
    return {
      project,
      root: folder,
      repository: `https://github.com/acme/${project}`,
      rollback: { from: published, to: published - 1 },
      refresh: { at: minutesAgo(18), ok: true, ms: 2_400 },
      app: {
        project,
        root: folder,
        recipe: scene === "none" ? { kind: "none" } : {
          kind: "ready",
          source: "mako",
          file: `/fixture/recipes/${project}.json`,
          earlier: published - 1,
          version: published,
          versions: [],
          recipe: {
            values: { PORT: "{port}", DATABASE_URL: "postgres://localhost:5432/app_{thread}" },
            processes: [{ name: "web", command: "npm run dev", port: "{port}" }, { name: "api", command: "npm run api", port: "{port+1}", cwd: "server" }],
            checks: { quick: [{ command: "npm run typecheck && npm test" }], full: [{ command: "npm run e2e" }] },
            prepare: [
              { command: "npm install", inputs: ["package-lock.json"], outputs: ["**/node_modules"], link: true },
              { command: "npx prisma generate", inputs: ["prisma/schema.prisma"], outputs: [], link: false },
              { command: "npm run db:seed", inputs: ["prisma/seed.ts"], outputs: [], link: false, phase: "thread" },
            ],
            refresh: [{ name: "migrate", command: "npx prisma migrate deploy" }],
            carry: [],
            oneAtATime: false,
          },
        },
      },
      cloud: scene === "off" ? { off: "no-cloud" } : { status: scene === "building" ? { ...status, state: "building", building: { kind: "base", since: minutesAgo(1.5) } } : scene === "failed" ? failedStatus : status },
    }
  }
  const later = async <T>(value: () => T) => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    return value()
  }
  return {
    environmentSetup: async (folder: string) => view(folder),
    environmentSetupLog: async (_folder: string, build: string) => later(() => logOf(build)),
    environmentSetupRollback: async (folder: string) => later(() => {
      published += 1
      return view(folder)
    }),
    environmentSetupRebuild: async (folder: string) => later(() => view(folder)),
    environmentSetupTest: async (folder: string, ref: string) => later(() => {
      builds.unshift({ id: `t${builds.length + 1}`, kind: "test", ref, commit: "e5f6a7b8c9", startedAt: Date.now() - 140_000, finishedAt: Date.now(), ms: 140_000, ok: true, setup: { source: "account", version: published, ok: true, ms: 44_000 }, steps: [{ name: "setup 1", ok: true, code: 0, ms: 38_000 }, { name: "setup 2", ok: true, code: 0, ms: 6_000 }] })
      return view(folder)
    }),
  }
}
