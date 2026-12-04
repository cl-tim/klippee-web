import { Alert, Button, Group, NativeSelect, NumberInput, SegmentedControl, SimpleGrid, Stack, Text, TextInput, Title } from "@mantine/core";
import { Box, Download, Plus } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { apiError } from "../../lib/api";
import { downloadBlob } from "../../rendering";
import { OpenScadViewer } from "../openscad/OpenScadViewer";
import {
  gridfinityLayout, maxGridfinityCompartments, newCompartment, newGridfinityDesign, newRow,
  type GridfinityDesign, type GridfinityRow,
} from "./gridfinityDesign";
import { gridfinityPresetOptions, newDesignFromPreset } from "./gridfinityPresets";

const storageKey = "klippee.gridfinity-labelled-bins.v1";
type Layout = ReturnType<typeof gridfinityLayout>;
type RenderMode = "preview" | "stl" | "inlay";
type DesignList = { designs: GridfinityDesign[]; selected: string };

function loadDesigns(): DesignList {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null") as DesignList | null;
    if (saved?.designs?.some((design) => design.id === saved.selected)) return saved;
  } catch {
    // The editor works without browser storage.
  }
  const example = newGridfinityDesign("M3 hardware tray", {
    x: 2,
    y: 2,
    rows: [newRow([newCompartment("M3 × 8"), newCompartment("M3 × 12")]), newRow([newCompartment("M3 inserts")])],
  });
  return { designs: [example], selected: example.id };
}

const mm = (value: number) => Number(value.toFixed(2));

