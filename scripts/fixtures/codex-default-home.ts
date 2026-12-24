// Prints the CODEX_HOME the default Codex account launches with, under this process's own profile variables (HOME,
// or USERPROFILE on Windows): `test-codex-default-home.ts` runs it with a temporary profile.
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"

const accounts = codexAccountCapability(new AccountRoot(process.argv[2]!), new DiscoveryProcesses())
const env = await accounts.accountEnv(null, { CODEX_HOME: "/elsewhere" })
process.stdout.write(JSON.stringify(env.CODEX_HOME ?? null))
