import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ConfigFile } from "../../types";
import { AccountStorageProvider } from "../contexts/AccountStorageContext";
import { useWorkspaceActions } from "./useWorkspaceActions";
import { TestUiProvider } from "../../test/uiTestUtils";

const file = (path: string, content: string): ConfigFile => ({
  content,
  path,
  public: false,
  role: "printer",
});

describe("workspace config imports", () => {
  it("lets a confirmed replacement win while carrying untouched staged edits forward", async () => {
    const workspaceContext = {
      generation: 2,
      ownerPrinterId: "printer-A",
      selectedPrinterId: "printer-A",
    };
    const setWorkspaceDraftFiles = vi.fn();
    const setWorkspaceDrafts = vi.fn();
    const setWorkspaceContent = vi.fn();
    const pendingConfigImport = {
      conflicts: ["printer.cfg"],
      files: [file("printer.cfg", "confirmed replacement")],
      workspaceContext,
    };
    const wrapper = ({ children }: React.PropsWithChildren) => (
      <TestUiProvider><AccountStorageProvider userId={null}>{children}</AccountStorageProvider></TestUiProvider>
    );
    const { result } = renderHook(() => useWorkspaceActions({
      currentWorkspaceFile: file("printer.cfg", "staged printer edit"),
      pendingConfigImport,
      pendingWorkspaceFiles: [
        file("printer.cfg", "staged printer edit"),
        file("macros.cfg", "staged macro edit"),
      ],
      selectedPrinter: { id: "printer-A", name: "Printer A" },
      setBuildStatus: vi.fn(),
      setPackageDraft: () => {},
      setPendingConfigImport: vi.fn(),
      setWorkspaceContent,
      setWorkspaceDrafts,
      setWorkspaceDraftFiles,
      setWorkspaceFilePath: vi.fn(),
      workspaceDrafts: {
        "printer.cfg": "older override that must not win",
        "macros.cfg": "staged macro edit",
      },
      workspaceFilePath: "printer.cfg",
      getWorkspaceContext: () => workspaceContext,
    }), { wrapper });
    await waitFor(() => expect(result.current).not.toBeNull());

    act(() => result.current.confirmConfigImportReplacement());

    expect(setWorkspaceDraftFiles).toHaveBeenCalledWith([
      file("printer.cfg", "confirmed replacement"),
      file("macros.cfg", "staged macro edit"),
    ]);
    expect(setWorkspaceDrafts).toHaveBeenCalledWith({});
    expect(setWorkspaceContent).toHaveBeenCalledWith("confirmed replacement");
  });

  it("clears removed path overrides so delete and recreate starts with fresh content", async () => {
    const setWorkspaceDraftFiles = vi.fn();
    const setWorkspaceDrafts = vi.fn();
    const workspaceContext = { generation: 1, ownerPrinterId: null, selectedPrinterId: "printer-A" };
    const wrapper = ({ children }: React.PropsWithChildren) => (
      <TestUiProvider><AccountStorageProvider userId={null}>{children}</AccountStorageProvider></TestUiProvider>
    );
    const { result, rerender } = renderHook(
      ({ activeFiles, activeDrafts }: { activeFiles: ConfigFile[]; activeDrafts: Record<string, string> }) => useWorkspaceActions({
      currentWorkspaceFile: activeFiles[0] ?? null,
      pendingConfigImport: null,
      pendingWorkspaceFiles: activeFiles,
      selectedPrinter: { id: "printer-A", name: "Printer A" },
      setBuildStatus: vi.fn(),
      setPackageDraft: () => {},
      setPendingConfigImport: vi.fn(),
      setWorkspaceContent: vi.fn(),
      setWorkspaceDrafts,
      setWorkspaceDraftFiles,
      setWorkspaceFilePath: vi.fn(),
      workspaceDrafts: activeDrafts,
      workspaceFilePath: "macros.cfg",
      getWorkspaceContext: () => workspaceContext,
    }), { initialProps: { activeFiles: [file("printer.cfg", "base"), file("macros.cfg", "old staged text")], activeDrafts: { "macros.cfg": "old staged text" } }, wrapper });
    await waitFor(() => expect(result.current).not.toBeNull());

    act(() => result.current.deleteWorkspaceFile("macros.cfg"));
    expect(setWorkspaceDraftFiles).toHaveBeenLastCalledWith([file("printer.cfg", "base")]);
    expect(setWorkspaceDrafts).toHaveBeenLastCalledWith({});

    rerender({ activeFiles: [file("printer.cfg", "base")], activeDrafts: {} });
    act(() => result.current.createWorkspaceFile("macros.cfg"));
    expect(setWorkspaceDraftFiles).toHaveBeenLastCalledWith([
      file("printer.cfg", "base"),
      { ...file("macros.cfg", ""), role: "macro" },
    ]);
    expect(setWorkspaceDrafts).toHaveBeenLastCalledWith({});
  });

  it("cancels a file read when the active printer and workspace change", async () => {
    let currentContext = {
      generation: 2,
      ownerPrinterId: "printer-A",
      selectedPrinterId: "printer-A",
    };
    let finishRead!: (content: string) => void;
    const pendingConfigImport = vi.fn();
    const setBuildStatus = vi.fn();
    const setWorkspaceDraftFiles = vi.fn();
    const delayedFile = {
      name: "from-a.cfg",
      size: 12,
      text: () => new Promise<string>((resolve) => { finishRead = resolve; }),
    } as File;
    const wrapper = ({ children }: React.PropsWithChildren) => (
      <TestUiProvider><AccountStorageProvider userId={null}>{children}</AccountStorageProvider></TestUiProvider>
    );
    const { result, rerender } = renderHook(
      ({ activeFiles, printerId }: { activeFiles: ConfigFile[]; printerId: string }) => useWorkspaceActions({
        currentWorkspaceFile: activeFiles[0] ?? null,
        pendingConfigImport: null,
        pendingWorkspaceFiles: activeFiles,
        selectedPrinter: { id: printerId, name: printerId },
        setBuildStatus,
        setPackageDraft: () => {},
        setPendingConfigImport: pendingConfigImport,
        setWorkspaceContent: vi.fn(),
        setWorkspaceDrafts: vi.fn(),
        setWorkspaceDraftFiles,
        setWorkspaceFilePath: vi.fn(),
        workspaceDrafts: {},
        workspaceFilePath: "printer.cfg",
        getWorkspaceContext: () => currentContext,
      }),
      {
        initialProps: { activeFiles: [file("printer.cfg", "A config")], printerId: "printer-A" },
        wrapper,
      },
    );
    await waitFor(() => expect(result.current).not.toBeNull());

    let importPromise!: Promise<void>;
    act(() => {
      importPromise = result.current.importWorkspaceFiles([delayedFile]);
    });
    currentContext = { generation: 4, ownerPrinterId: "printer-B", selectedPrinterId: "printer-B" };
    rerender({ activeFiles: [file("printer.cfg", "B config"), file("B-only.cfg", "B data")], printerId: "printer-B" });
    await act(async () => {
      finishRead("imported from A");
      await importPromise;
    });

    expect(setWorkspaceDraftFiles).not.toHaveBeenCalled();
    expect(pendingConfigImport).toHaveBeenLastCalledWith(null);
    expect(setBuildStatus).toHaveBeenLastCalledWith(
      "Import cancelled because the printer or workspace changed; choose the files again",
    );
  });

  it("cancels replacement confirmation after the workspace changes", async () => {
    let currentContext = {
      generation: 2,
      ownerPrinterId: "printer-A",
      selectedPrinterId: "printer-A",
    };
    const setBuildStatus = vi.fn();
    const setWorkspaceDraftFiles = vi.fn();
    const pendingConfigImport = {
      conflicts: ["printer.cfg"],
      files: [file("printer.cfg", "replacement")],
      workspaceContext: { ...currentContext },
    };
    const wrapper = ({ children }: React.PropsWithChildren) => (
      <TestUiProvider><AccountStorageProvider userId={null}>{children}</AccountStorageProvider></TestUiProvider>
    );
    const { result } = renderHook(() => useWorkspaceActions({
      currentWorkspaceFile: file("printer.cfg", "B config"),
      pendingConfigImport,
      pendingWorkspaceFiles: [file("printer.cfg", "B config"), file("B-only.cfg", "B data")],
      selectedPrinter: { id: "printer-B", name: "printer-B" },
      setBuildStatus,
      setPackageDraft: () => {},
      setPendingConfigImport: vi.fn(),
      setWorkspaceContent: vi.fn(),
      setWorkspaceDrafts: vi.fn(),
      setWorkspaceDraftFiles,
      setWorkspaceFilePath: vi.fn(),
      workspaceDrafts: {},
      workspaceFilePath: "printer.cfg",
      getWorkspaceContext: () => currentContext,
    }), { wrapper });
    await waitFor(() => expect(result.current).not.toBeNull());

    currentContext = { generation: 5, ownerPrinterId: "printer-B", selectedPrinterId: "printer-B" };
    act(() => result.current.confirmConfigImportReplacement());

    expect(setWorkspaceDraftFiles).not.toHaveBeenCalled();
    expect(setBuildStatus).toHaveBeenLastCalledWith(
      "Import cancelled because the printer or workspace changed; choose the files again",
    );
  });
});
