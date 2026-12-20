import { homedir } from "node:os"
import { VOCABULARIES } from "@mako/sessions/harnesses"
import type { GlobalInstructionFile } from "./contracts/cloud-global-instructions.js"
import { join } from "node:path"
import { RecipeAccounts, CloudCarriedFiles, declareCarriedFilesMethods, CloudGlobalInstructions, declareGlobalInstructionsMethods, declareEnvironmentSetupMethods, EnvironmentSetups, declareCheckoutRefreshMethods, CheckoutRefreshes, ProjectVariables, declareProjectVariablesMethods, readProjectRecipe, projectRecipe, recipePath, RecipeApprovals, declareRecipeApprovalMethods } from "./workspaces/index.js"
import { folderRepository } from "./conversations/index.js"
import type { LateParts } from "./core-parts.js"
import type { Git } from "@mako/git"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { Workspaces } from "./workspaces/index.js"
import type { childBackend } from "./workspaces/index.js"

/** What the files and settings a project carries between places read of the core. */
interface CarriedParts {
  fixtureDesk: boolean
  config: HostConfig
  environment: HostEnvironment
  git: Git
  late: LateParts
  workspaces: Workspaces
  recipeApprovals: RecipeApprovals
  methods: HostMethods
  watchChild: ReturnType<typeof childBackend>
  placeHome: (files: readonly GlobalInstructionFile[], at: number) => Promise<void>
  projectVariables: ProjectVariables | undefined
  recipes: RecipeAccounts
}

/**
 * What a project carries between places: the account's carried files and global instructions, committed recipes'
 * approvals, project variables, checkout refreshes, and environment setup.
 */
export function openCarried({ fixtureDesk, config, environment, git, late, workspaces, recipeApprovals, methods, watchChild, placeHome, projectVariables, recipes }: CarriedParts) {
  // A project's carried files (its recipe's `carry`) kept in the account's secret store, with its person's word, for its
  // cloud Threads: brought up to date before one is made or a Thread moves there. Only a person's own Mac sends them.
  const carriedFiles = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new CloudCarriedFiles({
        file: join(environment.dataRoot, "cloud", "carried-files.json"),
        git,
        account: async () => {
          const cloud = late.cloud
          const id = await cloud?.id().catch(() => undefined)
          if (!cloud?.carriedFiles || !id || (await cloud.cloudBlocked?.().catch(() => "signed-out" as const))) return undefined
          return { id, store: cloud.carriedFiles }
        },
        repositoryOf: async (folder) => (await folderRepository(git, folder)).url,
        recipe: (checkout) => readProjectRecipe(git, checkout, workspaces.recipes, recipeApprovals),
      })
  declareCarriedFilesMethods(methods, carriedFiles)
  declareRecipeApprovalMethods(methods, recipeApprovals)
  // The person's own instruction files (each harness's for every project), for cloud machines: off until they say so,
  // once. Only a person's own Mac sends them; a machine writes what comes under its home.
  const globalInstructions = fixtureDesk || config.machineAgentFd !== undefined
    ? undefined
    : new CloudGlobalInstructions({
        file: join(environment.dataRoot, "cloud", "global-instructions.json"),
        home: homedir(),
        userPaths: () => VOCABULARIES.flatMap((vocabulary) => vocabulary.concepts.instructions.user),
        // The account's copy, for Threads started in the cloud: kept while the person has them on and this Mac is signed in.
        account: async () => {
          const cloud = late.cloud
          if (!cloud?.homeInstructions || (await cloud.cloudBlocked?.().catch(() => "signed-out" as const))) return undefined
          return cloud.homeInstructions
        },
        watch: watchChild,
      })
  declareGlobalInstructionsMethods(methods, globalInstructions)
  globalInstructions?.start()
  const carryHome = config.machineAgentFd === undefined ? undefined : (files: readonly GlobalInstructionFile[]) => placeHome(files, Date.now())
  declareProjectVariablesMethods(methods, projectVariables)
  // A checkout's recipe refresh, run and read the one way: as a cloud machine opens its checkout or wakes, and from the
  // machine's controls. The account's newest version first, as a start here reads it.
  const checkoutRefreshes = new CheckoutRefreshes({
    recipe: async (checkout) => {
      const root = workspaces.recipes
      if (root) await recipes.forRead(await recipePath(git, root, checkout), checkout).catch(() => undefined)
      return projectRecipe(git, checkout, root, recipeApprovals)
    },
    refresh: workspaces.refresh,
  })
  declareCheckoutRefreshMethods(methods, fixtureDesk ? undefined : checkoutRefreshes)
  // Settings › Projects & Git › Environment: the recipe's setup and refresh, and the project's cloud snapshot builds.
  declareEnvironmentSetupMethods(methods, fixtureDesk || config.machineAgentFd !== undefined ? undefined : new EnvironmentSetups({
    app: async (folder) => {
      const desk = late.movers?.appTools?.desk
      if (!desk) throw new Error("This Mako can't run apps.")
      return desk.setup(folder)
    },
    rollbackTarget: async (folder) => late.movers?.appTools?.desk.rollbackTarget(folder),
    rollback: async (folder) => {
      const desk = late.movers?.appTools?.desk
      if (!desk) throw new Error("This Mako can't run apps.")
      return desk.rollback(folder)
    },
    repository: async (folder) => folderRepository(git, folder).catch(() => undefined),
    cloud: async () => {
      const cloud = late.cloud
      const blocked = cloud ? await cloud.cloudBlocked?.().catch(() => "signed-out" as const) : "signed-out"
      if (blocked) return { kind: "off", why: blocked }
      return cloud?.setupBuilds ? { kind: "on", store: cloud.setupBuilds } : { kind: "off", why: "no-cloud" }
    },
    lastRefresh: (checkout) => workspaces.refresh.last(checkout),
  }))
  return { carriedFiles, globalInstructions, carryHome, checkoutRefreshes }
}
