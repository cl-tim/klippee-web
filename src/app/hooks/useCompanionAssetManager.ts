import { useLayoutEffect, useRef, useState } from "react";
import { cloudFetch } from "../cloudFetch";
import { parseCompanionAssetResponse, parseCompanionAssetsResponse } from "../responseGuards";
import type { CompanionAsset } from "../../types";
import type { AuthUser, CompanionAssetImport } from "../types";
import { useCompanionAssetDeletion } from "./useCompanionAssetDeletion";
import { useCompanionAssets } from "./useCompanionAssets";

type WriteMessages = { pending: string; fail: string; error: string };

type UseCompanionAssetManagerOptions = {
  authUser: AuthUser | null;
  initialAssets: CompanionAsset[];
  onDeleted: (id: string) => void;
};

/** Owns the local companion-asset editor and its cloud coordination. */
export function useCompanionAssetManager({ authUser, initialAssets, onDeleted }: UseCompanionAssetManagerOptions) {
  const assets = useCompanionAssets(initialAssets, null);
  const [companionAssetStatus, setCompanionAssetStatus] = useState("Sign in to sync companion assets");
  const activeUserIdRef = useRef<string | null>(authUser?.id ?? null);
  const pendingWrites = useRef(new Map<string, number>());
  const loadSequenceRef = useRef(0);

  // AccountStorageProvider remounts this hook when identity changes. Cleanup
  // also invalidates responses that settle after logout or unmount.
  useLayoutEffect(() => {
    activeUserIdRef.current = authUser?.id ?? null;
    return () => {
      activeUserIdRef.current = null;
      loadSequenceRef.current += 1;
    };
  }, [authUser?.id]);

  const setStatusForUser = (userId: string) => (message: string) => {
    if (activeUserIdRef.current === userId) setCompanionAssetStatus(message);
  };

  function markWrites(ids: string[], delta: 1 | -1) {
    for (const id of ids) {
      const pending = (pendingWrites.current.get(id) ?? 0) + delta;
      if (pending > 0) pendingWrites.current.set(id, pending);
      else pendingWrites.current.delete(id);
    }
  }

  async function withPendingWrites<T>(ids: string[], operation: () => Promise<T>): Promise<T> {
    markWrites(ids, 1);
    try {
      return await operation();
    } finally {
      markWrites(ids, -1);
    }
  }

  async function loadCompanionAssetsFromCloud() {
    const userId = authUser?.id;
    if (!userId) return;
    const sequence = ++loadSequenceRef.current;
    const reportStatus = setStatusForUser(userId);
    const result = await cloudFetch("/api/companion-assets", {
      onStatus: reportStatus,
      validate: parseCompanionAssetsResponse,
      messages: {
        pending: "Loading companion assets",
        fail: "Companion asset load failed",
        error: "Companion asset load unavailable",
      },
    });
    if (!result.ok || !result.data || activeUserIdRef.current !== userId || loadSequenceRef.current !== sequence) {
      return;
    }

    const cloudAssets = result.data.assets;
    assets.setCompanionAssets(cloudAssets);
    setCompanionAssetStatus(
      cloudAssets.length === 0
        ? "No cloud companion assets yet"
        : `Loaded ${cloudAssets.length} companion asset${cloudAssets.length === 1 ? "" : "s"}`,
    );
  }

  function replaceSavedAsset(id: string, saved: CompanionAsset) {
    assets.setCompanionAssets((current) => current.map((candidate) => candidate.id === id ? saved : candidate));
  }

  // Reserve the full batch before the first request so a queued preset
  // cannot be deleted while an earlier preset is uploading.
  async function syncAssets(batch: CompanionAsset[], userId: string, messages: (asset: CompanionAsset) => WriteMessages) {
    return withPendingWrites(batch.map(asset => asset.id), async () => {
      let saved = 0;
      for (const asset of batch) {
        if (activeUserIdRef.current !== userId) break;
        const result = await cloudFetch("/api/companion-assets", {
          method: "POST",
          json: { asset },
          onStatus: setStatusForUser(userId),
          validate: parseCompanionAssetResponse,
          messages: messages(asset),
        });
        if (activeUserIdRef.current !== userId) break;
        if (result.ok && result.data) {
          replaceSavedAsset(asset.id, result.data.asset);
          saved += 1;
        }
      }
      return saved;
    });
  }

  async function saveCompanionAsset() {
    const asset = assets.saveCompanionAsset();
    if (!asset) return;
    const userId = authUser?.id;
    if (!userId) {
      setCompanionAssetStatus("Saved locally");
      return;
    }

    const synced = await syncAssets([asset], userId, () => ({
      pending: "Saving companion asset",
      fail: "Companion asset save failed",
      error: "Companion asset save unavailable",
    }));
    if (synced) setStatusForUser(userId)("Saved to cloud");
  }

  async function importCompanionAssets(inputs: CompanionAssetImport[]) {
    const created = assets.addImportedCompanionAssets(inputs);
    if (!created.length) return;
    const userId = authUser?.id;
    if (!userId) {
      setCompanionAssetStatus(`Imported ${created.length} preset${created.length === 1 ? "" : "s"} locally`);
      return;
    }

    const saved = await syncAssets(created, userId, asset => ({
      pending: `Uploading ${asset.title}`,
      fail: "Preset upload failed",
      error: "Preset upload unavailable",
    }));
    setStatusForUser(userId)(`Imported ${created.length} preset${created.length === 1 ? "" : "s"} (${saved} synced)`);
  }

  async function assignCompanionAssetsToPrinter(printerId: string, ids: string[]) {
    const updated = assets.assignCompanionAssetsToPrinter(printerId, ids);
    const userId = authUser?.id;
    if (!updated.length || !userId) return;
    await syncAssets(updated, userId, asset => ({
      pending: `Assigning ${asset.title}`,
      fail: "Preset assignment failed",
      error: "Preset assignment unavailable",
    }));
  }

  async function publishSelectedCompanionAsset() {
    const userId = authUser?.id;
    if (!userId) {
      setCompanionAssetStatus("Sign in to publish assets");
      return;
    }
    const asset = assets.selectedCompanionAsset;
    if (!asset) {
      setCompanionAssetStatus("Select an asset to publish");
      return;
    }

    await withPendingWrites([asset.id], async () => {
      if (activeUserIdRef.current !== userId) return;
      const result = await cloudFetch(
        `/api/companion-assets/${encodeURIComponent(asset.id)}/publish`,
        {
          method: "POST",
          onStatus: setStatusForUser(userId),
          validate: parseCompanionAssetResponse,
          messages: {
            pending: "Publishing companion asset",
            fail: "Companion asset publish failed",
            error: "Companion asset publish unavailable",
          },
        },
      );
      if (!result.ok || !result.data || activeUserIdRef.current !== userId) return;
      replaceSavedAsset(asset.id, result.data.asset);
      setStatusForUser(userId)(result.data.shareUrl ? `Published: ${result.data.shareUrl}` : "Published");
    });
  }

  const deleteCompanionAsset = useCompanionAssetDeletion({
    authUser,
    assets: assets.companionAssets,
    isBusy: (id) => pendingWrites.current.has(id),
    removeLocal: (id) => {
      assets.deleteCompanionAsset(id);
      onDeleted(id);
    },
    setStatus: setCompanionAssetStatus,
  });

  return {
    ...assets,
    companionAssetStatus,
    assignCompanionAssetsToPrinter,
    deleteCompanionAsset,
    importCompanionAssets,
    loadCompanionAssetsFromCloud,
    publishSelectedCompanionAsset,
    saveCompanionAsset,
  };
}
