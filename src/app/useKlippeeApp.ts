import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { matchPath, useLocation, useNavigate } from "react-router";
import { cloudFetch } from "./cloudFetch";
import {
  parseAppStateResponse,
  parsePrivatePackagesResponse,
  parseRepoListResponse,
  verifyRepositoryVersionsResponse,
} from "./responseGuards";
import {
  effectiveLocalWorkspaceFiles,
  hasLocalWorkspaceDraft,
  reconcileRepositoryWorkspace,
  sortCloudVersions,
} from "./workspaceReconciliation";
import type { AuthSession } from "./hooks/useAuthSession";
import { cloudAppStatesEqual, useCloudAppState } from "./hooks/useCloudAppState";
import { useCompanionAssetManager } from "./hooks/useCompanionAssetManager";
import { usePackageActions } from "./hooks/usePackageActions";
import { usePersistedState } from "./hooks/usePersistedState";
import { usePrinters } from "./hooks/usePrinters";
import { useStableHandlers } from "./hooks/useStableHandlers";
import { usePublicPackageCatalog } from "./hooks/usePublicPackageCatalog";
import { useRepositorySync } from "./hooks/useRepositorySync";
import { useWorkspaceConflict } from "./hooks/useWorkspaceConflict";
import { useHistoryFileRestore } from "./hooks/useHistoryFileRestore";
import { useSelectedPackage } from "./hooks/useSelectedPackage";
import { useWorkspaceActions } from "./hooks/useWorkspaceActions";
import { useWorkspaceAnalysis } from "./hooks/useWorkspaceAnalysis";
import { pathTabs, protectedTabs, tabPaths } from "./constants";
import type {
  CloudState,
  PackageDraft,
  PendingConfigImport,
  PrinterRecord,
  Tab,
} from "./types";
import {
  loadInitialCompanionAssets,
  loadInitialHistory,
  loadInitialPrivatePackages,
} from "./helpers";
import { initialPrinter } from "../data";
import { repositoryFilesRevision } from "../repositoryRevision";
import { useWorkspaceState } from "./hooks/useWorkspaceState";
import { useDraftSync } from "./hooks/useDraftSync";
import type { VariableValues } from "../rendering";
import { useAccountStorage } from "./contexts/useAccountStorage";
import type { ConfigFile, ConfigPackage, HistoryVersion, PrinterState } from "../types";

function tabFromPath(pathname: string): Tab {
  if (matchPath("/packages/:packageId", pathname)) {
    return "Registry";
  }
  return pathTabs.get(pathname) ?? "Setup";
}

