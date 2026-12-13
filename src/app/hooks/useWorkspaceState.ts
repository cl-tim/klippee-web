import { useRef, useState, type SetStateAction } from "react";
import { useAccountStorage } from "../contexts/useAccountStorage";
import { loadInitialWorkspaceContent } from "../helpers";
import type { PrinterRecord } from "../types";
import type { StarterConfig } from "../../starterConfigs";
import type { PrinterWorkspaceSnapshot } from "./usePrinters";

type Workspace = PrinterWorkspaceSnapshot & {
  workspaceContent: string;
  ownerPrinterId: string;
};
type PersistedFields = Omit<Workspace, "ownerPrinterId">;

/** A synchronous snapshot for async operations, with the same writes feeding React and account storage. */
export function useWorkspaceState(initial: Omit<Workspace, "workspaceContent" | "workspaceFilePath">) {
  const { loadStored, saveStored } = useAccountStorage();
  const [workspace, setWorkspace] = useState(() => ({
    ...initial,
    workspaceContent: loadStored("workspaceContent", loadInitialWorkspaceContent(initial.history, loadStored)),
    workspaceFilePath: loadStored("workspaceFilePath", "printer.cfg"),
    generation: 0,
  }));
  const live = useRef(workspace);

  function write(patch: Partial<Workspace>) {
    const next = { ...live.current, ...patch, generation: live.current.generation + 1 };
    live.current = next;
    setWorkspace(next);
    for (const key of Object.keys(patch) as (keyof Workspace)[]) {
      if (key !== "ownerPrinterId") saveStored(key, next[key]);
    }
  }

  function update<Key extends keyof PersistedFields>(key: Key, action: SetStateAction<Workspace[Key]>) {
    const value = typeof action === "function" ? action(live.current[key]) : action;
    write({ [key]: value });
  }

  function restoreWorkspaceForPrinter(record: PrinterRecord | null) {
    const history = record?.history ?? [];
    const workspaceDraftFiles = record?.workspaceDraftFiles ?? null;
    const workspaceDrafts = record?.workspaceDrafts ?? {};
    const files = workspaceDraftFiles ?? history[history.length - 1]?.files ?? [];
    const file = files.find(candidate => candidate.path === record?.workspaceFilePath) ?? files[0];
    write({
      history, workspaceDraftFiles, workspaceDrafts, ownerPrinterId: record?.id ?? "",
      workspaceFilePath: file?.path ?? "printer.cfg",
      workspaceContent: file ? workspaceDrafts[file.path] ?? file.content : "",
    });
  }

  function seedStarterWorkspace(starter: StarterConfig) {
    const workspaceDraftFiles = starter.files.map(file => ({ ...file }));
    const first = workspaceDraftFiles.find(file => file.path === "printer.cfg") ?? workspaceDraftFiles[0];
    write({
      workspaceDraftFiles, workspaceDrafts: {},
      workspaceFilePath: first?.path ?? "printer.cfg", workspaceContent: first?.content ?? "",
    });
  }

  return {
    ...workspace,
    getWorkspaceSnapshot: () => live.current,
    commitWorkspaceState: (next: Workspace) => write(next),
    restoreWorkspaceForPrinter,
    seedStarterWorkspace,
    setHistory: (value: SetStateAction<Workspace["history"]>) => update("history", value),
    setWorkspaceFilePath: (value: SetStateAction<Workspace["workspaceFilePath"]>) => update("workspaceFilePath", value),
    setWorkspaceContent: (value: SetStateAction<Workspace["workspaceContent"]>) => update("workspaceContent", value),
    setWorkspaceDraftFiles: (value: SetStateAction<Workspace["workspaceDraftFiles"]>) => update("workspaceDraftFiles", value),
    setWorkspaceDrafts: (value: SetStateAction<Workspace["workspaceDrafts"]>) => update("workspaceDrafts", value),
  };
}
