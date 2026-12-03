// Run by `test-tls-groups.ts` in each runtime under test: the group a client negotiates with loopback servers, before and
// after `preferPostQuantumTls`. Prints one line of JSON.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import tls from "node:tls"
import { z } from "zod"
import { preferPostQuantumTls } from "@mako/host/base/tls-groups"
import type { ProbeResult } from "./tls-groups-result.ts"

const ListeningSchema = z.object({ port: z.number() })
/** `getEphemeralKeyInfo` on a client: the group's name, or null before a handshake. */
const KeyInfoSchema = z.object({ name: z.string().optional() }).nullable()

const folder = process.argv[2]!
const credentials = { key: readFileSync(join(folder, "key.pem")), cert: readFileSync(join(folder, "cert.pem")) }

/** The group a fresh client connection agrees with a server offering `serverGroups`. */
function negotiated(serverGroups: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = tls.createServer({ ...credentials, ecdhCurve: serverGroups, minVersion: "TLSv1.3" }, (socket) => socket.end())
    server.listen(0, "127.0.0.1", () => {
      const { port } = ListeningSchema.parse(server.address())
      const client = tls.connect({ host: "127.0.0.1", port, servername: "localhost", ca: credentials.cert, rejectUnauthorized: true, minVersion: "TLSv1.3" }, () => {
        const info = KeyInfoSchema.parse(client.getEphemeralKeyInfo())
        client.end()
        server.close()
        resolve(info?.name ?? "unknown")
      })
      client.on("error", (error) => {
        server.close()
        reject(error)
      })
    })
  })
}

const before = await negotiated("X25519MLKEM768:X25519")
const outcome = preferPostQuantumTls()
const againOutcome = preferPostQuantumTls()
const defaultAfter = tls.DEFAULT_ECDH_CURVE
const hybrid = await negotiated("X25519MLKEM768:X25519")
const classicalOnly = await negotiated("X25519")
tls.DEFAULT_ECDH_CURVE = "P-256"
const chosenElsewhere = preferPostQuantumTls()
const result: ProbeResult = {
  version: `${process.versions.electron ? `electron ${process.versions.electron}, ` : ""}node ${process.versions.node}`,
  before, outcome, againOutcome, defaultAfter, hybrid, classicalOnly, chosenElsewhere,
}
console.log(JSON.stringify(result))
