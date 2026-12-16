import { useEffect } from "react"
import { getMako, hasBridge } from "@/lib/bridge"
import { chooseProjectIcon, projectIdentity, withProjectIcon, type GeneratedIconId, type ProjectIcon, type ProjectIconChoices } from "@/lib/project-icons"
import { readProjectSettings } from "@/state/project-settings"
import { createHook, createStore } from "@/state/store"
import { preferenceScope } from "./preference"
import { windowRoutesStore } from "@/state/window-routes"

/**
 * A project's icon (`project-icons.ts`): the one the person chose, its repository's own picture, its GitHub owner's,
 * or a generated one. The window asks the host once per folder for a logo or icon file in it (`mako:project-image`),
 * then, without one, for the project's repository (`cloud` in its settings) and that owner's picture
 * (`mako:repo-avatar`), which the host fetches from GitHub's public avatar address and keeps on disk, so it's asked of
 * GitHub once and shown offline after. Only the owner's name leaves the Mac; a failure is a generated icon, never a
 * notice. The person's choices follow the account (`rail.projectIcons`), so a phone shows the same.
 */
interface ProjectImages {
  /**
   * By folder: what was found, absent while unasked. `login` is its repository's GitHub owner whether or not that
   * owner's picture was fetched, so a project wearing its own logo still counts as one of its owner's.
   */
  byFolder: Record<string, { repository: string | null; owner: string | null; login: string | null }>
  /** The person's choices, by `projectIdentity`. */
  chosen: ProjectIconChoices
}

export const repoAvatarsStore = createStore<ProjectImages>({ byFolder: {}, chosen: {} })
const useProjectImages = createHook(repoAvatarsStore)

const asked = new Set<string>()
/** By owner, so the projects of one owner ask the host once. */
const byOwner = new Map<string, Promise<string | undefined>>()

/** The owner of `owner/name`, when it's a GitHub login: letters, digits and single hyphens, at most 39. */
export function githubOwner(repository: string | null | undefined): string | undefined {
  const owner = repository?.split("/")[0]
  return owner && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(owner) ? owner : undefined
}

async function ownerImage(owner: string): Promise<string | null> {
  let pending = byOwner.get(owner)
  if (!pending) {
    pending = getMako().repoAvatar(owner)
    byOwner.set(owner, pending)
  }
  return (await pending) ?? null
}

async function resolve(folder: string): Promise<void> {
  const [repository, login] = await Promise.all([
    getMako().projectImage(folder).then((image) => image ?? null, () => null),
    readProjectSettings(folder).then((settings) => githubOwner(settings?.cloud) ?? null, () => null),
  ])
  const owner = repository || !login ? null : await ownerImage(login).catch(() => null)
  // GitHub's logins are one owner whatever their case.
  repoAvatarsStore.set((state) => ({ ...state, byFolder: { ...state.byFolder, [folder]: { repository, owner, login: login?.toLowerCase() ?? null } } }))
}

/** Asks for `folder`'s pictures once in this window. A window that routes holds no project of its own to ask about. */
export function askRepoAvatar(folder: string): void {
  if (asked.has(folder) || !hasBridge() || windowRoutesStore.get().routes) return
  asked.add(folder)
  void resolve(folder)
}

/** What the host says the account holds (`rail.projectIcons`); none: every project wears its own or its generated one. */
export function applyProjectIcons(chosen: ProjectIconChoices | undefined): void {
  const next = chosen ?? {}
  const held = repoAvatarsStore.get().chosen
  if (JSON.stringify(held) === JSON.stringify(next)) return
  repoAvatarsStore.set((state) => ({ ...state, chosen: next }))
}

/** The person chose `id` for the project named `name` (null: back to its own picture or its generated icon). */
export function chooseProjectIconFor(name: string, id: GeneratedIconId | null): void {
  const scope = preferenceScope.get()
  const chosen = withProjectIcon(repoAvatarsStore.get().chosen, projectIdentity(name), id)
  repoAvatarsStore.set((state) => ({ ...state, chosen }))
  if (hasBridge() && scope === preferenceScope.get()) void getMako().setPreference("rail.projectIcons", chosen, scope.localScope).catch(() => {
    // A fixture desk refuses the write; the window keeps the icon it shows until the host says otherwise.
  })
}

/** The person's choice for the project named `name`, if any. */
export function useChosenProjectIcon(name: string): string | undefined {
  return useProjectImages((state) => state.chosen[projectIdentity(name)])
}

/**
 * The icon of the project in `folder`, known as `name`. Each piece is read by value, so a row repaints only when its
 * own icon changes. `folder` may be undefined where a window knows only the name (the browser's list).
 */
export function useProjectIcon(name: string, folder: string | undefined): ProjectIcon {
  useEffect(() => (folder ? askRepoAvatar(folder) : undefined), [folder])
  const identity = projectIdentity(name || folder || "")
  const chosen = useProjectImages((state) => state.chosen[identity])
  const repositoryImage = useProjectImages((state) => (folder ? state.byFolder[folder]?.repository : null))
  const owner = useProjectImages((state) => (folder ? state.byFolder[folder]?.owner : null))
  // One owner's picture on several projects tells none of them apart: only a project alone under its owner wears it,
  // counting the owner's projects that wear a logo of their own.
  const ownerShared = useProjectImages((state) => {
    const login = folder ? state.byFolder[folder]?.login : null
    if (!owner || !login) return false
    for (const other in state.byFolder) if (other !== folder && state.byFolder[other]?.login === login) return true
    return false
  })
  return chooseProjectIcon({ identity, chosen, repositoryImage, ownerImage: owner, ownerShared })
}
