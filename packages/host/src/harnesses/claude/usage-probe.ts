import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import { ProbeDeferred } from "../usage-probes.js"
import { tmpdir } from "node:os"
import type { AccountUsage } from "../../contracts/accounts.js"
import { claudeRuntime } from "./runtime.js"
import { assertSealedLaunch } from "../sealed-launch.js"
import { claudeModelEndpoint } from "./model-endpoint.js"
import { hostWarn } from "../../base/host-log.js"
import { heavy } from "../../base/heavy-packages.js"

const PROBE_TIMEOUT_MS = 20_000

/**
 * Claude Code's own `/usage` reading, from a Claude that starts, answers
 * and stops without a prompt or a saved session. It refreshes the account's
 * sign-in the way Claude always does, so a token that expired since Claude
 * last ran reads again here, and the next direct read finds the new one.
 * A failed control request can still leave a new token in the store.
 */
export async function claudeProbeUsage(
  env: NodeJS.ProcessEnv,
  parse: (contents: string) => Extract<AccountUsage, { status: "ok" }>,
  claim?: () => Promise<boolean>,
): Promise<AccountUsage | null> {
  // A probe signs in and refreshes the account's token: a sealed host holds it as it does a session.
  assertSealedLaunch("claude", claudeModelEndpoint, { env, cwd: tmpdir() })
  const runtime = claudeRuntime(env)
  if (!runtime) {
    hostWarn("claude", "Claude Code was unavailable to renew the login")
    throw new ProbeDeferred()
  }
  let release: () => void = () => {}
  const idle = new Promise<void>((resolve) => { release = resolve })
  // A prompt stream that never sends: Claude starts and waits, answering control requests.
  const prompt: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({ next: () => idle.then(() => ({ done: true, value: undefined })) }),
  }
  const { query } = await heavy.claudeAgentSdk.load("claude usage")
  if (claim && !await claim()) return null
  const claude = query({
    prompt,
    options: {
      cwd: tmpdir(),
      env,
      persistSession: false,
      settingSources: [],
      // The bundled executable lives outside the packaged app archive.
      pathToClaudeCodeExecutable: runtime.executable,
    },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const response = await Promise.race([
      claude.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Claude did not report usage in time")), PROBE_TIMEOUT_MS)
      }),
    ])
    if (!response.rate_limits_available || !response.rate_limits)
      return { status: "unavailable", detail: "This Claude login has no plan limits" }
    const usage = parse(JSON.stringify(response.rate_limits))
    if (response.subscription_type && usage.plan === undefined) usage.plan = response.subscription_type
    return usage
  } catch (error) {
    const timedOut = error instanceof Error && error.message === "Claude did not report usage in time"
    hostWarn("claude", "Claude Code did not answer the usage control request", { timedOut })
    return null
  } finally {
    clearTimeout(timer)
    release()
    claude.close()
  }
}
