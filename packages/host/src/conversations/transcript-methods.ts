import type { MethodTable } from "../base/methods.js"
import { GATEWAY_CLIENT, hostClient } from "../base/host-client.js"
import type { TranscriptDocument } from "../contracts/transcript-document.js"
import { transcriptDocument, type TranscriptDocumentDeps } from "./transcript-document.js"

/**
 * A Session's transcript for the transcript tab, read again whenever the tab asks. Another device asks only for a
 * conversation's (`{kind: "live"}`), through the gateway: a record's path is this Mac's windows' alone to name.
 */
export function declareTranscriptMethods(methods: MethodTable, deps: TranscriptDocumentDeps) {
  methods.handle("mako:transcript-document", (source, depth): Promise<TranscriptDocument> => {
    if (source.kind === "file" && hostClient().startsWith(GATEWAY_CLIENT)) return Promise.reject(new Error("Another device reads a conversation's transcript, never a record's by its path"))
    return transcriptDocument(deps, source, depth)
  })
}
