import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountStorageProvider } from "../contexts/AccountStorageContext";
import { repositoryFilesRevision } from "../../repositoryRevision";
import type { HistoryVersion, PrinterState } from "../../types";
import type { PrinterRecord } from "../types";
import { useDraftSync, type DraftStageResult } from "./useDraftSync";
import { useRepositorySync } from "./useRepositorySync";
import { TestUiProvider } from "../../test/uiTestUtils";

const files = [{
  content: "[printer]\nmax_velocity: 300\n",
  path: "printer.cfg",
  public: false,
  role: "printer",
}];

const latestVersion: HistoryVersion = {
  createdAt: "2026-08-04T00:00:00.000Z",
  files,
  id: 4,
  message: "Applied config",
  previousId: 3,
  source: "capture",
};

const selectedPrinter: PrinterRecord = {
  appliedVersionId: 4,
  createdAt: "2026-08-04T00:00:00.000Z",
  description: "",
  id: "printer-1",
  latestVersionId: 4,
  make: "",
  model: "",
  name: "Printer 1",
  packageIds: [],
  repositoryId: "repo-1",
  source: "manual",
  updatedAt: "2026-08-04T00:00:00.000Z",
};

const printer: PrinterState = {
  appliedVersionId: 4,
  lastSeen: "",
  latestVersionId: 4,
  name: "Printer 1",
};

function options(overrides: Partial<Parameters<typeof useRepositorySync>[0]> = {}) {
  return {
    activeRepositoryId: "repo-1",
    authUser: { avatarUrl: null, displayName: "Tester", id: "user-1", providers: [] },
    bindRepositoryToSelectedPrinter: vi.fn(),
    latestVersion,
    printer,
    selectedPrinter,
    setPrinter: vi.fn(),
    setPrinters: vi.fn(),
    setRepoStatus: vi.fn(),
    ...overrides,
  } satisfies Parameters<typeof useRepositorySync>[0];
}

