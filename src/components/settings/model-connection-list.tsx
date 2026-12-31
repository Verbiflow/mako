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
import { connectionLine, connectionTestWords, removeQuestion } from "@/lib/model-connection-rows"
import { ConnectedModels } from "./connected-models"

const ROWS = "bg-raised"

function providerOf(id: string): ModelConnectionProvider | undefined {
  return MODEL_CONNECTION_PROVIDERS.find((provider) => provider.id === id)
}

/**
 * Gateways and local models, under the harnesses in Accounts: what a gateway's, a local server's or an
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
  const ownRow = signingIn?.mode === "selectable" && (signingIn.nativeLogin === true || Boolean(signIn?.kind))
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    void modelConnections.load()
    accounts.load()
  }, [])

  const kept = snapshot?.connections ?? []
  return (
    <section id="connections" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui font-medium">Gateways and local models</h3>
        <Action size="xs" tone="tonal" onClick={() => setAdding(true)} className="shrink-0">
          <PlusIcon />
          Add a connection
        </Action>
      </div>
      <p className="text-label leading-relaxed text-muted-foreground">
        Connections and keys stay on this device. Compatible agents can use the models you select here.
        Manage plan sign-ins under each agent above.
      </p>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-label text-negative">
          <span className="wrap-anywhere">{error}</span>
          <Action size="xs" onClick={() => void modelConnections.load()}>Try again</Action>
        </div>
      ) : null}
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
            No connections yet. Add a gateway, a local server or a custom endpoint.
          </div>
        ) : null}
      </div>
      {adding ? <AddConnection onClose={() => setAdding(false)} /> : null}
    </section>
  )
}

function ConnectionRow({ connection, issue }: { connection: ModelConnectionView; issue?: string }) {
  const busy = useModelConnections((state) => state.busy)
  const test = useModelConnections((state) => state.tests[connection.id])
  const [testing, setTesting] = useState(false)
  const [removing, setRemoving] = useState(false)
  const confirming = useRef(false)
  const provider = providerOf(connection.provider)
  return (
    <div role="listitem" className="flex flex-col">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5 pr-2.5 pl-4">
        <MarkTile><ConnectionMark provider={provider} /></MarkTile>
        <div className="min-w-0 flex-1 basis-44 wrap-anywhere">
          <p className="text-ui font-medium">{connection.name}</p>
          <p className="text-label text-muted-foreground">{connectionLine(connection, harnessLabel)}</p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ConnectedModels connection={connection} />
          <Action
            size="xs"
            disabled={Boolean(busy)}
            onClick={() => {
              setTesting(true)
              void modelConnections.test(connection.id).finally(() => setTesting(false))
            }}
            className="font-normal text-muted-foreground"
          >
            {testing ? "Testing…" : "Test"}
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
      </div>
      {issue ? <p className="pb-2.5 pl-14 text-label text-caution">{issue}</p> : null}
      {test ? (
        <div role="status" className="flex items-center gap-2 pr-2.5 pb-2.5 pl-14 text-label">
          <span className={"error" in test ? "flex-1 text-negative" : "flex-1 text-muted-foreground"}>
            {connectionTestWords(test)}
          </span>
          <Action size="xs" onClick={() => modelConnections.dismissTest(connection.id)}>Dismiss</Action>
        </div>
      ) : null}
      {removing ? (
        <div className="flex flex-wrap items-center gap-2 pr-2.5 pb-2.5 pl-14 text-label text-muted-foreground">
          <span className="flex-1">
            {removeQuestion(connection)}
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
