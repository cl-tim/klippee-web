import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import page from "../../../plugins/orcaslicer/klippee_plugin.html?raw";

describe("Orca plugin library browser", () => {
  it("searches and filters profiles, reviews the chosen identity, and distinguishes individual restore instructions", () => {
    document.body.innerHTML = page;
    vi.spyOn(globalThis, "setInterval").mockReturnValue(1 as unknown as ReturnType<typeof setInterval>);
    let receive: (message: unknown) => void = () => {};
    const postMessage = vi.fn();
    const script = document.querySelector("script")!.textContent!;
    new Function("orca", script)({ postMessage, onMessage: (handler: typeof receive) => { receive = handler; } });
    receive({ command: "library_listed", origin: "https://klippee.xyz", library: { id: "import", expiresAt: "2099-01-01T00:00:00Z", profiles: [
      { id: "machine:example1 0.2mm", name: "example1 0.2mm", kind: "machine", nozzle: "0.2", parent: "QIDI base" },
      { id: "filament:Custom PETG", name: "Custom PETG", kind: "filament", parent: "PETG base" },
    ] } });
    expect(screen.getByRole("region", { name: "Klippee library" })).not.toBeVisible();
    receive({ command: "library_listed", origin: "https://klippee.xyz", library: { id: "import", expiresAt: null, profiles: [
      { id: "machine:example1 0.2mm", name: "example1 0.2mm", kind: "machine", nozzle: "0.2", parent: "QIDI base" },
      { id: "filament:Custom PETG", name: "Custom PETG", kind: "filament", parent: "PETG base" },
    ] } });
    expect(screen.getByText(/Connected to https:\/\/klippee.xyz/)).toBeVisible();
    expect(screen.getByLabelText("Connection code")).not.toBeVisible();
    fireEvent.click(screen.getByText("Other options", { selector: "summary" }));
    fireEvent.click(screen.getByRole("button", { name: "Save current setup" }));
    expect(postMessage).toHaveBeenLastCalledWith({ command: "review_saved_setup" });
    expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ command: "save" }));
    receive({ command: "error", error: "Enable uploads first" });
    fireEvent.click(screen.getByText("Restore presets", { selector: "summary" }));
    fireEvent.click(screen.getByText("Restore one preset", { selector: "summary" }));
    fireEvent.change(screen.getByLabelText("Profile type"), { target: { value: "filament" } });
    expect(screen.getByText("1 of 2 saved profiles")).toBeVisible();
    expect(screen.queryByRole("option", { name: "Printer profile: example1 0.2mm" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review selected profile" }));
    expect(postMessage).toHaveBeenLastCalledWith({ command: "review_library_profile", profileId: "filament:Custom PETG" });
    receive({ command: "restored", kinds: ["filament"], names: ["Custom PETG"], rollback: "local backup" });
    expect(screen.getByRole("heading", { name: "Restart OrcaSlicer to load your presets" })).toBeVisible();
    expect(screen.getByText("Filament · Custom PETG")).toBeVisible();
    fireEvent.input(screen.getByLabelText("Search saved profiles"), { target: { value: "missing" } });
    expect(screen.getByText("0 of 2 saved profiles")).toBeVisible();
    expect(screen.getByRole("button", { name: "Review selected profile" })).toBeDisabled();
  });
});
