import {
  BookOpen,
  Cable,
  CheckCircle2,
  ExternalLink,
  FileSliders,
  FileSearch,
  GitFork,
  Grid3X3,
  Heart,
  LayoutGrid,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  PinOff,
  Printer,
  ScrollText,
  X,
} from "lucide-react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ActionIcon, Alert, AppShell as MantineAppShell, Button, Group, NavLink, ScrollArea, Stack, Text } from "@mantine/core";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation, useMatch } from "react-router";
import { cadTabs, klippeeDocumentationUrl, klippeeSourceUrl, primaryTabs, tabLabels, tabPaths } from "./app/constants";
import { CreditsView } from "./app/CreditsView";
import { AccountStorageProvider } from "./app/contexts/AccountStorageContext";
import { KlippeeProvider } from "./app/contexts/KlippeeProvider";
import { useAppShellContext } from "./app/contexts/useAppShellContext";
import { useAccountStorageStatus } from "./app/contexts/useAccountStorage";
import { usePackageContext } from "./app/contexts/usePackageContext";
import { usePrinterContext } from "./app/contexts/usePrinterContext";
import { useAuthSession } from "./app/hooks/useAuthSession";
import { AuthRequiredPanel, EmptyPanel } from "./components/common";
import { AuthPanel } from "./features/workflows/AuthPanel";
import { createAppQueryClient } from "./app/queryClient";
import type { Tab } from "./app/types";
import { UiProvider } from "./app/UiProvider";
import { Separator } from "./components/ui/separator";
import { loadGlobalStored, saveGlobalStored } from "./storage";

const ParametricCadEditor = lazy(() => import("./features/cadEditors/ParametricCadEditor").then((module) => ({ default: module.ParametricCadEditor })));
const OpenScadView = lazy(() => import("./features/openscad/OpenScadView").then((module) => ({ default: module.OpenScadView })));
const ScadToBuild123dView = lazy(() => import("./features/scadConverter/ScadToBuild123dView").then((module) => ({ default: module.ScadToBuild123dView })));
const LogDiagnosticsView = lazy(() => import("./features/logDiagnostics/LogDiagnosticsView").then((module) => ({ default: module.LogDiagnosticsView })));
const PublicAssetView = lazy(() => import("./features/workflows/PublicAssetView").then((module) => ({ default: module.PublicAssetView })));
const PrintersView = lazy(() => import("./features/workflows/PrintersView").then((module) => ({ default: module.PrintersView })));
const KlipperWorkspaceView = lazy(() => import("./features/workflows/SlicerWorkspaceView").then((module) => ({ default: module.SlicerWorkspaceView })));
const OrcaWorkspaceView = lazy(() => import("./features/workflows/OrcaWorkspaceView").then((module) => ({ default: module.OrcaWorkspaceView })));
const RegistryView = lazy(() => import("./features/workflows/RegistryView").then((module) => ({ default: module.RegistryView })));
const PrinterDetailsModal = lazy(() => import("./features/workflows/PrinterDetailsModal").then((module) => ({ default: module.PrinterDetailsModal })));

const tabIcons = {
  Diagnostics: FileSearch,
  Gridfinity: Grid3X3,
  OpenGrid: LayoutGrid,
  Printers: Printer,
  Registry: BookOpen,
  Setup: CheckCircle2,
  Slicer: FileSliders,
  Underware: Cable,
};

export function App() {
  return (
    <UiProvider><BrowserRouter>
      <ScrollToTop />
      <ResolvedSessionApp />
    </BrowserRouter></UiProvider>
  );
}

function ResolvedSessionApp() {
  const authSession = useAuthSession();
  if (!authSession.authChecked) {
    return (
      <main className="workbench">
        <EmptyPanel title="Loading Klippee" />
      </main>
    );
  }

  const identityKey = authSession.authUser?.id ?? "anonymous";
  return (
    <AccountStorageProvider key={identityKey} userId={authSession.authUser?.id ?? null}>
      <AppQueryProvider>
        <KlippeeProvider authSession={authSession}>
          <AppShell />
        </KlippeeProvider>
      </AppQueryProvider>
    </AccountStorageProvider>
  );
}

