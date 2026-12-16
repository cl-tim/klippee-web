import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runPythonCad, runScad, type CadRenderResult } from "../cad/browserCad";
import { downloadBlob } from "../../rendering";
import * as modelSources from "./modelSources";
import { ParametricCadEditor } from "./ParametricCadEditor";
import { renderWithUi } from "../../test/uiTestUtils";

vi.mock("../openscad/OpenScadViewer", () => ({
  OpenScadViewer: () => <div aria-label="Mock CAD preview" />,
}));

vi.mock("../cad/browserCad", () => ({ runPythonCad: vi.fn(), runScad: vi.fn() }));
vi.mock("../../rendering", () => ({ downloadBlob: vi.fn() }));

const renderResult = { buffer: new ArrayBuffer(100), duration: 125 };
const scoops = () => screen.getByRole("combobox", { name: "Scooped floor" });
const size = () => screen.getByRole("group", { name: "Overall dimensions in millimetres" });

describe("focused CAD editors", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(runPythonCad).mockReset().mockResolvedValue(renderResult);
    vi.mocked(runScad).mockReset().mockResolvedValue(renderResult);
  });

  it("opens editable copies of the reference screw and insert layouts", async () => {
    const engine = vi.mocked(runPythonCad);
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    await userEvent.click(screen.getByRole("button", { name: "Labelled Bins", exact: true }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "New design from preset" }), "screw-M2.5");

    expect(screen.getByRole("textbox", { name: "Design name" })).toHaveValue("M2.5 socket-head screws");
    const frontRow = within(screen.getByRole("group", { name: "Row 1 (front)" }));
    expect(frontRow.getByRole("textbox", { name: "Compartment 1 label" })).toHaveValue("M2.5x4");
    expect(frontRow.getByRole("textbox", { name: "Row depth (mm)" })).toHaveAttribute("placeholder", "Auto · 38.17");
    const wall = () => screen.getByRole("textbox", { name: "Wall thickness (mm)" });
    const lip = () => screen.getByRole("combobox", { name: "Stacking lip" });
    expect(wall()).toHaveValue("0.8");
    expect(lip()).toHaveValue("Full");
    expect(scoops()).toHaveValue("Front");
    await userEvent.selectOptions(scoops(), "Both ends");

    fireEvent.change(screen.getByRole("textbox", { name: "Y", exact: true }), { target: { value: "4" } });
    fireEvent.change(wall(), { target: { value: "1.35" } });
    await userEvent.selectOptions(lip(), "Lite");
    fireEvent.change(frontRow.getByRole("textbox", { name: "Compartment 1 label" }), { target: { value: "Short screws" } });
    expect(frontRow.getByRole("textbox", { name: "Row depth (mm)" })).toHaveAttribute("placeholder", "Auto · 50.57");
    await screen.findByText("3D preview ready");
    const [request] = engine.mock.calls.at(-1)!;
    if (request.kind !== "gridfinity") throw new Error("Expected a Gridfinity request");
    const payload = request.design as { rows: Array<{ depth: number; compartments: Array<{ label: string }> }> };
    expect(payload).toMatchObject({ x: 3, y: 4, z: 4, lipStyle: "Lite", scoopPosition: "Both ends", geometry: { tabWidth: 9, scoopRadius: 10, labelHeight: 4.5, wallThickness: 1.35 } });
    expect(size()).toHaveTextContent(/X 125.5.*Y 167.5.*Z 31.8/);
    expect(payload.rows[0].depth).toBeCloseTo(50.571875, 8);
    expect(payload.rows[0].compartments[0].label).toBe("Short screws");

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "New design from preset" }), "insert-M3");
    expect(screen.getByRole("textbox", { name: "Design name" })).toHaveValue("M3 heat-set inserts");
    expect(scoops()).toHaveValue("Front");
    expect(screen.getByRole("textbox", { name: "Compartment 4 label" })).toHaveValue("M3x6x5");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "New design from preset" }), "screw-M2.5");
    expect(screen.getByRole("textbox", { name: "Design name" })).toHaveValue("M2.5 socket-head screws (2)");
    expect(within(screen.getByRole("group", { name: "Row 1 (front)" })).getByRole("textbox", { name: "Compartment 1 label" })).toHaveValue("M2.5x4");
    const designs = screen.getByRole("combobox", { name: "Saved design" });
    await userEvent.selectOptions(designs, within(designs).getByRole("option", { name: "M2.5 socket-head screws", exact: true }));
    expect(within(screen.getByRole("group", { name: "Row 1 (front)" })).getByRole("textbox", { name: "Compartment 1 label" })).toHaveValue("Short screws");
    expect(wall()).toHaveValue("1.35");
    expect(lip()).toHaveValue("Lite");
    expect(scoops()).toHaveValue("Both ends");
    await userEvent.selectOptions(lip(), "None");
    expect(size()).toHaveTextContent(/X 125.5.*Y 167.5.*Z 28/);
    fireEvent.change(screen.getByRole("textbox", { name: "Y", exact: true }), { target: { value: "1.5" } });
    expect(size()).toHaveTextContent("Dimensions unavailable");
  });

  it("retries a failed source download before sending a preview to the worker", async () => {
    const load = vi.spyOn(modelSources, "loadModelSources").mockRejectedValueOnce(new Error("Model unavailable"));
    try {
      renderWithUi(<ParametricCadEditor kind="opengrid" />);
      expect(await screen.findByRole("alert")).toHaveTextContent("Model unavailable");
      expect(runScad).not.toHaveBeenCalled();

      await userEvent.click(screen.getByRole("button", { name: "Retry preview" }));
      await screen.findByText(/Preview ready/);
      expect(load).toHaveBeenCalledTimes(2);
      expect(runScad).toHaveBeenCalledTimes(1);
    } finally {
      load.mockRestore();
    }
  });

  it("names a Gridfinity download from the edited dimensions and stacking lip", async () => {
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    for (const name of ["X", "Y", "Z"]) {
      fireEvent.change(screen.getByRole("textbox", { name, exact: true }), { target: { value: "4" } });
    }
    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));
    await waitFor(() => expect(downloadBlob).toHaveBeenLastCalledWith(expect.any(Blob), "gridfinity-bin-4-4-4-full.stl"));
  });

  it("exports a selected parametric component through the shared STL lifecycle", async () => {
    const engine = vi.mocked(runScad);
    renderWithUi(<ParametricCadEditor kind="opengrid" />);
    await screen.findByText(/Preview ready · 100 B/);

    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));

    await waitFor(() => expect(engine).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "export", mainFile: "openGrid.scad" }), expect.any(AbortSignal),
    ));
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "opengrid-tile-2-2-lite.stl");
    expect(screen.getByRole("status")).toHaveTextContent("STL exported");
  });

  it("exports a labelled Gridfinity inlay as a ZIP through the shared lifecycle", async () => {
    const engine = vi.mocked(runPythonCad);
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    await userEvent.click(screen.getByRole("button", { name: "Labelled Bins", exact: true }));
    await screen.findByText("3D preview ready");

    await userEvent.click(screen.getByRole("button", { name: "Export with label inlay" }));

    await waitFor(() => expect(engine).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "gridfinity", mode: "inlay" }), expect.any(AbortSignal),
    ));
    const [blob, filename] = vi.mocked(downloadBlob).mock.lastCall!;
    expect(blob).toBeInstanceOf(Blob);
    expect((blob as Blob).type).toBe("application/zip");
    expect(filename).toMatch(/^gridfinity-labelled-bin-\d+-\d+-\d+-full-.+\.zip$/);
    expect(screen.getByRole("status")).toHaveTextContent("STL and label inlay downloaded");
  });

  it("opens Bins by default and retains the saved settings for each component", async () => {
    localStorage.setItem("klippee.cad-editor.gridfinity-rebuilt.v1", JSON.stringify({
      labelledBins: true,
      modelId: "gridfinity-rebuilt-baseplate",
      parameters: { gridx: 6 },
    }));
    const editor = renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    const components = within(screen.getByRole("navigation", { name: "Gridfinity Editor components" }));

    expect(components.getAllByRole("button").map((option) => option.getAttribute("aria-label"))).toEqual([
      "Bins", "Lite Bins", "Baseplates", "Edge Strips", "Lids", "Labelled Bins",
    ]);
    expect(components.getByRole("button", { name: "Bins", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "Bins", exact: true })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Label tab", exact: true })).toHaveValue("Full");
    const x = () => screen.getByRole("textbox", { name: "X", exact: true });
    expect(x()).toHaveValue("2");
    expect(screen.getByRole("textbox", { name: "Y", exact: true })).toHaveValue("1");
    expect(screen.getByRole("textbox", { name: "Z", exact: true })).toHaveValue("6");
    expect(screen.getByRole("textbox", { name: "Wall thickness (mm)" })).toHaveValue("0.8");
    fireEvent.change(x(), { target: { value: "3" } });

    await userEvent.click(components.getByRole("button", { name: "Baseplates", exact: true }));
    expect(screen.queryByRole("textbox", { name: "Wall thickness (mm)" })).toBeNull();
    expect(x()).toHaveValue("6");
    expect(screen.getByRole("textbox", { name: "Y", exact: true })).toHaveValue("4");
    editor.unmount();

    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    expect(screen.getByRole("button", { name: "Bins", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(x()).toHaveValue("3");
  });

  it("updates the saved default shelf and remembers an explicit Auto choice", async () => {
    localStorage.setItem("klippee.cad-editor.gridfinity-rebuilt.v1", JSON.stringify({
      parametersByModel: { "gridfinity-rebuilt-bin": { gridx: 2, gridy: 1, style_tab: "Auto" } },
    }));
    const edit = renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    const labelTab = () => screen.getByRole("combobox", { name: "Label tab", exact: true });
    expect(labelTab()).toHaveValue("Full");
    await screen.findByText(/Preview ready · 100 B/);
    expect(vi.mocked(runScad).mock.calls.at(-1)?.[0].parameters.style_tab).toBe(0);

    await userEvent.selectOptions(labelTab(), "Auto");
    edit.unmount();
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    expect(labelTab()).toHaveValue("Auto");
    await userEvent.click(screen.getByRole("button", { name: "Reset parameters", exact: true }));
    expect(labelTab()).toHaveValue("Full");
  });

  it("preserves the Auto shelf on a customized saved bin", () => {
    localStorage.setItem("klippee.cad-editor.gridfinity-rebuilt.v1", JSON.stringify({
      modelId: "gridfinity-rebuilt-bin",
      parameters: { gridx: 4, style_tab: "Auto" },
    }));
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    expect(screen.getByRole("textbox", { name: "X", exact: true })).toHaveValue("4");
    expect(screen.getByRole("combobox", { name: "Label tab", exact: true })).toHaveValue("Auto");
  });

  it("migrates scoops, saves both ends and hides obsolete measurements on edits and errors", async () => {
    localStorage.setItem("klippee.cad-editor.gridfinity-rebuilt.v2", JSON.stringify({
      parametersByModel: { "gridfinity-rebuilt-bin": { enable_scoop: false } },
    }));
    const engine = vi.mocked(runScad);
    engine.mockResolvedValueOnce({ ...renderResult, dimensions: { width: 83.5, depth: 41.5, height: 45.536 } });
    const editor = renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    expect(scoops()).toHaveValue("None");
    await screen.findByText(/Preview ready/);
    expect(engine.mock.lastCall?.[0].parameters).toMatchObject({ scoop: 0, scoop_both_ends: false });
    expect(size()).toHaveTextContent(/X 83.5.*Y 41.5.*Z 45.54/);
    engine.mockRejectedValueOnce(new Error("Invalid shape"));
    await userEvent.selectOptions(scoops(), "Both ends");
    expect(size()).toHaveTextContent("Measuring");
    await screen.findByText("Invalid shape");
    expect(size()).toHaveTextContent("Dimensions unavailable");
    expect(engine.mock.lastCall?.[0].parameters).toMatchObject({ scoop: 1, scoop_both_ends: true });
    editor.unmount();
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    expect(scoops()).toHaveValue("Both ends");
    await userEvent.click(screen.getByRole("button", { name: "Reset parameters" }));
    expect(scoops()).toHaveValue("Front");
  });

  it("migrates saved lip toggles and remembers the Lite lip selection", async () => {
    localStorage.setItem("klippee.cad-editor.gridfinity-rebuilt.v2", JSON.stringify({
      parametersByModel: {
        "gridfinity-rebuilt-bin": { enable_lip: false },
        "gridfinity-rebuilt-lite-bin": { enable_lip: true },
      },
    }));
    const engine = vi.mocked(runScad);
    const editor = renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    const lip = () => screen.getByRole("combobox", { name: "Stacking lip" });
    expect(lip()).toHaveValue("None");
    await screen.findByText(/Preview ready · 100 B/);
    expect(engine.mock.lastCall?.[0].parameters).toMatchObject({ include_lip: false, lite_lip: false });

    await userEvent.click(screen.getByRole("button", { name: "Lite Bins", exact: true }));
    expect(lip()).toHaveValue("Full");
    await userEvent.selectOptions(lip(), "Lite");
    await screen.findByText(/Preview ready · 100 B/);
    expect(engine.mock.lastCall?.[0].parameters).toMatchObject({ style_lip: 0, lite_lip: true });
    editor.unmount();

    renderWithUi(<ParametricCadEditor kind="gridfinity" />);
    expect(lip()).toHaveValue("None");
    await userEvent.click(screen.getByRole("button", { name: "Lite Bins", exact: true }));
    expect(lip()).toHaveValue("Lite");
  });

  it("loads Gridfinity components and renders the selected parameters", async () => {
    const engine = vi.mocked(runScad);
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);

    expect(screen.getByRole("heading", { level: 1, name: "Gridfinity Editor" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Gridfinity Rebuilt in OpenSCAD by kennetek" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Lite Bins", exact: true }));
    const wall = screen.getByRole("textbox", { name: "Wall thickness (mm)" });
    expect(wall).toHaveValue("0.8");
    fireEvent.change(wall, { target: { value: "1.35" } });
    fireEvent.change(screen.getByRole("textbox", { name: /Rows/i }), { target: { value: "3" } });

    await screen.findByText(/Preview ready · 100 B/);
    const [payload] = engine.mock.calls.at(-1)!;
    expect(payload.files.map((file) => file.name)).toEqual(expect.arrayContaining([
      "gridfinity-rebuilt-lite.scad",
      "src/core/standard.scad",
      "src/core/bin.scad",
      "src/core/tab.scad",
      "src/external/threads-scad/threads.scad",
    ]));
    expect(payload.mainFile).toBe("gridfinity-rebuilt-lite.scad");
    expect(payload.parameters).toMatchObject({
      wall_thickness: 1.35,
      divx: 2,
      divy: 3,
      gridx: 2,
      gridy: 2,
      gridz: 6,
      gridz_define: 0,
      GRID_DIMENSIONS_MM: [42, 42],
      magnet_holes: false,
      screw_holes: false,
      style_lip: 0,
      style_tab: 1,
    });
  });

  it("maps Gridfinity baseplate style labels back to their upstream integers", async () => {
    const engine = vi.mocked(runScad);
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);

    await userEvent.click(screen.getByRole("button", { name: "Baseplates", exact: true }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Plate style/i }), "Weighted");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Screw holes/i }), "Counterbore");

    await screen.findByText(/Preview ready · 100 B/);
    const [payload] = engine.mock.calls.at(-1)!;
    expect(payload.files.map((file) => file.name)).toEqual(expect.arrayContaining([
      "gridfinity-rebuilt-baseplate.scad",
      "src/core/gridfinity-baseplate.scad",
      "src/core/standard.scad",
    ]));
    expect(payload.mainFile).toBe("gridfinity-rebuilt-baseplate.scad");
    expect(payload.parameters).toMatchObject({
      enable_magnet: false,
      gridx: 4,
      gridy: 4,
      style_hole: 2,
      style_plate: 1,
    });
  });

  it("trims Gridfinity edge strips to the maximum depth", async () => {
    const engine = vi.mocked(runScad);
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);

    await userEvent.click(screen.getByRole("button", { name: "Edge Strips", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "Maximum depth (Y)", exact: true }), { target: { value: "60" } });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Trimmed edge", exact: true }), "Front");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Partial row", exact: true }), "Solid");

    await waitFor(() => expect(engine.mock.calls.at(-1)![0].parameters).toMatchObject({ max_depth: 60, solid_partial: true }));
    const [payload] = engine.mock.calls.at(-1)!;
    expect(payload.mainFile).toBe("gridfinity-rebuilt-baseplate.scad");
    expect(payload.parameters).toMatchObject({
      gridx: 4, gridy: 1, distancey: 0, l_grid: 42, style_plate: 2, trim_side: 1,
    });
    expect(payload.parameters).not.toHaveProperty("partial_row");

    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(
      expect.any(Blob), "gridfinity-edge-strip-4-60mm-skeletonized-trim-front-solid.stl"));
  });

  it("renders Gridfinity lids with half-unit feet and a stackable top", async () => {
    const engine = vi.mocked(runScad);
    renderWithUi(<ParametricCadEditor kind="gridfinity" />);

    await userEvent.click(screen.getByRole("button", { name: "Lids", exact: true }));
    fireEvent.change(screen.getByRole("textbox", { name: "X", exact: true }), { target: { value: "2.5" } });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Top", exact: true }), "Stackable");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Grip", exact: true }), "Finger notch");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Grip edge", exact: true }), "Back");

    await waitFor(() => expect(engine.mock.calls.at(-1)![0].parameters).toMatchObject({ gridx: 2.5, stackable: true, grip_edge: 2 }));
    const [payload] = engine.mock.calls.at(-1)!;
    expect(payload.mainFile).toBe("gridfinity-klippee-lid.scad");
    expect(payload.files.map((file) => file.name)).toEqual(expect.arrayContaining([
      "gridfinity-klippee-lid.scad", "src/core/base.scad", "src/core/gridfinity-baseplate.scad",
    ]));
    expect(payload.parameters).toEqual({
      gridx: 2.5, gridy: 2, pitch: 42, foot_divisions: [2, 1], stackable: true, top_thickness: 0, grip: 2, grip_edge: 2,
    });

    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));
    await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "gridfinity-lid-2.5-2-stackable-finger-notch-back.stl"));
  });

  it("uses the supplied openGrid generator for Lite, Full, and fill-space tiles", async () => {
    const engine = vi.mocked(runScad);
    localStorage.setItem("klippee.cad-editor.opengrid-blackjackduck.v1", JSON.stringify({
      modelId: "opengrid-full-tile",
      parameters: { Board_Width: 4 },
    }));
    renderWithUi(<ParametricCadEditor kind="opengrid" />);

    expect(screen.getByRole("heading", { level: 1, name: "OpenGrid Editor" })).toBeInTheDocument();
    const components = within(screen.getByRole("navigation", { name: "OpenGrid Editor components" }));
    expect(components.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Lite Tile", "Full Tile", "Fill-space Layout",
    ]);
    expect(components.getByRole("button", { name: "Lite Tile", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("link", { name: "openGrid generator by BlackjackDuck (Andy)" })).toHaveAttribute("href",
      "https://github.com/AndyLevesque/QuackWorks/tree/main/openGrid");

    await userEvent.click(screen.getByRole("button", { name: /Full tile/i }));
    const width = screen.getByRole("textbox", { name: "Width", exact: true });
    expect(width).toHaveValue("4");
    fireEvent.change(width, { target: { value: "3" } });

    await screen.findByText(/Preview ready · 100 B/);
    const [payload] = engine.mock.calls.at(-1)!;
    expect(payload.files.map((file) => file.name)).toEqual(["openGrid.scad"]);
    expect(payload.mainFile).toBe("openGrid.scad");
    expect(payload.parameters).toMatchObject({
      Board_Width: 3,
      Fill_Space_Mode: "None",
      Full_or_Lite: "Full",
      Tile_Size: 28,
    });
  });

  it("coalesces edits during an automatic preview and displays the latest result", async () => {
    let finishInitial!: (result: CadRenderResult) => void;
    const engine = vi.mocked(runScad)
      .mockReturnValueOnce(new Promise((resolve) => { finishInitial = resolve; }))
      .mockResolvedValue({ buffer: new ArrayBuffer(200), duration: 150 });
    renderWithUi(<ParametricCadEditor kind="opengrid" />);

    await waitFor(() => expect(engine).toHaveBeenCalledTimes(1));
    const width = screen.getByRole("textbox", { name: "Width", exact: true });
    fireEvent.change(width, { target: { value: "3" } });
    fireEvent.change(width, { target: { value: "4" } });
    await act(async () => finishInitial(renderResult));

    expect(screen.queryByText(/Preview ready · 100 B/)).not.toBeInTheDocument();
    expect(await screen.findByText(/Preview ready · 200 B/)).toBeInTheDocument();
    expect(engine).toHaveBeenCalledTimes(2);
    expect(engine).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: "preview", parameters: expect.objectContaining({ Board_Width: 4 }) }),
      expect.any(AbortSignal),
    );
  });

  it("lists each Underware component once and keeps separate settings for its designs", async () => {
    localStorage.setItem("klippee.cad-editor.underware.v1", JSON.stringify({
      modelId: "i-channel",
      parameters: { Channel_Length_Units: 5 },
    }));
    renderWithUi(<ParametricCadEditor kind="underware" />);

    expect(screen.getByRole("heading", { level: 1, name: "OpenGrid Underware Editor" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Monokini by Hands on Katie and BlackjackDuck" })).toBeInTheDocument();
    const componentNavigation = screen.getByRole("navigation", { name: "OpenGrid Underware Editor components" });
    const components = within(componentNavigation);
    const straight = components.getByRole("button", { name: "Straight Channel", exact: true });
    expect(straight).toHaveAttribute("aria-pressed", "true");
    expect(components.getByRole("button", { name: "Clamshell Item Holder", exact: true })).toBeInTheDocument();
    expect(components.getByRole("button", { name: "Bridge Channel", exact: true })).toBeInTheDocument();

    const designs = screen.getByRole("combobox", { name: "Design", exact: true });
    expect(designs).toHaveValue("monokini-i-channel");
    expect(within(designs).getAllByRole("option").map((option) => option.textContent)).toEqual(["Underware 2.0", "Monokini"]);
    await waitFor(() => expect(runScad).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mainFile: "monokini_I_channel.scad",
        mode: "preview",
        files: [expect.objectContaining({ name: "monokini_I_channel.scad" })],
      }), expect.any(AbortSignal),
    ));

    await userEvent.selectOptions(designs, "i-channel");
    expect(straight).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("textbox", { name: "Length in units", exact: true })).toHaveValue("5");
    await waitFor(() => expect(runScad).toHaveBeenLastCalledWith(
      expect.objectContaining({ mainFile: "Underware_I_Channel.scad", mode: "preview" }), expect.any(AbortSignal),
    ));
    await userEvent.click(screen.getByRole("button", { name: "Export STL" }));
    await waitFor(() => expect(downloadBlob).toHaveBeenLastCalledWith(
      expect.any(Blob), "underware-i-channel-1-12-5-both-threaded-snap-connector-grid-25mm.stl",
    ));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search components" }), { target: { value: "bridge" } });
    expect(components.getAllByRole("button")).toEqual([components.getByRole("button", { name: "Bridge Channel", exact: true })]);
  });
});
