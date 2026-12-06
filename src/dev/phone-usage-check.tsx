// Explicit isolated fixture for the phone's Settings › Usage; never imported by the application entry point.
import { createRoot } from "react-dom/client"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UsageScreen, type UsageRead } from "@/web-client/usage-settings"
import { applyTheme } from "@/web-client/theme"
import { phoneUsageAnswer } from "./phone-usage-fixture"
import "../web-client/style.css"

/**
 * The phone's Settings › Usage (`UsageScreen`) from what the account holds with every Mac asleep: two places' digests,
 * three Claude accounts (one held out by its spent weekly, one read an hour ago), two Codex accounts and a Cursor one.
 * `?theme=light` the light theme, `?mode=none` an account nothing has reported to, `?mode=fail` a read that failed.
 */

const search = new URLSearchParams(location.search)
applyTheme(search.get("theme") === "light" ? "light" : "dark")
const now = Date.now()
const mode = search.get("mode")
const read: UsageRead = mode === "fail"
  ? { kind: "failed", why: "The account couldn't be reached." }
  : mode === "none"
    ? { kind: "none", at: now }
    : { kind: "read", answer: phoneUsageAnswer(now), at: now }

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <div className="flex min-h-dvh flex-col bg-shell">
      <header className="web-bar flex shrink-0 items-center px-5">
        <h1 className="flex-1 text-ui font-semibold">Settings</h1>
      </header>
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-7 px-4 pt-3 pb-10" data-phone-usage>
        <UsageScreen read={read} />
      </div>
    </div>
  </TooltipProvider>
)
