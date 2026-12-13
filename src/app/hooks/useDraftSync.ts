import { useEffect, useEffectEvent, useRef } from "react";
import { repositoryFilesRevision } from "../../repositoryRevision";
import type { ConfigFile } from "../../types";

export type DraftStageResult =
  | { status: "saved"; revision: string | null }
  | { status: "retryable" | "blocked" };

const retryDelaysMs = [3000, 10000];

type DraftSyncOptions = {
  scope: string;
  repositoryId: string | null;
  enabled: boolean;
  files: ConfigFile[];
  baseline: string | null | undefined;
  onError: (message: string) => void;
  stage: (id: string, files: ConfigFile[]) => Promise<DraftStageResult>;
};

/** Debounce local edits and let the previous save establish its baseline before sending the next. */
export function useDraftSync({ scope, repositoryId, enabled, files, baseline, stage, onError }: DraftSyncOptions) {
  const queue = useRef<Promise<DraftStageResult | undefined> | undefined>(undefined);
  const save = useEffectEvent(async (
    snapshot: ConfigFile[], revision: string, previous?: DraftStageResult,
  ): Promise<DraftStageResult | undefined> => {
    if (!enabled || !repositoryId || files !== snapshot) return previous;
    // A queued acknowledgement can be newer than React's baseline. A lost
    // response requires a guarded write even when undo restores the baseline.
    if (!previous && revision === baseline) return { status: "saved", revision };
    if (previous?.status === "saved" && revision === previous.revision) return previous;
    return stage(repositoryId, snapshot);
  });

  const reportFailure = useEffectEvent(() => onError("Could not verify the draft revision. Local edits are preserved."));

  useEffect(() => {
    queue.current = undefined;
  }, [scope]);

  useEffect(() => {
    if (!enabled || !repositoryId || !files.length) return;
    let active = true;
    let retry = 0;
    let timer = window.setTimeout(enqueue, 1500);
    function enqueue() {
      window.clearTimeout(timer);
      window.removeEventListener("online", enqueue);
      const previous = queue.current;
      const task = (async () => {
        const revision = await repositoryFilesRevision(files);
        const result = await previous;
        if (!active || result?.status === "blocked") return result;
        return save(files, revision, result);
      })().catch(() => {
        if (active) reportFailure();
        return { status: "blocked" } as const;
      });
      queue.current = task;
      void task.then(result => {
        // Retain uncertainty if the request failed during the next debounce.
        if (queue.current !== task) return;
        if (result?.status !== "retryable") {
          queue.current = undefined;
        } else if (active) {
          // Bound automatic retries. A reconnect can resume the latest edit
          // even after the timer budget is exhausted.
          window.addEventListener("online", enqueue);
          if (retry < retryDelaysMs.length) timer = window.setTimeout(enqueue, retryDelaysMs[retry++]);
        }
      });
    }
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", enqueue);
    };
  }, [enabled, files, repositoryId, scope]);
}
