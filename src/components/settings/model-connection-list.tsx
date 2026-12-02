import { useEffect, useRef, useState } from "react"
import { EllipsisIcon, PlusIcon } from "lucide-react"
import { Action, IconAction, Toggle } from "@/components/ui/kit"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import { accounts, useAccounts } from "@/state/accounts"
import { modelConnections, useModelConnections } from "@/state/model-connections"
import {
  MODEL_CONNECTION_PROVIDERS,
  type ModelConnectionProvider,
  type ModelConnectionView,
} from "@mako/host/contracts/model-connections"
import { AddConnection, ConnectionMark, MarkTile } from "./add-connection"
import { SignInCard } from "./provider-accounts"
import { localWords } from "@mako/protocol/computer-words"

const ROWS = "bg-raised"

function providerOf(id: string): ModelConnectionProvider | undefined {
  return MODEL_CONNECTION_PROVIDERS.find((provider) => provider.id === id)
}

/** An endpoint's host, as a row names it. */
function endpoint(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/**
 * Gateways and local models, under the harnesses in Agents & accounts: what a gateway's, a local server's or an
 * endpoint's row serves, and testing, turning off or removing it. A plan the person signs in to is its harness's own
 * row above, never listed again here.
 */
export function ModelConnections() {
  useHarnessIdentity()
  const snapshot = useModelConnections((state) => state.snapshot)
  const error = useModelConnections((state) => state.error)
  const signIn = useAccounts((state) => state.signIn)
  const signingIn = useAccounts((state) => state.providers.find((provider) => provider.provider === state.signIn?.harness))
  // A harness that adds accounts itself shows its sign-in on its own row above; one that doesn't, here.
  const ownRow = signingIn?.mode === "selectable" && signingIn.nativeLogin === true
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    void modelConnections.load()
    accounts.load()
  }, [])

  const kept = snapshot?.connections ?? []
  return (
    <section id="connections" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-6">
        <div>
          <h3 className="text-ui font-medium">Gateways and local models</h3>
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">
            A gateway, a local model or an endpoint is kept once and runs in every agent that takes it. Plans you
            sign in to are each agent's own, above.
          </p>
        </div>
        <Action size="xs" tone="outline" onClick={() => setAdding(true)} className="shrink-0">
          <PlusIcon />
          Add a connection
        </Action>
      </div>
      {error ? <p role="alert" className="text-label text-negative">{error}</p> : null}
      {snapshot && !snapshot.secureStorage ? (
        <p role="alert" className="text-label text-caution">Your keychain is locked, so Mako can't keep a key. Unlock it to add a gateway.</p>
      ) : null}
      {signIn && !ownRow ? <SignInCard signIn={signIn} label={signingIn?.label ?? harnessLabel(signIn.harness)} /> : null}
      <div role="list" aria-label="Connections" className={ROWS}>
        {kept.map((connection) => (
          <ConnectionRow key={connection.id} connection={connection} issue={snapshot?.issues.find((entry) => entry.id === connection.id)?.message} />
        ))}
        {snapshot && !kept.length ? (
          <div role="listitem" className="px-4 py-4 text-label leading-relaxed text-faint">
            {localWords("None yet. Paste a gateway key, or point Mako at a model running on this Mac.")}
          </div>
        ) : null}
      </div>
      {adding ? <AddConnection onClose={() => setAdding(false)} /> : null}
    </section>
  )
}

function serving(connection: ModelConnectionView): string {
  if (!connection.serves.length) return "Off"
  return connection.serves
    .map((serve) => `Serves ${harnessLabel(serve.harness)}: ${serve.models} ${serve.models === 1 ? "model" : "models"}`)
    .join(" · ")
}

function ConnectionRow({ connection, issue }: { connection: ModelConnectionView; issue?: string }) {
  const busy = useModelConnections((state) => state.busy)
  const test = useModelConnections((state) => state.tests[connection.id])
  const [removing, setRemoving] = useState(false)
  const confirming = useRef(false)
  const provider = providerOf(connection.provider)
  const working = busy === connection.id
  return (
    <div role="listitem" className="flex flex-col">
      <div className="flex items-center gap-3 py-2.5 pr-2.5 pl-4">
        <MarkTile><ConnectionMark provider={provider} /></MarkTile>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-ui font-medium">{connection.name}</span>
          <span className="block truncate text-label text-faint" title={connection.baseUrl}>
            {`${serving(connection)} · ${endpoint(connection.baseUrl)}`}
          </span>
        </span>
        <Action size="xs" disabled={Boolean(busy)} onClick={() => void modelConnections.test(connection.id)} className="font-normal text-faint">
          {working && !removing ? "Testing…" : "Test"}
        </Action>
        <Toggle
          label={connection.enabled ? `Turn off ${connection.name}` : `Turn on ${connection.name}`}
          on={connection.enabled}
          disabled={Boolean(busy)}
          onChange={() => void modelConnections.setEnabled(connection.id, !connection.enabled)}
        />
        <Menu modal={false}>
          <MenuTrigger asChild>
            <IconAction size="xs" label={`${connection.name} options`}>
              <EllipsisIcon />
            </IconAction>
          </MenuTrigger>
          <MenuContent
            align="end"
            className="min-w-44"
            onCloseAutoFocus={(event) => {
              if (!confirming.current) return
              confirming.current = false
              event.preventDefault()
            }}
          >
            <MenuItem
              className="text-negative"
              onSelect={() => {
                confirming.current = true
                setRemoving(true)
              }}
            >
              Remove connection
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {issue ? <p className="pb-2.5 pl-14 text-label text-caution">{issue}</p> : null}
      {test ? (
        <div role="status" className="flex items-center gap-2 pr-2.5 pb-2.5 pl-14 text-label">
          <span className={"error" in test ? "flex-1 text-negative" : "flex-1 text-muted-foreground"}>
            {"error" in test
              ? test.error
              : test.result.missing.length
                ? `Reachable: it lists ${test.result.listed} models. ${test.result.missing.length === 1 ? `${test.result.missing[0]} is` : `${test.result.missing.length} models you kept are`} no longer listed.`
                : `Reachable: it lists ${test.result.listed} models, every one you kept among them.`}
          </span>
          <Action size="xs" onClick={() => modelConnections.dismissTest(connection.id)}>Dismiss</Action>
        </div>
      ) : null}
      {removing ? (
        <div className="flex flex-wrap items-center gap-2 pr-2.5 pb-2.5 pl-14 text-label text-muted-foreground">
          <span className="flex-1">
            {connection.credential ? localWords("Remove this connection and its key from this Mac?") : "Remove this connection?"}
          </span>
          <Action size="xs" autoFocus onClick={() => setRemoving(false)}>Keep</Action>
          <Action
            size="xs"
            tone="danger"
            disabled={Boolean(busy)}
            onClick={() => void modelConnections.remove(connection.id).then(() => setRemoving(false))}
          >
            Remove
          </Action>
        </div>
      ) : null}
    </div>
  )
}
