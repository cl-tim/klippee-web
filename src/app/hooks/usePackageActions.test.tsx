import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packages } from "../../data";
import { usePackageActions } from "./usePackageActions";
import { jsonResponse, workspaceTestPrinter } from "../../test/appTestUtils";
import type { ConfigFile } from "../../types";

afterEach(() => vi.unstubAllGlobals());

describe("usePackageActions", () => {
  it("saves and publishes the reviewed applied snapshot with its version guard", async () => {
    const appliedFile: ConfigFile = {
      content: "[printer]\nmax_velocity: 300\n",
      path: "printer.cfg",
      public: false,
      role: "entrypoint",
    };
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "/api/private-packages") return jsonResponse({ savedAt: "2026-12-13T00:00:00.000Z" });
      if (url === "/api/public-packages") {
        return jsonResponse({ package: packages[0], shareUrl: "https://klippee.test/packages/shared" });
      }
      throw new Error(`Unexpected request: ${init?.method} ${url}`);
    });
    vi.stubGlobal("fetch", fetcher);

    const setPrivatePackages = vi.fn();
    const updatePrinterRecord = vi.fn();
    const { result } = renderHook(() => usePackageActions({
      authUser: { avatarUrl: null, displayName: "Tester", id: "user-1", providers: [] },
      pendingWorkspaceFiles: [],
      privatePackages: [],
      repositoryId: "repo-1",
      selectedPrinter: { ...workspaceTestPrinter("printer-1"), repositoryId: "repo-1" },
      setBuildStatus: vi.fn(),
      setCatalogStatus: vi.fn(),
      setPackageDraft: vi.fn(),
      setPrivatePackageStatus: vi.fn(),
      setPrivatePackages,
      setPublishStatus: vi.fn(),
      setSelectedPackageId: vi.fn(),
      updatePrinterRecord,
      upsertPublicPackage: vi.fn(),
      updateVariable: vi.fn(),
      replaceWorkspaceDraftFiles: vi.fn(),
    }));

    const candidate = {
      appliedAt: "2026-12-13T00:00:00.000Z",
      files: [appliedFile],
      repositoryId: "repo-1",
      versionId: "applied-version-4",
      versionNumber: 4,
    };
    const shareUrl = await result.current.publishWorkspacePackage({
      description: "Reviewed config",
      hardware: "Klipper",
      printer: "Example printer",
      tags: "corexy",
      title: "Example config",
    }, candidate, true);

    expect(shareUrl).toBe("https://klippee.test/packages/shared");
    const privateSave = fetcher.mock.calls.find(([url]) => url === "/api/private-packages");
    expect(JSON.parse(String(privateSave?.[1]?.body))).toMatchObject({
      package: { files: [appliedFile], id: "printer-printer-1-workspace" },
    });
    const publicPublish = fetcher.mock.calls.find(([url]) => url === "/api/public-packages");
    expect(JSON.parse(String(publicPublish?.[1]?.body))).toMatchObject({
      expectedAppliedVersionId: "applied-version-4",
      packageId: "printer-printer-1-workspace",
      printerId: "printer-1",
      repositoryId: "repo-1",
    });
    expect(updatePrinterRecord).toHaveBeenCalledOnce();
    expect(setPrivatePackages).toHaveBeenCalledOnce();
  });
});
