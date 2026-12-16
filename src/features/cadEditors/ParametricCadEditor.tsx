import {
  Box,
  Check,
  Download,
  RotateCcw,
  Search,
} from "lucide-react";
import { Badge, Button, Group, NativeSelect, Stack, Text, TextInput, Title, UnstyledButton } from "@mantine/core";
import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { formatBytes } from "../../app/format";
import { downloadBlob } from "../../rendering";
import { runScad, type CadRenderResult, type ScadRequest } from "../cad/browserCad";
import { useCadPreview } from "../cad/useCadPreview";
import { useCadExport } from "../cad/useCadExport";
import { BinDimensions } from "./BinDimensions";
import { cadExportName } from "./exportName";
import { OpenScadViewer } from "../openscad/OpenScadViewer";
import {
  cadEditorLibraries,
  defaultValuesFor,
  renderParametersFor,
  type CadComponentModel,
  type CadEditorKind,
} from "./libraries";
import { loadModelSources } from "./modelSources";
import { ParameterControl } from "./ParameterControl";
import { GridfinityBinEditor } from "./GridfinityBinEditor";
import { HelpRow } from "../../components/FieldHelp";
import { FormSections } from "../../components/FormSections";
import type { ParameterField, ParameterValue } from "./underwareModels";

type ModelRequest = Omit<ScadRequest, "files"> & { kind: CadEditorKind };

async function renderModel({ kind, ...request }: ModelRequest, signal: AbortSignal) {
  const files = await loadModelSources(kind, request.mainFile);
  signal.throwIfAborted();
  return runScad<CadRenderResult>({ ...request, files }, signal);
}

type ParameterValues = Record<string, ParameterValue>;

type StoredEditorState = {
  modelId?: string;
  parameters?: ParameterValues;
  parametersByModel?: Record<string, ParameterValues>;
};

function loadSavedDrafts(kind: CadEditorKind): Record<string, ParameterValues> {
  const library = cadEditorLibraries[kind];
  try {
    const current = localStorage.getItem(library.storageKey);
    const migrateGridfinity = current === null && kind === "gridfinity";
    const value = migrateGridfinity ? localStorage.getItem("klippee.cad-editor.gridfinity-rebuilt.v1") : current;
    const { modelId, parameters, parametersByModel } = JSON.parse(value ?? "{}") as StoredEditorState;
    const drafts = { ...(modelId && parameters ? { [modelId]: parameters } : {}), ...parametersByModel };
    if (kind === "gridfinity") {
      for (const model of library.models) {
        const saved = drafts[model.id];
        if (!saved) continue;
        const { enable_lip, enable_scoop, ...settings } = saved;
        if (typeof enable_lip === "boolean") settings.lip_style ??= enable_lip ? "Full" : "None";
        if (typeof enable_scoop === "boolean") settings.scoop_position ??= enable_scoop ? "Front" : "None";
        drafts[model.id] = settings;
      }
    }
    if (migrateGridfinity) {
      const [bins] = library.models;
      const saved = drafts[bins.id];
      const defaults = defaultValuesFor(bins);
      // The old editor stored Auto even when the user never edited the default bin.
      if (saved?.style_tab === "Auto" && Object.entries(saved).every(([key, setting]) =>
        key === "style_tab" || setting === defaults[key])) {
        drafts[bins.id] = { ...saved, style_tab: defaults.style_tab };
      }
    }
    return drafts;
  } catch {
    return {};
  }
}

