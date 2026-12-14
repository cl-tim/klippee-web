import { readFile } from "node:fs/promises";
import process from "node:process";
import { collectRuntimeDefinedVars, findUndefinedCssVars } from "./css-var-audit.mjs";

const textSourcePaths = {
  app: "src/App.tsx",
  appConstants: "src/app/constants.ts",
  authPanel: "src/features/workflows/AuthPanel.tsx",
  pythonCad: "server/browser_cad.py",
  openScadWorker: "src/features/cad/openScad.worker.ts",
  css: "src/styles.css",
  editor: "src/KlipperEditor.tsx",
  indexHtml: "index.html",
  logDiagnosticsView: "src/features/logDiagnostics/LogDiagnosticsView.tsx",
  modalShell: "src/components/ModalShell.tsx",
  openScadView: "src/features/openscad/OpenScadView.tsx",
  openScadWorkspaceStorage: "src/features/openscad/workspaceStorage.ts",
  orcaWorkspaceView: "src/features/workflows/OrcaWorkspaceView.tsx",
  printerSyncPanel: "src/features/workflows/PrinterSyncPanel.tsx",
  printersView: "src/features/workflows/PrintersView.tsx",
  publicConfigWorkspace: "src/features/workflows/PublicConfigWorkspace.tsx",
  registryPublisherModal: "src/features/workflows/components/RegistryPublisherModal.tsx",
  registryView: "src/features/workflows/RegistryView.tsx",
  scadConverter: "server/scad_to_build123d.py",
  scadConverterView: "src/features/scadConverter/ScadToBuild123dView.tsx",
  scadImports: "worker/routes/scadImports.ts",
  setupDev: "scripts/setup-dev.mjs",
  slicerConfigImportConfirmModal: "src/features/workflows/components/ConfigImportConfirmModal.tsx",
  slicerPrinterCard: "src/features/workflows/components/PrinterCard.tsx",
  slicerPrinterPickerModal: "src/features/workflows/components/PrinterPickerModal.tsx",
  slicerWorkspaceEditor: "src/features/workflows/components/WorkspaceEditor.tsx",
  slicerWorkspaceFileBrowser: "src/features/workflows/components/WorkspaceFileBrowser.tsx",
  slicerWorkspaceRecoveryModal: "src/features/workflows/components/WorkspaceRecoveryModal.tsx",
  slicerWorkspaceView: "src/features/workflows/SlicerWorkspaceView.tsx",
  webManifest: "public/site.webmanifest",
};

const binarySourcePaths = {
  appIcon: "public/icon-512.png",
  favicon: "public/favicon-32x32.png",
  socialPreview: "public/social-preview.png",
};

const sources = {};
await Promise.all([
  ...Object.entries(textSourcePaths).map(async ([name, filePath]) => {
    sources[name] = await readFile(filePath, "utf8");
  }),
  ...Object.entries(binarySourcePaths).map(async ([name, filePath]) => {
    sources[name] = await readFile(filePath);
  }),
]);

const {
  app,
  appConstants,
  appIcon,
  authPanel,
  pythonCad,
  openScadWorker,
  css,
  editor,
  favicon,
  indexHtml,
  logDiagnosticsView,
  modalShell,
  openScadView,
  openScadWorkspaceStorage,
  orcaWorkspaceView,
  printerSyncPanel,
  printersView,
  publicConfigWorkspace,
  registryPublisherModal,
  registryView,
  scadConverter,
  scadConverterView,
  scadImports,
  setupDev,
  slicerConfigImportConfirmModal,
  slicerPrinterCard,
  slicerPrinterPickerModal,
  slicerWorkspaceEditor,
  slicerWorkspaceFileBrowser,
  slicerWorkspaceRecoveryModal,
  slicerWorkspaceView,
  socialPreview,
  webManifest,
} = sources;

const failures = [];

function assert(condition, message) {
  if (!condition) {
    failures.push(message);
  }
}

