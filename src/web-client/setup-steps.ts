import { z } from "zod"
import type { InstallWay } from "./install"
import type { PushStanding } from "./push"

/** What a step of Finish setting up is: its words, whether it's done, and what a tap on it does while it isn't. */
export interface SetupStep {
  id: "mac" | "thread" | "home" | "notify"
  title: string
  done: boolean
  act?: () => void
}

/** What this browser knows of each step. */
export interface SetupFacts {
  /** A Mac heard from, or a Thread one of the account's devices runs. */
  mac: boolean
  threads: number
  /** Opened from the Home Screen. */
  home: boolean
  way: InstallWay
  /** This browser's notifications; unknown until read. */
  push: PushStanding | undefined
}

/** What a step's tap does. */
export interface SetupActs {
  onNew: () => void
  onSettings: () => void
  install: () => void
  offerInstall: () => void
  enablePush: () => void
}

/**
 * The steps that are real from a phone, each read from what this browser knows: a Mac heard from, a Thread to follow,
 * Mako on the Home Screen (where the browser can put it there), and notifications on (where the browser has them).
 */
export function setupSteps(facts: SetupFacts, acts: SetupActs): SetupStep[] {
  const steps: SetupStep[] = [
    { id: "mac", title: "Connect your Mac", done: facts.mac },
    { id: "thread", title: "Start a Thread", done: facts.threads > 0, act: acts.onNew },
  ]
  if (facts.home || facts.way !== "none") steps.push({ id: "home", title: "Add Mako to your Home Screen", done: facts.home, act: facts.way === "prompt" ? acts.install : acts.offerInstall })
  const push = facts.push
  if (push !== undefined && push !== "unsupported")
    steps.push({ id: "notify", title: "Turn on notifications", done: push === "on", act: push === "off" ? acts.enablePush : push === "install" ? acts.offerInstall : acts.onSettings })
  return steps
}

const SetupCardSchema = z.object({ dismissed: z.boolean() })
const keyOf = (account: string) => `mako:web:setup-card:${account}`

/** Whether the person put the card away on this device, for this account. */
export function setupCardDismissed(account: string): boolean {
  try {
    return SetupCardSchema.safeParse(JSON.parse(localStorage.getItem(keyOf(account)) ?? "null")).data?.dismissed === true
  } catch {
    return false
  }
}

/** Keeps the card put away on this device, for this account, across a reload. */
export function dismissSetupCard(account: string): void {
  try {
    localStorage.setItem(keyOf(account), JSON.stringify({ dismissed: true } satisfies z.infer<typeof SetupCardSchema>))
  } catch {
    // Storage full: put away for this visit.
  }
}
