import { useRef } from "react";
import { cloudFetch } from "../cloudFetch";
import { verifyRepositoryVersionsResponse } from "../responseGuards";
import {
  effectiveLocalWorkspaceFiles,
  hasLocalWorkspaceDraft,
  reconcileRepositoryWorkspace,
  sortCloudVersions,
} from "../workspaceReconciliation";
import type { PrinterCloudQueue } from "../printerCloudQueue";
import type { PrinterRecord } from "../types";
import type { HistoryVersion, PrinterState } from "../../types";
import { repositoryFilesRevision } from "../../repositoryRevision";
import type { useWorkspaceState } from "./useWorkspaceState";

type WorkspaceState = ReturnType<typeof useWorkspaceState>;

type RepositoryHistoryOptions = {
  printerCloudQueue: PrinterCloudQueue;
  selectedPrinterIdRef: { current: string };
  printersRef: { current: PrinterRecord[] };
  getWorkspaceSnapshot: WorkspaceState["getWorkspaceSnapshot"];
  selectedPrinter: PrinterRecord | null;
  latestVersion: HistoryVersion | null;
  activeRepositoryId: string | null;
  syncConflict: boolean;
  setRepoStatus: (status: string) => void;
  updatePrinterState: (update: (current: PrinterState) => PrinterState) => PrinterState;
  commitWorkspaceState: WorkspaceState["commitWorkspaceState"];
  clearSyncConflict: () => void;
  updatePrinterLocally: (id: string, update: (record: PrinterRecord) => PrinterRecord) => PrinterRecord | null;
};

/** Loads content addressed repository history and reconciles it with local drafts. */
export function useRepositoryHistory({
  printerCloudQueue,
  selectedPrinterIdRef,
  printersRef,
  getWorkspaceSnapshot,
  selectedPrinter,
  latestVersion,
  activeRepositoryId,
  syncConflict,
  setRepoStatus,
  updatePrinterState,
  commitWorkspaceState,
  clearSyncConflict,
  updatePrinterLocally,
}: RepositoryHistoryOptions) {
  const repositoryLoadSequenceRef = useRef(0);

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
      ) return true;
      if (repositoryLoadSequenceRef.current !== loadSequence) return true;
      if (requestedPrinterId && selectedPrinterIdRef.current !== requestedPrinterId) return true;
      const currentRecord = requestedPrinterId
        ? printersRef.current.find((candidate) => candidate.id === requestedPrinterId)
        : null;
      if (requestedPrinterId && (!currentRecord || currentRecord.repositoryId !== targetRepositoryId)) return true;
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
      ) setRepoStatus(status);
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
    if (!result.ok || !result.data || shouldDiscardLoad()) return;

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
    const localEffectiveFiles = effectiveLocalWorkspaceFiles(localStructuralFiles, localDrafts, localBaseFiles);
    const [latestRevision, localRevision, localBaseRevision] = await Promise.all([
      cloudVersions.length > 0 ? repositoryFilesRevision(latestCloudFiles) : Promise.resolve(null),
      hasLocalWorkspace ? repositoryFilesRevision(localEffectiveFiles) : Promise.resolve(null),
      activeWorkspaceRecord?.workspaceBaseRevision === undefined && hasLocalWorkspace
        ? cachedLocalBaseFiles ? repositoryFilesRevision(cachedLocalBaseFiles) : Promise.resolve(null)
        : Promise.resolve(activeWorkspaceRecord?.workspaceBaseRevision),
    ]);
    if (shouldDiscardLoad()) return;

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
    // A successful reload establishes a fresh baseline for a prior 409.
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

  return { loadRepositoryHistory };
}
