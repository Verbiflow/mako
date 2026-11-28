import { useEffect, useState } from "react"
import { ListCard, SettingRow } from "@/components/ui/kit"
import { SearchSelect } from "@/components/ui/search-select"
import { desktop } from "@/state/desktop"
import type { ExternalEditor } from "@/lib/types"
import { setPref, usePrefs } from "@/state/prefs"
import { localWords } from "@mako/protocol/computer-words"

export function EditorSection() {
  const selected = usePrefs((prefs) => prefs.externalEditor)
  const [editors, setEditors] = useState<ExternalEditor[]>([])

  useEffect(() => {
    void desktop.externalEditors().then(setEditors).catch(() => setEditors([]))
  }, [])

  return (
    <ListCard>
      <SettingRow
        title="Open files with"
        description={`${editors.length > 0 ? `${editors.length} editors found. ` : ""}Only for files Mako opens; macOS keeps its own choice for every file type.`}
      >
        <SearchSelect
          value={selected ?? "auto"}
          label="External editor"
          searchPlaceholder="Search editors"
          className="w-52"
          options={[
            {
              value: "auto",
              label: "Auto-detect",
              detail: "Zed, Cursor, then VS Code",
            },
            ...editors.map((editor) => ({
              value: editor.id,
              label: editor.label,
              detail: localWords("Installed on this Mac"),
            })),
          ]}
          onChange={(next) =>
            setPref("externalEditor", next === "auto" ? undefined : next)
          }
        />
      </SettingRow>
    </ListCard>
  )
}
