import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { parse } from "yaml"

// Ask Windows to verify the chain and signature. Read the actual CN, without the fallback to an
// organization or email address that GetNameInfo(SimpleName) allows when the CN is absent.
const readSignature = `
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.Encoding]::UTF8
foreach ($file in (ConvertFrom-Json -InputObject $env:MAKO_SIGNED_FILES)) {
  $signature = Get-AuthenticodeSignature -LiteralPath $file
  if ($signature.Status -ne "Valid" -or $signature.SignatureType -ne "Authenticode" -or !$signature.TimeStamperCertificate) {
    throw "Expected a valid timestamped Authenticode signature on $file"
  }
  $names = $signature.SignerCertificate.SubjectName.EnumerateRelativeDistinguishedNames()
  $cn = @($names | Where-Object { $_.GetSingleElementType().Value -eq "2.5.4.3" })
  if ($cn.Count -ne 1) { throw "Expected one publisher on $file" }
  $cn[0].GetSingleElementValue() | ConvertTo-Json -Compress
}`

export function verifyWindowsSigning(files, publisher, feed, execute = execFileSync) {
  assert.deepEqual(parse(feed).publisherName, [publisher], "The updater must require the release publisher")
  const result = execute("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", readSignature], {
    env: { ...process.env, MAKO_SIGNED_FILES: JSON.stringify(files) },
    encoding: "utf8",
  })
  assert.deepEqual(result.trim().split(/\r?\n/).map((line) => JSON.parse(line)), files.map(() => publisher),
    "Every executable and the installer must be signed by the configured publisher")
}

// Authenticode changes the PE checksum and certificate directory and appends the certificate table.
// Keep the frozen-input comparison for every other byte of each locally built PE32+ helper.
export function verifySignedHelper(original, signed) {
  const pe = original.readUInt32LE(0x3c)
  assert.equal(original.readUInt32LE(pe), 0x4550)
  const optional = pe + 24
  assert.equal(original.readUInt16LE(optional), 0x20b)
  const checksum = optional + 64
  const directory = optional + 112 + 4 * 8
  assert.equal(original.readBigUInt64LE(directory), 0n, "Expected an unsigned helper input")
  const table = signed.readUInt32LE(directory)
  assert.equal(table, Math.ceil(original.length / 8) * 8)
  const length = signed.readUInt32LE(directory + 4)
  assert.ok(length > 0)
  assert.equal(table + length, signed.length)
  assert.ok(signed.subarray(original.length, table).every((byte) => !byte))
  original.copy(signed, checksum, checksum, checksum + 4)
  original.copy(signed, directory, directory, directory + 8)
  assert.ok(signed.subarray(0, original.length).equals(original), "Signed helper differs from the frozen build")
}
