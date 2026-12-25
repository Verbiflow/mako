/**
 * The variables that sign a harness or model provider in, or say where its model is: each harness's own declaration
 * (`runsAs.accountVariables`: its variables, and those of the clouds and model providers it can use), and any API key,
 * token, secret or password. A run kept off the person's accounts (a sealed home, a scratch home, a packaged app with a
 * home of its own) takes none of them from this shell: one left in would sign its harness or host in as the person.
 * Read from the harnesses themselves, so a harness or provider added there is left behind by every script.
 */
import { declarations } from "./harness-seal.mjs"

const SECRET = /(?:API_KEY|_TOKEN|_SECRET|PASSWORD|CREDENTIALS)$/i

/** Whether `name` signs something in or says where a model is: each harness's `accountVariables`, as the seal reads them. */
export function isAccountVariable(name) {
  return SECRET.test(name) || declarations().accountPatterns.some((pattern) => pattern.test(name))
}

/** `env` without any of them. */
export function withoutAccounts(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !isAccountVariable(name)))
}
