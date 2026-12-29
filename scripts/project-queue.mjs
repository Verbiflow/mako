import { readFile } from "node:fs/promises"
import { Git } from "@mako/git"
import { provisionProjectQueue, submitProjectChange } from "@mako/host/git/project-worker"

// An offline operator command. The desktop, agents and project recipes have no provisioning method.
const [action, target, source, input, ...extra] = process.argv.slice(2)
if (!target || !source || !input || extra.length || !["provision", "submit"].includes(action))
  throw new Error("Use provision <profile> <source> <grant.json> or submit <authority> <source> <commit>.")
const git = new Git()
try {
  if (action === "provision") {
    console.log(await provisionProjectQueue(git, target, source, await readFile(input, "utf8")))
  } else {
    await submitProjectChange(git, target, source, input)
    console.log("Request stored. Check the project queue for its receipt.")
  }
} finally {
  await git.close()
}
