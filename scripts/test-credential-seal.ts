/**
 * The launch guard's seal (`scripts/lib/harness-seal.mjs`): a test's process tree runs in a home of its own, and each
 * harness's sign-in variables follow that home, so a harness it starts, however it's started, finds no account of the
 * person's. Stand-ins only: nothing here runs a harness or reads the person's home, keychain or harness folders.
 */
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { SEAL_FILE, sealDeclarations } from "./generate-harness-seal.ts"
import { HARNESS_FOLDERS } from "./lib/sealed-profile.ts"

// The declarations the seal reads are each harness's own, and current.
{
  assert.equal(readFileSync(SEAL_FILE, "utf8"), `${JSON.stringify(sealDeclarations(), null, 2)}\n`, "harness-seal.json is current: npm run generate:host-inputs")
  const { noAccount } = sealDeclarations()
  assert.deepEqual(noAccount.find(({ variable }) => variable === "CLAUDE_SECURESTORAGE_CONFIG_DIR"), { variable: "CLAUDE_SECURESTORAGE_CONFIG_DIR", kind: "home", from: "CLAUDE_CONFIG_DIR", inHome: [".claude"] }, "Claude's sign-in scope follows its config folder first")
  for (const name of ["CURSOR_CONFIG_DIR", "CURSOR_DATA_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_SQLITE_HOME", "CLOUDSDK_CONFIG"]) assert.ok(HARNESS_FOLDERS.includes(name), `${name} is a harness folder a sandbox must keep inside itself`)
  console.log(`The seal reads ${sealDeclarations().folders.length} folders and ${noAccount.length} other variables from the harnesses' own declarations`)
}
