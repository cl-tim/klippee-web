import { readFileSync } from "node:fs";
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const html = readFileSync("plugins/orcaslicer/klippee_plugin.html", "utf8");

function page() {
  vi.useFakeTimers();
  document.body.innerHTML = html;
  let receive: (message: unknown) => void = () => {};
  const postMessage = vi.fn();
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("Plugin page has no script");
  new Function("document", "orca", script)(document, { postMessage, onMessage: (callback: typeof receive) => { receive = callback; } });
  return { receive: (message: unknown) => receive(message), postMessage };
}

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); document.body.innerHTML = ""; });

describe("Orca plugin page recovery", () => {
  it("starts with one connection and opens a backup review before any upload", () => {
    const ui = page();
    const connect = screen.getByRole("region", { name: "Connect OrcaSlicer" });
    expect(within(connect).getByLabelText("Connection code")).toBeVisible();
    expect(screen.getByLabelText("One-use code")).not.toBeVisible();
    fireEvent.change(within(connect).getByLabelText("Connection code"), { target: { value: "example-code" } });
    fireEvent.click(within(connect).getByRole("button", { name: "Connect" }));
    expect(ui.postMessage).toHaveBeenLastCalledWith({ command: "browse_library", code: "example-code" });
    ui.receive({ command: "library_listed", origin: "https://klippee.xyz", library: { id: "", uploadsEnabled: false, profiles: [] } });
    expect(screen.getByText("Allow backups", { exact: true })).toBeVisible();
    const backup = screen.getByRole("button", { name: "Back up to Klippee" });
    expect(backup).toHaveFocus();
    fireEvent.click(backup);
    expect(ui.postMessage).toHaveBeenLastCalledWith({ command: "review_saved_library" });
    ui.receive({ command: "connected", data: { scope: "library" }, origin: "https://klippee.xyz", uploadsEnabled: true,
      profiles: [{ kind: "machine", name: "QIDI" }], selections: [
        { kind: "machine", name: "QIDI" }, { kind: "process", name: "Standard" },
      ], omittedKeys: [] });
    expect(screen.getByRole("heading", { name: "Review preset backup" })).toHaveFocus();
    expect(screen.getByText("Allow backups", { exact: true })).not.toBeVisible();
    expect(ui.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ command: "save" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm backup" }));
    expect(ui.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ command: "save" }));
  });

  it("asks for state on load and recovers a save review and edited title", () => {
    const ui = page();
    expect(ui.postMessage).toHaveBeenCalledWith({ command: "ready" });
    ui.receive({ command: "state", busy: false, title: "My QIDI setup", view: {
      command: "connected", data: { printerName: "example1" }, origin: "https://klippee.xyz",
      selections: [{ kind: "machine", name: "example1", dirty: false }, { kind: "process", name: "Gridfinity", dirty: false }], nodes: 9, omittedKeys: [],
    } });
    expect(document.getElementById("preview")?.hidden).toBe(false);
    expect((document.getElementById("title") as HTMLInputElement).value).toBe("My QIDI setup");
    expect((document.getElementById("code") as HTMLInputElement).value).toBe("");
  });

  it("resumes polling after reload during restore and stops on completion", () => {
    const ui = page();
    ui.receive({ command: "state", busy: true, progress: "Validating the backup…", title: "" });
    expect(document.getElementById("cancelOperation")?.hidden).toBe(false);
    expect((document.getElementById("restoreFile") as HTMLInputElement).disabled).toBe(true);
    vi.advanceTimersByTime(200);
    expect(ui.postMessage.mock.calls.filter(([message]) => message.command === "poll")).toHaveLength(2);
    ui.receive({ command: "restored", names: ["QIDI", "Process", "PLA"], kinds: ["machine", "process", "filament"], rollback: "local backup" });
    expect(document.getElementById("restoreResult")?.hidden).toBe(false);
    expect(document.getElementById("restoredNames")?.textContent).toContain("Filament · PLA");
    expect(document.getElementById("cancelOperation")?.hidden).toBe(true);
    vi.advanceTimersByTime(200);
    expect(ui.postMessage.mock.calls.filter(([message]) => message.command === "poll")).toHaveLength(2);
  });

  it("shows replacements and new presets before issuing an explicit restore", () => {
    const ui = page();
    ui.receive({ command: "state", busy: false, view: { command: "restore_review", ignored: [], targets: [
      { kind: "machine", name: "QIDI", replace: true },
      { kind: "filament", name: "PETG", replace: false },
    ] } });
    expect(document.getElementById("restoreSelections")?.textContent).toContain("Replace printer profile · QIDI");
    expect(document.getElementById("restoreSelections")?.textContent).toContain("Create filament · PETG");
    expect(ui.postMessage).not.toHaveBeenCalledWith({ command: "restore" });
    (document.getElementById("restore") as HTMLButtonElement).click();
    expect(ui.postMessage).toHaveBeenLastCalledWith({ command: "restore" });
  });
});
