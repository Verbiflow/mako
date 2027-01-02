// Explicit isolated fixture for the phone's Settings › Usage; never imported by the application entry point.
import { createRoot } from "react-dom/client"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UsageFrame, UsageScreen, type UsageRead } from "@/web-client/usage-settings"
import { applyTheme } from "@/web-client/theme"
import { phoneUsageAnswer } from "./phone-usage-fixture"
import "../web-client/style.css"

/**
 * The phone's Settings › Usage screen (`UsageFrame` around `UsageScreen`) from what the account holds with every Mac asleep: two places' digests,
 * with recent device observations and an older machine digest whose spend remains.
 * `?theme=light` the light theme, `?mode=spend` spend without login reports, `?mode=none` an account nothing has reported to, `?mode=fail` a read that failed.
 */

const search = new URLSearchParams(location.search)
applyTheme(search.get("theme") === "light" ? "light" : "dark")
const now = Date.now()
const access = Symbol()
const mode = search.get("mode")
const read: UsageRead = mode === "fail"
  ? { kind: "failed", why: "The account couldn't be reached." }
  : mode === "none"
    ? { kind: "read", answer: { places: [] }, at: now, access }
    : { kind: "read", answer: phoneUsageAnswer(now, mode === "spend"), at: now, access }

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <div className="flex h-dvh flex-col" data-phone-usage>
      <UsageFrame onBack={() => undefined}>
        <UsageScreen access={access} read={read} />
      </UsageFrame>
    </div>
  </TooltipProvider>
)
