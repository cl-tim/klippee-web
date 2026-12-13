import { useEffect, useEffectEvent, useRef } from "react";
import { repositoryFilesRevision } from "../../repositoryRevision";
import type { ConfigFile } from "../../types";

type DraftSyncOptions = {
  scope: string;
  repositoryId: string | null;
  enabled: boolean;
  files: ConfigFile[];
  baseline: string | null | undefined;
  onError: (message: string) => void;
  stage: (id: string, files: ConfigFile[]) => Promise<boolean>;
};

/** Debounce local edits and let the previous save establish its baseline before sending the next. */
export function useDraftSync({ scope, repositoryId, enabled, files, baseline, stage, onError }: DraftSyncOptions) {
  const queue = useRef<Promise<string | undefined> | null>(null);
  const save = useEffectEvent(async (snapshot: ConfigFile[], revision: string, previous?: string) => {
    if (!enabled || !repositoryId || files !== snapshot) return previous;
    // React may not have rendered the preceding acknowledgement yet.
    if (revision === (previous ?? baseline)) return revision;
    return await stage(repositoryId, snapshot) ? revision : undefined;
  });

  const reportFailure = useEffectEvent(() => onError("Could not verify the draft revision. Local edits are preserved."));

  useEffect(() => {
    queue.current = null;
  }, [scope]);

  useEffect(() => {
    if (!enabled || !repositoryId || !files.length) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const previous = queue.current;
      const task = (async () => {
        const revision = await repositoryFilesRevision(files);
        const acknowledged = await previous;
        if (!active || (previous && !acknowledged)) return acknowledged ?? undefined;
        return save(files, revision, acknowledged ?? undefined);
      })().catch(() => {
        if (active) reportFailure();
        return undefined;
      });
      queue.current = task;
      void task.finally(() => {
        if (queue.current === task) queue.current = null;
      });
    }, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [enabled, files, repositoryId, scope]);
}
