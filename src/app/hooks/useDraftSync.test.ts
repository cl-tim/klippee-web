import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { repositoryFilesRevision } from "../../repositoryRevision";
import { useDraftSync, type DraftStageResult } from "./useDraftSync";

const base = [{ path: "printer.cfg", content: "original", role: "printer", public: false }];
const edited = [{ ...base[0], content: "edited" }];

afterEach(() => { vi.useRealTimers(); });

it("queues a reversion behind the save it undoes, even before React adopts the acknowledgement", async () => {
  const baseline = await repositoryFilesRevision(base);
  const revision = await repositoryFilesRevision(edited);
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<DraftStageResult>();
  const second = Promise.withResolvers<void>();
  const stage = vi.fn().mockImplementationOnce(() => {
    started.resolve();
    return first.promise;
  }).mockImplementationOnce(() => {
    second.resolve();
    return Promise.resolve({ status: "saved", revision: baseline });
  });
  vi.useFakeTimers();
  const { rerender } = renderHook((files) => useDraftSync({
    scope: "account:printer:repo", repositoryId: "repo", enabled: true,
    files, baseline, stage, onError: vi.fn(),
  }), { initialProps: edited });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500);
    await started.promise;
  });
  rerender(base);
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(stage).toHaveBeenCalledTimes(1);
  await act(async () => {
    first.resolve({ status: "saved", revision });
    await second.promise;
  });
  expect(stage).toHaveBeenLastCalledWith("repo", base);
});

it("checks an undo against the server if the first response is lost during debounce", async () => {
  const baseline = await repositoryFilesRevision(base);
  const first = Promise.withResolvers<DraftStageResult>();
  const stage = vi.fn().mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce({ status: "saved", revision: baseline });
  vi.useFakeTimers();
  const { rerender } = renderHook(files => useDraftSync({
    scope: "account:printer:repo", repositoryId: "repo", enabled: true,
    files, baseline, stage, onError: vi.fn(),
  }), { initialProps: edited });
  await act(() => vi.advanceTimersByTimeAsync(1500));
  await vi.waitFor(() => expect(stage).toHaveBeenCalledTimes(1));
  rerender(base);
  await act(async () => {
    first.resolve({ status: "retryable" });
    await vi.advanceTimersByTimeAsync(1500);
  });
  await vi.waitFor(() => expect(stage).toHaveBeenCalledTimes(2));
  expect(stage).toHaveBeenLastCalledWith("repo", base);
});

it("bounds retries, resumes on reconnect and cancels retries when switching printers", async () => {
  const stage = vi.fn().mockResolvedValue({ status: "retryable" });
  vi.useFakeTimers();
  const { rerender } = renderHook((repositoryId) => useDraftSync({
    scope: repositoryId, repositoryId, enabled: true,
    files: edited, baseline: null, stage, onError: vi.fn(),
  }), { initialProps: "repo-1" });
  for (const [index, delay] of [1500, 3000, 10000].entries()) {
    await act(() => vi.advanceTimersByTimeAsync(delay));
    await vi.waitFor(() => expect(stage).toHaveBeenCalledTimes(index + 1));
  }
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(stage).toHaveBeenCalledTimes(3);
  act(() => { window.dispatchEvent(new Event("online")); });
  await vi.waitFor(() => expect(stage).toHaveBeenCalledTimes(4));
  expect(stage).toHaveBeenLastCalledWith("repo-1", edited);

  rerender("repo-2");
  act(() => { window.dispatchEvent(new Event("online")); });
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(stage).toHaveBeenCalledTimes(4);
  await act(() => vi.advanceTimersByTimeAsync(500));
  await vi.waitFor(() => expect(stage).toHaveBeenLastCalledWith("repo-2", edited));
  expect(stage).toHaveBeenCalledTimes(5);
});
