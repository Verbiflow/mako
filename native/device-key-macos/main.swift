// mako-device-key: this Mac's device signing key, held in the Secure Enclave.
//
// The key never leaves the enclave: `create` makes one and prints its public key (SPKI DER) and its handle, an
// encrypted blob only this Mac's enclave can use; `sign` reads {"blob","data"} as JSON on stdin and prints the
// ECDSA P-256 SHA-256 signature of `data`, raw r||s. Everything is standard base64. With no enclave, `create` exits 2.
import CryptoKit
import Foundation

func say(_ object: [String: String], code: Int32 = 0) -> Never {
  let data = try! JSONSerialization.data(withJSONObject: object)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
  exit(code)
}

let arguments = CommandLine.arguments
guard arguments.count == 2 else { say(["error": "usage: mako-device-key create|sign|available"], code: 64) }
guard SecureEnclave.isAvailable else { say(["error": "no Secure Enclave"], code: 2) }

do {
  switch arguments[1] {
  case "available":
    say(["available": "true"])
  case "create":
    let key = try SecureEnclave.P256.Signing.PrivateKey()
    say(["spki": key.publicKey.derRepresentation.base64EncodedString(), "blob": key.dataRepresentation.base64EncodedString()])
  case "sign":
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let asked = try JSONSerialization.jsonObject(with: input) as? [String: String],
      let blob = asked["blob"].flatMap({ Data(base64Encoded: $0) }),
      let data = asked["data"].flatMap({ Data(base64Encoded: $0) })
    else { say(["error": "expected {blob, data}"], code: 65) }
    let key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
    let signature = try key.signature(for: data)
    say(["sig": signature.rawRepresentation.base64EncodedString(), "spki": key.publicKey.derRepresentation.base64EncodedString()])
  default:
    say(["error": "unknown command"], code: 64)
  }
} catch {
  say(["error": "\(error)"], code: 1)
}
