import type { ProjectVariableRemove, ProjectVariableRow, ProjectVariablesView, ProjectVariableWrite } from "@mako/host/contracts/project-variables"

/**
 * A project's environment variables, for `?mock`: two of the project's, one of the person's that the project's of the
 * same name overrides, and one Thread's. Writes keep only names, as the account does; a write then reaches its running
 * Thread a second and a half later, so the quiet word after a replace shows. `variables=none` starts empty,
 * `variables=signed-out` signed out.
 */
export function mockProjectVariables() {
  const params = new URLSearchParams(globalThis.location?.search)
  const start = params.get("variables")
  const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000
  const projects = new Map<string, ProjectVariablesView>()
  const mac = { kind: "device" as const, name: "MacBook Pro" }
  const view = (folder: string): ProjectVariablesView => {
    let project = projects.get(folder)
    if (!project) {
      const rows: ProjectVariableRow[] = start === "none" ? [] : [
        { name: "DATABASE_URL", scope: "project", updatedAt: minutesAgo(60 * 50), updatedBy: mac, reach: { threads: 2, current: 2 } },
        { name: "STRIPE_SECRET_KEY", scope: "project", updatedAt: minutesAgo(12), updatedBy: { kind: "web" } },
        { name: "OPENAI_API_KEY", scope: "personal", updatedAt: minutesAgo(60 * 24 * 9), updatedBy: mac },
        { name: "STRIPE_SECRET_KEY", scope: "personal", updatedAt: minutesAgo(60 * 24 * 30), updatedBy: mac, overridden: "project" },
        { name: "FEATURE_FLAGS", scope: "thread", thread: "mock-thread", updatedAt: minutesAgo(3), updatedBy: mac, reach: { threads: 1, current: 1 } },
      ]
      project = { project: folder, repository: `https://github.com/acme/${folder.split("/").filter(Boolean).at(-1) ?? "shop"}`, state: start === "signed-out" ? "signed-out" : "ready", variables: rows, here: false }
      projects.set(folder, project)
    }
    return project
  }
  const settle = async (folder: string, change: (project: ProjectVariablesView) => ProjectVariablesView) => {
    await new Promise((resolve) => setTimeout(resolve, 350))
    const next = change(view(folder))
    projects.set(folder, next)
    return next
  }
  const same = (row: ProjectVariableRow, given: { name: string; scope: string; thread?: string }) => row.name === given.name && row.scope === given.scope && (row.thread ?? undefined) === (given.thread ?? undefined)
  return {
    projectVariables: async (folder: string) => view(folder),
    projectVariablesWrite: (folder: string, write: ProjectVariableWrite) =>
      settle(folder, (project) => {
        const held = project.variables.find((row) => same(row, write))
        const row: ProjectVariableRow = { name: write.name, scope: write.scope, updatedAt: Date.now(), updatedBy: mac }
        if (write.thread) row.thread = write.thread
        if (held?.reach) row.reach = { threads: held.reach.threads, current: 0 }
        if (row.reach) setTimeout(() => projects.set(folder, { ...view(folder), variables: view(folder).variables.map((each) => (same(each, write) ? { ...each, reach: { threads: row.reach!.threads, current: row.reach!.threads } } : each)) }), 1_500)
        return { ...project, variables: [...project.variables.filter((each) => !same(each, write)), row].sort((left, right) => left.name.localeCompare(right.name)) }
      }),
    projectVariablesRemove: (folder: string, remove: ProjectVariableRemove) => settle(folder, (project) => ({ ...project, variables: project.variables.filter((row) => !same(row, remove)) })),
    projectVariablesHere: (folder: string, on: boolean) => settle(folder, (project) => ({ ...project, here: on })),
  }
}