// Lives inside the identity-keyed AccountStorageProvider subtree on purpose:
// switching accounts remounts it, giving each signed-in identity a fresh query
// cache exactly like the pre-query-library hooks whose state also reset on the
// identity remount.
function AppQueryProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createAppQueryClient);
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);

  useEffect(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    const main = document.getElementById("main-content");
    if (main) {
      main.scrollTop = 0;
      if (previousPath.current !== pathname) main.focus({ preventScroll: true });
    }
    previousPath.current = pathname;
  }, [pathname]);

  return null;
}

function AppShell() {
  const { activeTab } = useAppShellContext();
  const { key: navigationKey } = useLocation();
  const creditsActive = useMatch("/credits") !== null;
  const activePrimaryTab = creditsActive ? undefined : activeTab;
  const storageStatus = useAccountStorageStatus();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationToggleRef = useRef<HTMLButtonElement>(null);
  const [appNavigationExpanded, setAppNavigationExpanded] = useState(
    () => loadGlobalStored("appNavigationExpanded", true),
  );
  const [appNavigationPinned, setAppNavigationPinned] = useState(
    () => loadGlobalStored("appNavigationPinned", true),
  );
  const sidebarLinkStyles = {
    root: { minHeight: 44, borderRadius: "var(--mantine-radius-md)", paddingInline: appNavigationExpanded ? 12 : 0 },
    label: { fontSize: "1rem" },
    section: { marginInlineEnd: appNavigationExpanded ? 10 : 0 },
  };

  useEffect(() => {
    if (!navigationOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      // The active overlay owns Escape and returns focus to the open navigation.
      const overlaySelector = '[role="dialog"], [role="menu"]';
      const fromOverlay = event.target instanceof Element && event.target.closest(overlaySelector);
      if (event.key === "Escape" && !fromOverlay && !document.querySelector(overlaySelector)) {
        setNavigationOpen(false);
        navigationToggleRef.current?.focus();
      }
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [navigationOpen]);

  // Navigation itself happens through the router links below; this only
  // handles the shell chrome (mobile menu, unpinned sidebar collapse).
  function handleNavigationSelect() {
    setNavigationOpen(false);
    if (!appNavigationPinned) {
      setAppNavigationExpanded(false);
      saveGlobalStored("appNavigationExpanded", false);
    }
  }

  function renderTab(tab: Tab) {
    const active = activePrimaryTab === tab;
    const Icon = tabIcons[tab];
    return (
      <NavLink
        active={active}
        aria-current={active ? "page" : undefined}
        aria-label={tabLabels[tab]}
        className={active ? "tab is-active" : "tab"}
        component={Link}
        key={tab}
        label={tabLabels[tab]}
        leftSection={<Icon aria-hidden="true" size={20} />}
        onClick={handleNavigationSelect}
        styles={sidebarLinkStyles}
        title={appNavigationExpanded ? undefined : tabLabels[tab]}
        to={tabPaths[tab]}
      />
    );
  }

  function toggleAppNavigation() {
    const nextExpanded = !appNavigationExpanded;
    setAppNavigationExpanded(nextExpanded);
    saveGlobalStored("appNavigationExpanded", nextExpanded);
  }

  function toggleAppNavigationPin() {
    const nextPinned = !appNavigationPinned;
    setAppNavigationPinned(nextPinned);
    saveGlobalStored("appNavigationPinned", nextPinned);
    if (nextPinned) {
      setAppNavigationExpanded(true);
      saveGlobalStored("appNavigationExpanded", true);
    }
  }

  return (
    <MantineAppShell
      className={appNavigationExpanded ? "app-shell" : "app-shell is-navigation-collapsed"}
      header={{ height: { base: 68, sm: 0 } }}
      navbar={{ width: appNavigationExpanded ? 280 : 80, breakpoint: "sm", collapsed: { mobile: !navigationOpen } }}
      padding={{ base: "md", sm: "xl" }}
      styles={{ root: { display: "block", height: "100dvh", overflow: "hidden" } }}
    >
      <a className="skip-link" href="#main-content">Skip to content</a>
      <MantineAppShell.Header hiddenFrom="sm" px="md">
        <Group justify="space-between" h="100%">
          <Group gap="sm"><img alt="" src="/logo.webp" width={36} height={36} /><Text fw={700}>Klippee</Text></Group>
          <ActionIcon
            ref={navigationToggleRef}
            aria-controls="primary-navigation"
            aria-expanded={navigationOpen}
            aria-label={navigationOpen ? "Close navigation menu" : "Open navigation menu"}
            onClick={() => setNavigationOpen((open) => !open)}
            type="button"
          >{navigationOpen ? <X size={22} /> : <Menu size={22} />}</ActionIcon>
        </Group>
      </MantineAppShell.Header>
      <MantineAppShell.Navbar
        onBlurCapture={(event) => {
          const next = event.relatedTarget;
          if (navigationOpen && next instanceof Element && !event.currentTarget.contains(next)
            && next !== navigationToggleRef.current && !next.closest('[role="dialog"], [role="menu"]')) setNavigationOpen(false);
        }}
        className={[
          "sidebar",
          navigationOpen ? "is-menu-open" : "",
          appNavigationExpanded ? "" : "is-collapsed",
          appNavigationPinned ? "is-pinned" : "",
        ].filter(Boolean).join(" ")}
        aria-label="Klippee navigation"
        p="md"
        bg="var(--bg-rail)"
      >
        <MantineAppShell.Section grow component={ScrollArea} className="sidebar-main" offsetScrollbars>
          <div className="sidebar-header-row">
            <div className="brand-lockup">
              <img alt="" className="brand-logo" src="/logo.webp" width={36} height={36} />
              <div>
                <Text fw={700} size="lg">Klippee</Text>
              </div>
            </div>
            <div className="desktop-sidebar-controls">
              {appNavigationExpanded ? (
                <ActionIcon
                  aria-label={appNavigationPinned ? "Unpin app menu" : "Pin app menu"}
                  aria-pressed={appNavigationPinned}
                  className={appNavigationPinned ? "sidebar-control is-active" : "sidebar-control"}
                  onClick={toggleAppNavigationPin}
                  title={appNavigationPinned ? "Unpin app menu" : "Pin app menu open"}
                  type="button"
                >
                  {appNavigationPinned ? <PinOff size={16} /> : <Pin size={16} />}
                </ActionIcon>
              ) : null}
              <ActionIcon
                aria-label={appNavigationExpanded ? "Collapse app menu" : "Expand app menu"}
                className="sidebar-control"
                onClick={toggleAppNavigation}
                title={appNavigationExpanded ? "Collapse app menu" : "Expand app menu"}
                type="button"
              >
                {appNavigationExpanded ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
              </ActionIcon>
            </div>
          </div>
          <nav className="tab-list" aria-label="Primary" id="primary-navigation">
            {primaryTabs.map(renderTab)}
            <div className="sidebar-nav-group" role="group" aria-labelledby="sidebar-cad-label">
              <span className="sidebar-nav-group-label" id="sidebar-cad-label">CAD</span>
              {cadTabs.map(renderTab)}
            </div>
          </nav>
        </MantineAppShell.Section>
        <MantineAppShell.Section className="sidebar-auth-slot">
          <Separator />
          <nav aria-label="Project links" className="sidebar-project-links">
            <NavLink
              aria-label="Documentation"
              className="tab"
              href={klippeeDocumentationUrl}
              label="Documentation"
              leftSection={<ExternalLink size={20} aria-hidden="true" />}
              rel="noopener noreferrer"
              styles={sidebarLinkStyles}
              target="_blank"
              title={appNavigationExpanded ? undefined : "Documentation"}
            />
            <NavLink
              aria-label="GitHub"
              className="tab"
              href={klippeeSourceUrl}
              label="GitHub"
              leftSection={<GitFork size={20} aria-hidden="true" />}
              rel="noopener noreferrer"
              styles={sidebarLinkStyles}
              target="_blank"
              title={appNavigationExpanded ? undefined : "GitHub"}
            />
            <NavLink
              active={creditsActive}
              aria-current={creditsActive ? "page" : undefined}
              aria-label="Credits"
              className={creditsActive ? "tab is-active" : "tab"}
              component={Link}
              label="Credits"
              leftSection={<ScrollText size={20} aria-hidden="true" />}
              onClick={handleNavigationSelect}
              styles={sidebarLinkStyles}
              title={appNavigationExpanded ? undefined : "Credits"}
              to="/credits"
            />
            <NavLink
              aria-label="Support me"
              className="tab"
              href="https://ko-fi.com/tquinn"
              label="Support me"
              leftSection={<Heart size={20} aria-hidden="true" />}
              rel="noreferrer"
              styles={sidebarLinkStyles}
              target="_blank"
              title={appNavigationExpanded ? undefined : "Support me"}
            />
          </nav>
          <AuthPanel />
        </MantineAppShell.Section>
      </MantineAppShell.Navbar>

      <MantineAppShell.Main className="workbench" id="main-content" tabIndex={-1} style={{ height: "100dvh" }}>
        {storageStatus.error ? (
          <Alert color="yellow" role="alert" mb="md" title="Saving on this device needs attention">
            <Stack gap="sm"><Text>{storageStatus.error}</Text>
            {storageStatus.pending > 0 ? <Text>Saving changes…</Text> : storageStatus.retryable ? (
              <Button onClick={() => void storageStatus.retry().catch(() => undefined)} variant="default" type="button">Retry save</Button>
            ) : null}
            </Stack>
          </Alert>
        ) : null}
        <Routes>
          <Route element={<ProtectedRoute><KlipperWorkspaceView /></ProtectedRoute>} path="/" />
          <Route element={<ProtectedRoute><KlipperWorkspaceView /></ProtectedRoute>} path="/klipper-configs" />
          <Route element={<ProtectedRoute><OrcaWorkspaceView /></ProtectedRoute>} path="/slicer" />
          <Route element={<ProtectedRoute><PrintersView /></ProtectedRoute>} path="/printers" />
          <Route element={<CreditsView />} path="/credits" />
          <Route element={<RegistryRoute />} path="/shared-configs" />
          <Route element={<LegacyRegistryRedirect />} path="/registry" />
          <Route element={<RegistryRoute />} path="/packages/:packageId" />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Loading preset" />}>
                <PublicAssetView />
              </Suspense>
            )}
            path="/assets/:slug"
          />
          <Route element={<Navigate replace to="/printers" />} path="/sync" />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Preparing log analyzer" />}>
                <LogDiagnosticsView />
              </Suspense>
            )}
            path="/log-diagnostics"
          />
          <Route element={<Navigate replace to="/gridfinity" />} path="/openscad" />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Preparing CAD workspace" />}>
                <OpenScadView />
              </Suspense>
            )}
            path="/openscad-studio"
          />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Preparing converter" />}>
                <ScadToBuild123dView />
              </Suspense>
            )}
            path="/scad-to-build123d"
          />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Preparing Gridfinity Editor" />}>
                <ParametricCadEditor key={`gridfinity-${navigationKey}`} kind="gridfinity" />
              </Suspense>
            )}
            path="/gridfinity"
          />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Preparing OpenGrid Editor" />}>
                <ParametricCadEditor key={`opengrid-${navigationKey}`} kind="opengrid" />
              </Suspense>
            )}
            path="/opengrid"
          />
          <Route
            element={(
              <Suspense fallback={<EmptyPanel title="Preparing OpenGrid Underware Editor" />}>
                <ParametricCadEditor key={`underware-${navigationKey}`} kind="underware" />
              </Suspense>
            )}
            path="/opengrid-underware"
          />
          <Route element={<Navigate replace to="/klipper-configs" />} path="*" />
        </Routes>
      </MantineAppShell.Main>
      <PrinterDetailsOverlay />
    </MantineAppShell>
  );
}

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { protectedDataPending, protectedTabLocked } = useAppShellContext();
  const fallback = <EmptyPanel title="Loading your workspace" />;
  if (protectedDataPending) return fallback;
  if (protectedTabLocked) return <AuthRequiredPanel />;
  return <Suspense fallback={fallback}>{children}</Suspense>;
}

function PrinterDetailsOverlay() {
  const { printerDetailsEditorId } = usePrinterContext();
  if (!printerDetailsEditorId) return null;
  return (
    <Suspense fallback={null}>
      <PrinterDetailsModal />
    </Suspense>
  );
}

function LegacyRegistryRedirect() {
  const { search, hash } = useLocation();
  return <Navigate replace to={{ pathname: "/shared-configs", search, hash }} />;
}

function RegistryRoute() {
  const { setActiveTab } = useAppShellContext();
  const { selectPackage } = usePackageContext();

  return (
    <Suspense fallback={<EmptyPanel title="Loading Shared Configs" />}>
      <RegistryView
        onConfigure={(id) => {
          selectPackage(id);
          setActiveTab("Setup");
        }}
      />
    </Suspense>
  );
}
