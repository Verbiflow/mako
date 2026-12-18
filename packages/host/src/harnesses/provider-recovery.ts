import { HostFailureError } from "../contracts/provider-failure.js"
import type { MakoProcesses } from "../threads/index.js"
import type { ProviderBinding, ResumeVerdict } from "../contracts/conversation-control.js"
import { assessResumeEvidence } from "./native-continuation.js"
import type { AdmittedLiveDriver, ProviderLiveDriver } from "./live-driver.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { LiveSessionState } from "../contracts/providers-acp.js"
import { sameNativeSource } from "./native-source.js"
import { assessExecutionContext } from "../base/execution-context.js"
import { NativeVerificationPendingError } from "../contracts/native-verification.js"

/** Validate what actually opened before any prompt or saved-binding replacement.
 * Account selection may change intentionally; a reused native ID must still
 * name the admitted source. Only an adapter's explicit copy evidence permits
 * migration to a different store (for example an imported SDK store).
 */
export async function verifyRecoveredSession(binding: ProviderBinding, session: LiveSessionState, driver: ProviderLiveDriver & Pick<AdmittedLiveDriver, "runtimeOldest">): Promise<void> {
  if (session.harness !== binding.provider || driver.provider !== binding.provider || session.nativeId !== binding.nativeId)
    throw new HostFailureError("resume-failed", "The provider opened a different native session. The saved conversation was not replaced.")
  const sameSource = (left: string, right: string) => sameNativeSource(driver, left, right, binding.nativeId)
  const savedStore = binding.executionContext?.store
  if (binding.path && savedStore?.kind === "located" && !await sameSource(binding.path, savedStore.path))
    throw new HostFailureError("resume-failed", "The saved native source disagrees with its execution context. No prompt was dispatched.")
  const openedStore = session.executionContext?.store
  if (session.nativePath && openedStore?.kind === "located" && !await sameSource(session.nativePath, openedStore.path))
    throw new HostFailureError("resume-failed", "The opened native source disagrees with its execution context. No prompt was dispatched.")
  const openedPath = session.nativePath ?? (openedStore?.kind === "located" ? openedStore.path : undefined)
  if (binding.path && !openedPath)
    throw new HostFailureError("resume-failed", "The selected runtime did not locate the reopened native source. No prompt was dispatched.")
  let imported = false
  if (binding.path && openedPath && !await sameSource(binding.path, openedPath)) {
    const receipt = session.executionContext?.sourceImport
    if (!receipt || receipt.nativeId !== binding.nativeId || !await sameSource(receipt.source, binding.path) || !await sameSource(receipt.destination, openedPath))
      throw new HostFailureError("resume-failed", "The selected runtime or account opened a different native store without an exact import receipt. No prompt was dispatched; the saved binding was preserved.")
    const evidence = driver.resume.kind === "native" ? await driver.resume.inspect(binding) : undefined
    if (evidence?.kind !== "available" || evidence.strategy !== "copy")
      throw new HostFailureError("resume-failed", "The adapter could not verify the imported native source. No prompt was dispatched; the saved binding was preserved.")
    if (!receipt.revision || receipt.revision !== evidence.checkpoint)
      throw new HostFailureError("resume-failed", "The imported snapshot's revision could not be matched to the current native source. No prompt was dispatched; the saved binding was preserved.")
    imported = true
    hostLog("recovery", "native source import verified", { harness: binding.provider, binding: binding.id, via: receipt.via })
  }
  const compatibility = assessExecutionContext(binding.executionContext, session.executionContext, imported, driver.runtimeOldest?.())
  if (compatibility.kind === "incompatible") {
    if (compatibility.retry) throw new NativeVerificationPendingError(compatibility.reason)
    throw new HostFailureError("resume-failed", compatibility.reason)
  }
  hostLog("recovery", "opened execution context assessed", {
    harness: binding.provider, binding: binding.id, outcome: compatibility.kind,
    missing: compatibility.kind === "unverified" ? compatibility.missing.join(",") : undefined,
    nativeExclusion: driver.nativeExclusion?.kind ?? "undeclared",
  })
}

/** The admission boundary used by catalog, reconnect and wake. Never launches. */
export async function assessProviderResume(binding: ProviderBinding, driver: ProviderLiveDriver | undefined, mako?: MakoProcesses): Promise<ResumeVerdict> {
  if (!driver || driver.provider !== binding.provider)
    return { kind: "unavailable", reason: "The saved session's provider is not available." }
  const resume = driver.resume
  if (resume.kind !== "native")
    return { kind: "unavailable", reason: `This provider can't reopen its sessions: ${resume.reason}` }
  if (!binding.nativeId || !binding.path)
    return { kind: "unavailable", reason: "The native session identity or source has not been located.", lost: true }
  if (binding.lost)
    return { kind: "unavailable", reason: "Its harness said it no longer has this session.", lost: true }
  const started = performance.now()
  try {
    const store = binding.executionContext?.store
    if (store?.kind === "located" && !await sameNativeSource(driver, binding.path, store.path, binding.nativeId))
      return { kind: "unavailable", reason: "The saved native source disagrees with its execution context." }
    const evidence = await resume.inspect(binding, mako)
    const verdict = assessResumeEvidence(binding, evidence)
    hostLog("recovery", "native session assessed", {
      harness: binding.provider, binding: binding.id, nativeId: binding.nativeId,
      outcome: verdict.kind,
      strategy: evidence.kind === "available" ? evidence.strategy : undefined,
      // Whether another program had it open couldn't be told; it goes on, as nothing was seen holding it.
      unchecked: evidence.kind === "available" ? evidence.unchecked : undefined,
      nativeExclusion: driver.nativeExclusion?.kind ?? "undeclared",
      contextRetained: binding.executionContext !== undefined,
      record: verdict.kind === "resumable" ? verdict.record : undefined,
      elapsedMs: Math.round((performance.now() - started) * 100) / 100,
    })
    return verdict
  } catch (error) {
    hostWarn("recovery", "native session evidence failed", {
      harness: binding.provider, binding: binding.id,
      error: error instanceof Error ? error.name : "unknown",
      elapsedMs: Math.round((performance.now() - started) * 100) / 100,
    })
    return { kind: "unavailable", retry: true, reason: "Native session recovery evidence could not be read. Retry after its source is available." }
  }
}
