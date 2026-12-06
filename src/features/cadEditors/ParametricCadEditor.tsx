import {
  Box,
  Check,
  Download,
  RotateCcw,
  Search,
} from "lucide-react";
import { Accordion, Badge, Button, Group, Stack, Text, TextInput, Title, UnstyledButton } from "@mantine/core";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { formatBytes } from "../../app/format";
import { downloadBlob } from "../../rendering";
import { runScad, type CadRenderResult, type ScadRequest } from "../cad/browserCad";
import { useCadPreview } from "../cad/useCadPreview";
import { OpenScadViewer } from "../openscad/OpenScadViewer";
import {
  cadEditorLibraries,
  defaultValuesFor,
  renderParametersFor,
  type CadComponentModel,
  type CadEditorKind,
} from "./libraries";
import { ParameterControl } from "./ParameterControl";
import { GridfinityBinEditor } from "./GridfinityBinEditor";
import { HelpRow } from "../../components/FieldHelp";
import type { ParameterField, ParameterValue } from "./underwareModels";

type StoredEditorState = {
  labelledBins?: boolean;
  modelId?: string;
  parameters?: Record<string, ParameterValue>;
};

function loadStoredState(kind: CadEditorKind): StoredEditorState {
  try {
    return JSON.parse(localStorage.getItem(cadEditorLibraries[kind].storageKey) || "{}") as StoredEditorState;
  } catch {
    return {};
  }
}