function accountStorageWrapper({ children }: { children: ReactNode }) {
  return createElement(TestUiProvider, { children: createElement(AccountStorageProvider, { children, userId: "user-1" }) });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("browser repository draft staging", () => {
  it.each([0, 408, 503, 409])("handles a queued edit after a failed save (status %i)", async (status) => {
    const first = Promise.withResolvers<Response>();
    const baseline = await repositoryFilesRevision(files);
    const edit = [{ ...files[0], content: "first edit" }];
    const latest = [{ ...files[0], content: "latest edit" }];
    const revision = await repositoryFilesRevision(latest);
    const fetchMock = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(Response.json({ desired: { createdAt: latestVersion.createdAt, revision, pending: true } }));
    vi.stubGlobal("fetch", fetchMock);
    const props = options({
      activeRepositoryId: null,
      selectedPrinter: { ...selectedPrinter, workspaceBaseRevision: baseline },
    });
    const { result, rerender } = renderHook((draft: typeof files) => {
      const sync = useRepositorySync(props);
      useDraftSync({
        scope: "printer-1:repo-1", repositoryId: "repo-1", enabled: !sync.syncConflict,
        files: draft, baseline, stage: sync.stageRepositoryConfig, onError: props.setRepoStatus,
      });
      return sync;
    }, { initialProps: [], wrapper: accountStorageWrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    vi.useFakeTimers();
    rerender(edit);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    });
    rerender(latest);
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (status === 0) first.reject(new TypeError("offline"));
      else first.resolve(Response.json(status === 409 ? { code: "desired_configuration_conflict" } : {}, { status }));
    });

    if (status === 409) {
      expect(result.current.syncConflict).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } else {
      await vi.waitFor(() => expect(result.current.pendingConfiguration?.revision).toBe(revision));
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ baseRevision: baseline, files: latest });
    }
  });

  it("keeps review paused when a previously queued save acknowledges late", async () => {
    let complete!: (value: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>(resolve => { complete = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const setPrinters = vi.fn();
    const { result } = renderHook(() => useRepositorySync(options({ activeRepositoryId: null,
      selectedPrinter: { ...selectedPrinter, workspaceBaseRevision: "sha256:base" }, setPrinters })), { wrapper: accountStorageWrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    let pending!: Promise<DraftStageResult>;
    act(() => { pending = result.current.stageRepositoryConfig("repo-1", files); });
    act(() => result.current.pauseSyncForReview());
    await act(async () => { complete(Response.json({ desired: { createdAt: "2026-11-02T00:00:00Z", revision: "sha256:late" } })); await pending; });
    expect(result.current.syncConflict).toBe(true);
    expect(setPrinters).not.toHaveBeenCalled();
  });

  it("stages a reviewed result with the fresh revision but leaves conflict recovery to its adopter", async () => {
    const revision = await repositoryFilesRevision(files);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: "desired_configuration_conflict" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ desired: { createdAt: "2026-11-02T00:00:00Z", revision } }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useRepositorySync(options({ activeRepositoryId: null })), { wrapper: accountStorageWrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    await act(() => result.current.stageRepositoryConfig("repo-1", files));
    expect(result.current.syncConflict).toBe(true);
    await act(() => result.current.stageRepositoryConfig("repo-1", files, { baseRevision: "sha256:fresh-cloud" }));
    expect(JSON.parse(String(fetchMock.mock.calls[1][1].body)).baseRevision).toBe("sha256:fresh-cloud");
    expect(result.current.syncConflict).toBe(true);
    act(() => result.current.clearSyncConflict());
    expect(result.current.syncConflict).toBe(false);
  });

  it("ignores a late older stage response after a newer conflict", async () => {
    let complete!: (value: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
      .mockResolvedValueOnce(Response.json({ code: "desired_configuration_conflict" }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const setPrinters = vi.fn();
    const { result } = renderHook(() => useRepositorySync(options({ activeRepositoryId: null,
      selectedPrinter: { ...selectedPrinter, workspaceBaseRevision: "sha256:base" }, setPrinters })), { wrapper: accountStorageWrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    let older!: Promise<DraftStageResult>;
    act(() => { older = result.current.stageRepositoryConfig("repo-1", files); });
    await act(() => result.current.stageRepositoryConfig("repo-1", files));
    expect(result.current.syncConflict).toBe(true);
    await act(async () => { complete(Response.json({ desired: { createdAt: "2026-11-02T00:00:00Z", revision: "sha256:older" } })); await older; });
    expect(result.current.syncConflict).toBe(true);
    expect(setPrinters).not.toHaveBeenCalled();
  });

  it("sends the saved workspace baseline and advances it after success", async () => {
    const firstRevision = await repositoryFilesRevision(files);
    const secondFiles = [{ ...files[0], content: "max_velocity: 350\n" }];
    const secondRevision = await repositoryFilesRevision(secondFiles);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        desired: { createdAt: "2026-08-04T00:01:00.000Z", pending: true, revision: firstRevision },
      }), { headers: { "content-type": "application/json" }, status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        desired: { createdAt: "2026-08-04T00:02:00.000Z", pending: true, revision: secondRevision },
      }), { headers: { "content-type": "application/json" }, status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useRepositorySync(options({
      activeRepositoryId: null,
      selectedPrinter: { ...selectedPrinter, workspaceBaseRevision: "sha256:restored-baseline" },
    })), { wrapper: accountStorageWrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    vi.useFakeTimers();

    await act(async () => {
      await result.current.stageRepositoryConfig("repo-1", files);
      await result.current.stageRepositoryConfig("repo-1", secondFiles);
    });

    const firstBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    const secondBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body));
    expect(firstBody.baseRevision).toBe("sha256:restored-baseline");
    expect(secondBody.baseRevision).toBe(firstRevision);
  });

  it("uses immutable history as a safe legacy baseline and exposes conflicts", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: "desired_configuration_conflict",
      current: { revision: "sha256:newer-desktop-draft" },
    }), { headers: { "content-type": "application/json" }, status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const setRepoStatus = vi.fn();
    const { result } = renderHook(() => useRepositorySync(options({ activeRepositoryId: null, setRepoStatus })), {
      wrapper: accountStorageWrapper,
    });
    await waitFor(() => expect(result.current).not.toBeNull());
    vi.useFakeTimers();

    await act(async () => {
      await result.current.stageRepositoryConfig("repo-1", [{ ...files[0], content: "stale restored edit" }]);
    });

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.baseRevision).toBe(await repositoryFilesRevision(latestVersion.files));
    expect(setRepoStatus).toHaveBeenCalledWith(expect.stringContaining("Draft conflict"));
  });

  it("rejects a successful stage whose returned revision does not match its files", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({
      desired: { createdAt: "2026-11-02T00:00:00Z", pending: true, revision: "sha256:wrong" },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const setPrinters = vi.fn();
    const setRepoStatus = vi.fn();
    const { result } = renderHook(() => useRepositorySync(options({
      activeRepositoryId: null,
      selectedPrinter: { ...selectedPrinter, workspaceBaseRevision: "sha256:base" },
      setPrinters,
      setRepoStatus,
    })), { wrapper: accountStorageWrapper });
    await waitFor(() => expect(result.current).not.toBeNull());

    let saved!: DraftStageResult;
    await act(async () => { saved = await result.current.stageRepositoryConfig("repo-1", files); });

    expect(saved.status).toBe("blocked");
    expect(result.current.syncConflict).toBe(true);
    expect(setRepoStatus).toHaveBeenCalledWith(expect.stringContaining("revision did not match"));
    expect(setPrinters).not.toHaveBeenCalled();
  });

  it("clears pending state when the stage response says pending false", async () => {
    const revision = await repositoryFilesRevision(files);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({
        desired: { createdAt: "2026-11-02T00:00:00Z", pending: true, revision },
      }))
      .mockResolvedValueOnce(Response.json({
        desired: { createdAt: "2026-11-02T00:01:00Z", pending: false, revision },
      }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useRepositorySync(options({ activeRepositoryId: null })), {
      wrapper: accountStorageWrapper,
    });
    await waitFor(() => expect(result.current).not.toBeNull());

    await act(async () => { await result.current.stageRepositoryConfig("repo-1", files); });
    expect(result.current.pendingConfiguration).not.toBeNull();
    await act(async () => { await result.current.stageRepositoryConfig("repo-1", files); });

    expect(result.current.pendingConfiguration).toBeNull();
  });

  it("keeps the acknowledged draft when a poll started during the write returns late", async () => {
    const revision = await repositoryFilesRevision(files);
    let finishPoll!: (response: Response) => void;
    let finishStage!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finishStage = resolve; }))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { finishPoll = resolve; })));
    const setPrinter = vi.fn();
    const { result, rerender } = renderHook(
      ({ repositoryId }) => useRepositorySync(options({
        activeRepositoryId: repositoryId,
        selectedPrinter: { ...selectedPrinter, workspaceBaseRevision: "sha256:base" },
        setPrinter,
      })),
      { initialProps: { repositoryId: null }, wrapper: accountStorageWrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    vi.useFakeTimers();
    rerender({ repositoryId: "repo-1" });

    let stage!: Promise<DraftStageResult>;
    let poll!: Promise<void>;
    act(() => {
      stage = result.current.stageRepositoryConfig("repo-1", files);
      poll = result.current.refreshSyncStatus();
    });
    await act(async () => {
      finishStage(Response.json({ desired: { createdAt: "2026-11-02T00:00:00Z", revision, pending: true } }));
      expect(await stage).toEqual({ status: "saved", revision });
    });
    await act(async () => {
      finishPoll(Response.json({ printer: selectedPrinter, pendingConfiguration: null }));
      await poll;
    });

    expect(result.current.pendingConfiguration?.revision).toBe(revision);
    expect(setPrinter).not.toHaveBeenCalled();
  });

  it("ignores a late status poll after an A to B to A scope switch", async () => {
    let finishFirst!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce(Response.json({ latestVersion: { version_number: 1 }, updateAvailable: false }));
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender } = renderHook(
      ({ repositoryId }) => useRepositorySync(options({ activeRepositoryId: repositoryId })),
      { initialProps: { repositoryId: null }, wrapper: accountStorageWrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    vi.useFakeTimers();
    rerender({ repositoryId: "repo-1" });
    let stalePoll!: Promise<void>;
    act(() => { stalePoll = result.current.refreshSyncStatus(); });
    rerender({ repositoryId: "repo-2" });
    rerender({ repositoryId: "repo-1" });
    await act(async () => { await result.current.refreshSyncStatus(); });
    expect(result.current.syncStatus).toBe("Printer matches the desired configuration");

    await act(async () => {
      finishFirst(Response.json({ latestVersion: { version_number: 1 }, updateAvailable: true }));
      await stalePoll;
    });
    expect(result.current.syncStatus).toBe("Printer matches the desired configuration");
  });

  it("ignores token results from a prior scope generation", async () => {
    let finishFirst!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce(Response.json({ tokens: [{ id: "current-token" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const { result, rerender } = renderHook(
      ({ repositoryId }) => useRepositorySync(options({ activeRepositoryId: repositoryId })),
      { initialProps: { repositoryId: null }, wrapper: accountStorageWrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    let stale!: Promise<void>;
    act(() => { stale = result.current.loadSyncTokens("repo-1"); });
    rerender({ repositoryId: "repo-2" });
    rerender({ repositoryId: "repo-1" });
    await act(async () => { await result.current.loadSyncTokens("repo-1"); });
    expect(result.current.syncTokens).toEqual([{ id: "current-token" }]);

    await act(async () => {
      finishFirst(Response.json({ tokens: [{ id: "stale-token" }] }));
      await stale;
    });
    expect(result.current.syncTokens).toEqual([{ id: "current-token" }]);
  });
});
