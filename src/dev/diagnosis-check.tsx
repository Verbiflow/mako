// Explicit isolated fixture for the web client's diagnosis card; never imported by the application entry point.
import { createRoot } from "react-dom/client"
import { diagnose, type ReachInput } from "@/web-client/diagnosis"
import { DiagnosisCard } from "@/web-client/trouble"
import { applyTheme } from "@/web-client/theme"
import "../web-client/style.css"

/**
 * The diagnosis card at each stage a device can't be reached at (`diagnose`), at a phone's width: asleep, Mako
 * closed, signed out, said nothing, its network, and too old a Mako. `?theme=light` draws it light.
 */

const search = new URLSearchParams(location.search)
applyTheme(search.get("theme") === "light" ? "light" : "dark")

const now = Date.parse("2026-12-06T12:00:00Z")
const quiet = { name: "Studio", link: "failed" as const, quietSince: "2026-12-06T11:48:00Z" }
const reach = (mac: NonNullable<ReachInput["mac"]>): ReachInput => ({ now, online: true, cloud: "ok", mac })
const stages: Array<NonNullable<ReachInput["mac"]>> = [
  { ...quiet, why: "sleep" },
  { ...quiet, why: "quit" },
  { ...quiet, why: "sign-out" },
  quiet,
  { name: "Studio", link: "failed" },
  { name: "Studio", link: "ok", version: "0.1.30", behind: true },
]

createRoot(document.getElementById("root")!).render(
  <main className="flex flex-col gap-3 p-3" style={{ width: 390 }}>
    {stages.map((mac, index) => {
      const diagnosis = diagnose(reach(mac))
      return diagnosis ? <DiagnosisCard key={index} diagnosis={diagnosis} checking={false} onTryAgain={() => undefined} /> : null
    })}
  </main>,
)