function TrayPlan({ layout }: { layout: Layout }) {
  return (
    <figure className="gridfinity-plan">
      <div
        className="gridfinity-plan-outline"
        style={{ "--gridfinity-plan-ratio": layout.width / layout.depth } as CSSProperties}
      >
        {layout.rows.map((row) => (
          <div className="gridfinity-plan-row" key={row.id} style={{ flexGrow: row.fittedDepth }}>
            {row.compartments.map((cell) => (
              <div
                className="gridfinity-plan-cell"
                key={cell.id}
                style={{ flexGrow: cell.fittedWidth, height: `${100 * cell.fittedDepth / row.fittedDepth}%` }}
                title={`${cell.label || "Unlabelled"} · ${mm(cell.fittedWidth)} × ${mm(cell.fittedDepth)} × ${mm(cell.fittedStorageDepth)} mm`}
              >
                <span>{cell.label || "Unlabelled"}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <Text c="dimmed" component="figcaption" size="xs">Front · {mm(layout.width)} mm wide</Text>
    </figure>
  );
}

function TrayRow({
  index, row, fitted, maxStorageDepth, canAdd, canRemove, onChange, onRemove,
}: {
  index: number;
  row: GridfinityRow;
  fitted: Layout["rows"][number] | undefined;
  maxStorageDepth: number | undefined;
  canAdd: boolean;
  canRemove: boolean;
  onChange: (row: GridfinityRow) => void;
  onRemove: () => void;
}) {
  return (
    <fieldset className="gridfinity-row-fields">
      <legend>Row {index + 1}{index === 0 ? " (front)" : ""}</legend>
      <Stack gap="sm">
        <NumberInput
          label="Row depth (mm)"
          min={18}
          clampBehavior="none"
          placeholder={fitted ? `Auto · ${mm(fitted.fittedDepth)}` : "Auto"}
          onChange={(depth) => onChange({ ...row, depth })}
          value={row.depth}
        />
        {row.compartments.map((cell, column) => {
          const fittedCell = fitted?.compartments[column];
          function updateCell(patch: Partial<typeof cell>) {
            onChange({ ...row, compartments: row.compartments.map((item) => item.id === cell.id ? { ...item, ...patch } : item) });
          }
          return (
            <Stack className="gridfinity-cell-fields" gap="xs" key={cell.id}>
              <TextInput
                label={`Compartment ${column + 1} label`}
                maxLength={80}
                onChange={(event) => updateCell({ label: event.currentTarget.value })}
                value={cell.label}
              />
              <SimpleGrid cols={2} spacing="xs">
                <NumberInput
                  label="Width (mm)"
                  min={12}
                  clampBehavior="none"
                  onChange={(width) => updateCell({ width })}
                  placeholder={fittedCell ? `Auto · ${mm(fittedCell.fittedWidth)}` : "Auto"}
                  value={cell.width}
                />
                <NumberInput
                  label="Length (mm)"
                  min={18}
                  max={fitted?.fittedDepth}
                  clampBehavior="none"
                  onChange={(depth) => updateCell({ depth })}
                  placeholder={fitted ? `Full · ${mm(fitted.fittedDepth)}` : "Full"}
                  value={cell.depth ?? ""}
                />
              </SimpleGrid>
              <NumberInput
                label="Storage depth (mm)"
                min={8}
                max={maxStorageDepth}
                clampBehavior="none"
                onChange={(storageDepth) => updateCell({ storageDepth })}
                placeholder={maxStorageDepth ? `Full · ${mm(maxStorageDepth)}` : "Full"}
                value={cell.storageDepth}
              />
              {row.compartments.length > 1 && (
                <Button
                  aria-label={`Remove compartment ${column + 1} from row ${index + 1}`}
                  className="gridfinity-remove"
                  onClick={() => onChange({ ...row, compartments: row.compartments.filter((item) => item.id !== cell.id) })}
                  size="compact-xs"
                  variant="subtle"
                >Remove compartment</Button>
              )}
            </Stack>
          );
        })}
        <Group gap="xs">
          <Button
            disabled={!canAdd}
            leftSection={<Plus size={14} />}
            onClick={() => onChange({ ...row, compartments: [...row.compartments, newCompartment()] })}
            size="compact-sm"
            variant="light"
          >Add compartment</Button>
          {canRemove && <Button onClick={onRemove} size="compact-sm" variant="subtle">Remove row</Button>}
        </Group>
      </Stack>
    </fieldset>
  );
}

function BinDesignEditor({
  design, designs, onChange, onSelect, onAdd, onAddPreset, onRemove,
}: {
  design: GridfinityDesign;
  designs: GridfinityDesign[];
  onChange: (design: GridfinityDesign) => void;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onAddPreset: (value: string) => void;
  onRemove: () => void;
}) {
  const [view, setView] = useState("plan");
  const [preview, setPreview] = useState<{ buffer: ArrayBuffer; payload: string } | null>(null);
  const [mode, setMode] = useState<RenderMode | null>(null);
  const [status, setStatus] = useState("");
  const [renderError, setRenderError] = useState("");
  const activeRequest = useRef<AbortController | null>(null);
  useEffect(() => () => activeRequest.current?.abort(), []);

  let layout: Layout | undefined;
  let dimensionError = "";
  try {
    layout = gridfinityLayout(design);
  } catch (error) {
    dimensionError = error instanceof Error ? error.message : "Check the bin dimensions.";
  }
  const compartmentCount = design.rows.reduce((total, row) => total + row.compartments.length, 0);
  const payload = layout ? JSON.stringify(layout.payload) : null;
  const hasLabels = design.rows.some((row) => row.compartments.some((cell) => cell.label.trim()));
  const stale = preview && preview.payload !== payload;

  async function render(nextMode: RenderMode) {
    if (!payload || activeRequest.current) return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setMode(nextMode);
    setRenderError("");
    setStatus(nextMode === "preview" ? "Generating 3D preview…" : "Preparing download…");
    if (nextMode === "preview") setView("model");
    try {
      const response = await fetch(`/api/cad/gridfinity-bin?mode=${nextMode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(await apiError(response, "The CAD service could not generate this bin."));
      const buffer = await response.arrayBuffer();
      if (controller.signal.aborted) return;
      if (buffer.byteLength <= 84) throw new Error("The CAD service returned an empty model.");
      if (nextMode === "preview") {
        setPreview({ buffer, payload });
        setStatus("3D preview ready");
      } else {
        const name = design.name.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "gridfinity-bin";
        const archive = nextMode === "inlay";
        downloadBlob(new Blob([buffer], { type: archive ? "application/zip" : "model/stl" }), `${name}.${archive ? "zip" : "stl"}`);
        setStatus(archive ? "STL and label inlay downloaded" : "STL downloaded");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setRenderError(error instanceof Error ? error.message : "The CAD service could not generate this bin.");
      setStatus("");
    } finally {
      if (!controller.signal.aborted) {
        activeRequest.current = null;
        setMode(null);
      }
    }
  }

  return (
    <>
      <section aria-label="Labelled bin preview" className="cad-preview-panel">
        <header className="cad-preview-header gridfinity-preview-header">
          <Stack gap={4}>
            <Title order={2}>Labelled bins &amp; trays</Title>
            {layout && <Text c="dimmed" size="sm">{mm(layout.width)} × {mm(layout.depth)} × {mm(layout.height)} mm including lip</Text>}
          </Stack>
          <SegmentedControl
            aria-label="Preview view"
            data={[{ label: "Plan", value: "plan" }, { label: "3D", value: "model" }]}
            onChange={setView}
            value={view}
          />
        </header>
        <div className="openscad-viewer-stage cad-preview-stage gridfinity-preview-stage">
          {view === "plan" && layout && <TrayPlan layout={layout} />}
          {view === "model" && <OpenScadViewer buffer={preview?.buffer ?? null} label="Gridfinity STL preview" />}
          {view === "model" && !preview && !mode && (
            <div className="openscad-viewer-empty"><Box aria-hidden="true" size={34} /><Text>Generate a 3D preview to inspect the bin.</Text></div>
          )}
        </div>
        {(dimensionError || renderError) && <Alert color="red" role="alert">{dimensionError || renderError}</Alert>}
        <footer className="openscad-actionbar gridfinity-actionbar">
          <Text c="dimmed" role="status" size="sm">{mode ? status : stale ? "Design changed. Refresh the 3D preview." : status}</Text>
          <Group gap="xs" wrap="wrap">
            <Button disabled={!!mode || !payload} onClick={() => void render("preview")} variant="default">
              {preview ? "Refresh 3D preview" : "Generate 3D preview"}
            </Button>
            <Button disabled={!!mode || !payload} leftSection={<Download size={16} />} onClick={() => void render("stl")}>
              Export STL
            </Button>
            <Button disabled={!!mode || !payload || !hasLabels} onClick={() => void render("inlay")} variant="light">
              Export with label inlay
            </Button>
          </Group>
        </footer>
      </section>
      <aside aria-label="Bin and compartment dimensions" className="cad-parameter-panel">
        <header><Title order={2}>Bin design</Title></header>
        <div className="openscad-parameter-scroll gridfinity-settings">
          <NativeSelect
            data={designs.map(({ id, name }, index) => ({ label: name.trim() || `Design ${index + 1}`, value: id }))}
            label="Saved design"
            onChange={(event) => onSelect(event.currentTarget.value)}
            value={design.id}
          />
          <Group gap="xs">
            <Button onClick={onAdd} size="compact-sm" variant="light">New design</Button>
            {designs.length > 1 && <Button onClick={onRemove} size="compact-sm" variant="subtle">Delete design</Button>}
          </Group>
          <NativeSelect
            data={gridfinityPresetOptions}
            label="New design from preset"
            onChange={(event) => onAddPreset(event.currentTarget.value)}
            value=""
          />
          <TextInput label="Design name" maxLength={80} onChange={(event) => onChange({ ...design, name: event.currentTarget.value })} value={design.name} />
          <SimpleGrid cols={3} spacing="xs">
            {(["x", "y", "z"] as const).map((axis, index) => (
              <NumberInput
                allowDecimal={axis === "z"}
                clampBehavior="none"
                key={axis}
                label={["X width", "Y depth", "Z height"][index]}
                min={axis === "z" ? 2 : 1}
                max={axis === "z" ? 20 : 8}
                onChange={(value) => onChange({ ...design, [axis]: value })}
                value={design[axis]}
              />
            ))}
          </SimpleGrid>
          <Text c="dimmed" size="xs">Gridfinity units. X/Y use 42 mm per unit and Z uses 7 mm. The lip adds 3.8 mm.</Text>
          <Title order={3} size="h5" mt="xs">Compartments</Title>
          <Text c="dimmed" size="xs">Leave widths and row depths blank to share the remaining space. Set a compartment’s length or storage depth to make it shorter or shallower.</Text>
          {design.rows.map((row, index) => (
            <TrayRow
              canAdd={row.compartments.length < 16 && compartmentCount < maxGridfinityCompartments}
              canRemove={design.rows.length > 1}
              fitted={layout?.rows[index]}
              index={index}
              key={row.id}
              maxStorageDepth={layout?.maxStorageDepth}
              onChange={(updated) => onChange({ ...design, rows: design.rows.map((item) => item.id === row.id ? updated : item) })}
              onRemove={() => onChange({ ...design, rows: design.rows.filter((item) => item.id !== row.id) })}
              row={row}
            />
          ))}
          <Button
            disabled={design.rows.length >= 16 || compartmentCount >= maxGridfinityCompartments}
            leftSection={<Plus size={14} />}
            onClick={() => onChange({ ...design, rows: [...design.rows, newRow()] })}
            variant="light"
          >Add row</Button>
        </div>
      </aside>
    </>
  );
}

export function GridfinityBinEditor() {
  const [state, setState] = useState(loadDesigns);
  const design = state.designs.find((item) => item.id === state.selected) ?? state.designs[0];
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch {
      // Rendering remains available when browser storage is disabled.
    }
  }, [state]);

  return (
    <BinDesignEditor
      design={design}
      designs={state.designs}
      key={design.id}
      onAdd={() => {
        const next = newGridfinityDesign(`Bin ${state.designs.length + 1}`);
        setState({ designs: [...state.designs, next], selected: next.id });
      }}
      onAddPreset={(value) => {
        const next = newDesignFromPreset(value);
        if (!next) return;
        setState((current) => {
          const names = new Set(current.designs.map((item) => item.name));
          let name = next.name;
          for (let copy = 2; names.has(name); copy += 1) name = `${next.name} (${copy})`;
          return { designs: [...current.designs, { ...next, name }], selected: next.id };
        });
      }}
      onChange={(updated) => setState({ ...state, designs: state.designs.map((item) => item.id === design.id ? updated : item) })}
      onRemove={() => {
        const designs = state.designs.filter((item) => item.id !== design.id);
        setState({ designs, selected: designs[0].id });
      }}
      onSelect={(selected) => setState({ ...state, selected })}
    />
  );
}
