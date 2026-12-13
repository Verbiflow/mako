import assert from "node:assert/strict"

const apple = ["MAKO_MAC_TEAM_ID", "CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY_P8", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]
const azure = ["AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "MAKO_AZURE_SIGNING_ENDPOINT", "MAKO_AZURE_SIGNING_ACCOUNT", "MAKO_AZURE_SIGNING_PROFILE"]
const certificate = ["WIN_CSC_LINK", "WIN_CSC_KEY_PASSWORD"]

/** Run before installing dependencies, then check the actual packaging environment again. Never print credentials. */
export function releaseSigning(platform, env, required = false) {
  assert.ok(platform === "mac" || platform === "windows", "Choose mac or windows")
  assert.ok(!env.MAKO_REQUIRE_SIGNING || env.MAKO_REQUIRE_SIGNING === "1", "Set MAKO_REQUIRE_SIGNING to 1 or leave it unset")
  const supplied = (names) => names.some((name) => env[name])
  function requireAll(names) {
    const missing = names.filter((name) => !env[name]?.trim())
    assert.ok(!missing.length, `Missing ${platform} release signing inputs: ${missing.join(", ")}`)
  }
  const optional = !required && !env.MAKO_REQUIRE_SIGNING
  if (platform === "mac") {
    if (optional && !supplied(apple)) return { kind: "unsigned" }
    requireAll(apple)
    assert.match(env.MAKO_MAC_TEAM_ID, /^[A-Z0-9]{10}$/, "Expected a ten-character Apple Team ID")
    return { kind: "developer-id", team: env.MAKO_MAC_TEAM_ID }
  }

  const publisher = env.MAKO_WINDOWS_PUBLISHER
  if (optional && !publisher && !supplied(azure) && !supplied(certificate)) return { kind: "unsigned" }
  assert.ok(!supplied(azure) || !supplied(certificate), "Choose one Windows signing method")
  requireAll(["MAKO_WINDOWS_PUBLISHER"])
  if (supplied(azure)) {
    requireAll(azure)
    return {
      kind: "azure-trusted-signing",
      publisher,
      win: {
        azureSignOptions: {
          publisherName: publisher,
          endpoint: env.MAKO_AZURE_SIGNING_ENDPOINT,
          codeSigningAccountName: env.MAKO_AZURE_SIGNING_ACCOUNT,
          certificateProfileName: env.MAKO_AZURE_SIGNING_PROFILE,
        },
      },
    }
  }
  assert.ok(supplied(certificate), "Windows signing needs Azure Artifact Signing or WIN_CSC_LINK and WIN_CSC_KEY_PASSWORD")
  requireAll(certificate)
  return { kind: "certificate", publisher, win: { signtoolOptions: { publisherName: publisher, signingHashAlgorithms: ["sha256"] } } }
}

if (import.meta.main) {
  const [, , platform, ...args] = process.argv
  assert.ok(!args.length || (args.length === 1 && args[0] === "--require-signed"), "Use mac or windows and optionally --require-signed")
  console.log(releaseSigning(platform, process.env, args.length > 0).kind)
}
