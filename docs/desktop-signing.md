# Signing a desktop release

A version tag runs the two release workflows independently. With no signing
inputs, each still builds an unsigned release with automatic updates disabled.
A Team ID or publisher name alone requires signing on that platform. Set
`MAKO_REQUIRE_SIGNING` to `1` in the protected GitHub `release` environment
to require both platforms to sign even if every credential disappears. Leave
it unset while intentionally shipping unsigned builds. Branch and pull request
checks get no release credentials.

## Enroll and configure

Keep credentials in the protected environment, restricted to reviewed `v*`
tags with approval. Use single-line base64 for certificate exports. Never put
the private material in a checkout, a command line, a log or the test environment.

### Mac

1. Enroll in the [Apple Developer Program](https://developer.apple.com/programs/enroll/).
   Have the account holder issue a [Developer ID Application certificate](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/).
   Export it with its private key as a password-protected PKCS#12 file.
2. Set the variable `MAC_TEAM_ID` to the ten-character Team ID from the Apple
   membership. Store the export and password as secrets `MAC_CERT_P12` and
   `MAC_CERT_PASSWORD`.
3. Create an App Store Connect team API key authorized for
   [notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).
   Store the original multiline key as `APPLE_API_KEY_P8` and its key and issuer
   IDs as `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`, all as secrets.

### Windows

Set the variable `WINDOWS_PUBLISHER_NAME` to the exact certificate subject
common name (CN). The installer, application, helpers and updater must agree.
Configure exactly one of these methods.

- For [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
  use an eligible Azure subscription and Entra tenant. Register Microsoft.CodeSigning,
  create an account, complete public identity validation and create a Public Trust
  certificate profile. Assign the release service principal the
  [Artifact Signing Certificate Profile Signer role](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles)
  scoped to that profile. Set variables `WINDOWS_TRUSTED_SIGNING_ENDPOINT`
  (regional endpoint), `WINDOWS_TRUSTED_SIGNING_ACCOUNT` and
  `WINDOWS_TRUSTED_SIGNING_PROFILE`. Set secrets `WINDOWS_AZURE_TENANT_ID`,
  `WINDOWS_AZURE_CLIENT_ID` and `WINDOWS_AZURE_CLIENT_SECRET`.
- For an existing trusted code signing certificate whose issuer allows export,
  store its password-protected PKCS#12 export and password as secrets
  `WINDOWS_CERT_P12` and `WINDOWS_CERT_PASSWORD`. A hardware-bound private
  key cannot be supplied through this path.

## Before approving a release

1. Check the reviewed revision, certificate and API credential expiry, expected
   team and publisher, and the environment's tag and approval restrictions.
   Run `node scripts/test-release-signing.mjs` without credentials.
2. To check input completeness without building, signing or publishing, run
   the following in a protected environment with the process variables mapped
   as in the workflows' **Check signing inputs** steps. These commands print
   only the method on success. They cannot establish credential validity or trust.

   ```sh
   node scripts/release-signing.mjs mac --require-signed
   node scripts/release-signing.mjs windows --require-signed
   ```

3. For a signed release confirm `MAKO_REQUIRE_SIGNING=1` before tagging.
   A tag run can publish. Mac creates the GitHub release and Windows adds its
   installer separately. One platform's success does not establish the other's.
4. Check both runs at that revision. Mac requires the expected Developer ID
   and Gatekeeper assessment for the DMG and each copy of the app, the same
   signed code in the DMG and updater ZIP, valid stapled tickets, and final
   update hashes. Windows requires valid timestamped Authenticode signatures
   from the expected publisher and the same updater publisher before the
   installer smoke test and attestation. Verify the published checksums and
   test a clean download and update on each OS before announcing availability.
5. If a signing or publishing step is interrupted, check the provider's
   submission history and the release assets for that revision before deciding
   how to recover. Never clear the requirement to make a failed release pass.
