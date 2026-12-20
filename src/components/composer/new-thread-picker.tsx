import { useEffect, useMemo, useState } from "react"
import { CLOUD_PLACE, choosable, HERE_PLACE, placeList } from "@mako/host/contracts/run-places"
import { setUpLine, unclonableLine, type FolderSource } from "@mako/host/contracts/place-checkout"
import { localWords } from "@mako/protocol/computer-words"
import { deviceEvidence, placeCounts } from "@/lib/device-places"
import { useRailAcp } from "@/state/acp-state"
import { availableProject, identityOwners, type ProjectDevice } from "@/state/synced-project"
import { DeviceHarnessLine } from "./device-harness-picker"
import { ProjectCheckout } from "./project-checkout"
import { useAcp } from "@/state/acp"
import { cloudAccount, useCloudAccount } from "@/state/cloud-account"
import { CLOUD_WHERE } from "@/state/cloud-moves"
import { chooseRunPlace, folderPlaces, runPlaceKey } from "@/state/place-choice"
import { useRunPlace } from "@/state/run-place"
import { shallowEqual } from "@/state/store"
import { usePlaceFixes } from "./place-fixes"
import { PlacePicker, type PlaceRow } from "./place-picker"

/**
 * When the person last worked on each other device, by its name, from the conversations this window lists of it: a
 * line per device, so the picker wakes only when one of them changes.
 */
function usedElsewhere(conversations: Iterable<{ kind: string; elsewhere?: string | undefined; promptedAt?: number | undefined; movedAt?: number | undefined }>): string {
  const used = new Map<string, number>()
  for (const conversation of conversations) {
    if (conversation.kind !== "live" || !conversation.elsewhere || conversation.elsewhere === CLOUD_WHERE) continue
    const at = Math.max(conversation.promptedAt ?? 0, conversation.movedAt ?? 0)
    used.set(conversation.elsewhere, Math.max(used.get(conversation.elsewhere) ?? 0, at))
  }
  return [...used].map(([name, at]) => `${name}\t${at}`).join("\n")
}

/**
 * The place picker for a new Thread in `folder` (`PlacePicker`): this Mac first, the account's other devices that run
 * Threads (online ones first, then the most recently used), then the cloud when the account has it, each read by the
 * rules every client reads (`placeList`). A device asleep, off or behind on Mako is listed and can't be chosen, its
 * line saying why and its row offering what brings it back (`usePlaceFixes`). An online device with its own folder of
 * the project, as its listed Threads say (`identityOwners`), offers that folder; one without offers to find or clone
 * the project's repositories there (`setUpLine`), or, where one has no remote it can clone, says so and can't be
 * chosen (`unclonableLine`), never in words that read as the device being away. `away`: why no cloud machine can
 * clone the folder, said on the cloud's row, which then can't be chosen. `blocked`: the composer's harness doesn't run in the cloud, said on its row and, once it's chosen, beside
 * it with the switch that fixes it.
 */
