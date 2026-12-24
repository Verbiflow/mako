import type { SessionModel } from "@mako/sessions/settings"
import { hostWarn } from "../base/host-log.js"
import type { TokenCounts } from "../contracts/providers-acp.js"
import type { AccountHold } from "./account-holds.js"
import type { HarnessAccounts } from "./accounts.js"
import { runOneShot, type OneShotAnswer, type OneShotCapability, type OneShotRequest } from "./one-shot.js"

/** A small model call as titles and suggestions make it: one completion in plain text. */
export interface HelperModel {
  /** Where the call went: `<harness>/<model>` for a harness's one-shot, `<provider>/<model>` for an API connection. */
  readonly id: string
  complete(request: OneShotRequest & { maxOutputTokens: number; reasoning: "low" }, signal: AbortSignal): Promise<string>
}

/** The harness and account a Thread runs on, which its helper calls go to first. */
export interface HelperOrigin {
  harness: string
  /** The account its session launched on, when Mako chose one. */
  account?: string
}

export interface OneShotRoutesDeps {
  oneShots: { get(harness: string): OneShotCapability | undefined }
  /** Every harness in the person's order (`harnessOrder`). */
  order(): readonly string[]
  /** Whether this host holds a signed-in catalog of the harness's: read from memory, never discovered for this. */
  signedIn(harness: string): boolean
  /** The account's catalog as held, for the one-shot's choice of model; empty when none is held. */
  catalog(harness: string): readonly SessionModel[]
  /** The account's launch environment (`HarnessAccounts.launch`), and the hold that keeps it until the call ends. */
  launch(harness: string, account: string | undefined): Promise<{ env: NodeJS.ProcessEnv; hold?: AccountHold }>
  /** The person's API connection, last of all; `onUsage` hears its tokens. */
  connection(onUsage: (tokens: TokenCounts | undefined) => void): Promise<HelperModel | undefined>
  /** Runs a one-shot; a test's stands in for the CLI. */
  run?: typeof runOneShot
}

/**
 * The launch a harness's one-shot call goes on: its account, held as a utility call (`HarnessAccounts.launch`), which a
 * sealed host checks as it does a session's.
 */
export function utilityLaunch(accounts: Pick<HarnessAccounts, "launch">): OneShotRoutesDeps["launch"] {
  return async (harness, account) => {
    const launch = await accounts.launch(harness, process.env, { holder: { kind: "utility" }, ...(account !== undefined && { account }) })
    return { env: launch.env, ...(launch.hold && { hold: launch.hold }) }
  }
}

/** A route a call can take, in the order it's tried. */
type Route =
  | { kind: "harness"; harness: string; account?: string; oneShot: OneShotCapability }
  | { kind: "connection"; model: HelperModel }

/**
 * Where a Thread's title and next-prompt suggestion are asked, under one privacy rule: only of a model the person
 * already uses, on their own sign-in. First the Thread's own harness on the account it runs on, where that harness
 * has a one-shot call (`oneShot`); then each other harness they're signed into, in their order; then their own API
 * connection. Nothing goes to a provider they haven't signed into or connected. A route that fails hands the call to
 * the next; what each spent reaches `onUsage`, once per call.
 */
export class OneShotRoutes {
  readonly #deps: OneShotRoutesDeps

  constructor(deps: OneShotRoutesDeps) {
    this.#deps = deps
  }

  /** The routes for a call from `origin`, in order. */
  routes(origin: HelperOrigin | undefined): Exclude<Route, { kind: "connection" }>[] {
    const routes: Exclude<Route, { kind: "connection" }>[] = []
    const own = origin && this.#deps.oneShots.get(origin.harness)
    if (origin && own) routes.push({ kind: "harness", harness: origin.harness, ...(origin.account !== undefined && { account: origin.account }), oneShot: own })
    for (const harness of this.#deps.order()) {
      if (harness === origin?.harness || !this.#deps.signedIn(harness)) continue
      const oneShot = this.#deps.oneShots.get(harness)
      if (oneShot) routes.push({ kind: "harness", harness, oneShot })
    }
    return routes
  }

  /**
   * The model a call from `origin` goes to, or undefined when nothing can answer: no harness with a one-shot is
   * signed in and no API key is connected. `onUsage` hears each call it makes, answered or not.
   */
  async model(onUsage: (tokens: TokenCounts | undefined) => void, origin?: HelperOrigin): Promise<HelperModel | undefined> {
    const harnesses: Route[] = this.routes(origin)
    const connection = await this.#deps.connection(onUsage).catch(() => undefined)
    const routes = connection ? [...harnesses, { kind: "connection" as const, model: connection }] : harnesses
    if (!routes.length) return undefined
    let answered: string | undefined
    const deps = this.#deps
    const name = (route: Route, model?: string) => route.kind === "connection" ? route.model.id : `${route.harness}/${model ?? route.oneShot.model(deps.catalog(route.harness))}`
    return {
      get id() {
        return answered ?? name(routes[0]!)
      },
      async complete(request, signal) {
        let failure: unknown
        for (const route of routes) {
          signal.throwIfAborted()
          if (route.kind === "connection") {
            answered = route.model.id
            return route.model.complete(request, signal)
          }
          try {
            const answer = await harnessCall(deps, route, request, signal)
            onUsage(answer.tokens)
            answered = name(route, answer.model)
            return answer.text
          } catch (error) {
            onUsage(undefined)
            if (signal.aborted) throw error
            failure = error
            // The error's name only: a harness's words can quote the material.
            hostWarn("one-shot", "a harness's one-shot call failed; the next route is tried", { harness: route.harness, error: error instanceof Error ? error.name : "unknown" })
          }
        }
        throw failure
      },
    }
  }
}

async function harnessCall(deps: OneShotRoutesDeps, route: Extract<Route, { kind: "harness" }>, request: OneShotRequest, signal: AbortSignal): Promise<OneShotAnswer> {
  const launch = await deps.launch(route.harness, route.account)
  try {
    return await (deps.run ?? runOneShot)(route.oneShot, { instructions: request.instructions, prompt: request.prompt }, { env: launch.env, catalog: deps.catalog(route.harness) }, signal)
  } finally {
    launch.hold?.release()
  }
}
