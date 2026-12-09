import { apexNamedBy } from "@mako/host/contracts/automations"

/**
 * The automation editor's Goes to and Thread choices (`automation-editor.tsx`), apart from the component so
 * `test-routing-lines.ts` reads them without a window.
 */
export interface GoesToChoice<T extends string = string> {
  value: T
  label: string
  detail: string
}

type Apex = { thread: string; handle: string; name: string; folder?: string; purpose?: string }

/** The Apexes of the automation's project, which its runs can go to, by name. */
export function projectApexes<A extends Apex>(apexes: readonly A[], project: string): A[] {
  return apexes.filter((apex) => apex.folder === project).sort((a, b) => a.name.localeCompare(b.name))
}

/** The Apex a run goes to (`apex:<ref>`), by name, else as the draft names it while it isn't here. */
export function goesToOwner(apexes: readonly Apex[], to: string): string | undefined {
  return to.startsWith("apex:") ? apexes.find((apex) => apexNamedBy(apex, to))?.name ?? to.slice(5) : undefined
}

/**
 * Who owns its runs: a Thread of its own, one of the project's Apexes, or the router's choice each run; and an Apex
 * the draft names that isn't here now, so the choice still shows what's saved.
 */
export function goesToChoices(apexes: readonly Apex[], to: string): GoesToChoice[] {
  return [
    { value: "new", label: "A Thread of its own", detail: "No Apex: each run is its own work." },
    ...apexes.map((apex) => ({ value: `apex:${apex.handle}`, label: apex.name, detail: apex.purpose ?? "An Apex of this project." })),
    { value: "route", label: "The Apex that handles each run", detail: "For events that vary, like an issue anywhere in a repository: each goes where the router says, or to a Thread of its own when it isn't sure." },
    ...(to.startsWith("apex:") && !apexes.some((apex) => `apex:${apex.handle}` === to) ? [{ value: to, label: to.slice(5), detail: "An Apex that isn't here now: its runs are Threads of their own until it's back." }] : []),
  ]
}

/** Where each run runs: for an Apex's runs, a Fin of it or its own Thread; else a new Thread or one standing Thread. */
export function threadChoices(owner: string | undefined): GoesToChoice<"new" | "standing">[] {
  return owner ? [
    { value: "new", label: `A Fin of ${owner} each run`, detail: `${owner} hears its report as any Fin's.` },
    { value: "standing", label: `${owner}'s own Thread`, detail: `Every run is a task in ${owner}'s Thread, which keeps its plan and memory.` },
  ] : [
    { value: "new", label: "A new Thread each run", detail: "Each run starts clean, its Thread named for the run." },
    { value: "standing", label: "One standing Thread", detail: "Every run is the next message in the same Thread, so it remembers the last." },
  ]
}
