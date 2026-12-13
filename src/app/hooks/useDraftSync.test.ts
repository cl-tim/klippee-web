import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { repositoryFilesRevision } from "../../repositoryRevision";
import { useDraftSync } from "./useDraftSync";

const base = [{ path: "printer.cfg", content: "original", role: "printer", public: false }];
const edited = [{ ...base[0], content: "edited" }];

afterEach(() => { vi.useRealTimers(); });

it("queues a reversion behind the save it undoes, even before React adopts the acknowledgement", async () => {
  const baseline = await repositoryFilesRevision(base);
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<boolean>();
  const second = Promise.withResolvers<void>();
  const stage = vi.fn().mockImplementationOnce(() => {
    started.resolve();
    return first.promise;
  }).mockImplementationOnce(() => {
    second.resolve();
    return Promise.resolve(true);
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
    first.resolve(true);
    await second.promise;
  });
  expect(stage).toHaveBeenLastCalledWith("repo", base);
});
