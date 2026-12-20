import { useState, type FormEvent } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { Action, Eyebrow, Field, IconAction, Segmented, SettingRow, Toggle } from "@/components/ui/kit"
import { setPref, usePrefs } from "@/state/prefs"
import type { McpListServer, McpServerRecord } from "@/lib/types"
import { mcp } from "@/state/mcp"
import { signInServer, signOutServer } from "@/state/mcp-list-sign-ins"

/**
 * Mako's own MCP servers: added here once, every harness Mako starts gets them, and no harness's file is written. A
 * server's secrets are typed here and kept in Mako's secret store: no harness is handed one. Part of Settings ›
 * Integrations › MCP servers.
 */
export function MakoServers({ servers, busy }: { servers: McpServerRecord[]; busy: boolean }) {
  const [adding, setAdding] = useState(false)
  const addServers = usePrefs((state) => state.agentsAddServers)
  return (
    <section aria-label="Mako's servers" className="pt-2 pb-4">
      <SettingRow title="Agents may add servers" description="Off: a server an agent adds, changes or removes here, for this project or for you, waits in the Inbox for your approval. A Thread's own never asks, and a run of removals always waits for you.">
        <Toggle label="Agents may add servers" on={addServers} onChange={() => setPref("agentsAddServers", !addServers)} />
      </SettingRow>
      <div className="flex items-center justify-between pb-1">
        <Eyebrow className="px-0">Every harness</Eyebrow>
        {adding ? null : (
          <Action tone="tonal" disabled={busy} onClick={() => setAdding(true)}>
            <PlusIcon className="size-3" />
            Add server
          </Action>
        )}
      </div>
      {servers.length || adding ? (
        <div className="flex flex-col bg-raised">
          {servers.map((server) => <MakoServerRow key={server.id} server={server} busy={busy} />)}
          {adding ? <AddServer busy={busy} onDone={() => setAdding(false)} /> : null}
        </div>
      ) : (
        <p className="text-label text-faint">A server added here reaches every agent Mako starts, without touching their own settings.</p>
      )}
    </section>
  )
}

function MakoServerRow({ server, busy }: { server: McpServerRecord; busy: boolean }) {
  const listed = listServer(server)
  const secrets = [...server.envNames, ...server.headerNames]
  return (
    <div className="px-2.5 py-2">
      <div className="flex items-center gap-2.5">
        <span className="min-w-0 flex-1">
          <span className="block font-mono text-ui">{server.name}</span>
          <span className="block truncate font-mono text-label text-faint">
            {server.transport === "stdio" ? [server.command, ...(server.args ?? [])].join(" ") : server.url}
          </span>
        </span>
        {listed ? (
          <>
            <IconAction label={listed.everyDevice ? `Remove ${server.name} from every device` : `Remove ${server.name}`} size="xs" disabled={busy} onClick={() => void mcp.changeList({ action: "remove", name: server.name })}>
              <Trash2Icon />
            </IconAction>
            <Toggle label={`${listed.enabled ? "Turn off" : "Turn on"} ${server.name}`} on={listed.enabled} disabled={busy} onChange={() => void mcp.changeList({ action: "enable", name: server.name, enabled: !listed.enabled })} />
          </>
        ) : null}
      </div>
      {secrets.filter((secret) => !(server.signIn && secret === "Authorization")).map((secret) => <SecretLine key={secret} server={server.name} secret={secret} saved={!server.missing?.includes(secret)} busy={busy} />)}
      {server.signIn ? <SignInLine server={server.name} signedIn={server.signIn === "signed-in"} busy={busy} /> : null}
      {listed?.shared !== undefined ? <SharedLine server={server.name} shared={listed.shared} busy={busy} /> : null}
    </div>
  )
}

/** One secret a server needs: typed once, kept by Mako, never shown again; a saved one can be replaced or forgotten. */
function SecretLine({ server, secret, saved, busy }: { server: string; secret: string; saved: boolean; busy: boolean }) {
  const [editing, setEditing] = useState(!saved)
  const [value, setValue] = useState("")
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (value && (await mcp.changeList({ action: "secret", name: server, secret, value }))) {
      setValue("")
      setEditing(false)
    }
  }
  return (
    <form className="mt-1.5 flex items-center gap-2" onSubmit={(event) => void save(event)}>
      <span className="w-40 shrink-0 truncate font-mono text-label text-muted-foreground">{secret}</span>
      {editing ? (
        <>
          <Field type="password" autoComplete="off" spellCheck={false} aria-label={`${secret} for ${server}`} placeholder="Value" value={value} onChange={(event) => setValue(event.target.value)} className="min-w-0 flex-1 font-mono" />
          <Action type="submit" tone="tonal" disabled={busy || !value}>Save</Action>
        </>
      ) : (
        <>
          <span className="flex-1 text-label text-faint">Saved</span>
          <Action disabled={busy} onClick={() => setEditing(true)}>Replace</Action>
        </>
      )}
    </form>
  )
}

