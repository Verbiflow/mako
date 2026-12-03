// mako-device-key: this Mac's device signing key, held in the Secure Enclave.
//
// The key never leaves the enclave. A device key is hybrid: a P-256 half and an ML-DSA-65 half, each its own enclave
// key. Everything is standard base64, and every answer one line of JSON:
//
// - `create`: a P-256 key; prints its public key (SPKI DER) and its handle, an encrypted blob only this Mac's enclave
//   can use. `sign` reads {"blob","data"} on stdin and prints the ECDSA P-256 SHA-256 signature of `data`, raw r||s.
// - `create-mldsa`: an ML-DSA-65 key (macOS 26 and later); prints its public key (raw, FIPS 204's encoding) and its
//   handle. `sign-mldsa` reads {"blob","data","context"} and prints the ML-DSA-65 signature of `data` under `context`.
//   On an older macOS, or built with an SDK before it, both exit 3 and the host holds that half as a software key.
// - `available`: whether there's an enclave, and whether it holds ML-DSA keys.
//
// With no enclave, every command exits 2.
import CryptoKit
import Foundation

func say(_ object: [String: String], code: Int32 = 0) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: object)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
  exit(code)
}

/// What a signing command reads on stdin: base64 fields by name.
func asked(_ names: [String]) -> [Data] {
  let input = FileHandle.standardInput.readDataToEndOfFile()
  guard let object = (try? JSONSerialization.jsonObject(with: input)) as? [String: String] else {
    say(["error": "expected {\(names.joined(separator: ", "))}"], code: 65)
  }
  return names.map { name in
    guard let value = object[name].flatMap({ Data(base64Encoded: $0) }) else {
      say(["error": "expected {\(names.joined(separator: ", "))}"], code: 65)
    }
    return value
  }
}

let noMlDsa = "this Secure Enclave holds no ML-DSA keys: that takes macOS 26"

/// Whether this build and this Mac hold ML-DSA-65 keys in the enclave.
func mlDsaAvailable() -> Bool {
  #if compiler(>=6.2)
    if #available(macOS 26.0, *) { return true }
  #endif
  return false
}

func createMlDsa() throws -> Never {
  #if compiler(>=6.2)
    if #available(macOS 26.0, *) {
      let key = try SecureEnclave.MLDSA65.PrivateKey()
      say(["mldsa": key.publicKey.rawRepresentation.base64EncodedString(), "blob": key.dataRepresentation.base64EncodedString()])
    }
  #endif
  say(["error": noMlDsa], code: 3)
}

func signMlDsa() throws -> Never {
  #if compiler(>=6.2)
    if #available(macOS 26.0, *) {
      let parts = asked(["blob", "data", "context"])
      let key = try SecureEnclave.MLDSA65.PrivateKey(dataRepresentation: parts[0])
      let signature = try key.signature(for: parts[1], context: parts[2])
      say(["sig": signature.base64EncodedString(), "mldsa": key.publicKey.rawRepresentation.base64EncodedString()])
    }
  #endif
  say(["error": noMlDsa], code: 3)
}

let arguments = CommandLine.arguments
guard arguments.count == 2 else { say(["error": "usage: mako-device-key create|sign|create-mldsa|sign-mldsa|available"], code: 64) }
guard SecureEnclave.isAvailable else { say(["error": "no Secure Enclave"], code: 2) }

do {
  switch arguments[1] {
  case "available":
    say(["available": "true", "mldsa": mlDsaAvailable() ? "true" : "false"])
  case "create":
    let key = try SecureEnclave.P256.Signing.PrivateKey()
    say(["spki": key.publicKey.derRepresentation.base64EncodedString(), "blob": key.dataRepresentation.base64EncodedString()])
  case "sign":
    let parts = asked(["blob", "data"])
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: parts[0])
    let signature = try key.signature(for: parts[1])
    say(["sig": signature.rawRepresentation.base64EncodedString(), "spki": key.publicKey.derRepresentation.base64EncodedString()])
  case "create-mldsa":
    try createMlDsa()
  case "sign-mldsa":
    try signMlDsa()
  default:
    say(["error": "unknown command"], code: 64)
  }
} catch {
  say(["error": "\(error)"], code: 1)
}
