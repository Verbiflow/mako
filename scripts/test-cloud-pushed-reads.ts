import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RecipeAuthority, RecipeChanges } from "@mako/protocol/recipes"
import type { ProviderAccountCapability } from "@mako/host/harnesses/account-capability"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { CloudSignInSync, type CloudSignInStore } from "@mako/host/harnesses/cloud-sign-ins"
import { ProviderRegistry } from "@mako/host/harnesses/registry"
import { RecipeAccounts } from "@mako/host/workspaces/thread-recipe"

/**
 * What a device reads of the account's sign-ins and recipes over an hour, counted: from a cloud that says each change
 * on the account's stream, once at the start and once per change; from one that doesn't, at every check, as before.
 * The Fin limits' count is in `test-cloud-account.ts`, which has the cloud they're read from.
 */
const root = await mkdtemp(join(tmpdir(), "mako-pushed-reads-"))
const CHANGES = 3

/**
 * The sign-ins' minute check, run sixty times (an hour of them), the cloud changing them `CHANGES` times along the way
 * and saying so (`sign-ins-changed`), and saying once more a revision this Mac already read. Returns the lists read.
 */
async function signInsHour(says: boolean, name: string): Promise<number> {
  let lists = 0
  let revision = 1
  const store: CloudSignInStore = {
    blocked: async () => undefined,
    list: async () => {
      lists += 1
      return { signIns: [], kept: [], ...(says && { revision }) }
    },
    put: async () => {},
    remove: async () => {},
    share: async () => assert.fail("nothing to share"),
    pull: async () => null,
    refresh: async () => null,
    disconnect: async () => {},
    join: async () => null,
    takeKey: async () => null,
    putAccount: async () => assert.fail("no machine asks for an account"),
    removeAccount: async () => {},
  }
  const registry = new ProviderRegistry<ProviderAccountCapability>()
  let checks = 0
  let sync: CloudSignInSync | undefined
  const done = new Promise<void>((resolve) => {
    sync = new CloudSignInSync({
      accounts: new HarnessAccounts(registry, new AccountRoot(join(root, name, ".mako"))),
      capabilities: registry,
      store,
      dataRoot: join(root, name),
      checkMs: 5,
      onChange: () => {
        checks += 1
        if (checks % 15 === 0 && checks < 60) {
          revision += 1
          sync?.heard(revision)
        }
        if (checks === 50) sync?.heard(revision)
        if (checks === 60) resolve()
      },
    })
  })
  // The sync's timer doesn't hold a process open; this does, while it runs.
  const open = setInterval(() => {}, 1_000)
  sync!.start()
  await done
  sync!.stop()
  clearInterval(open)
  return lists
}

const polled = await signInsHour(false, "polled")
const pushed = await signInsHour(true, "pushed")
console.log(`sign-ins over an hour of minute checks, ${CHANGES} changes: ${polled} reads polled, ${pushed} pushed`)
assert.ok(polled >= 60, "a cloud that says nothing of its changes is read at every check, as before")
assert.equal(pushed, 1 + CHANGES, "a cloud that says its changes is read once at the start and once per change, never for a revision already read")

/**
 * A project's recipe read every 45 seconds for an hour (what reads a Thread's environment asks), the account changing
 * it `CHANGES` times and saying so, and saying once of another project. Returns the authority's change reads.
 */
async function recipesHour(says: boolean, name: string): Promise<number> {
  let now = Date.UTC(2026, 10, 29, 12)
  const realNow = Date.now
  Date.now = () => now
  try {
    let reads = 0
    let change = 0
    const repository = "https://github.com/acme/app"
    const authority: RecipeAuthority = {
      id: `https://gateway.test/v1/recipes?repository=${repository}`,
      changes: async (after): Promise<RecipeChanges> => {
        reads += 1
        return { change: Math.max(after, change), published: null, versions: [], more: false, ...(says && { pushed: true as const }) }
      },
      save: async () => assert.fail("no save"),
      publish: async () => assert.fail("no publish"),
      prove: async () => assert.fail("no proof"),
      adopt: async () => ({ adopted: false }),
    }
    const accounts = new RecipeAccounts(async () => authority)
    const file = join(root, name, "recipe.json")
    for (let tick = 0; tick < 80; tick += 1) {
      if (tick && tick % 20 === 0) {
        change += 1
        // Said as the writer names it: a machine's link may spell its repository with `.git`, a slash, another case.
        accounts.heard(tick === 40 ? "https://github.com/acme/app.git/" : "https://github.com/ACME/app")
      }
      if (tick === 30) accounts.heard("https://github.com/acme/other")
      await accounts.forRead(file, "/checkout")
      now += 45_000
    }
    return reads
  } finally {
    Date.now = realNow
  }
}

const recipesPolled = await recipesHour(false, "recipes-polled")
const recipesPushed = await recipesHour(true, "recipes-pushed")
console.log(`recipes read every 45 s for an hour, ${CHANGES} changes: ${recipesPolled} reads polled, ${recipesPushed} pushed`)
// The first sync asks from the start twice: whether the account keeps any versions, then what changed.
assert.equal(recipesPolled, 81, "an authority that says nothing of its changes is asked at every read, as before")
assert.equal(recipesPushed, 2 + CHANGES, "one that says its changes is asked at the first read and once per change to its project, not another's")

await rm(root, { recursive: true, force: true })
console.log("pushed reads ok")