export function useKlippeeApp(authSession: AuthSession) {
  const { hasStored, loadStored, saveStored, status: localStorageStatus } = useAccountStorage();
  const location = useLocation();
  const navigate = useNavigate();
  const startingHistory = useMemo(() => loadInitialHistory(loadStored), [loadStored]);
  const startingPrinters = useMemo(() => loadStored("printers", [] as PrinterRecord[]), [loadStored]);
  const startingCompanionAssets = useMemo(() => loadInitialCompanionAssets(loadStored), [loadStored]);
  const startingPrivatePackages = useMemo(() => loadInitialPrivatePackages(loadStored), [loadStored]);
  const startingSelectedPrinterId = useMemo(() => loadStored("selectedPrinterId", ""), [loadStored]);
  // No hardcoded seed values: packages/starters declare their own variable
  // defaults. The legacy localStorage "values" key still migrates via the
  // hasStored("values") check below.
  const startingValues = useMemo<VariableValues>(() => loadStored("values", {}), [loadStored]);
  const startingWorkspaceDrafts = useMemo<Record<string, string>>(
    () => loadStored("workspaceDrafts", {}),
    [loadStored],
  );
  const startingWorkspaceDraftFiles = useMemo<ConfigFile[] | null>(
    () => loadStored("workspaceDraftFiles", null),
    [loadStored],
  );
  const hasStartingLocalDraft = Object.keys(startingWorkspaceDrafts).length > 0
    || startingWorkspaceDraftFiles !== null
    || startingPrinters.some((record) => (
      Object.keys(record.workspaceDrafts ?? {}).length > 0
      || (record.workspaceDraftFiles !== null && record.workspaceDraftFiles !== undefined)
    ));
  const startingCloudRevision = useMemo(
    () => loadStored<string | null | undefined>("cloudAppStateRevision", undefined),
    [loadStored],
  );
  const startingLocalVariableValuesByPrinter = useMemo(() => {
    const valuesByPrinter = new Map<string, VariableValues>();
    for (const record of startingPrinters) {
      if (record.variableValues) {
        valuesByPrinter.set(record.id, record.variableValues);
      }
    }
    if (startingSelectedPrinterId && hasStored("values")) {
      valuesByPrinter.set(startingSelectedPrinterId, {
        ...(valuesByPrinter.get(startingSelectedPrinterId) ?? {}),
        ...startingValues,
      });
    }
    return valuesByPrinter;
  }, [hasStored, startingPrinters, startingSelectedPrinterId, startingValues]);
  const activeTab = tabFromPath(location.pathname);
  const setActiveTab = useCallback((tab: Tab) => {
    void navigate(tabPaths[tab]);
  }, [navigate]);
  const [selectedPackageId, setSelectedPackageId] = usePersistedState("selectedPackageId", "");
  const [selectedFilePath, setSelectedFilePath] = usePersistedState("selectedFilePath", "printer.cfg");

  const [printer, setPrinter] = useState<PrinterState>(() =>
    loadStored("printer", initialPrinter),
  );
  const [pendingConfigImport, setPendingConfigImport] = useState<PendingConfigImport | null>(null);
  const {
    history, workspaceContent, workspaceDraftFiles, workspaceDrafts, workspaceFilePath,
    ownerPrinterId, getWorkspaceSnapshot, commitWorkspaceState, restoreWorkspaceForPrinter,
    seedStarterWorkspace, setHistory, setWorkspaceFilePath, setWorkspaceContent,
    setWorkspaceDraftFiles, setWorkspaceDrafts,
  } = useWorkspaceState({
    history: startingHistory,
    ownerPrinterId: startingSelectedPrinterId,
    workspaceDraftFiles: startingWorkspaceDraftFiles,
    workspaceDrafts: startingWorkspaceDrafts,
  });
  const printerRef = useRef(printer);
  const repositoryLoadSequenceRef = useRef(0);
  const setSynchronizedPrinter = useCallback<Dispatch<SetStateAction<PrinterState>>>((action) => {
    const next = typeof action === "function" ? action(printerRef.current) : action;
    printerRef.current = next;
    setPrinter(next);
    saveStored("printer", next);
  }, [saveStored]);
  // Bumped each time a consumer (e.g. a lint finding) asks the editor to
  // jump to a specific line. The editor reacts to the token, not the line
  // value, so repeated jumps to the same line still scroll.
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [publishStatus, setPublishStatus] = useState("");
  const [repositoryId, setRepositoryId] = usePersistedState<string | null>("repositoryId", null);
  const [repoStatus, setRepoStatus] = useState("Create a cloud repo when ready");
  const [privatePackages, setPrivatePackages] = usePersistedState<ConfigPackage[]>(
    "privatePackages",
    startingPrivatePackages,
  );
  const [privatePackageStatus, setPrivatePackageStatus] = useState("Sign in to sync private packages");
  const [buildStatus, setBuildStatus] = useState("");
  const [packageDraft, setPackageDraft] = usePersistedState<PackageDraft>("packageDraft", {
    description: "Private reusable config package built from the current workspace.",
    hardware: "Klipper",
    printer: "",
    tags: "private, imported",
    title: "Private printer package",
  });
  const {
    authChecked,
    authStatus,
    authUser,
    cloudStatus,
    loginOpen,
    logout: logoutInternal,
    setCloudStatus,
    setLoginOpen,
  } = authSession;
  const [cloudBootstrapUserId, setCloudBootstrapUserId] = useState<string | null>(null);
  const cloudStateReady = !authUser || cloudBootstrapUserId === authUser.id;

  const {
    addPrinterDraft,
    adoptSelectedPrinterId,
    cancelDeletePrinter,
    confirmDeletePrinter,
    loadPrintersFromCloud,
    pendingDeletePrinterId,
    printerCloudQueue,
    printerLoadFailed,
    printerPickerOpen,
    printerStatus,
    printers,
    printersRef,
    requestDeletePrinter,
    selectPrinter,
    selectedPrinter,
    selectedPrinterId,
    selectedPrinterIdRef,
    setPrinterPickerOpen,
    setSynchronizedPrinters,
    startPrinterDraftFromCatalog,
    switchingPrinterId,
    updatePrinterDetails,
    updatePrinterLocally,
    updatePrinterRecord,
    updateVariable,
    values,
  } = usePrinters({
    activeTab,
    authUser,
    getWorkspaceSnapshot,
    initialPrinters: startingPrinters,
    initialSelectedPrinterId: startingSelectedPrinterId,
    initialValues: startingValues,
    loadRepositoryHistory,
    // The sync-token callbacks close over consts destructured from
    // useRepositorySync below; they are only invoked from event handlers and
    // async continuations, after this render body has finished.
    onRepositoryChange: handleRepositoryChange,
    resetWorkspace: () => restoreWorkspaceForPrinter(null),
    restoreWorkspaceForPrinter,
    seedStarterWorkspace,
    setCloudStatus,
    setPackageDraft,
    setRepoStatus,
    updatePrinterState,
  });

  async function logout() {
    if (!await logoutInternal()) {
      return;
    }
    // Invalidate reads and queued writes immediately after the server accepts
    // logout; do not wait for the auth state re-render to close that window.
    printerCloudQueue.setAuthUserId(null);
    setCloudBootstrapUserId(null);
    setPrivatePackageStatus("Sign in to sync private packages");
  }

  const {
    catalogStatus,
    packageCatalog,
    registryQuery,
    registryTag,
    selectPackage: selectPackageFromCatalog,
    setCatalogStatus,
    setRegistryQuery,
    setRegistryTag,
    upsertPublicPackage,
  } = usePublicPackageCatalog({
    setSelectedFilePath,
    setSelectedPackageId,
  });

  const {
    filteredPackages,
    fullPackageCatalog,
    selectedPackage,
  } = useSelectedPackage({
    packageCatalog,
    privatePackages,
    registryQuery,
    registryTag,
    selectedPackageId,
  });
  const {
    companionAssetDraft,
    companionAssets,
    companionAssetStatus,
    editingCompanionAssetId,
    deleteCompanionAsset,
    importCompanionAssets,
    loadCompanionAssetsFromCloud,
    loadCompanionAssetForEdit,
    publishSelectedCompanionAsset,
    saveCompanionAsset,
    selectedCompanionAsset,
    selectedCompanionAssetId,
    setSelectedCompanionAssetId,
    startNewCompanionAsset,
    updateCompanionAssetDraft,
  } = useCompanionAssetManager({
    authUser,
    initialAssets: startingCompanionAssets,
    onDeleted: (id) => setPrivatePackages((current) => current.map((pkg) => pkg.companionAssetIds?.includes(id)
      ? { ...pkg, companionAssetIds: pkg.companionAssetIds.filter((assetId) => assetId !== id) }
      : pkg)),
  });
  const linkedCompanionAssets = useMemo(
    () => companionAssets.filter((asset) => selectedPackage?.companionAssetIds?.includes(asset.id)),
    [companionAssets, selectedPackage],
  );
  const activeRepositoryId = selectedPrinter ? selectedPrinter.repositoryId ?? null : repositoryId;
  const latestVersion = history[history.length - 1] ?? null;
  const appliedVersion = history.find((version) => version.id === printer.appliedVersionId) ?? null;
  const {
    currentWorkspaceContent,
    currentWorkspaceFile,
    packageVariables,
    pendingWorkspaceFiles,
    safetyBlocked,
    safetyFindings,
    workspaceChanged,
  } = useWorkspaceAnalysis({
    preserveMatchingWorkspaceDraft: Boolean(selectedPrinter?.repositoryId),
    latestVersion,
    workspaceContent,
    workspaceDrafts,
    workspaceDraftFiles,
    workspaceFilePath,
  });
  const {
    buildDesktopInstallCommand,
    buildPrinterInstallCommand,
    clearSyncConflict,
    pauseSyncForReview,
    pauseRepositoryStaging,
    rememberWorkspaceBaseline,
    createDesktopSyncToken,
    createPrinterSyncToken,
    linkCurrentPrinter,
    pendingConfiguration,
    stageRepositoryConfig,
    refreshSyncStatus,
    revokeSyncToken,
    syncCheckedAt,
    syncConflict,
    syncPullUrl,
    syncStatus,
    syncTokens,
  } = useRepositorySync({
    activeRepositoryId,
    authUser,
    bindRepositoryToSelectedPrinter,
    latestVersion,
    printer,
    selectedPrinter,
    setPrinter: setSynchronizedPrinter,
    setPrinters: setSynchronizedPrinters,
    setRepoStatus,
  });
  function getWorkspaceReviewSnapshot() {
    const record = printersRef.current.find(candidate => candidate.id === selectedPrinterIdRef.current);
    const snapshot = getWorkspaceSnapshot();
    if (!authUser || !record?.repositoryId || snapshot.ownerPrinterId !== record.id) return null;
    const baseHistoryFiles = snapshot.history[snapshot.history.length - 1]?.files ?? record.history?.[record.history.length - 1]?.files ?? [];
    return {
      scope: `${authUser.id}:${record.id}:${record.repositoryId}`,
      repositoryId: record.repositoryId,
      generation: snapshot.generation,
      files: effectiveLocalWorkspaceFiles(snapshot.workspaceDraftFiles, snapshot.workspaceDrafts, baseHistoryFiles),
      baselineRevision: record.workspaceBaseRevision,
      baselineFiles: record.workspaceBaseFiles ?? baseHistoryFiles,
    };
  }
  function adoptStagedWorkspace(files: ConfigFile[], revision: string, preferredPath?: string) {
    if (!activeRepositoryId || !files.length) return;
    const path = preferredPath ?? getWorkspaceSnapshot().workspaceFilePath;
    const file = files.find(candidate => candidate.path === path) ?? files[0];
    const draft = { workspaceDraftFiles: files, workspaceDrafts: {}, workspaceFilePath: file.path };
    commitWorkspaceState({
      ...draft, workspaceContent: file.content, history, ownerPrinterId: selectedPrinterIdRef.current,
    });
    rememberWorkspaceBaseline(activeRepositoryId, revision, files);
    updatePrinterLocally(selectedPrinterIdRef.current, candidate => ({
      ...candidate, ...draft, workspaceBaseRevision: revision, workspaceBaseFiles: files,
    }));
    clearSyncConflict();
    setRepoStatus("Reviewed configuration staged for printer apply");
  }
  async function stageReviewedWorkspace(id: string, files: ConfigFile[], baseRevision: string | null) {
    const result = await stageRepositoryConfig(id, files, { baseRevision });
    return result.status === "saved";
  }
  const reviewScope = `${authUser?.id}:${selectedPrinterId}:${activeRepositoryId}`;
  const {
    workspaceConflictReview, workspaceConflictBusy, workspaceConflictStatus,
    reviewWorkspaceConflict: loadWorkspaceConflictReview, resolveWorkspaceConflict, closeWorkspaceConflictReview,
  } = useWorkspaceConflict({
    scope: reviewScope, getSnapshot: getWorkspaceReviewSnapshot,
    stage: stageReviewedWorkspace,
    adopt: adoptStagedWorkspace,
  });
  const {
    historyFileRestoreReview, historyFileRestoreBusy, historyFileRestoreStatus,
    reviewHistoryFileRestore, confirmHistoryFileRestore, cancelHistoryFileRestore,
  } = useHistoryFileRestore({
    scope: reviewScope, getSnapshot: getWorkspaceReviewSnapshot,
    pause: pauseRepositoryStaging, conflict: pauseSyncForReview,
    stage: stageReviewedWorkspace,
    adopt: adoptStagedWorkspace,
  });
  async function reviewWorkspaceConflict() {
    pauseSyncForReview();
    await loadWorkspaceConflictReview();
  }
  const { currentCloudState, setCloudStateRevision } = useCloudAppState({
    authUser,
    cloudStateReady,
    currentWorkspaceContent,
    history,
    printer,
    printers,
    repositoryId: activeRepositoryId,
    selectedFilePath,
    selectedCompanionAssetId,
    selectedPackageId,
    selectedPrinterId,
    setCloudStatus,
    setDraftSavedAt,
    workspaceChanged,
    workspaceBaseRevision: selectedPrinter?.workspaceBaseRevision,
    workspaceDrafts,
    workspaceFilePath,
    flushLocalState: localStorageStatus.flush,
    initialCloudRevision: startingCloudRevision,
    onCloudRevision: (revision) => saveStored("cloudAppStateRevision", revision),
  });
  const {
    cancelConfigImportReplacement,
    confirmConfigImportReplacement,
    createWorkspaceFile,
    deleteWorkspaceFolder,
    deleteWorkspaceFile,
    importWorkspaceFiles,
    renameWorkspaceFile,
    renameWorkspaceFolder,
    replaceWorkspaceDraftFiles,
    selectWorkspaceFile,
    updateWorkspaceContent,
  } = useWorkspaceActions({
    currentWorkspaceFile,
    pendingConfigImport,
    pendingWorkspaceFiles,
    selectedPrinter,
    setBuildStatus,
    setPendingConfigImport,
    setWorkspaceContent,
    setWorkspaceDrafts,
    setWorkspaceDraftFiles,
    setWorkspaceFilePath,
    getWorkspaceContext: () => ({
      generation: getWorkspaceSnapshot().generation,
      ownerPrinterId: getWorkspaceSnapshot().ownerPrinterId,
      selectedPrinterId: selectedPrinterIdRef.current,
    }),
    workspaceDrafts,
    workspaceFilePath,
  });
  const {
    convertSelectionToVariable,
    publishWorkspacePackage,
    forgetDeletedPrivatePackage,
    updatePublicPackageListing,
  } = usePackageActions({
    authUser,
    pendingWorkspaceFiles,
    privatePackages,
    repositoryId: activeRepositoryId,
    selectedPrinter,
    setBuildStatus,
    setCatalogStatus,
    setPackageDraft,
    setPrivatePackageStatus,
    setPrivatePackages,
    setPublishStatus,
    setSelectedPackageId,
    updatePrinterRecord,
    upsertPublicPackage,
    updateVariable,
    replaceWorkspaceDraftFiles,
  });

  function updatePrinterState(update: (current: PrinterState) => PrinterState) {
    const next = update(printerRef.current);
    setSynchronizedPrinter(next);
    return next;
  }

  /** Adopt a repository binding (the setter persists). */
  function handleRepositoryChange(nextRepositoryId: string | null) {
    setRepositoryId(nextRepositoryId);
  }

  function applyCloudAppState(state: CloudState) {
    setSynchronizedPrinter(state.printer);
    commitWorkspaceState({
      ownerPrinterId: state.selectedPrinterId ?? getWorkspaceSnapshot().ownerPrinterId,
      history: state.history, workspaceDraftFiles: null, workspaceDrafts: {},
      workspaceFilePath: state.workspaceFilePath, workspaceContent: state.workspaceContent,
    });
    setSelectedFilePath(state.selectedFilePath);
    setSelectedPackageId(state.selectedPackageId);
    setRepositoryId(state.repositoryId ?? null);

    const restoredPrinters = state.printers?.map((record) => {
      const sanitized = { ...record };
      delete sanitized.variableValues;
      const localVariableValues = startingLocalVariableValuesByPrinter.get(record.id);
      return localVariableValues
        ? { ...sanitized, variableValues: { ...localVariableValues } }
        : sanitized;
    });
    if (restoredPrinters) {
      setSynchronizedPrinters(restoredPrinters);
    }
    if (state.selectedPrinterId !== undefined) {
      adoptSelectedPrinterId(state.selectedPrinterId);
    }
    if (state.selectedCompanionAssetId !== undefined) {
      setSelectedCompanionAssetId(state.selectedCompanionAssetId);
    }

    return {
      history: state.history,
      printer: state.printer,
      printers: restoredPrinters,
      repositoryId: state.repositoryId,
      selectedCompanionAssetId: state.selectedCompanionAssetId,
      selectedFilePath: state.selectedFilePath,
      selectedPackageId: state.selectedPackageId,
      selectedPrinterId: state.selectedPrinterId,
      workspaceContent: state.workspaceContent,
      workspaceFilePath: state.workspaceFilePath,
    } satisfies CloudState;
  }

  async function loadPrivatePackagesFromCloud() {
    const result = await cloudFetch("/api/private-packages", {
      onStatus: setPrivatePackageStatus,
      validate: parsePrivatePackagesResponse,
      messages: {
        pending: "Loading private packages",
        fail: "Private package load failed",
        error: "Private package load unavailable",
      },
    });
    if (!result.ok || !result.data) {
      return;
    }

    const packagesFromCloud = result.data.packages;
    setPrivatePackages(packagesFromCloud);
    setPrivatePackageStatus(
      packagesFromCloud.length === 0
        ? "No cloud private packages yet"
        : `Loaded ${packagesFromCloud.length} private package${packagesFromCloud.length === 1 ? "" : "s"}`,
    );
  }

  async function loadExistingRepositoryAfterSignIn() {
    const result = await cloudFetch("/api/repos", {
      validate: parseRepoListResponse,
      onStatus: setRepoStatus,
      messages: { fail: "Repo lookup failed", error: "Repo lookup unavailable" },
    });
    if (!result.ok || !result.data) {
      return;
    }
    setRepoStatus(
      result.data.repositories.length ? "Create a repo for this printer" : "Create a cloud repo when ready",
    );
  }

  async function loadCloudAppStateAfterSignIn() {
    const result = await cloudFetch("/api/app-state", {
      validate: parseAppStateResponse,
      onStatus: setCloudStatus,
      messages: { fail: "Cloud state unavailable", error: "Cloud state unavailable" },
    });
    if (!result.ok || !result.data) {
      return null;
    }
    if (hasStartingLocalDraft && result.data.state !== null
      && (startingCloudRevision === undefined || startingCloudRevision !== result.data.revision)
      && !cloudAppStatesEqual(currentCloudState(), result.data.state)) {
      setCloudStatus("Local draft restored; the cloud backup changed in another session. Your draft has been kept on this device.");
      return null;
    }
    setCloudStateRevision(result.data.revision);
    if (result.data.state) {
      if (hasStartingLocalDraft) {
        setCloudStatus("Local draft restored; cloud autosave will resume");
        return null;
      }
      const restoredState = applyCloudAppState(result.data.state);
      setCloudStatus("Cloud state restored");
      return restoredState;
    }
    return null;
  }

  useEffect(() => {
    let active = true;
    if (!authChecked) {
      return () => {
        active = false;
      };
    }
    if (!authUser) {
      return () => {
        active = false;
      };
    }
    const bootstrapUserId = authUser.id;
    async function bootstrapCloudData() {
      // Switching printers is persisted locally immediately, while the legacy
      // cloud app-state snapshot may still contain the previous selection.
      // Capture the browser's explicit choice before app-state restoration so
      // a refresh cannot jump back to that stale cloud selection.
      const locallySelectedPrinterId = loadStored("selectedPrinterId", "");
      const restoredState = await loadCloudAppStateAfterSignIn();
      const secondaryLoads = Promise.all([
        loadExistingRepositoryAfterSignIn(),
        loadPrivatePackagesFromCloud(),
        loadCompanionAssetsFromCloud(),
      ]);
      await loadPrintersFromCloud(
        locallySelectedPrinterId || restoredState?.selectedPrinterId,
        restoredState?.selectedPrinterId,
        startingLocalVariableValuesByPrinter,
      );
      if (active) {
        setCloudBootstrapUserId(bootstrapUserId);
      }
      await secondaryLoads;
    }
    // Cloud app-state hydrates a new/clean browser scope. A real local draft
    // wins on a returning browser and resumes autosave after printer metadata
    // is reconciled.
    void bootstrapCloudData();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authChecked, authUser]);

  useDraftSync({
    scope: reviewScope,
    repositoryId: activeRepositoryId,
    enabled: Boolean(authUser && cloudStateReady && ownerPrinterId === selectedPrinterId
      && workspaceChanged && !safetyBlocked && !syncConflict && !workspaceConflictReview
      && !workspaceConflictBusy && !historyFileRestoreReview && !historyFileRestoreBusy),
    files: pendingWorkspaceFiles,
    baseline: selectedPrinter?.workspaceBaseRevision,
    stage: stageRepositoryConfig,
    onError: setRepoStatus,
  });

  async function loadRepositoryHistory(
    targetRepositoryId: string,
    printerName: string,
    workspaceRecord?: PrinterRecord,
  ) {
    const loadSequence = repositoryLoadSequenceRef.current + 1;
    repositoryLoadSequenceRef.current = loadSequence;
    const requestedPrinterId = workspaceRecord?.id ?? selectedPrinterIdRef.current;
    const workspaceGeneration = getWorkspaceSnapshot().generation;
    const authGeneration = printerCloudQueue.generation;
    const authUserId = printerCloudQueue.authUserId;

    function shouldDiscardLoad() {
      if (
        printerCloudQueue.generation !== authGeneration
        || printerCloudQueue.authUserId !== authUserId
      ) {
        return true;
      }
      if (repositoryLoadSequenceRef.current !== loadSequence) {
        return true;
      }
      if (requestedPrinterId && selectedPrinterIdRef.current !== requestedPrinterId) {
        return true;
      }
      const currentRecord = requestedPrinterId
        ? printersRef.current.find((candidate) => candidate.id === requestedPrinterId)
        : null;
      if (requestedPrinterId && (!currentRecord || currentRecord.repositoryId !== targetRepositoryId)) {
        return true;
      }
      if (getWorkspaceSnapshot().generation !== workspaceGeneration) {
        setRepoStatus("Kept newer local workspace changes");
        return true;
      }
      return false;
    }

    function reportRepositoryLoadStatus(status: string) {
      if (
        repositoryLoadSequenceRef.current === loadSequence
        && printerCloudQueue.generation === authGeneration
        && printerCloudQueue.authUserId === authUserId
        && getWorkspaceSnapshot().generation === workspaceGeneration
        && (!requestedPrinterId || selectedPrinterIdRef.current === requestedPrinterId)
      ) {
        setRepoStatus(status);
      }
    }

    const result = await cloudFetch(
      `/api/repos/${targetRepositoryId}/versions?format=content-addressed`,
      {
        onStatus: reportRepositoryLoadStatus,
        validate: verifyRepositoryVersionsResponse,
        messages: {
          pending: "Loading cloud config history",
          fail: "Cloud config history load failed",
          error: "Cloud config history unavailable",
        },
      },
    );
    if (!result.ok || !result.data) {
      return;
    }
    if (shouldDiscardLoad()) {
      return;
    }
    const responseData = result.data;

    const cloudVersions = sortCloudVersions(responseData.versions);
    const latestCloudFiles = cloudVersions[cloudVersions.length - 1]?.files ?? [];
    const activeWorkspaceRecord = requestedPrinterId
      ? printersRef.current.find((candidate) => candidate.id === requestedPrinterId) ?? workspaceRecord
      : workspaceRecord;
    const useLiveWorkspace = Boolean(
      requestedPrinterId
      && selectedPrinterIdRef.current === requestedPrinterId
      && getWorkspaceSnapshot().ownerPrinterId === requestedPrinterId,
    );
    const desiredConfiguration = responseData.desired;
    const desiredDraft = desiredConfiguration?.pending ? desiredConfiguration : null;
    const localStructuralFiles = useLiveWorkspace
      ? getWorkspaceSnapshot().workspaceDraftFiles
      : activeWorkspaceRecord?.workspaceDraftFiles ?? null;
    const localDrafts = useLiveWorkspace
      ? getWorkspaceSnapshot().workspaceDrafts
      : activeWorkspaceRecord?.workspaceDrafts ?? {};
    const hasLocalWorkspace = hasLocalWorkspaceDraft(localStructuralFiles, localDrafts);
    const cachedLocalBaseFiles = activeWorkspaceRecord?.workspaceBaseFiles
      ?? (desiredConfiguration && activeWorkspaceRecord?.workspaceBaseRevision === desiredConfiguration.revision
        ? desiredConfiguration.files : useLiveWorkspace && selectedPrinter?.id === requestedPrinterId
          ? latestVersion?.files : activeWorkspaceRecord?.history?.[activeWorkspaceRecord.history.length - 1]?.files);
    const localBaseFiles = cachedLocalBaseFiles ?? latestCloudFiles;
    const localEffectiveFiles = effectiveLocalWorkspaceFiles(
      localStructuralFiles,
      localDrafts,
      localBaseFiles,
    );
    const [latestRevision, localRevision, localBaseRevision] = await Promise.all([
      cloudVersions.length > 0 ? repositoryFilesRevision(latestCloudFiles) : Promise.resolve(null),
      hasLocalWorkspace ? repositoryFilesRevision(localEffectiveFiles) : Promise.resolve(null),
      activeWorkspaceRecord?.workspaceBaseRevision === undefined && hasLocalWorkspace
        ? cachedLocalBaseFiles ? repositoryFilesRevision(cachedLocalBaseFiles) : Promise.resolve(null)
        : Promise.resolve(activeWorkspaceRecord?.workspaceBaseRevision),
    ]);
    if (shouldDiscardLoad()) {
      return;
    }

    if (syncConflict && activeRepositoryId === targetRepositoryId && selectedPrinter?.id === requestedPrinterId
      && hasLocalWorkspace && localRevision !== desiredConfiguration?.revision) {
      setRepoStatus("Local edits preserved. Review the draft conflict before reloading this workspace.");
      return;
    }

    const reconciled = reconcileRepositoryWorkspace({
      cloudVersions,
      desired: desiredConfiguration,
      localBaseRevision,
      localDrafts,
      localBaseFiles,
      localStructuralFiles,
      latestRevision,
      localRevision,
      preferredPath: useLiveWorkspace
        ? getWorkspaceSnapshot().workspaceFilePath
        : activeWorkspaceRecord?.workspaceFilePath ?? "printer.cfg",
    });
    const nextHistory = reconciled.history;

    updatePrinterState((current) => ({
      ...current,
      latestVersionId: nextHistory[nextHistory.length - 1]?.id ?? 0,
      name: printerName,
    }));
    commitWorkspaceState({
      workspaceContent: reconciled.content,
      workspaceDraftFiles: reconciled.draftFiles,
      workspaceDrafts: reconciled.drafts,
      workspaceFilePath: reconciled.filePath,
      history: nextHistory,
      ownerPrinterId: requestedPrinterId,
    });
    // The reload established a fresh baseline, so a prior 409 draft conflict
    // no longer applies and auto-staging may resume.
    if (!syncConflict || localRevision === desiredConfiguration?.revision) clearSyncConflict();
    if (requestedPrinterId) {
      updatePrinterLocally(requestedPrinterId, (candidate) => ({
        ...candidate,
        workspaceBaseRevision: reconciled.workspaceBaseRevision,
        workspaceBaseFiles: desiredConfiguration && reconciled.workspaceBaseRevision === desiredConfiguration.revision
          ? desiredConfiguration.files : reconciled.workspaceBaseRevision === latestRevision
            ? latestCloudFiles : reconciled.workspaceBaseRevision === localBaseRevision && cachedLocalBaseFiles
              ? cachedLocalBaseFiles : candidate.workspaceBaseFiles,
        workspaceDraftFiles: reconciled.draftFiles,
        workspaceDrafts: reconciled.drafts,
        workspaceFilePath: reconciled.filePath,
      }));
    }
    setRepoStatus(desiredDraft
      ? nextHistory.length > 0
        ? `Loaded ${nextHistory.length} cloud version${nextHistory.length === 1 ? "" : "s"} and current desired draft`
        : "Loaded current desired draft; no applied versions yet"
      : nextHistory.length > 0
        ? `Loaded ${nextHistory.length} cloud version${nextHistory.length === 1 ? "" : "s"}`
        : "Cloud repo has no versions yet");
  }

  async function loadActiveRepositoryHistory() {
    if (syncConflict) { await reviewWorkspaceConflict(); return; }
    if (!activeRepositoryId) {
      setRepoStatus("Create a cloud repo first");
      return;
    }

    await loadRepositoryHistory(activeRepositoryId, selectedPrinter?.name ?? printer.name);
  }

  function selectPackage(id: string) {
    selectPackageFromCatalog(id, fullPackageCatalog);
  }

  function linkSelectedCompanionAssetToPackage() {
    if (!selectedPackage || !selectedCompanionAsset) {
      return;
    }
    if (!privatePackages.some((pkg) => pkg.id === selectedPackage.id)) {
      return;
    }

    setPrivatePackages((current) => {
      const next = current.map((pkg) => {
        if (pkg.id !== selectedPackage.id) {
          return pkg;
        }
        const companionAssetIds = new Set(pkg.companionAssetIds ?? []);
        companionAssetIds.add(selectedCompanionAsset.id);
        return {
          ...pkg,
          companionAssetIds: Array.from(companionAssetIds),
        };
      });
      return next;
    });
  }

  function bindRepositoryToSelectedPrinter(nextRepositoryId: string | null) {
    handleRepositoryChange(nextRepositoryId);
    if (!selectedPrinter) {
      return;
    }

    const repositoryChanged = selectedPrinter.repositoryId !== nextRepositoryId;
    if (repositoryChanged) {
      updatePrinterState((current) => ({
        ...current,
        appliedAt: null,
        appliedVersionId: 0,
        latestVersionId: 0,
      }));
    }

    updatePrinterRecord(selectedPrinter.id, (candidate) => ({
      ...candidate,
      appliedAt: repositoryChanged ? null : candidate.appliedAt,
      appliedVersionId: repositoryChanged ? 0 : candidate.appliedVersionId,
      latestVersionId: repositoryChanged ? 0 : candidate.latestVersionId,
      repositoryId: nextRepositoryId,
      updatedAt: new Date().toISOString(),
      workspaceBaseRevision: repositoryChanged ? undefined : candidate.workspaceBaseRevision,
      workspaceBaseFiles: repositoryChanged ? undefined : candidate.workspaceBaseFiles,
    }));
  }

  async function deleteVersion(version: HistoryVersion) {
    if (history.length <= 1) {
      setRepoStatus("A repository must keep at least one version");
      return false;
    }

    if (activeRepositoryId) {
      const result = await cloudFetch(`/api/repos/${activeRepositoryId}/versions/${version.id}`, {
        method: "DELETE",
        onStatus: setRepoStatus,
        messages: {
          pending: `Deleting version ${version.id}`,
          fail: `Version ${version.id} could not be deleted`,
          error: "Version delete unavailable",
        },
      });
      if (!result.ok) return false;
    }

    const nextHistory = history
      .filter((candidate) => candidate.id !== version.id)
      .map((candidate) => candidate.previousId === version.id
        ? { ...candidate, previousId: version.previousId }
        : candidate);
    const nextLatest = nextHistory[nextHistory.length - 1];
    const fallbackVersion = [...nextHistory].reverse().find((candidate) => candidate.id < version.id) ?? nextHistory[0];
    const nextPointer = (current: number) => current === version.id ? fallbackVersion.id : current;

    setHistory(nextHistory);
    updatePrinterState((current) => ({
      ...current,
      appliedVersionId: nextPointer(current.appliedVersionId),
      latestVersionId: nextLatest.id,
    }));
    if (selectedPrinter) {
      updatePrinterRecord(selectedPrinter.id, (candidate) => ({
        ...candidate,
        appliedVersionId: nextPointer(candidate.appliedVersionId),
        history: candidate.repositoryId ? undefined : nextHistory,
        latestVersionId: nextLatest.id,
        updatedAt: new Date().toISOString(),
      }));
    }

    if (version.id === latestVersion?.id && !workspaceDraftFiles) {
      const nextFile = nextLatest.files.find((file) => file.path === workspaceFilePath) ?? nextLatest.files[0];
      if (nextFile) {
        setWorkspaceFilePath(nextFile.path);
        setWorkspaceContent(nextFile.content);
      }
    }
    setRepoStatus(`Deleted version ${version.id}`);
    return true;
  }

  const protectedTabLocked = protectedTabs.has(activeTab) && !authUser;
  const protectedDataPending = protectedTabs.has(activeTab)
    && (!authChecked || Boolean(authUser && !cloudStateReady));

  // Every returned function goes through the latest-ref stable-handler bundle
  // so context values memoized on them never invalidate from identity churn.
  // Each call still reaches this render's closure (see useStableHandlers).
  const stableHandlers = useStableHandlers({
    addPrinterDraft,
    buildDesktopInstallCommand,
    buildPrinterInstallCommand,
    cancelConfigImportReplacement,
    cancelDeletePrinter,
    reviewHistoryFileRestore,
    confirmHistoryFileRestore,
    cancelHistoryFileRestore,
    confirmConfigImportReplacement,
    confirmDeletePrinter,
    convertSelectionToVariable,
    createDesktopSyncToken,
    createPrinterSyncToken,
    createWorkspaceFile,
    deleteCompanionAsset,
    deleteVersion,
    deleteWorkspaceFile,
    deleteWorkspaceFolder,
    forgetDeletedPrivatePackage,
    importCompanionAssets,
    importWorkspaceFiles,
    linkCurrentPrinter,
    linkSelectedCompanionAssetToPackage,
    loadActiveRepositoryHistory,
    reviewWorkspaceConflict,
    resolveWorkspaceConflict,
    closeWorkspaceConflictReview,
    loadCompanionAssetForEdit,
    loadPrintersFromCloud,
    logout,
    publishSelectedCompanionAsset,
    publishWorkspacePackage,
    refreshSyncStatus,
    renameWorkspaceFile,
    renameWorkspaceFolder,
    requestDeletePrinter,
    revokeSyncToken,
    saveCompanionAsset,
    selectPackage,
    selectPrinter,
    selectWorkspaceFile,
    setActiveTab,
    setLoginOpen,
    setPrinterPickerOpen,
    setRegistryQuery,
    setRegistryTag,
    startNewCompanionAsset,
    startPrinterDraftFromCatalog,
    updateCompanionAssetDraft,
    updatePrinterDetails,
    updatePublicPackageListing,
    updateVariable,
    updateWorkspaceContent,
  });

  return {
    ...stableHandlers,
    activeTab,
    authStatus,
    loginOpen,
    authUser,
    protectedDataPending,
    protectedTabLocked,
    authChecked,
    companionAssetDraft,
    companionAssets,
    companionAssetStatus,
    selectedPrinter,
    selectedPackage,
    catalogStatus,
    workspaceFilePath,
    draftSavedAt,
    cloudStatus,
    currentWorkspaceContent,
    latestVersion,
    history,
    printer,
    pendingConfigImport,
    fullPackageCatalog,
    filteredPackages,
    printerLoadFailed,
    printerPickerOpen,
    printerStatus,
    printers,
    registryQuery,
    repoStatus,
    switchingPrinterId,
    syncPullUrl,
    syncCheckedAt,
    syncConflict,
    workspaceConflictReview,
    workspaceConflictBusy,
    workspaceConflictStatus,
    historyFileRestoreReview,
    historyFileRestoreBusy,
    historyFileRestoreStatus,
    pendingConfiguration,
    syncStatus,
    syncTokens,
    safetyBlocked,
    safetyFindings,
    values,
    workspaceChanged,
    pendingDeletePrinterId,
    registryTag,
    selectedPackageId,
    privatePackageStatus,
    publishStatus,
    privatePackages,
    buildStatus,
    packageDraft,
    pendingWorkspaceFiles,
    editingCompanionAssetId,
    linkedCompanionAssets,
    selectedCompanionAssetId,
    packageVariables,
    appliedVersion,
  };
}
