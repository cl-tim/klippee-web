import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useCadExport } from "./useCadExport";

describe("useCadExport", () => {
  it("preserves the requested mode and runs the shared success lifecycle", async () => {
    const render = vi.fn().mockResolvedValue({ buffer: new ArrayBuffer(100), value: "model" });
    const download = vi.fn();
    const onStart = vi.fn();
    const onSuccess = vi.fn();
    const { result } = renderHook(() => useCadExport({ render, download, onStart, onSuccess }));

    await act(async () => { await result.current.exportFile("inlay"); });

    expect(render).toHaveBeenCalledWith("inlay", expect.any(AbortSignal));
    expect(download).toHaveBeenCalledWith({ buffer: expect.any(ArrayBuffer), value: "model" }, "inlay");
    expect(onStart).toHaveBeenCalledWith("inlay");
    expect(onSuccess).toHaveBeenCalledWith("inlay", expect.objectContaining({ value: "model" }));
    expect(result.current.exporting).toBe(false);
  });

  it("cancels in-flight exports without downloading or reporting failure", async () => {
    let resolveRender!: (value: { buffer: ArrayBuffer }) => void;
    let signal!: AbortSignal;
    const render = vi.fn((_mode: "stl", nextSignal: AbortSignal) => {
      signal = nextSignal;
      return new Promise<{ buffer: ArrayBuffer }>((resolve) => { resolveRender = resolve; });
    });
    const download = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useCadExport({ render, download, onError }));
    let pending!: Promise<void>;
    act(() => { pending = result.current.exportFile("stl"); });
    act(() => result.current.cancel());

    await act(async () => {
      resolveRender({ buffer: new ArrayBuffer(100) });
      await pending;
    });

    expect(signal.aborted).toBe(true);
    expect(download).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.exporting).toBe(false);
  });

  it("rejects an empty STL before calling the download adapter", async () => {
    const download = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useCadExport({
      render: async () => ({ buffer: new ArrayBuffer(84) }),
      download,
      onError,
    }));

    await act(async () => { await result.current.exportFile("stl"); });

    expect(download).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "The CAD engine returned an empty STL." }), "stl");
  });
});
