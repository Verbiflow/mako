import { useEffect, useState } from "react"
import type { DeviceMcpRow } from "@mako/host/contracts/device-mcp"
import { Action, Eyebrow, ListCard, ListCardRow, Toggle } from "@/components/ui/kit"
import { deviceMcp, useDeviceMcp } from "@/state/device-mcp"
import { useDeviceTrust } from "@/state/device-trust"

function ToolRow({ row, enabled }: { row: DeviceMcpRow; enabled: boolean }) {
  const [variable, setVariable] = useState<string[]>([])
  const busy = useDeviceMcp((state) => state.busy)
  const { id, shared, unavailable } = row
  return (
    <ListCardRow className="flex flex-col gap-2 wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-ui">{row.server} / {row.tool} <span className="text-label text-faint">· {row.host}</span></p>
          <p className="text-label text-faint"><bdi>{row.source}</bdi> · <bdi>{row.label}</bdi> <span title={row.thread}>({row.thread.slice(0, 8)})</span></p>
        </div>
        <Action size="xs" disabled={busy} onClick={() => void deviceMcp({ kind: "remove", id })}>{shared ? unavailable ? "Remove" : "Stop sharing" : "Dismiss"}</Action>
        {!shared && !unavailable && <Action size="xs" tone="solid" disabled={busy || !enabled} onClick={() => void deviceMcp({ kind: "share", id, variable })}>Share tool</Action>}
      </div>
      {unavailable && <p className="text-label text-faint">This sign-in is unavailable. Remove the entry and request the tool again after signing in.</p>}
      {row.fields.map(({ name, value, type }) => (
        <div key={name} className="flex items-center gap-2 text-label">
          <code className="flex-1">{name} = {row.variable.includes(name) ? `any ${type}` : JSON.stringify(value)}</code>
          {!shared && !unavailable && type !== "string" && <>
            <span className="text-faint">Allow any {type}</span>
            <Toggle label={`Allow any ${type} for ${name}`} disabled={busy || !enabled} on={variable.includes(name)}
              onChange={() => setVariable(!variable.includes(name) ? [...variable, name] : variable.filter((field) => field !== name))} />
          </>}
        </div>
      ))}
    </ListCardRow>
  )
}

export function DeviceMcpPanel({ on }: { on: boolean }) {
  const { rows, busy, failed } = useDeviceMcp((state) => state)
  const enforce = useDeviceTrust((state) => state.view?.mode === "enforce")
  useEffect(() => { void deviceMcp({ kind: "list" }) }, [on, enforce])
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <Eyebrow>MCP tools</Eyebrow>
        <Action size="xs" disabled={busy} onClick={() => void deviceMcp({ kind: "list" })}>Refresh</Action>
      </div>
      <p className="text-label text-faint">
        {failed ? "Refresh to check which tools are shared." : !on || !enforce ? "Sharing requires Use from elsewhere and Enforce protection."
          : "A Thread on a paired device can request a tool here. Sharing lets that Thread use this sign-in with the inputs shown until you stop sharing or sign out."}
      </p>
      {rows?.length ? <ListCard>{rows.map((row) => <ToolRow key={row.id} row={row} enabled={on && enforce} />)}</ListCard> : null}
    </div>
  )
}
