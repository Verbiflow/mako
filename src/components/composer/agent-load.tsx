import { useEffect, useMemo, useState } from "react"
import { ChevronLeftIcon } from "lucide-react"
import { mcpTransportsFor } from "@mako/host/contracts/mcp-reach"
import type { PersonLayers } from "@mako/host/contracts/apexes"
import { agentLoad, loadChars } from "@/lib/agent-load"
import { formatTokens, workspaceName } from "@/lib/format"
import { harnessTitle } from "@/components/composer/harness-title"
import { readPersonLayers } from "@/state/apexes"
import { mcp, useMcp } from "@/state/mcp"
import { useProviders } from "@/state/providers"
import { useSession } from "@/state/session"
import { skills, useSkills } from "@/state/skills"
import { useThreads } from "@/state/threads"

/** About four characters a token, as the composer's meter counts what it can't measure. */
const tokens = (chars: number) => `~${formatTokens(Math.ceil(chars / 4))}`

/**
 * What the composer's harness loads with the next message (`agentLoad`): Mako's own words, the person's rules for this
 * folder, the skills and the MCP servers it reaches, each with its size where Mako knows it before the launch. Read on
 * open from what the composer already holds and the host's rule layers; nothing on a launch's path.
 */
export function AgentLoadPanel({ onBack }: { onBack(): void }) {
  const harness = useThreads((state) => state.composerHarness)
  const transport = useProviders((state) => state.profiles[harness]?.transport)
  const cwd = useSession((state) => state.meta?.cwd ?? "")
  const skillsSnapshot = useSkills((state) => state.snapshot)
  const serversSnapshot = useMcp((state) => state.snapshot)
  const [layers, setLayers] = useState<PersonLayers | undefined>()
  useEffect(() => {
    skills.ensure(cwd)
    mcp.ensure(cwd)
    let current = true
    void readPersonLayers(cwd || undefined).then((read) => {
      if (current) setLayers(read)
    })
    return () => {
      current = false
    }
  }, [cwd])
  const groups = useMemo(() => agentLoad({
    harness,
    transports: mcpTransportsFor(transport),
    skills: skillsSnapshot,
    servers: serversSnapshot,
    layers,
    folderName: workspaceName(cwd) || "this folder",
  }), [harness, transport, skillsSnapshot, serversSnapshot, layers, cwd])
  return (
    <div data-agent-load className="flex max-h-[min(28rem,70vh)] flex-col">
      <div className="flex items-center gap-1 px-1 pb-1.5">
        <button type="button" aria-label="Back" onClick={onBack} className="pressable flex size-7 items-center justify-center text-muted-foreground hover:bg-fill-hover hover:text-foreground">
          <ChevronLeftIcon className="size-4" />
        </button>
        <span className="min-w-0 truncate text-ui text-foreground">What {harnessTitle(harness)} loads</span>
        <span className="ml-auto shrink-0 pr-2 text-label text-faint tabular">{tokens(loadChars(groups))} tokens</span>
      </div>
      <div className="min-h-0 overflow-y-auto px-1.5 pb-1">
        {groups.map((group) => (
          <section key={group.title} data-load-group={group.title} className="pt-2 first:pt-0">
            <h3 className="px-1.5 pb-1 text-label text-faint">{group.title}</h3>
            <ul>
              {group.items.map((item) => (
                <li key={`${group.title}:${item.name}`} className="flex min-h-7 items-baseline gap-2 px-1.5 py-1 text-ui">
                  <span className="min-w-0 shrink truncate text-foreground">{item.name}</span>
                  <span className="min-w-0 flex-1 truncate text-label text-faint">{item.how}</span>
                  {item.chars === undefined ? null : <span className="shrink-0 text-label text-faint tabular">{tokens(item.chars)}</span>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
