import { useState } from "react"
import { OutputShareStartSchema, type OutputListing } from "@mako/protocol/shares"
import type { AutomationOutput } from "@mako/host/contracts/automations"
import { Action } from "@/components/ui/kit"
import { copyShareLink, threadShares } from "@/state/thread-shares"

export function OutputShare({ output }: { output: AutomationOutput }) {
  const [open, setOpen] = useState(false)
  const [people, setPeople] = useState("")
  const [expiresAt, setExpiry] = useState("")
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [link, setLink] = useState<OutputListing>()
  const [copied, setCopied] = useState(false)
  const { series, occurrence, name, file, revision, bytes, sha256, at } = output
  if (output.state !== "kept" || !sha256 || !bytes || !revision) return null
  if (!open) return (
    <Action tone="quiet" size="xs" onClick={() => {
      setExpiry(new Date(Date.now() + 7 * 86400000).toISOString())
      setOpen(true)
    }}>Share file…</Action>
  )
  const emails = [...new Set(people.trim().toLowerCase().split(/[,\s]+/))]
  const start = OutputShareStartSchema.safeParse({
    output: { series, occurrence, name, file, revision, bytes, sha256, at },
    audience: { kind: "emails", emails }, expiresAt,
  }).data
  async function create() {
    if (!start || busy) return
    setBusy(true)
    try {
      setLink(await threadShares.shareOutput(start))
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-label="Share file" className="flex w-full min-w-0 flex-col gap-2 rounded-lg border border-border bg-raised p-3">
      <strong className="text-ui font-medium">{file} · v{revision} · {bytes.toLocaleString()} bytes</strong>
      {link ? (
        <span role="status">Link created for {link.audience.emails.join(", ")}. Stop it in Shared links.</span>
      ) : (
        <>
          <p>Only these signed-in readers can download this exact file. Check its contents before sharing. Later versions and the Thread stay private.</p>
          <label className="flex flex-col gap-1">Reader emails
            <input className="min-w-0 rounded border border-border bg-shell px-2 py-1.5 text-ui" placeholder="Separate addresses with commas" value={people} disabled={busy || failed} onChange={event => setPeople(event.target.value)} />
          </label>
          {people && !start && <span role="alert">Enter up to 50 valid email addresses.</span>}
        </>
      )}
      <p className="text-muted-foreground">Expires {new Date(expiresAt).toLocaleString()} or when this version leaves history. Readers can keep downloaded copies.</p>
      {failed && <p role="alert" className="text-caution">Couldn’t confirm creation. Check Shared links before trying again.</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Action size="xs" disabled={busy} onClick={() => {
          setOpen(false)
          setPeople("")
          setFailed(false)
          setLink(undefined)
          setCopied(false)
        }}>{link || failed ? "Done" : "Cancel"}</Action>
        {link ? (
          <Action size="xs" onClick={() => void copyShareLink(link).then(setCopied)}>{copied ? "Copied" : "Copy link"}</Action>
        ) : !failed && <Action size="xs" disabled={!start || busy} onClick={() => void create()}>{busy ? "Creating…" : "Create link for 7 days"}</Action>}
      </div>
    </section>
  )
}