function ComponentOption({ name, description, accent, selected, onSelect }: {
  name: string;
  description: string;
  accent: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const descriptionId = useId();
  return (
    <UnstyledButton
      aria-describedby={descriptionId}
      aria-label={name}
      aria-pressed={selected}
      className={selected ? "is-active" : ""}
      onClick={onSelect}
      p="sm"
      bg={selected ? "var(--accent-soft)" : "transparent"}
      style={{ display: "flex", gap: 10, width: "100%", minHeight: 64, borderRadius: "var(--mantine-radius-md)" }}
      type="button"
    >
      <span aria-hidden="true" style={{ "--cad-model-accent": accent } as CSSProperties}>{name.slice(0, 1)}</span>
      <Stack align="flex-start" gap={0} style={{ flex: 1, minWidth: 0 }}>
        <Text fw={600} size="sm">{name}</Text>
        <Text id={descriptionId} c="dimmed" size="xs" lineClamp={2}>{description}</Text>
      </Stack>
      {selected && <Check aria-hidden="true" size={15} />}
    </UnstyledButton>
  );
}

export function ParametricCadEditor({ kind }: { kind: CadEditorKind }) {
  const library = cadEditorLibraries[kind];
  const isGridfinity = kind === "gridfinity";
  const componentChoices = library.componentChoices ?? library.models;
  const initialModel = componentChoices[0];
  const [labelledBins, setLabelledBins] = useState(false);
  const [modelId, setModelId] = useState(initialModel.id);
  const [parametersByModel, setParametersByModel] = useState<Record<string, ParameterValues>>(() => {
    const drafts = loadSavedDrafts(kind);
    return {
      ...drafts,
      [initialModel.id]: { ...defaultValuesFor(initialModel), ...drafts[initialModel.id], ...initialModel.fixedValues },
    };
  });
  const [filter, setFilter] = useState("");
  const [exportStatus, setExportStatus] = useState("");
  const [exportError, setExportError] = useState("");
  const model = library.models.find((candidate) => candidate.id === modelId) ?? initialModel;
  const componentKey = model.variantKey ?? model.id;
  const designs = library.models.filter((candidate) => (candidate.variantKey ?? candidate.id) === componentKey);
  const parameters = parametersByModel[model.id];

  const request = useMemo<ModelRequest>(() => ({
    kind,
    mainFile: model.file,
    parameters: renderParametersFor(model, parameters),
    mode: "preview",
    repairStlFacets: kind === "gridfinity",
  }), [kind, model, parameters]);
  const preview = useCadPreview(labelledBins ? null : request, renderModel, model.id);
  const buffer = preview.result?.buffer ?? null;
  const duration = preview.result?.duration;
  const cadExport = useCadExport({
    render: (_mode: "export", signal) => renderModel({ ...request, mode: "export" }, signal),
    download: ({ buffer: stl }) => downloadBlob(new Blob([stl], { type: "model/stl" }), `${cadExportName(model, parameters)}.stl`),
    onStart: () => { setExportStatus(""); setExportError(""); },
    onSuccess: () => setExportStatus("STL exported"),
    onError: (error) => setExportError(error instanceof Error ? error.message : "Could not export the STL."),
  });
  const { exporting } = cadExport;
  const status = exporting ? "Preparing printable STL"
    : exportStatus || (preview.pending ? "Generating preview"
      : preview.error ? "Preview failed"
        : buffer ? `Preview ready · ${formatBytes(buffer.byteLength)}${duration ? ` · ${(duration / 1000).toFixed(1)}s` : ""}` : "");

  useEffect(() => {
    try {
      localStorage.setItem(library.storageKey, JSON.stringify({ parametersByModel }));
    } catch {
      // Rendering remains available when browser storage is disabled.
    }
  }, [library.storageKey, parametersByModel]);

  const groups = useMemo(() => {
    const grouped = new Map<string, ParameterField[]>();
    for (const field of model.fields) {
      grouped.set(field.group, [...(grouped.get(field.group) ?? []), field]);
    }
    return [...grouped.entries()];
  }, [model.fields]);

  const visibleModels = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return componentChoices;
    const matches = library.models.filter((candidate) =>
      `${candidate.name} ${candidate.shortName} ${candidate.category} ${candidate.family ?? ""}`
        .toLowerCase().includes(query));
    const keys = new Set(matches.map((candidate) => candidate.variantKey ?? candidate.id));
    return componentChoices.filter((candidate) => keys.has(candidate.variantKey ?? candidate.id));
  }, [componentChoices, filter, library.models]);

  function chooseModel(nextModel: CadComponentModel) {
    if (!labelledBins && nextModel.id === model.id) return;
    cadExport.cancel();
    setLabelledBins(false);
    setModelId(nextModel.id);
    setParametersByModel((current) => ({
      ...current,
      [nextModel.id]: {
        ...defaultValuesFor(nextModel),
        ...current[nextModel.id],
        ...nextModel.fixedValues,
      },
    }));
    setExportStatus("");
    setExportError("");
  }

  function changeParameter(key: string, value: ParameterValue) {
    setParametersByModel((current) => current[model.id][key] === value ? current : {
      ...current,
      [model.id]: { ...current[model.id], [key]: value },
    });
    setExportStatus("");
    setExportError("");
  }

  function reset() {
    cadExport.cancel();
    setParametersByModel((current) => ({ ...current, [model.id]: defaultValuesFor(model) }));
    setExportError("");
    setExportStatus("");
  }

  return (
    <section aria-label={library.title} className="cad-editor-workspace">
      <aside aria-label="Component library" className="cad-component-panel">
        <header className="cad-editor-title">
          <HelpRow label={library.title} help={library.description}><Title order={1}>{library.title}</Title></HelpRow>
        </header>
        {kind === "underware" && (
          <TextInput
            aria-label="Search components"
            leftSection={<Search aria-hidden="true" size={16} />}
            mx={14}
            my={12}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Search components"
            type="search"
            value={filter}
          />
        )}
        <nav aria-label={`${library.title} components`} className="cad-component-list">
          {visibleModels.map((candidate) => {
            const selected = !labelledBins && (candidate.variantKey ?? candidate.id) === componentKey;
            return (
              <ComponentOption
                accent={candidate.accent}
                description={selected ? model.description : candidate.description}
                key={candidate.id}
                name={kind === "underware" ? candidate.name : candidate.shortName}
                onSelect={() => { if (!selected) chooseModel(candidate); }}
                selected={selected}
              />
            );
          })}
          {isGridfinity && (
            <ComponentOption
              accent="var(--primary)"
              description="Custom compartments, scoops, and engraved labels."
              name="Labelled Bins"
              onSelect={() => {
                cadExport.cancel();
                setLabelledBins(true);
              }}
              selected={labelledBins}
            />
          )}
          {!visibleModels.length && <Text className="cad-empty-search" c="dimmed">No matching components.</Text>}
        </nav>
        <footer className="cad-editor-attribution">
          <span>{library.models.length} SCAD designs</span>
          {library.attribution.map((item) => (
            <a href={item.url} key={item.url} rel="noreferrer" target="_blank">{item.label}</a>
          ))}
        </footer>
      </aside>

      {labelledBins ? <GridfinityBinEditor /> : <>
      <section aria-label="CAD preview" className="cad-preview-panel">
        <header className="cad-preview-header">
          <Stack gap={2}>
            <HelpRow label={model.name} help={model.description}><Title order={2}>{model.name}</Title></HelpRow>
          </Stack>
          <Badge variant="light" style={{ flexShrink: 0 }}>{model.fields.length} parameters</Badge>
        </header>
        <div className="openscad-viewer-stage cad-preview-stage">
          <OpenScadViewer buffer={buffer} />
          {preview.pending && !buffer ? (
            <div className="openscad-render-state"><Box size={30} /><Text fw={600}>Generating preview</Text></div>
          ) : null}
          {buffer && preview.pending ? <Badge className="openscad-mesh-badge is-stale">Updating preview</Badge> : null}
        </div>
        {preview.error || exportError ? <pre className="openscad-error" role="alert">{preview.error || exportError}</pre> : null}
        <footer className="openscad-actionbar">
          <Text c="dimmed" size="sm" mih="2lh" lineClamp={2} role="status">{status}</Text>
          <Group className="cad-preview-actions" gap="xs" wrap="wrap">
            {preview.error && <Button onClick={preview.retry} type="button" variant="default">Retry preview</Button>}
            <Button className="primary-action" disabled={exporting} onClick={() => void cadExport.exportFile("export")} type="button" variant="filled">
              <Download aria-hidden="true" size={17} />Export STL
            </Button>
          </Group>
        </footer>
      </section>

      <aside aria-label="Component parameters" className="cad-parameter-panel">
        <header>
          <Stack gap={2}>
            <Title order={2}>Parameters</Title>
          </Stack>
          <Button aria-label="Reset parameters" className="icon-button" onClick={reset} type="button" variant="subtle">
            <RotateCcw size={16} />
          </Button>
        </header>
        <div className="openscad-parameter-scroll">
          {["gridfinity-rebuilt-bin", "gridfinity-rebuilt-lite-bin", "gridfinity-lid"].includes(model.id) && (
            <BinDimensions
              dimensions={preview.pending || preview.error ? undefined : preview.result?.dimensions}
              pending={preview.pending}
            />
          )}
          {designs.length > 1 && (
            <NativeSelect
              data={designs.map((design) => ({ label: design.family ?? design.name, value: design.id }))}
              label="Design"
              mx="sm"
              mb="sm"
              onChange={(event) => {
                const nextDesign = designs.find((design) => design.id === event.currentTarget.value);
                if (nextDesign) chooseModel(nextDesign);
              }}
              value={model.id}
            />
          )}
          <FormSections
            key={modelId}
            sections={groups.map(([title, fields]) => ({
              title,
              content: (
                <div className="cad-parameter-fields">
                  {fields.map((field) => (
                    <div key={field.key} data-compact={field.type === "number" || undefined}>
                      <ParameterControl
                        helpWithinPortal
                        onChange={(value) => changeParameter(field.key, value)}
                        parameter={field}
                        value={parameters[field.key] ?? field.defaultValue}
                      />
                    </div>
                  ))}
                </div>
              ),
            }))}
          />
        </div>
        <Text className="cad-fit-warning" c="var(--warning)" size="sm" mx="md" mb="md" mt="auto" p="sm">Fit depends on printer, material, and tolerances. Test a small component first.</Text>
      </aside>
      </>}
    </section>
  );
}
