import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountStorageProvider } from "../../app/contexts/AccountStorageContext";
import { runPythonCad, runScad } from "../cad/browserCad";
import { downloadBlob } from "../../rendering";
import { OpenScadView } from "./OpenScadView";
import { renderWithUi } from "../../test/uiTestUtils";

vi.mock("./OpenScadViewer", () => ({
  OpenScadViewer: () => <div aria-label="Mock CAD preview" />,
}));

vi.mock("../cad/browserCad", () => ({ runPythonCad: vi.fn(), runScad: vi.fn() }));
vi.mock("../../rendering", () => ({ downloadBlob: vi.fn() }));

async function renderOpenScadView() {
  const result = renderWithUi(
    <AccountStorageProvider userId={null}>
      <OpenScadView />
    </AccountStorageProvider>,
  );
  await screen.findByLabelText("CAD source panel");
  return result;
}

describe("OpenSCAD workspace panels", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.mocked(runScad).mockReset().mockResolvedValue({ buffer: new ArrayBuffer(100), duration: 42 });
  });

  it("starts with equal thirds and exposes keyboard-resizable dividers", async () => {
    await renderOpenScadView();

    const workspace = screen.getByLabelText("CAD source panel").parentElement;
    const sourceDivider = screen.getByRole("separator", { name: "Resize source and preview panels" });

    expect(workspace).toHaveStyle({
      "--openscad-parameters-ratio": "1fr",
      "--openscad-source-ratio": "1fr",
      "--openscad-viewer-ratio": "1fr",
    });
    expect(sourceDivider).toHaveAttribute("aria-valuenow", "33");

    fireEvent.keyDown(sourceDivider, { key: "ArrowRight" });
    expect(sourceDivider).toHaveAttribute("aria-valuenow", "37");
    expect(workspace).not.toHaveStyle({ "--openscad-source-ratio": "1fr" });

    await waitFor(() => {
      expect(localStorage.getItem("klippee.openscad.panel-layout.v1")).not.toBe("[1,1,1]");
    });

    fireEvent.keyDown(sourceDivider, { key: "Home" });
    expect(sourceDivider).toHaveAttribute("aria-valuenow", "33");
    expect(workspace).toHaveStyle({
      "--openscad-parameters-ratio": "1fr",
      "--openscad-source-ratio": "1fr",
      "--openscad-viewer-ratio": "1fr",
    });
    expect(screen.getByRole("combobox", { name: "Entry file" })).toHaveValue("model.scad");
    expect(screen.queryByText("Starter template")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /quality/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Fine" })).not.toBeInTheDocument();
  });

  it("shows local storage and BOSL2 guidance in the source help", async () => {
    await renderOpenScadView();
    await userEvent.click(screen.getByRole("button", { name: /Help for Source/i }));
    expect(await screen.findByText(/autosaved only in this browser/i)).toBeVisible();
    expect(screen.getByText("include <BOSL2/std.scad>")).toBeVisible();
  });

  it("loads a URL through Klippee and uses the imported Customizer values for export", async () => {
    const url = "https://github.com/example/parts";
    const source = "// Outside width in millimetres.\nwidth = 24;\ncube(width);";
    const fetchImport = vi.fn().mockResolvedValue(Response.json({
      files: [{ name: "part.scad", source }], mainFile: "part.scad",
    }));
    vi.stubGlobal("fetch", fetchImport);
    await renderOpenScadView();
    await userEvent.click(screen.getByRole("button", { name: "Load OpenSCAD from URL" }));
    await userEvent.click(screen.getByRole("button", { name: "Help for SCAD or GitHub URL" }));
    expect(await screen.findByText(/public GitHub repository, folder, or file URL/i)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    fireEvent.change(screen.getByRole("textbox", { name: "SCAD or GitHub URL" }), { target: { value: url } });
    await userEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(fetchImport).toHaveBeenCalledWith("/api/cad/import-scad", expect.objectContaining({
      method: "POST", body: JSON.stringify({ url }),
    }));
    const parameters = within(screen.getByLabelText("Customizer parameters panel"));
    const width = await parameters.findByLabelText("Width");
    expect(width).toHaveDisplayValue("24");
    await userEvent.click(parameters.getByRole("button", { name: "Help for Width" }));
    expect(await screen.findByText("Outside width in millimetres.")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    fireEvent.change(width, { target: { value: "32" } });
    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));
    expect(runScad).toHaveBeenCalledWith(expect.objectContaining({
      mainFile: "part.scad", mode: "export", parameters: expect.objectContaining({ width: 32 }),
    }), expect.any(AbortSignal));
  });

  it("exports the active OpenSCAD workspace through the shared STL lifecycle", async () => {
    const engine = vi.mocked(runScad);
    await renderOpenScadView();

    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));

    await waitFor(() => expect(engine).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "export", mainFile: "model.scad" }), expect.any(AbortSignal),
    ));
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "model.stl");
    expect(screen.getByRole("status")).toHaveTextContent("Normal STL exported");
  });

  it("imports dropped SCAD files and makes the first one active", async () => {
    await renderOpenScadView();

    const sourcePanel = screen.getByLabelText("CAD source panel");
    const droppedFile = new File(["width = 24;\ncube(width);"], "dropped-part.scad", { type: "text/plain" });
    const helperFile = new File(["module helper() { sphere(4); }"], "helper.scad", { type: "text/plain" });
    const dataTransfer = {
      dropEffect: "none",
      files: [droppedFile, helperFile],
      types: ["Files"],
    };

    fireEvent.dragEnter(sourcePanel, { dataTransfer });
    expect(screen.getByRole("status", { name: "Drop OpenSCAD files here" })).toBeVisible();

    fireEvent.dragOver(sourcePanel, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("copy");

    fireEvent.drop(sourcePanel, { dataTransfer });

    const entryFile = screen.getByRole("combobox", { name: "Entry file" });
    await waitFor(() => expect(entryFile).toHaveValue("dropped-part.scad"));
    expect(within(entryFile).getByRole("option", { name: "helper.scad" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /Source/i })).toHaveValue("width = 24;\ncube(width);");
    expect(screen.getByText("Loaded 2 OpenSCAD files")).toBeVisible();
    expect(screen.queryByRole("status", { name: "Drop OpenSCAD files here" })).not.toBeInTheDocument();
    fireEvent.change(entryFile, { target: { value: "helper.scad" } });
    expect(screen.getByRole("textbox", { name: /Source/i })).toHaveValue("module helper() { sphere(4); }");
  });

  it("explains when a drop contains no SCAD files", async () => {
    await renderOpenScadView();

    fireEvent.drop(screen.getByLabelText("CAD source panel"), {
      dataTransfer: {
        files: [new File(["notes"], "README.txt", { type: "text/plain" })],
        types: ["Files"],
      },
    });

    expect(await screen.findByText("No OpenSCAD files found. Add one or more files ending in .scad.")).toBeVisible();
  });

  it("keeps build123d as a separate reconstruction and render target", async () => {
    const engine = vi.mocked(runPythonCad).mockReset()
      .mockResolvedValueOnce({
        bodyCount: 1,
        duration: 150,
        engine: "build123d",
        parameters: [{
          defaultValue: 10,
          group: "Body 01",
          key: "body_01_width",
          label: "Width",
          type: "number",
        }],
        plan: { bodies: [], version: 1 },
        recognizedBodyCount: 1,
        referenceBodyCount: 0,
        source: "import build123d as b3d\nbody_01_width = 10",
        triangleCount: 12,
        vertexCount: 8,
      })
      .mockResolvedValueOnce({ buffer: new ArrayBuffer(100), duration: 42 });
    await renderOpenScadView();

    expect(within(screen.getByRole("combobox", { name: "Reconstruction output" })).getAllByRole("option").map((option) => option.textContent)).toEqual(["OpenSCAD", "build123d"]);

    fireEvent.change(screen.getByRole("combobox", { name: "Reconstruction output" }), {
      target: { value: "build123d" },
    });
    const upload = screen.getByLabelText("Reverse-engineer STEP, IGES, or BREP as build123d");
    expect(upload).not.toBeNull();
    fireEvent.change(upload!, {
      target: { files: [new File(["step-data"], "sample.step", { type: "application/step" })] },
    });

    await waitFor(() => {
      expect(engine).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "convert", format: "step", target: "build123d", filename: "sample.step" }),
        expect.any(AbortSignal),
      );
    });
    expect(await screen.findByRole("combobox", { name: "Entry file" })).toHaveValue("sample.build123d.py");
    expect(screen.getByText("Source — generated build123d")).toBeVisible();
    expect(screen.getByRole("textbox", { name: /Source.*generated build123d/i })).toHaveAttribute("readonly");

    await waitFor(() => {
      expect(engine).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "build123d", mode: "preview", plan: { bodies: [], version: 1 } }),
        expect.any(AbortSignal),
      );
    });
  });
});
