import type { VariableListing, VariableScope } from "@mako/protocol/variables"

/**
 * A project's environment variables as Settings shows them (`@mako/protocol/variables`): names, scopes, who wrote each
 * and when, and how many running Threads hold the newest value. A value goes up once, written or replaced, and is
 * never shown, answered or read back by anything here.
 */
export { VARIABLE_SCOPES, VARIABLE_VALUE_MAX, variableNameProblem, variableValueProblem, variablesInEffect, type VariableListing, type VariablePut, type VariableScope } from "@mako/protocol/variables"

/** One variable as the table lists it. `overridden`: a narrower one of its name wins for this project's Threads. */
export type ProjectVariableRow = VariableListing & { overridden?: "thread" | "project" }

/**
 * Where a project's variables stand: `ready`, read from the account; `signed-out` and `no-cloud`, this Mac can't keep
 * any for now; `no-repository`, the project has no GitHub repository its Threads are known by, so only the person's
 * own variables apply; `unavailable`, the account doesn't keep them yet.
 */
export type ProjectVariablesState = "ready" | "signed-out" | "no-cloud" | "no-repository" | "unavailable"

/** An Environment form can only change the account, device and repository it opened on. */
export type ProjectVariableTarget = { account: string; device: string; repository: string | null }

/** The sign-in that opened a variable request. */
export type ProjectVariableOwner = Pick<ProjectVariableTarget, "account" | "device">

export type ProjectVariablesView = {
  target?: ProjectVariableTarget
  /** The project's main checkout. */
  project: string
  repository: string | null
  state: ProjectVariablesState
  variables: ProjectVariableRow[]
  /** This Mac gives the project's and the person's variables to its own Threads of the project. */
  here: boolean
  /** Devices the person enabled for this repository. Missing when the account did not say. */
  devices?: string[]
  /** Why the account couldn't be read just now, if it couldn't. */
  problem?: string
}

/** A variable written from Settings: its value goes to the account and nowhere else. */
export type ProjectVariableWrite = { name: string; scope: VariableScope; value: string; thread?: string }
export type ProjectVariableRemove = { name: string; scope: VariableScope; thread?: string }