const workflowViews = [
  authPanel,
  printersView,
  registryView,
  publicConfigWorkspace,
  slicerWorkspaceView,
  printerSyncPanel,
  slicerPrinterCard,
  slicerWorkspaceFileBrowser,
  slicerWorkspaceEditor,
  slicerWorkspaceRecoveryModal,
  registryPublisherModal,
  slicerPrinterPickerModal,
  slicerConfigImportConfirmModal,
].join("\n");
const normalizedCss = css.replaceAll("\r\n", "\n");
const socialPreviewDimensions = {
  height: socialPreview.readUInt32BE(20),
  width: socialPreview.readUInt32BE(16),
};
const faviconDimensions = {
  height: favicon.readUInt32BE(20),
  width: favicon.readUInt32BE(16),
};
const appIconDimensions = {
  height: appIcon.readUInt32BE(20),
  width: appIcon.readUInt32BE(16),
};

assert(indexHtml.includes('property="og:title"'), "Open Graph title metadata is missing");
assert(indexHtml.includes('property="og:description"'), "Open Graph description metadata is missing");
const canonicalUrl = indexHtml.match(/rel="canonical" href="(https:\/\/[^"]+\/)"\s*\/?\s*>/)?.[1];
assert(canonicalUrl, "Canonical site URL is missing");
assert(
  indexHtml.includes(`property="og:image" content="${new URL("social-preview.png", canonicalUrl).href}"`),
  "Open Graph image must use an absolute URL on the canonical site",
);
assert(indexHtml.includes('content="1200"') && indexHtml.includes('content="630"'), "Social image dimensions are missing");
assert(
  socialPreviewDimensions.width === 1200 && socialPreviewDimensions.height === 630,
  "Open Graph image must be 1200x630",
);
assert(faviconDimensions.width === 32 && faviconDimensions.height === 32, "Favicon must be square at 32x32");
assert(appIconDimensions.width === 512 && appIconDimensions.height === 512, "High-resolution app icon must be 512x512");
assert(indexHtml.includes('name="twitter:card" content="summary_large_image"'), "Large Twitter card metadata is missing");
assert(
  JSON.parse(webManifest).icons.some((icon) => icon.src === "/icon-512.png" && icon.sizes === "512x512"),
  "Web manifest must expose a square high-resolution Klippee icon",
);

// App.shell.test.tsx exercises navigation, support links, protected routes and account controls.
assert(!appConstants.includes("STL Tools") && !app.includes('/stl-tools'), "Removed STL tools must not remain in navigation or routing");
assert(app.includes('from "./app/constants"'), "App shell should import shared app constants");
assert(
  ["PrintersView", "SlicerWorkspaceView", "OrcaWorkspaceView", "RegistryView"].every((view) =>
    app.includes(`lazy(() => import("./features/workflows/${view}")`)),
  "Printer, workspace, and Shared Configs views should load from separate route modules",
);
assert(workflowViews.includes("export function SlicerWorkspaceView"), "Slicer workspace view should live in the workflow feature module");
assert(!app.includes("function WorkflowView"), "Old setup WorkflowView scaffold should stay removed");

