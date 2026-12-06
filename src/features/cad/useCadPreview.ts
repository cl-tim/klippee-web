import { useEffect, useRef, useState } from "react";
import type { CadRenderResult } from "./browserCad";

const previewDelayMs = 350;

export function useCadPreview<Request>(
  request: Request | null,
  render: (request: Request, signal: AbortSignal) => Promise<CadRenderResult>,
  scope: string,
) {
  const lifetime = useRef<AbortController | null>(null);
  const active = useRef<Promise<void> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [completed, setCompleted] = useState<{ request: Request; scope: string; result: CadRenderResult }>();
  const [failure, setFailure] = useState<{ request: Request; attempt: number; message: string }>();
  const current = completed?.request === request;

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const signal = lifetime.current?.signal;
    if (request === null || current || !signal) return;
    let superseded = false;
    const timer = window.setTimeout(async () => {
      // Keep the engine warm when edits arrive during a render. Only the newest
      // debounced request runs next, and an outdated result cannot replace it.
      await active.current;
      if (superseded || signal.aborted) return;
      active.current = (async () => {
        try {
          const result = await render(request, signal);
          if (result.buffer.byteLength <= 84) throw new Error("The CAD engine returned an empty STL.");
          if (!superseded && !signal.aborted) setCompleted({ request, scope, result });
        } catch (error) {
          if (superseded || signal.aborted) return;
          const message = error instanceof Error ? error.message : "Could not generate the CAD preview.";
          setFailure({ request, attempt, message });
        }
      })();
    }, previewDelayMs);
    return () => {
      superseded = true;
      window.clearTimeout(timer);
    };
  }, [attempt, current, render, request, scope]);

  const error = failure?.request === request && failure.attempt === attempt ? failure.message : "";
  return {
    result: completed?.scope === scope ? completed.result : undefined,
    pending: request !== null && !current && !error,
    error,
    retry: () => setAttempt((value) => value + 1),
  };
}