/**
 * A server Mako starts: one process on this device for every Thread, or one for each agent session. On by default for a
 * server of every Thread; off for a project's, which starts in a Thread's checkout and may expect a single client.
 */
function SharedLine({ server, shared, busy }: { server: string; shared: boolean; busy: boolean }) {
  return (
    <div data-mcp-shared={server} className="mt-1.5 flex items-center gap-2">
      <span className="min-w-0 flex-1">
        <span className="block text-label text-muted-foreground">One copy for every Thread</span>
        <span className="block text-label text-faint">{shared ? "One process on this device serves every agent." : "Each agent session starts its own."}</span>
      </span>
      <Toggle label={`One copy of ${server} for every Thread`} on={shared} disabled={busy} onChange={() => void mcp.changeList({ action: "share", name: server, shared: !shared })} />
    </div>
  )
}

/** The list's own entry for a record: its switches are the list's origin. `shared` only for a server Mako starts. */
function listServer(server: McpServerRecord): { enabled: boolean; everyDevice: boolean; shared?: boolean } | undefined {
  const origin = server.origins.find((each) => each.provider === "mako")
  return origin ? { enabled: origin.enabled !== false, everyDevice: origin.everyDevice === true, ...(origin.shared !== undefined && { shared: origin.shared }) } : undefined
}

type Kind = "command" | "url"

function AddServer({ busy, onDone }: { busy: boolean; onDone: () => void }) {
  const [name, setName] = useState("")
  const [kind, setKind] = useState<Kind>("command")
  const [target, setTarget] = useState("")
  const [secrets, setSecrets] = useState("")
  const server = draftServer(name.trim(), kind, target.trim(), secrets)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (server && (await mcp.changeList({ action: "put", server }))) onDone()
  }
  return (
    <form className="flex flex-col gap-2 px-2.5 py-2.5" onSubmit={(event) => void submit(event)}>
      <div className="flex items-center gap-2">
        <Field aria-label="Name" placeholder="name" value={name} onChange={(event) => setName(event.target.value)} className="w-40 font-mono" autoFocus />
        <Segmented<Kind> label="How it starts" value={kind} onChange={setKind} options={[{ value: "command", label: "Command" }, { value: "url", label: "URL" }]} />
      </div>
      <Field
        aria-label={kind === "command" ? "Command" : "URL"}
        placeholder={kind === "command" ? "npx -y @scope/server --flag" : "https://example.com/mcp"}
        value={target}
        onChange={(event) => setTarget(event.target.value)}
        className="font-mono"
      />
      <Field
        aria-label={kind === "command" ? "Environment variables it needs" : "Headers it needs"}
        placeholder={kind === "command" ? "Secrets it reads, by name: API_KEY" : "Headers it sends, by name: Authorization"}
        value={secrets}
        onChange={(event) => setSecrets(event.target.value)}
        className="font-mono"
      />
      <div className="flex items-center justify-end gap-1.5">
        <Action tone="ghost" onClick={onDone}>Cancel</Action>
        <Action type="submit" tone="solid" disabled={busy || !server}>Add</Action>
      </div>
    </form>
  )
}

/** What the form says as a server, or undefined while it isn't one yet. Secrets are named, by commas or spaces. */
function draftServer(name: string, kind: Kind, target: string, secretNames: string): McpListServer | undefined {
  if (!name || !target) return undefined
  const secrets = secretNames.split(/[\s,]+/).filter(Boolean)
  if (kind === "url") return { name, enabled: true, secrets, transport: "http", url: target }
  const [command, ...args] = commandWords(target)
  return command ? { name, enabled: true, secrets, transport: "stdio", command, args } : undefined
}

/** A command line's words: split on spaces, a quoted run kept whole without its quotes. */
function commandWords(line: string): string[] {
  const words: string[] = []
  for (const match of line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) words.push(match[1] ?? match[2] ?? match[3]!)
  return words
}

/** A server that signs in with OAuth: Sign in opens the person's browser; Sign out forgets the token here, then revokes it. */
function SignInLine({ server, signedIn, busy }: { server: string; signedIn: boolean; busy: boolean }) {
  const [working, setWorking] = useState(false)
  const act = async () => {
    setWorking(true)
    await (signedIn ? signOutServer(server) : signInServer(server))
    setWorking(false)
  }
  return (
    <div data-mcp-sign-in={server} className="mt-1.5 flex items-center gap-2">
      <span className="w-40 shrink-0 truncate text-label text-muted-foreground">{signedIn ? "Signed in" : "Needs you to sign in"}</span>
      <Action tone="tonal" disabled={busy || working} onClick={() => void act()}>{working && !signedIn ? "Waiting for the browser…" : signedIn ? "Sign out" : "Sign in"}</Action>
    </div>
  )
}
