import { createRoot } from "react-dom/client"
import { OceanScene } from "@/components/ui/ocean-scene"
import appIcon from "/icons/app-icon.png?url"
import PdfDocument from "@/components/viewer/pdf-document"
import "../index.css"

// Load the actual asset consumers under both HTTP and Electron's file protocol.
createRoot(document.getElementById("root")!).render(
  <main className="relative isolate h-full p-8">
    <OceanScene animated={false} />
    {/* A public/ asset, as the app icon is wherever the window draws it. */}
    <img src={appIcon} alt="" className="size-14" />
    {location.protocol === "mako-app:" ? <PdfDocument url="mako-app://desk/__mako_file/asset/document.pdf?client=fixture" name="Protocol fixture.pdf" /> : null}
  </main>
)
