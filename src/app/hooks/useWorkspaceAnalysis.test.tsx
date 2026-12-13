import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ConfigFile } from "../../types";
import { useWorkspaceAnalysis } from "./useWorkspaceAnalysis";

const printerFile: ConfigFile = {
  content: "baseline",
  path: "printer.cfg",
  public: false,
  role: "printer",
};

describe("useWorkspaceAnalysis", () => {
  it("counts an explicit linked workspace override as changed even when it matches the baseline", () => {
    const { result } = renderHook(() => useWorkspaceAnalysis({
      latestVersion: { id: 1, files: [printerFile], createdAt: "now", message: "capture", previousId: null, source: "capture" },
      workspaceContent: "baseline",
      workspaceDrafts: { "printer.cfg": "baseline" },
      workspaceDraftFiles: null,
      workspaceFilePath: "printer.cfg",
      preserveMatchingWorkspaceDraft: true,
    }));

    expect(result.current.workspaceChanged).toBe(true);
    expect(result.current.pendingWorkspaceFiles).toEqual([printerFile]);
  });

  it("does not count a matching unlinked workspace value as changed", () => {
    const { result } = renderHook(() => useWorkspaceAnalysis({
      latestVersion: { id: 1, files: [printerFile], createdAt: "now", message: "capture", previousId: null, source: "capture" },
      workspaceContent: "baseline",
      workspaceDrafts: { "printer.cfg": "baseline" },
      workspaceDraftFiles: null,
      workspaceFilePath: "printer.cfg",
    }));

    expect(result.current.workspaceChanged).toBe(false);
  });
});
