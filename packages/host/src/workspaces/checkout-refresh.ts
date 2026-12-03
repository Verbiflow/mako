import type { MethodTable } from "../base/methods.js"
import type { CheckoutRefreshView } from "../contracts/checkout-refresh.js"
import { failedWords, type RecipeRefresh, type SetupRun } from "./setup-runs.js"
import type { Recipe } from "./thread-recipe.js"

/**
 * The recipe's refresh in a checkout, run and read the one way: as a cloud machine opens its checkout or wakes, and as
 * its person asks for it again from the machine's controls (`mako:checkout-refresh-run`), each through `RecipeRefresh`,
 * which keeps the last run and its log and runs one at a time per checkout.
 */
export class CheckoutRefreshes {
  readonly #recipe: (checkout: string) => Promise<Recipe | undefined>
  readonly #refresh: RecipeRefresh

  constructor(deps: { recipe(checkout: string): Promise<Recipe | undefined>; refresh: RecipeRefresh }) {
    this.#recipe = deps.recipe
    this.#refresh = deps.refresh
  }

  /** Runs the recipe's refresh in `checkout`, for `why`; undefined for a recipe with none. */
  async run(checkout: string, why: string): Promise<SetupRun | undefined> {
    const recipe = await this.#recipe(checkout)
    if (!recipe?.refresh?.length) return undefined
    // Through bash, whose environment file gives it what the Thread borrows, as every harness's shell has it.
    return this.#refresh.run(checkout, recipe, process.env, why)
  }

  async view(checkout: string): Promise<CheckoutRefreshView> {
    const [recipe, last] = await Promise.all([this.#recipe(checkout), this.#refresh.last(checkout)])
    const view: CheckoutRefreshView = { recipe: Boolean(recipe?.refresh?.length), running: this.#refresh.running(checkout) }
    if (last) {
      const failed = failedWords(last)
      view.last = { at: last.at, why: last.why, ok: last.ok, ms: last.ms, ...failed && { failed } }
    }
    return view
  }

  /** The end of the last run's output, each step under a `$ name` line; empty before any. */
  async log(checkout: string): Promise<string> {
    return (await this.#refresh.last(checkout))?.log ?? ""
  }
}

/** A Thread's machine's setup as its controls read it and run it again; a cloud Thread's are answered on its machine. */
export function declareCheckoutRefreshMethods(methods: MethodTable, refreshes: CheckoutRefreshes | undefined) {
  const unavailable = () => Promise.reject(new Error("This Mako can't run a recipe's setup."))
  methods.handle("mako:checkout-refresh", (folder: string): Promise<CheckoutRefreshView> => refreshes?.view(folder) ?? unavailable())
  methods.handle("mako:checkout-refresh-log", (folder: string): Promise<string> => refreshes?.log(folder) ?? unavailable())
  methods.handle("mako:checkout-refresh-run", async (folder: string): Promise<CheckoutRefreshView> => {
    if (!refreshes) return unavailable()
    await refreshes.run(folder, "its person ran it again")
    return refreshes.view(folder)
  })
}