export function NewThreadPicker({ folder, cloud, away, blocked }: { folder: string | undefined; cloud: boolean; away?: string | undefined; blocked?: string | undefined }) {
  const project = useRunPlace(place => place.project)
  const key = useRunPlace(runPlaceKey)
  const chosen = project && !project.local && key === HERE_PLACE ? undefined : key
  const account = useCloudAccount((state) => (state.account?.state.status === "signed-in" ? state.account.state : undefined))
  const devices = useCloudAccount((state) => state.devices)
  const counts = useAcp((state) => placeCounts(Object.values(state.conversations)), shallowEqual)
  const usedLines = useAcp((state) => usedElsewhere(Object.values(state.conversations)))
  const fixes = usePlaceFixes()
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  // What another device would clone of the folder, and its project's identity: undefined until they're read.
  const [read, setRead] = useState<{ folder: string; source: FolderSource; identity: string | undefined }>()
  useEffect(() => {
    if (!folder) return
    let current = true
    void folderPlaces(folder).then((found) => current && found && setRead({ folder, ...found }))
    return () => {
      current = false
    }
  }, [folder, open])
  const places = useMemo(() => {
    const current = devices?.current ?? account?.device.id
    const list = devices?.list ?? (account ? [account.device] : [])
    const evidence = deviceEvidence(counts, list, current ?? "", account?.connection === "connected")
    const usedByName = new Map(usedLines ? usedLines.split("\n").map((line) => [line.slice(0, line.indexOf("\t")), Number(line.slice(line.indexOf("\t") + 1))] as const) : [])
    const used = new Map(list.map((device) => [device.id, usedByName.get(device.name) ?? 0]))
    return placeList({ devices: list, current, hereName: localWords("This Mac"), quiet: evidence.quiet, why: evidence.why, heard: evidence.heard, used, cloud, now })
  }, [devices, account, counts, usedLines, cloud, now])
  const source = read && read.folder === folder ? read.source : undefined
  const identity = read && read.folder === folder ? read.identity : undefined
  // Each other device's own folder of this folder's project, for a folder of this device's (a listed project names its own).
  const ownedLine = useRailAcp((state) => !project && identity ? JSON.stringify(identityOwners(identity, state, account)) : "")
  const owned = useMemo((): ProjectDevice[] => ownedLine ? JSON.parse(ownedLine) : [], [ownedLine])
  const owners = project?.devices ?? (owned.length ? owned : undefined)
  // The chosen device's own folder goes with the choice (`runPlaceStore.owner`), kept as its listing changes.
  const storedOwner = useRunPlace((place) => JSON.stringify(place.owner ?? null))
  const ownedChoice = project ? undefined : owned.find((each) => each.source.device === chosen)
  useEffect(() => {
    if (!project && chosen && chosen !== HERE_PLACE && chosen !== CLOUD_PLACE && storedOwner !== JSON.stringify(ownedChoice ?? null)) chooseRunPlace(chosen, ownedChoice)
  }, [project, chosen, storedOwner, ownedChoice])
  const available = useRailAcp(state => owners?.map(choice => availableProject(choice, state, account)), shallowEqual)
  const listed = owners?.map((choice, index): PlaceRow => ({
    key: choice.source.device, name: choice.name, mark: places.find((place) => place.key === choice.source.device)?.mark ?? "device", disabled: !available?.[index],
    line: available?.[index] ? choice.folder : "Offline or project changed. Reopen when connected.",
  })) ?? []
  const choice = owners?.find(place => place.source.device === chosen)
  const selected = listed.find(row => row.key === chosen)
  const rows = places.filter(place => folder || (project?.local && place.kind === "here")).map((place): PlaceRow => {
    if (place.kind === "here") return { key: place.key, name: place.name, mark: place.mark }
    if (place.kind === "cloud") return { key: place.key, name: place.name, mark: place.mark, line: away ?? blocked ?? "On a machine of Mako's, in a clone of its GitHub repository", disabled: away !== undefined }
    // Online without the project: what a start there clones, or why it can't.
    const unclonable = !place.stop && source ? unclonableLine(place.name, source) : undefined
    if (unclonable) return { key: place.key, name: place.name, mark: place.mark, line: unclonable, disabled: true }
    if (!place.stop && source?.kind === "project") return { key: place.key, name: place.name, mark: place.mark, line: setUpLine(source) }
    return { key: place.key, name: place.name, mark: place.mark, ...fixes(place, now), disabled: !choosable(place) }
  })
  // A device's own folder of the project replaces its row; one listed for a project that's away says so.
  for (const owner of listed) {
    const index = rows.findIndex(row => row.key === owner.key)
    if (index < 0) rows.push(owner)
    else rows[index] = owner
  }
  const picked = places.find((place) => place.key === chosen)
  const pickedRow = rows.find((row) => row.key === chosen)
  // A saved project draft cannot silently switch to a different computer.
  const missing = project && chosen && chosen !== HERE_PLACE && chosen !== CLOUD_PLACE && !pickedRow
  const fallsBack = !project && folder && !selected && devices !== undefined && chosen !== HERE_PLACE && chosen !== CLOUD_PLACE && (!pickedRow || pickedRow.disabled === true)
  useEffect(() => {
    if (fallsBack) chooseRunPlace(HERE_PLACE)
  }, [fallsBack])
  const shown = picked && !fallsBack ? picked : folder && !selected && !missing ? places.find((place) => place.kind === "here") : undefined
  const inCloud = shown?.kind === "cloud"
  const onDevice = shown?.kind === "device" ? shown : undefined
  const title = missing ? "Choose an available device" : selected ? selected.disabled ? "Reconnect the device or choose another place" : `Runs on ${selected.name} in ${choice?.folder}`
    : !chosen ? "Choose a device before sending" : inCloud
    ? blocked ?? "Runs in the cloud, in a clone of this project's GitHub repository"
    : onDevice
      ? source?.kind === "project" ? `Runs on ${onDevice.name}, in its folder of this project, cloned there if it has none` : `Runs on ${onDevice.name}, in its checkout of this project`
      : localWords("Runs on this Mac")
  return (
    <>
      <PlacePicker
        title="Where it runs"
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) return
          setNow(Date.now())
          if (folder) void cloudAccount.loadDevices()
        }}
        chip={{
          name: missing ? "Device unavailable" : selected ? selected.name + (selected.disabled ? " · Unavailable" : "") : chosen ? shown?.name ?? localWords("This Mac") : "Choose device",
          mark: shown?.mark ?? "device",
          title,
          label: `${title}. Choose where it runs`,
          data: {
            "data-run-place": inCloud ? "cloud" : selected || onDevice ? "device" : chosen ? "local" : "unselected",
            "data-run-place-device": selected?.key ?? onDevice?.deviceId,
            "data-run-place-blocked": inCloud && blocked ? "" : undefined,
          },
        }}
        rows={rows}
        footer={project && !project.local && <ProjectCheckout key={JSON.stringify([project.tab, chosen])} choice={selected?.disabled ? undefined : choice ?? (!chosen && owners?.length === 1 && available?.[0] ? owners[0] : undefined)} />}
        chosen={selected?.key ?? shown?.key}
        onChoose={(key) => {
          setOpen(false)
          if (key !== chosen) chooseRunPlace(key, project ? undefined : owned.find((each) => each.source.device === key))
        }}
      />
      {selected ? !selected.disabled && <DeviceHarnessLine device={selected.key} projectOnly />
        : onDevice && <DeviceHarnessLine device={onDevice.deviceId} />}
    </>
  )
}
