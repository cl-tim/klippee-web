import { useCallback, useEffect, useRef, useState } from "react";

type CadExportOptions<Result extends { buffer: ArrayBuffer }, Mode extends string> = {
  blocked?: boolean;
  render: (mode: Mode, signal: AbortSignal) => Promise<Result>;
  download: (result: Result, mode: Mode) => void;
  onStart?: (mode: Mode) => void;
  onSuccess?: (mode: Mode, result: Result) => void;
  onError?: (error: unknown, mode: Mode) => void;
};

/** Shared cancellation and state lifecycle for downloadable browser CAD exports. */
export function useCadExport<Result extends { buffer: ArrayBuffer }, Mode extends string>({
  blocked = false,
  render,
  download,
  onStart,
  onSuccess,
  onError,
}: CadExportOptions<Result, Mode>) {
  const controllerRef = useRef<AbortController | null>(null);
  const [exporting, setExporting] = useState(false);

  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setExporting(false);
  }, [controllerRef]);

  useEffect(() => () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, [controllerRef]);

  async function exportFile(mode: Mode) {
    if (blocked || controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setExporting(true);
    try {
      onStart?.(mode);
      const result = await render(mode, controller.signal);
      if (controller.signal.aborted) return;
      if (result.buffer.byteLength <= 84) throw new Error("The CAD engine returned an empty STL.");
      download(result, mode);
      onSuccess?.(mode, result);
    } catch (error) {
      if (!controller.signal.aborted) onError?.(error, mode);
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setExporting(false);
      }
    }
  }

  return { cancel, exportFile, exporting };
}
