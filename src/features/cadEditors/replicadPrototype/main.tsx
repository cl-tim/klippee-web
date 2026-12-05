import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { downloadBlob } from "../../../rendering";
import { OpenScadViewer } from "../../openscad/OpenScadViewer";
import "./prototype.css";

type Mode = "preview" | "inlay";
type Result = { buffer: ArrayBuffer; elapsedMs: number } | { error: string };

export function TrayPrototype() {
  const worker = useRef<Worker | null>(null);
  const [buffer, setBuffer] = useState<ArrayBuffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  function request(mode: Mode) {
    setBusy(true);
    setStatus(mode === "preview" ? "Generating preview…" : "Preparing inlay ZIP…");
    worker.current ??= new Worker(new URL("./tray.worker.ts", import.meta.url), { type: "module" });
    worker.current.onerror = (event) => {
      setStatus(event.message || "The Replicad worker failed to load.");
      setBusy(false);
    };
    worker.current.onmessage = ({ data }: MessageEvent<Result>) => {
      setBusy(false);
      if ("error" in data) {
        setStatus(data.error);
        return;
      }
      if (mode === "preview") setBuffer(data.buffer);
      else downloadBlob(new Blob([data.buffer], { type: "application/zip" }), "replicad-gridfinity-2x2.zip");
      setStatus(`${mode === "preview" ? "Preview ready" : "Inlay ZIP downloaded"} in ${Math.round(data.elapsedMs)} ms`);
    };
    worker.current.postMessage(mode);
  }

  return (
    <main>
      <h1>Gridfinity 2 × 2 tray prototype</h1>
      <p>Generate the Klippee reference tray in the browser. It measures 83.5 × 83.5 × 17.8 mm and has two engraved labels, “M2 × 3” and “Ø3.5 inserts”.</p>
      <div className="actions">
        <button disabled={busy} onClick={() => request("preview")}>Generate 3D preview</button>
        <button disabled={busy} onClick={() => request("inlay")}>Export with label inlay</button>
      </div>
      <p role="status">{status}</p>
      <div className="viewer"><OpenScadViewer buffer={buffer} label="Replicad tray preview" /></div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<TrayPrototype />);
