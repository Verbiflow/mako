import { HostFailureError } from "./provider-failure.js"
import { NATIVE_VERIFICATION_WAITING } from "./native-verification-message.js"
export { NATIVE_VERIFICATION_REASONS, nativeVerificationPending } from "./native-verification-message.js"

/**
 * No prompt was admitted: what Mako reopened, or the turn a crash cut, couldn't be confirmed yet. A later attempt must
 * obtain new evidence, not treat the failed read as permission. It waits as `verifying` (`delivery-retry.ts`), on short
 * steps; never a stalled start, which it isn't. Not raised because an ownership check couldn't answer: only a holder
 * seen holds a message (`inspectNativeSession`).
 */
export class NativeVerificationPendingError extends HostFailureError {
  readonly detail: string

  constructor(detail: string) {
    super("resume-failed", NATIVE_VERIFICATION_WAITING)
    this.name = "NativeVerificationPendingError"
    this.detail = detail
  }
}
