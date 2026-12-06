type Reply = { result: unknown } | { error: string };

export function cadWorker<Request>(start: () => Worker) {
  let worker: Worker | undefined;
  let tail = Promise.resolve();

  return function run<Result>(request: Request, signal: AbortSignal): Promise<Result> {
    const task = tail.then(() => {
      signal.throwIfAborted();
      const active = worker ??= start();
      return new Promise<Result>((resolve, reject) => {
        function clean() {
          active.removeEventListener("message", message);
          active.removeEventListener("error", failed);
          signal.removeEventListener("abort", cancel);
        }
        function stop() {
          clean();
          active.terminate();
          worker = undefined;
        }
        function cancel() {
          stop();
          reject(signal.reason);
        }
        function failed(event: ErrorEvent) {
          stop();
          reject(new Error(event.message || "The browser CAD engine could not start."));
        }
        function message({ data }: MessageEvent<Reply>) {
          if ("error" in data) {
            stop();
            reject(new Error(data.error));
          } else {
            clean();
            resolve(data.result as Result);
          }
        }
        active.addEventListener("message", message);
        active.addEventListener("error", failed);
        signal.addEventListener("abort", cancel, { once: true });
        try {
          active.postMessage(request);
        } catch (error) {
          stop();
          reject(error);
        }
      });
    });
    tail = task.then(() => undefined, () => undefined);
    return task;
  };
}

export function cadWorkerReply<Request, Result>(run: (request: Request) => Promise<Result>) {
  self.addEventListener("message", async ({ data }: MessageEvent<Request>) => {
    try {
      const result = await run(data);
      const buffer = result && typeof result === "object" && "buffer" in result ? result.buffer : undefined;
      self.postMessage({ result }, { transfer: buffer instanceof ArrayBuffer ? [buffer] : [] });
    } catch (error) {
      self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
  });
}
