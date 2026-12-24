import { useEffect, useState } from "react"
import { Action, Check, Eyebrow, MendLine } from "@/components/ui/kit"
import { cn } from "@/lib/utils"
import { onMakoList } from "@mako/host/contracts/mcp-reach"
import type { McpSyncTarget } from "@/lib/types"
import type { McpServerWaiting } from "@mako/host/contracts/mcp-skills-integrations"
import { mcp, useMcp } from "@/state/mcp"
import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react"
import { DesktopPermissions } from "./desktop-permissions"
import { Shimmer } from "@/components/ui/shimmer"
import { authoring, useAuthoring } from "@/state/native-authoring"
import { McpPlaces } from "./mcp-places"
import { MakoServers } from "./mcp-list"

/** Why a stdio server isn't started, and when a launch tries it again by itself. */
function waitingLine(waiting: McpServerWaiting): string {
  const at = new Date(waiting.retryAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
  return `Not started: ${waiting.reason}. It failed ${waiting.failures} launches in a row; Mako tries it again at ${at}.`
}

/** Computer use on this Mac: the grants it needs, and the driver Mako verified. Part of Settings › Integrations. */
export function ComputerUse() {
  const state = useMcp((value) => value)
  useEffect(() => {
    void mcp.load()
    // The grants are given in System Settings, beside the permission card: read them again on coming back.
    const again = () => void mcp.refreshPermissions()
    window.addEventListener("focus", again)
    return () => window.removeEventListener("focus", again)
  }, [])
  return (
    <>
      {state.permissions?.supported ? (
        <section
          aria-label="Computer use"
          className="mb-6 flex items-center justify-between gap-4 pt-4"
        >
          <div className="min-w-0">
            <h3 className="text-ui font-medium">Computer use</h3>
            <p className="mt-1 text-label text-muted-foreground">
              {state.permissions.accessibility &&
              state.permissions.screenRecording === "granted"
                ? "Mako can read the screen and interact with apps."
                : state.permissions.desktop
                  ? "This desktop needs one step from you."
                  : "Allow Mako to read the screen and interact with apps."}
            </p>
          </div>
          {state.permissions.desktop ? null : !state.permissions.accessibility ||
          state.permissions.screenRecording !== "granted" ? (
            <Action
              tone="tonal"
              onClick={() => void mcp.requestComputerPermissions()}
            >
              Allow access
            </Action>
          ) : (
            <span className="shrink-0 text-label text-muted-foreground">
              Allowed
            </span>
          )}
        </section>
      ) : null}
      {state.permissions?.desktop ? (
        <DesktopPermissions
          permissions={state.permissions.desktop}
          onAllow={() => void mcp.requestComputerPermissions()}
          onRemove={() => void mcp.revokeComputerPermissions()}
        />
      ) : null}
      {state.driver?.executable ? (
        <div className="mb-3 flex items-center gap-3 bg-raised px-2.5 py-2">
          <span className="min-w-0 flex-1">
            <span className="block text-ui text-foreground/90">
              {state.driver.version
                ? `CUA Driver ${state.driver.version}`
                : "CUA Driver"}
            </span>
            <span className="block text-label text-faint">
              {state.driver.outdated
                ? `Mako verified ${state.driver.verified}. Updating restarts local control; agents using computer tools start a new driver session on their next call.`
                : state.driver.version
                  ? `Mako verified ${state.driver.verified}.`
                  : state.driver.detail}
            </span>
          </span>
          {state.driver.outdated ? (
            <Action
              tone="tonal"
              disabled={state.updatingDriver}
              onClick={() => void mcp.updateComputerDriver()}
            >
              {state.updatingDriver ? "Updating…" : "Update driver"}
            </Action>
          ) : null}
        </div>
      ) : null}

    </>
  )
}

/**
 * The MCP servers in every agent's own settings, and the copies Mako makes of one agent's into another's: part of
 * Settings › Integrations.
 */
export function McpServers() {
  const state = useMcp((value) => value)
  const [targets, setTargets] = useState<McpSyncTarget[]>([])
  const [scope, setScope] = useState<"user" | "workspace">("user")

  const authoringViews = useAuthoring((value) => value.catalog?.views)
  const applied = useAuthoring((value) => value.applied)
  const authoringFailure = useAuthoring((value) => value.failure)
  const authoringNotice = useAuthoring((value) => value.notice)
  const mcpViews = (authoringViews ?? []).filter((view) => view.family === "mcp" && !view.absent)

  useEffect(() => {
    void mcp.load()
    void authoring.load()
  }, [])

  // A switch or removal changed an agent's file: the registry reads them again.
  useEffect(() => {
    if (applied) void mcp.load()
  }, [applied])

  const snapshot = state.snapshot
  const toggleTarget = (target: McpSyncTarget) => {
    setTargets((current) =>
      current.some((candidate) => sameTarget(candidate, target))
        ? current.filter((candidate) => !sameTarget(candidate, target))
        : [...current, target]
    )
  }

  return (
    <div>
      {state.status === "loading" && !snapshot ? (
        <p className="text-ui text-faint"><Shimmer text="Reading provider configurations…" /></p>
      ) : null}

      {snapshot ? (
        <>
          <MakoServers servers={snapshot.servers.filter(onMakoList)} busy={state.status === "syncing"} />
          <div className="flex items-center justify-between pt-2 pb-1">
            <Eyebrow className="px-0">Sync to</Eyebrow>
            <span className="flex bg-raised p-0.5 text-label">
              {(["user", "workspace"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setScope(value)
                    setTargets([])
                  }}
                  className={cn(
                    "pressable px-1.5 py-0.5",
                    scope === value
                      ? "bg-surface text-foreground"
                      : "text-faint hover:text-foreground"
                  )}
                >
                  {value === "user" ? "All projects" : "This project"}
                </button>
              ))}
            </span>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {snapshot.providers.map((provider) => {
              const target: McpSyncTarget = {
                provider: provider.id,
                account: provider.account,
                scope,
              }
              const selected = targets.some((candidate) =>
                sameTarget(candidate, target)
              )
              return (
                <label
                  key={`${provider.id}:${provider.account}`}
                  className={cn(
                    "flex items-center gap-2 bg-raised px-2.5 py-2 text-ui",
                    provider.available ? "cursor-pointer" : "opacity-50"
                  )}
                  title={provider.detail ?? provider.source}
                >
                  <Check label={provider.label} checked={selected} disabled={!provider.available} onChange={() => toggleTarget(target)} />
                  <span className="min-w-0 flex-1 truncate">
                    {provider.label}
                  </span>
                  <span className="text-label text-faint">
                    {provider.available ? provider.account : "not found"}
                  </span>
                </label>
              )
            })}
          </div>

          <Eyebrow className="px-0 pb-1">Definitions</Eyebrow>
          <div className="flex flex-col bg-raised">
            {snapshot.servers.map((server) => {
              const previews = state.previews[server.id] ?? []
              const previewsCurrent =
                previews.length === targets.length &&
                previews.every((preview) =>
                  targets.some((target) => sameTarget(preview.target, target))
                )
              const actionable = previewsCurrent
                ? previews.filter(
                    (preview) =>
                      preview.action === "add" || preview.action === "replace"
                  )
                : []
              const disabled =
                !server.portable ||
                server.availability === "unavailable" ||
                Boolean(server.conflict)
              return (
                <div
                  key={server.id}
                  className="flex gap-2.5 px-2.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    {/* What can't be copied is dimmed; where it's set stays legible, since it can still be switched. */}
                    <span className={cn("block", disabled && "opacity-60")}>
                    <span className="flex items-center gap-1.5">
                      <span className="font-mono text-ui">{server.name}</span>
                      <span className="bg-raised px-1 py-0.5 text-label text-faint">
                        {server.transport}
                      </span>
                      {server.conflict ? (
                        <span className="flex items-center gap-1 text-label text-caution">
                          <AlertTriangleIcon className="size-3" /> conflicting
                          definitions
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-label text-faint">
                      {definitionPreview(server)}
                    </span>
                    <span className="mt-1 flex flex-wrap gap-x-2 text-label text-faint">
                      {server.origins.map((origin) => (
                        <span
                          key={`${origin.provider}:${origin.account}:${origin.provenance}`}
                        >
                          {origin.provider === "mako"
                            ? "Every harness"
                            : origin.provider}
                        </span>
                      ))}
                      {server.envNames.length ? (
                        <span>env {server.envNames.join(", ")}</span>
                      ) : null}
                      {server.headerNames.length ? (
                        <span>headers {server.headerNames.join(", ")}</span>
                      ) : null}
                      {server.blockReason ? (
                        <span>{server.blockReason}</span>
                      ) : null}
                      {server.detail ? <span>{server.detail}</span> : null}
                    </span>
                    </span>
                    {server.waiting ? (
                      <span className="mt-1 flex items-center gap-1 text-label text-caution">
                        <AlertTriangleIcon className="size-3 shrink-0" />
                        {waitingLine(server.waiting)}
                      </span>
                    ) : null}
                    <McpPlaces name={server.name} views={mcpViews} />
                    {previewsCurrent && previews.length ? (
                      <span className="mt-1.5 block text-label text-muted-foreground">
                        {previews.map((preview) => preview.summary).join(" · ")}
                      </span>
                    ) : null}
                  </div>
                  <span className="flex shrink-0 items-start gap-1.5">
                    {server.waiting ? (
                      <Action onClick={() => void mcp.retry(server.name)}>Try again</Action>
                    ) : null}
                    <Action
                      tone="tonal"
                      disabled={
                        disabled ||
                        targets.length === 0 ||
                        state.status === "syncing"
                      }
                      onClick={() => void mcp.preview(server.id, targets)}
                    >
                      Preview
                    </Action>
                    {actionable.length ? (
                      <Action
                        disabled={state.status === "syncing"}
                        onClick={() => void mcp.apply(server.id)}
                      >
                        Apply {actionable.length}{" "}
                        {actionable.length === 1 ? "change" : "changes"}
                      </Action>
                    ) : null}
                  </span>
                </div>
              )
            })}
          </div>

          <div className="flex items-center gap-2 pt-3">
            <Action
              tone="tonal"
              disabled={state.status === "loading"}
              onClick={() => void mcp.load()}
            >
              <RefreshCwIcon className="size-3" />
              Refresh
            </Action>
            <span className="text-label text-faint">
              Preview is required before a write. Portable sync updates the
              provider’s config and also affects that provider outside Mako.
            </span>
          </div>
        </>
      ) : null}

      {state.failure ? <MendLine mend={state.failure} className="pt-2" /> : null}
      {authoringFailure ? <MendLine mend={authoringFailure} className="pt-2" /> : null}
      {authoringNotice ? (
        <p role="status" className="pt-2 text-label text-muted-foreground">{authoringNotice}</p>
      ) : null}
    </div>
  )
}

function sameTarget(left: McpSyncTarget, right: McpSyncTarget): boolean {
  return (
    left.provider === right.provider &&
    left.account === right.account &&
    left.scope === right.scope
  )
}

function definitionPreview(server: {
  transport: "stdio" | "http" | "sse"
  command?: string
  args?: string[]
  url?: string
}): string {
  return server.transport === "stdio"
    ? [server.command, ...(server.args ?? [])].filter(Boolean).join(" ")
    : (server.url ?? server.transport)
}
