import { HostFailureError, ProviderFailureError } from "../contracts/provider-failure.js"
import type { AuthMethod } from "@agentclientprotocol/sdk"
import { heavy } from "../base/heavy-packages.js"
import { UNATTENDED_SIGN_IN } from "./live-driver.js"

interface AuthenticationFlow<Value> {
  open(): Promise<Value>
  authenticate(methodId: string): Promise<void>
  select(methods: AuthMethod[]): Promise<string | null>
  configured?: string
  methods: AuthMethod[]
  signal: AbortSignal
  /** Nobody is here to choose a sign-in (`ProviderStartOptions.unattended`): a session that needs one fails at once. */
  unattended?: boolean
  /**
   * The agent signs in as the launch's account, never by a method chosen here (`ProviderAcpSource.accountSignIn`): what
   * a session that needs a sign-in fails with instead of asking.
   */
  refuse?: (cause: unknown) => Error
}

export async function openAuthenticatedSession<Value>(
  flow: AuthenticationFlow<Value>
): Promise<Value> {
  flow.signal.throwIfAborted()
  if (flow.configured) {
    if (!flow.methods.some((method) => method.id === flow.configured))
      throw new HostFailureError("auth", "The agent does not support the configured sign-in method.")
    await untilStopped(flow.authenticate(flow.configured), flow.signal)
    flow.signal.throwIfAborted()
    return untilStopped(flow.open(), flow.signal)
  }
  try {
    const session = await untilStopped(flow.open(), flow.signal)
    flow.signal.throwIfAborted()
    return session
  } catch (error) {
    const { RequestError } = await heavy.acpSdk.load("ACP sign-in")
    const native = error instanceof ProviderFailureError ? error.cause : error
    if (
      !(native instanceof RequestError) ||
      native.code !== RequestError.authRequired().code
    )
      throw error
    flow.signal.throwIfAborted()
    if (flow.refuse) throw flow.refuse(error)
    if (flow.unattended) throw new HostFailureError("auth", UNATTENDED_SIGN_IN, { cause: error })
    const methods = flow.methods.filter((method) => !("type" in method))
    if (!methods.length)
      throw new HostFailureError("auth",
        "This provider requires authentication, but did not advertise a supported sign-in method.",
        { cause: error }
      )
    const selected = await untilStopped(flow.select(methods), flow.signal)
    if (!selected)
      throw new HostFailureError("auth", "Provider sign-in was cancelled.", { cause: error })
    if (!methods.some((method) => method.id === selected))
      throw new HostFailureError("auth",
        "The selected provider sign-in method is no longer available.",
        { cause: error }
      )
    flow.signal.throwIfAborted()
    await untilStopped(flow.authenticate(selected), flow.signal)
    flow.signal.throwIfAborted()
    const session = await untilStopped(flow.open(), flow.signal)
    flow.signal.throwIfAborted()
    return session
  }
}

function untilStopped<Value>(
  work: Promise<Value>,
  signal: AbortSignal
): Promise<Value> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new HostFailureError("launch-failed", "Provider startup was cancelled."))
    signal.addEventListener("abort", abort, { once: true })
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort))
    if (signal.aborted) abort()
  })
}
