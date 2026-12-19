import { createHash } from "node:crypto"
import {
  backgroundKeys,
  type LifecycleAction,
  type LifecycleBackground,
  type LifecycleCommand,
  type LifecycleState,
  type LifecycleWork,
} from "../contracts/app-lifecycle.js"

interface LifecycleDependencies {
  work(): LifecycleWork[]
  /** Background processes the action would stop (`LifecycleBackground`); none by default. */
  background?(): LifecycleBackground[]
  ready(action: LifecycleAction): void
  stop(work: LifecycleWork[]): Promise<void>
  apply(action: LifecycleAction): Promise<void>
  changed(state: LifecycleState): void
  /** One line for the host's log: what a waiting operation waits for. */
  log?(message: string, fields: { for: string; confirmed: number }): void
}

/**
 * What a waiting operation waits for, each with its kind, as its log line names it: a turn (or an operation, a build,
 * a startup, with no provider), then each background process the person didn't let it stop.
 */
export function waitedFor(work: readonly LifecycleWork[], background: readonly LifecycleBackground[], stops: ReadonlySet<string>): string[] {
  const turns = work.map((item) => `${item.title} (${item.status} ${item.provider ? "turn" : "operation"})`)
  const processes = background.flatMap((item) => {
    const named = item.processes.filter((process) => !stops.has(`${item.id}\0${process.id}`)).map((process) => `${process.label} (background process of ${item.title})`)
    const unnamed = Array.from({ length: item.unnamed }, (_, index) => index).filter((index) => !stops.has(`${item.id}\0#${index}`)).length
    return unnamed ? [...named, `${unnamed} unnamed (background processes of ${item.title})`] : named
  })
  return [...turns, ...processes]
}

export class ApplicationLifecycle {
  private operation: LifecycleState["operation"] = { kind: "idle" }
  private published = ""
  private applying = false
  private readonly dependencies: LifecycleDependencies
  constructor(dependencies: LifecycleDependencies) {
    this.dependencies = dependencies
  }

  get blocked(): boolean {
    return (
      this.operation.kind === "stopping" || this.operation.kind === "applying"
    )
  }

  snapshot(): LifecycleState {
    const work = this.dependencies.work()
    const background = this.dependencies.background?.() ?? []
    const revision = createHash("sha256")
      .update(
        JSON.stringify([
          work
            .map(({ id, token, status, stoppable }) => ({
              id,
              token,
              status,
              stoppable,
            }))
            .sort((a, b) => a.id.localeCompare(b.id)),
          backgroundKeys(background).sort(),
        ])
      )
      .digest("hex")
    return { work, ...(background.length && { background }), revision, operation: this.operation }
  }

  async command(command: LifecycleCommand): Promise<LifecycleState> {
    if (this.blocked)
      throw new Error(
        "Mako is already preparing to close. No second operation was started."
      )
    if (command.kind === "cancel") {
      this.operation = { kind: "idle" }
      this.publish()
      return this.snapshot()
    }
    this.dependencies.ready(command.action)
    // What the person let it stop beside the turns: with Stop agents, everything they reviewed.
    let stops = command.kind === "wait" ? command.stops : undefined
    if (command.kind === "stop") {
      const current = this.snapshot()
      if (current.revision !== command.revision)
        throw new Error(
          "The active agents changed. Review the updated list before stopping them."
        )
      if (current.work.some((work) => !work.stoppable))
        throw new Error(
          "Mako is finishing a workspace or provider operation. Wait for it to finish before stopping agents."
        )
      stops = backgroundKeys(current.background ?? [])
      this.operation = { kind: "stopping", action: command.action }
      this.publish()
      try {
        await this.dependencies.stop(current.work)
        if (this.dependencies.work().length)
          throw new Error(
            "Some agents have not stopped yet. Mako was not closed; review their status and try again."
          )
      } catch (error) {
        this.fail(
          command.action,
          error instanceof Error
            ? error.message
            : "Mako could not stop the agents. Your history is preserved."
        )
        return this.snapshot()
      }
    }
    this.operation = { kind: "waiting", action: command.action, ...(stops?.length && { stops }) }
    this.publish()
    const waiting = this.waitingFor()
    // One line as it starts waiting, naming each thing it waits for: a wait with no end said nothing before.
    if (waiting.length)
      this.dependencies.log?.(`the ${command.action} waits`, { for: waiting.join("; "), confirmed: stops?.length ?? 0 })
    await this.tick()
    return this.snapshot()
  }

  /** What the waiting operation still waits for: every turn, and each background process the person didn't let it stop. */
  private waitingFor(): string[] {
    if (this.operation.kind !== "waiting") return []
    return waitedFor(this.dependencies.work(), this.dependencies.background?.() ?? [], new Set(this.operation.stops))
  }

  async tick(): Promise<void> {
    this.publish()
    if (
      this.applying ||
      this.operation.kind !== "waiting" ||
      this.waitingFor().length
    )
      return
    const { action } = this.operation
    this.applying = true
    this.operation = { kind: "applying", action }
    this.publish()
    try {
      this.dependencies.ready(action)
      await this.dependencies.apply(action)
    } catch (error) {
      this.fail(
        action,
        error instanceof Error
          ? error.message
          : "Mako could not complete this operation. Your history is preserved."
      )
    } finally {
      this.applying = false
    }
  }

  private fail(action: LifecycleAction, message: string): void {
    this.operation = { kind: "error", action, message }
    this.publish()
  }

  private publish(): void {
    const state = this.snapshot()
    const encoded = JSON.stringify(state)
    if (encoded === this.published) return
    this.published = encoded
    this.dependencies.changed(state)
  }
}
