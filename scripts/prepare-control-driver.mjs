// Put the computer-use driver vendor/cua-driver pins in place on this Mac, for the build about to be packaged to ship
// (scripts/lib/mac-control-driver.mjs). Settings' builder runs this as its own step before packaging, with a longer
// limit than packaging's: building the driver from source takes minutes, and only when its pin moved. Packaging then
// finds it in place. Prints what packaging stamps into the app.
import { resolveLocalIdentity } from "./mac-local-signing.mjs"
import { prepareShippedDriver } from "./lib/mac-control-driver.mjs"

const identity = await resolveLocalIdentity(process.env.MAKO_LOCAL_SIGNING_IDENTITY)
console.log(JSON.stringify(await prepareShippedDriver({ project: process.cwd(), identity })))
