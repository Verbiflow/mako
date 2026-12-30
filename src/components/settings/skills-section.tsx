import { cn } from "@/lib/utils"
import { useEffect, useMemo, useState } from "react"
import { RefreshCwIcon } from "lucide-react"
import { FIELD, Action, MendLine } from "@/components/ui/kit"
import { skillColumns, skillMatrixRows } from "@/lib/skill-matrix"
import { skills, useSkills } from "@/state/skills"
import { SkillMatrix } from "./skill-matrix"
import { Shimmer } from "@/components/ui/shimmer"

export function SkillsSection() {
  const snapshot = useSkills((state) => state.snapshot)
  const status = useSkills((state) => state.status)
  const failure = useSkills((state) => state.failure)
  const [query, setQuery] = useState("")

  useEffect(() => {
    void skills.load()
  }, [])

  const columns = useMemo(
    () => (snapshot ? skillColumns(snapshot.providers) : []),
    [snapshot]
  )
  const rows = useMemo(
    () => (snapshot ? skillMatrixRows(snapshot, columns, query) : []),
    [snapshot, columns, query]
  )
  const handedOnly = rows.filter((row) =>
    row.cells.get("agents")?.state !== "absent" && row.installed === 1
  ).length

  return (
    <div id="skills" className="@container/skills">
      <h3 className="text-ui font-medium">Installed skills</h3>
      <p className="pt-1 pb-3 text-label leading-relaxed text-muted-foreground">
        Copies on this device come from <code className="font-mono">.agents/skills</code>, provider folders and this project.
        Install a copy for a provider to use it outside Mako. You’ll see a preview before anything changes.
      </p>

      {status === "loading" && !snapshot ? (
        <p className="text-ui text-faint"><Shimmer text="Reading skill roots…" /></p>
      ) : null}

      {snapshot ? (
        <>
          <div className="mb-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 @xl/skills:grid-cols-[12rem_1fr_auto]">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter skills"
              aria-label="Filter skills"
              className={cn(FIELD, "h-7 min-w-0 w-full px-2 text-label")}
            />
            <span className="col-span-full row-start-2 text-label text-faint @xl/skills:col-auto @xl/skills:row-auto">
              {snapshot.skills.length === 1
                ? "1 skill"
                : `${snapshot.skills.length} skills`}
              {handedOnly > 0
                ? ` · ${handedOnly} only in the universal folder`
                : ""}
            </span>
            <Action
              tone="tonal"
              size="xs"
              disabled={status === "loading"}
              onClick={() => void skills.load()}
            >
              <RefreshCwIcon className="size-3" />
              Refresh
            </Action>
          </div>

          {rows.length > 0 ? (
            <SkillMatrix rows={rows} columns={columns} />
          ) : (
            <p className="bg-raised px-3 py-8 text-center text-ui text-faint">
              {snapshot.skills.length === 0
                ? "No Agent Skills were found in the universal, provider, or project folders."
                : "No skills match this filter."}
            </p>
          )}

          <p className="pt-3 text-label text-faint">
            A filled dot is a copy the provider loads itself; an outline is a
            provider that is handed the skill when a message mentions it; a
            caution dot is a copy that differs from the listed one. Open a
            dot to install, replace, or remove.
          </p>
        </>
      ) : null}

      {failure ? <MendLine mend={failure} className="pt-2" /> : null}
    </div>
  )
}
