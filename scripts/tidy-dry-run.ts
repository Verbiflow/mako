import { dryRun } from "./lib/tidy-dry-run"

const [userRoot, dataRoot, option] = process.argv.slice(2)
if (!userRoot || !dataRoot || (option && option !== "--private-list")) {
  console.error("Usage: tsx scripts/tidy-dry-run.ts USER_ROOT DATA_ROOT [--private-list]")
  process.exitCode = 2
} else {
  try {
    const { review, ...summary } = dryRun(userRoot, dataRoot, Date.now())
    console.log(JSON.stringify({ ...summary, ...(option && { review }) }, null, 2))
  } catch {
    console.error("Cannot review these checkpoints. Check the two local roots and try again when the files are stable.")
    process.exitCode = 1
  }
}
