import { useEffect, useEffectEvent } from "react";
import { cloudFetch } from "../cloudFetch";
import {
  parseAppStateResponse,
  parsePrivatePackagesResponse,
  parseRepoListResponse,
} from "../responseGuards";
import type { CloudState } from "../types";
import type { ConfigPackage } from "../../types";
import type { VariableValues } from "../../rendering";
import { cloudAppStatesEqual } from "./useCloudAppState";

type CloudInitializationOptions = {
  authChecked: boolean;
  authUserId: string | null;
  setCloudBootstrapUserId: (id: string) => void;
  hasStartingLocalDraft: boolean;
  startingCloudRevision?: string | null;
  currentCloudState: () => CloudState;
  applyCloudAppState: (state: CloudState) => string | undefined;
  setCloudStateRevision: (revision: string | null) => void;
  loadStored: <T>(key: string, fallback: T) => T;
  startingLocalVariableValuesByPrinter: ReadonlyMap<string, VariableValues>;
  loadPrintersFromCloud: (
    preferredSelectedPrinterId?: string,
    fallbackSelectedPrinterId?: string,
    localVariableValuesByPrinter?: ReadonlyMap<string, VariableValues>,
  ) => Promise<void>;
  loadCompanionAssetsFromCloud: () => Promise<void>;
  setPrivatePackages: (packages: ConfigPackage[]) => void;
  setPrivatePackageStatus: (status: string) => void;
  setCloudStatus: (status: string) => void;
  setRepoStatus: (status: string) => void;
};

/** Restores the browser's cloud snapshot, then reconciles dedicated cloud data. */
export function useCloudInitialization({
  authChecked,
  authUserId,
  setCloudBootstrapUserId,
  hasStartingLocalDraft,
  startingCloudRevision,
  currentCloudState,
  applyCloudAppState,
  setCloudStateRevision,
  loadStored,
  startingLocalVariableValuesByPrinter,
  loadPrintersFromCloud,
  loadCompanionAssetsFromCloud,
  setPrivatePackages,
  setPrivatePackageStatus,
  setCloudStatus,
  setRepoStatus,
}: CloudInitializationOptions) {
  async function loadPrivatePackagesFromCloud(signal: AbortSignal) {
    const result = await cloudFetch("/api/private-packages", {
      signal,
      onStatus: (status) => { if (!signal.aborted) setPrivatePackageStatus(status); },
      validate: parsePrivatePackagesResponse,
      messages: {
        pending: "Loading private packages",
        fail: "Private package load failed",
        error: "Private package load unavailable",
      },
    });
    if (signal.aborted || !result.ok || !result.data) return;

    const packagesFromCloud = result.data.packages;
    setPrivatePackages(packagesFromCloud);
    setPrivatePackageStatus(
      packagesFromCloud.length === 0
        ? "No cloud private packages yet"
        : `Loaded ${packagesFromCloud.length} private package${packagesFromCloud.length === 1 ? "" : "s"}`,
    );
  }

  async function loadExistingRepositoryAfterSignIn(signal: AbortSignal) {
    const result = await cloudFetch("/api/repos", {
      signal,
      validate: parseRepoListResponse,
      onStatus: (status) => { if (!signal.aborted) setRepoStatus(status); },
      messages: { fail: "Repo lookup failed", error: "Repo lookup unavailable" },
    });
    if (signal.aborted || !result.ok || !result.data) return;
    setRepoStatus(
      result.data.repositories.length ? "Create a repo for this printer" : "Create a cloud repo when ready",
    );
  }

  async function loadCloudAppStateAfterSignIn(signal: AbortSignal): Promise<string | undefined> {
    const result = await cloudFetch("/api/app-state", {
      signal,
      validate: parseAppStateResponse,
      onStatus: (status) => { if (!signal.aborted) setCloudStatus(status); },
      messages: { fail: "Cloud state unavailable", error: "Cloud state unavailable" },
    });
    if (signal.aborted || !result.ok || !result.data) return;
    if (hasStartingLocalDraft && result.data.state !== null
      && (startingCloudRevision === undefined || startingCloudRevision !== result.data.revision)
      && !cloudAppStatesEqual(currentCloudState(), result.data.state)) {
      setCloudStatus("Local draft restored; the cloud backup changed in another session. Your draft has been kept on this device.");
      return;
    }
    setCloudStateRevision(result.data.revision);
    if (result.data.state) {
      if (hasStartingLocalDraft) {
        setCloudStatus("Local draft restored; cloud autosave will resume");
        return;
      }
      const restoredPrinterId = applyCloudAppState(result.data.state);
      setCloudStatus("Cloud state restored");
      return restoredPrinterId;
    }
  }

  const initialize = useEffectEvent(async (userId: string, signal: AbortSignal) => {
    // A recent local switch takes precedence over an older account snapshot.
    const preferredPrinterId = loadStored("selectedPrinterId", "");
    const restoredPrinterId = await loadCloudAppStateAfterSignIn(signal);
    if (signal.aborted) return;

    const secondaryLoads = Promise.all([
      loadExistingRepositoryAfterSignIn(signal),
      loadPrivatePackagesFromCloud(signal),
      loadCompanionAssetsFromCloud(),
    ]);
    await loadPrintersFromCloud(
      preferredPrinterId || restoredPrinterId,
      restoredPrinterId,
      startingLocalVariableValuesByPrinter,
    );
    // Workspace editing can resume while the independent catalogs finish loading.
    if (!signal.aborted) setCloudBootstrapUserId(userId);
    await secondaryLoads;
  });

  useEffect(() => {
    if (!authChecked || !authUserId) return;
    const controller = new AbortController();
    void initialize(authUserId, controller.signal);
    return () => controller.abort();
  }, [authChecked, authUserId]);
}