export function ParametricCadEditor({ kind }: { kind: CadEditorKind }) {
  const library = cadEditorLibraries[kind];
  const initialState = useMemo(() => loadStoredState(kind), [kind]);
  const initialModel = library.models.find((model) => model.id === initialState.modelId) ?? library.models[0];
  const [labelledBins, setLabelledBins] = useState(kind === "gridfinity" && initialState.labelledBins === true);
  const [modelId, setModelId] = useState(initialModel.id);
  const [parameters, setParameters] = useState<Record<string, ParameterValue>>(() => ({
    ...defaultValuesFor(initialModel),
    ...initialState.parameters,
    ...initialModel.fixedValues,
  }));
  const [filter, setFilter] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState("");
  const [exportError, setExportError] = useState("");
  const requestControllerRef = useRef<AbortController | null>(null);
  const model = library.models.find((candidate) => candidate.id === modelId) ?? library.models[0];

  const request = useMemo<ScadRequest>(() => ({
    files: model.requiredFiles
      ? library.sourceFiles.filter(({ name }) => model.requiredFiles?.includes(name))
      : library.sourceFiles,
    mainFile: model.file,
    parameters: renderParametersFor(model, parameters),
    mode: "preview",
  }), [library.sourceFiles, model, parameters]);
  const preview = useCadPreview(labelledBins ? null : request, runScad<CadRenderResult>, model.id);
  const buffer = preview.result?.buffer ?? null;
  const duration = preview.result?.duration;
  const status = exporting ? "Preparing printable STL"
    : exportStatus || (preview.pending ? "Generating preview"
      : preview.error ? "Preview failed"
        : buffer ? `Preview ready · ${formatBytes(buffer.byteLength)}${duration ? ` · ${(duration / 1000).toFixed(1)}s` : ""}` : "");

  useEffect(() => () => requestControllerRef.current?.abort(), []);

  useEffect(() => {
    try {
      localStorage.setItem(library.storageKey, JSON.stringify({ labelledBins, modelId, parameters }));
    } catch {
      // Rendering remains available when browser storage is disabled.
    }
  }, [labelledBins, library.storageKey, modelId, parameters]);

  const groups = useMemo(() => {
    const grouped = new Map<string, ParameterField[]>();
    for (const field of model.fields) {
      grouped.set(field.group, [...(grouped.get(field.group) ?? []), field]);
    }
    return [...grouped.entries()];
  }, [model.fields]);

  const visibleModels = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return query
      ? library.models.filter((candidate) =>
          `${candidate.name} ${candidate.shortName} ${candidate.category} ${candidate.family ?? ""}`
            .toLowerCase()
            .includes(query))
      : library.models;
  }, [filter, library.models]);

  const modelGroups = useMemo(() => {
    const grouped = new Map<string, CadComponentModel[]>();
    for (const candidate of visibleModels) {
      const label = [candidate.family, candidate.category].filter(Boolean).join(" · ");
      grouped.set(label, [...(grouped.get(label) ?? []), candidate]);
    }
    return [...grouped.entries()];
  }, [visibleModels]);

  function chooseModel(nextModel: CadComponentModel) {
    requestControllerRef.current?.abort();
    setLabelledBins(false);
    setModelId(nextModel.id);
    setParameters(defaultValuesFor(nextModel));
    setExportStatus("");
    setExportError("");
  }

  function changeParameter(key: string, value: ParameterValue) {
    setParameters((current) => current[key] === value ? current : { ...current, [key]: value });
    setExportStatus("");
    setExportError("");
  }

  function reset() {
    requestControllerRef.current?.abort();
    setParameters(defaultValuesFor(model));
    setExportError("");
    setExportStatus("");
  }

  async function exportStl() {
    if (requestControllerRef.current) return;
    const controller = new AbortController();
    requestControllerRef.current = controller;
    setExporting(true);
    setExportStatus("");
    setExportError("");
    try {
      const { buffer: stl } = await runScad<CadRenderResult>({ ...request, mode: "export" }, controller.signal);
      if (controller.signal.aborted) return;
      if (stl.byteLength <= 84) throw new Error("The CAD engine returned an empty STL.");
      downloadBlob(new Blob([stl], { type: "model/stl" }), `${model.id}.stl`);
      setExportStatus("STL exported");
    } catch (error) {
      if (!controller.signal.aborted) {
        setExportError(error instanceof Error ? error.message : "Could not export the STL.");
      }
    } finally {
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
        setExporting(false);
      }
    }
  }

  const showLabelledBins = kind === "gridfinity"
    && "labelled bins & trays gridfinity compartments hardware".includes(filter.trim().toLowerCase());

  return (
    <section aria-label={library.title} className="cad-editor-workspace">
      <aside aria-label="Component library" className="cad-component-panel">
        <header className="cad-editor-title">
          <HelpRow label={library.title} help={library.description}><Title order={1}>{library.title}</Title></HelpRow>
        </header>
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
        <nav aria-label={`${library.title} components`} className="cad-component-list">
          {showLabelledBins && (
            <section>
              <UnstyledButton
                aria-pressed={labelledBins}
                className={labelledBins ? "is-active" : ""}
                onClick={() => {
                  requestControllerRef.current?.abort();
                  setLabelledBins(true);
                }}
                type="button"
              >
                <span aria-hidden="true" style={{ "--cad-model-accent": "var(--primary)" } as CSSProperties}>L</span>
                <span><strong>Labelled bins &amp; trays</strong><small>Custom compartments, scoops, and engraved labels.</small></span>
                {labelledBins && <Check aria-hidden="true" size={15} />}
              </UnstyledButton>
            </section>
          )}
          {modelGroups.map(([group, models]) => (
            <section key={group}>
              <Text className="cad-component-group" fw={600} size="sm">{group}</Text>
              {models.map((candidate) => (
                <UnstyledButton
                  aria-pressed={!labelledBins && candidate.id === model.id}
                  className={!labelledBins && candidate.id === model.id ? "is-active" : ""}
                  key={candidate.id}
                  onClick={() => chooseModel(candidate)}
                  p="sm"
                  bg={!labelledBins && candidate.id === model.id ? "var(--accent-soft)" : "transparent"}
                  style={{ display: "flex", gap: 10, width: "100%", minHeight: 64, borderRadius: "var(--mantine-radius-md)" }}
                  type="button"
                >
                  <span className="cad-model-accent" style={{ "--cad-model-accent": candidate.accent } as CSSProperties}>
                    {candidate.shortName.slice(0, 1)}
                  </span>
                  <Stack align="flex-start" gap={0} style={{ flex: 1, minWidth: 0 }}>
                    <Text fw={600} size="sm">{candidate.shortName}</Text>
                    <Text c="dimmed" size="xs" lineClamp={2}>{candidate.description}</Text>
                  </Stack>
                  {!labelledBins && candidate.id === model.id ? <Check aria-hidden="true" size={15} /> : null}
                </UnstyledButton>
              ))}
            </section>
          ))}
          {!visibleModels.length && !showLabelledBins ? <Text className="cad-empty-search" c="dimmed">No matching components.</Text> : null}
        </nav>
        <footer className="cad-editor-attribution">
          <span>
            {library.sourceFiles.length} pre-loaded SCAD {library.sourceFiles.length === 1 ? "file" : "files"}
          </span>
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
            <Button className="primary-action" disabled={exporting} onClick={() => void exportStl()} type="button" variant="filled">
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
          <Accordion key={modelId} defaultValue={groups.map((_, index) => `group-${index}`)} multiple>
            {groups.map(([group, fields], index) => (
              <Accordion.Item key={group} value={`group-${index}`}>
                <Accordion.Control>{group}</Accordion.Control>
                <Accordion.Panel>
                  <Stack gap="sm">
                    {fields.map((field) => (
                      <ParameterControl
                        key={field.key}
                        onChange={(value) => changeParameter(field.key, value)}
                        parameter={field}
                        value={parameters[field.key] ?? field.defaultValue}
                      />
                    ))}
                  </Stack>
                </Accordion.Panel>
              </Accordion.Item>
            ))}
          </Accordion>
        </div>
        <Text className="cad-fit-warning" c="var(--warning)" size="sm" mx="md" mb="md" mt="auto" p="sm">Fit depends on printer, material, and tolerances. Test a small component first.</Text>
      </aside>
      </>}
    </section>
  );
}