// App.registry and the registry component tests check the reviewed candidate and publish requests.
assert(app.includes("<OpenScadView"), "OpenSCAD Studio route is missing");
assert(
  app.includes("<ScadToBuild123dView")
    && app.includes('path="/scad-to-build123d"')
    && scadConverterView.includes('kind: "flattened"')
    && scadConverterView.includes('className="scad-converter-workspace"')
    && css.includes(".scad-converter-panes"),
  "The OpenSCAD to build123d converter route, view, and layout must stay wired together",
);
assert(
  pythonCad.includes("convert_csg(payload")
    && openScadWorker.includes("safePath(request.mainFile)")
    && scadConverter.includes("def convert_csg")
    && scadConverter.includes("_unsupported"),
  "OpenSCAD to build123d conversion must reuse the validated file staging and report unsupported operations",
);
// dev-smoke.mjs opens each CAD route and checks its default preview in Chromium.
// Model sources, attribution, previews and exports are exercised in the CAD editor tests.
assert(
  css.includes(".cad-editor-workspace")
    && css.includes("grid-template-columns: minmax(250px, 0.78fr) minmax(420px, 1.55fr) minmax(280px, 0.9fr)")
    && css.includes("@media (max-width: 1040px)"),
  "Focused CAD editors need a three-panel desktop layout and a narrow-screen fallback",
);
assert(app.includes("<LogDiagnosticsView"), "Log Diagnostics route is missing");
assert(logDiagnosticsView.includes('className="log-diagnostics"'), "Log Diagnostics workspace surface is missing");
// LogDiagnosticsView.test.tsx checks the exported HTML report and its findings.
assert(openScadView.includes('className="openscad-workspace"'), "OpenSCAD workspace surface is missing");
// OpenScadView.test.tsx covers imports, help, editable parameters and read-only reconstruction output.
assert(openScadView.includes("runScad"), "CAD rendering must use the browser worker");
assert(
  pythonCad.includes("render_build123d_payload(payload"),
  "build123d rendering must use the validated reconstruction plan",
);
assert(
  openScadWorkspaceStorage.includes("openScadWorkspaceStorageName")
    && openScadWorkspaceStorage.includes("storage.saveStored")
    && openScadView.includes("useAccountStorage"),
  "OpenSCAD workspace persistence must remain account-scoped",
);
assert(scadImports.includes("maxImportTotalBytes") && scadImports.includes("safeRemoteUrl"), "Remote SCAD imports need size and URL safety checks");
assert(
  css.includes("grid-template-rows: auto minmax(0, 1fr) auto auto auto;"),
  "OpenSCAD preview must shrink within the available browser height",
);
assert(
  normalizedCss.includes(".openscad-source-editor {\n  flex: 1;\n  min-height: 0;"),
  "OpenSCAD source editor must scroll instead of increasing the page height",
);
assert(pythonCad.includes("TemporaryDirectory"), "CAD processing must use temporary workspaces");
assert(openScadWorker.includes('request.mode === "preview" ? 24 : 48'), "OpenSCAD previews should use Draft facets and exports should use Normal facets");
assert(app.includes("<OrcaWorkspaceView"), "Orca workspace route is missing");
assert(orcaWorkspaceView.includes("export function OrcaWorkspaceView"), "Orca workspace view should live in the workflow feature module");
assert(!app.includes("kofiWidgetOverlay"), "Ko-fi floating widget should stay removed; use the sidebar link instead");
assert(!app.includes("overlay-widget.js"), "Ko-fi overlay script should not load");

