import { parentPort, workerData } from "node:worker_threads"
import { z } from "zod"
import { journalTurns } from "./journal-turns.js"

/** Reads each journal's newest prompts and final replies off the host's thread (`journalWords`). */
const { paths } = z.object({ paths: z.array(z.string()) }).parse(workerData)
parentPort?.postMessage(paths.map(path => journalTurns(path) ?? null))
