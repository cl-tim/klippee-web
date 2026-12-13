import { useMemo } from "react";
import {
  extractIncludes,
  variablesFromFiles,
} from "../../packageBuilder";
import { hasBlockingSafetyFindings, scanConfigFiles } from "../../safety";
import type { ConfigFile, HistoryVersion } from "../../types";

type WorkspaceAnalysisOptions = {
  latestVersion: HistoryVersion | null;
  workspaceContent: string;
  workspaceDrafts: Record<string, string>;
  workspaceDraftFiles: ConfigFile[] | null;
  workspaceFilePath: string;
  preserveMatchingWorkspaceDraft?: boolean;
};

export function useWorkspaceAnalysis({
  latestVersion,
  workspaceContent,
  workspaceDrafts,
  workspaceDraftFiles,
  workspaceFilePath,
  preserveMatchingWorkspaceDraft = false,
}: WorkspaceAnalysisOptions) {
  // Base file set comes from the draft set if there is one (structural edits
  // like import/create/rename/delete), otherwise from the latestVersion.
  const baseFiles = useMemo(
    () => workspaceDraftFiles ?? latestVersion?.files ?? [],
    [workspaceDraftFiles, latestVersion],
  );
  const currentWorkspaceFile = baseFiles.find((file) => file.path === workspaceFilePath) ?? baseFiles[0] ?? null;
  const currentWorkspaceContent =
    (currentWorkspaceFile ? workspaceDrafts[currentWorkspaceFile.path] : undefined) ?? currentWorkspaceFile?.content ?? workspaceContent;
  const workspaceChanged = workspaceDraftFiles !== null
    || baseFiles.some((file) =>
      preserveMatchingWorkspaceDraft && Object.prototype.hasOwnProperty.call(workspaceDrafts, file.path)
        || workspaceDrafts[file.path] !== undefined && workspaceDrafts[file.path] !== file.content,
    );
  const pendingWorkspaceFiles = useMemo(
    () =>
      baseFiles.map((file) =>
        workspaceDrafts[file.path] !== undefined ? { ...file, content: workspaceDrafts[file.path] } : file,
      ),
    [baseFiles, workspaceDrafts],
  );
  const safetyFindings = useMemo(() => scanConfigFiles(pendingWorkspaceFiles), [pendingWorkspaceFiles]);
  const safetyBlocked = hasBlockingSafetyFindings(safetyFindings);
  const missingIncludePaths = useMemo(() => extractIncludes(pendingWorkspaceFiles), [pendingWorkspaceFiles]);
  const packageVariables = useMemo(
    () => variablesFromFiles(pendingWorkspaceFiles, []),
    [pendingWorkspaceFiles],
  );
  return {
    currentWorkspaceContent,
    currentWorkspaceFile,
    missingIncludePaths,
    packageVariables,
    pendingWorkspaceFiles,
    safetyBlocked,
    safetyFindings,
    workspaceChanged,
  };
}