assert(modalShell.includes("Modal.Overlay") && modalShell.includes("zIndex={200}"), "Modal overlay must sit above app and workspace navigation");
assert(modalShell.includes('"login-modal": 420'), "Login dialog should retain its focused width");
assert(css.includes(".sidebar-auth-slot") && css.includes("margin-top: auto"), "Auth panel should stay anchored low in the sidebar");
assert(authPanel.includes('className="sign-out-button" color="red"'), "Sign out action should use Mantine danger styling");
assert(css.includes(".printer-summary-row"), "Selected printer summary row should support the edit action");
assert(workflowViews.includes("<PageHeader"), "Workflow routes should use the shared page header");
assert(workflowViews.includes("<ModalShell"), "Workflow dialogs should use the shared Mantine modal shell");
assert(workflowViews.includes("<SearchField"), "Package search should use the shared search field");
// App.printers.test.tsx and App.workspace.test.tsx exercise starter selection, printer setup,
// sync-state transitions, CLI guidance, desktop setup, and the Install route.
assert(printersView.includes("PrinterSyncPanel"), "Printer sync should live on the Printers page");
assert(
  normalizedCss.includes(".cli-install-card,\n.cli-command-card {\n  width: 100%;\n}"),
  "CLI instructions should use the full printer detail width",
);
assert(
  normalizedCss.includes(".printer-management-shell {\n  display: grid;") &&
    normalizedCss.includes("grid-template-columns: minmax(250px, 300px) minmax(0, 1fr);"),
  "Printers page should use a stable fleet and detail layout",
);
assert(
  css.includes("@media (max-width: 980px)") && css.includes(".printer-management-tabs"),
  "Printer management should provide a compact responsive layout and progressive sections",
);
assert(css.includes("--control-height: 2.75rem") && css.includes("--text-body: 1rem") && css.includes("--text-secondary: 0.875rem"), "Readable shared type and control sizing tokens are missing");
assert(registryView.includes('className="registry-view"'), "Registry should use its bounded catalog layout");
assert(
  css.includes(".registry-view") && css.includes("width: min(100%, 1180px)"),
  "Registry catalog must stay contained on wide screens",
);
assert(css.includes("@media (max-width: 980px)"), "Tablet responsive breakpoint is missing");
assert(css.includes("@media (max-width: 560px)"), "Mobile responsive breakpoint is missing");
assert(css.includes(".slicer-layout") && css.includes("grid-template-columns"), "Slicer layout grid is missing");
assert(
  !css.includes("@media (max-width: 1700px)") &&
    css.includes("min-height: clamp(480px, 62dvh, 720px)"),
  "Klipper workspace layout must keep its bounded editor height without an oversized breakpoint",
);
// App.shell.test.tsx and App.workspace.test.tsx cover app-menu controls and
// rendered workspace drawer, recovery, and variable interactions.
assert(
  css.includes(".app-shell.is-navigation-collapsed") &&
    css.includes(".sidebar.is-collapsed .tab"),
  "Collapsed app navigation must retain its layout styling",
);
assert(
  normalizedCss.includes(".workspace-layout > *,\n.slicer-layout > *") &&
    normalizedCss.includes(".workspace-layout,\n  .slicer-layout,") &&
    normalizedCss.includes("grid-template-columns: minmax(0, 1fr)"),
  "Klipper workspace panels must stack and remain contained below the tablet breakpoint",
);
assert(css.includes(".klipper-editor .cm-editor"), "Editor pane styling is missing");
assert(css.includes(".klipper-editor .cm-content"), "Editor content styling is missing");
assert(css.includes("white-space: pre"), "Editor content must remain visible when CodeMirror inline styles are blocked");
assert(
  normalizedCss.includes(".klipper-editor .cm-lineNumbers {") &&
    normalizedCss.includes("flex: 0 0 5ch;") &&
    normalizedCss.includes("width: 5ch;"),
  "CodeMirror line numbers must keep a stable width across files",
);
assert(
  editor.includes("{ dark: true }") &&
    normalizedCss.includes(".cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground") &&
    normalizedCss.includes("rgba(103, 216, 189, 0.18) !important"),
  "CodeMirror selections must use the high-contrast dark-theme highlight",
);
assert(!css.includes(".cm-gutterElement {\n  box-sizing: border-box;\n  min-height"), "CodeMirror gutter elements must not force a fake line row");
assert(css.includes(".cm-variable-tooltip"), "Contextual variable tooltip styling is missing");
assert(!editor.includes('return "section"'), "CodeMirror stream language should not emit an unsupported section highlight token");
assert(
  app.includes('className="sidebar-project-links"') && css.includes(".sidebar-project-links"),
  "Sidebar project links need a shared layout",
);
assert(
  setupDev.includes('"wrangler"') &&
    setupDev.includes('"d1"') &&
    setupDev.includes('"migrations"') &&
    setupDev.includes('"apply"') &&
    setupDev.includes('"DB"') &&
    setupDev.includes('"--local"'),
  "setup:dev must apply local D1 migrations so localhost testing has a schema",
);

const runtimeDefinedVars = await collectRuntimeDefinedVars();
for (const problem of findUndefinedCssVars(css, runtimeDefinedVars)) {
  failures.push(`src/styles.css:${problem.line} uses var(${problem.name}) but ${problem.name} is never defined`);
}

if (failures.length > 0) {
  for (const message of failures) {
    console.error(`not ok - ${message}`);
  }
  console.error(`${failures.length} UI guardrail failure${failures.length === 1 ? "" : "s"}`);
  process.exit(1);
}

console.log("ok - UI guardrails for architecture, static assets, CSS tokens, and responsive breakpoints");
