import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CompanionAsset } from "../../types";
import type { AuthUser } from "../types";
import { AccountStorageProvider } from "../contexts/AccountStorageContext";
import { useAccountStorage } from "../contexts/useAccountStorage";
import { jsonResponse } from "../../test/appTestUtils";
import { TestUiProvider } from "../../test/uiTestUtils";
import { useCompanionAssetManager } from "./useCompanionAssetManager";

const asset: CompanionAsset = {
  id: "asset-1",
  title: "Preset",
  kind: "filament",
  content: "{}",
  description: "",
  tags: [],
  public: false,
  version: "1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const owner: AuthUser = { id: "user-1", displayName: "Owner", avatarUrl: null, providers: [] };
const wrapper = ({ children }: React.PropsWithChildren) => (
  <TestUiProvider><AccountStorageProvider userId={owner.id}>{children}</AccountStorageProvider></TestUiProvider>
);

afterEach(() => vi.unstubAllGlobals());

describe("useCompanionAssetManager", () => {
  it("tracks a cloud save until it finishes and blocks deletion during that write", async () => {
    let finishSave!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((resolve) => { finishSave = resolve; }));
    vi.stubGlobal("fetch", fetch);
    const onDeleted = vi.fn();
    const { result } = renderHook(() => useCompanionAssetManager({
      authUser: owner,
      initialAssets: [asset],
      onDeleted,
    }), { wrapper });
    await waitFor(() => expect(result.current.companionAssets).toEqual([asset]));

    act(() => {
      result.current.loadCompanionAssetForEdit(asset.id);
      result.current.updateCompanionAssetDraft("title", "Updated preset");
    });
    let save!: Promise<void>;
    act(() => { save = result.current.saveCompanionAsset(); });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());

    await act(async () => {
      expect(await result.current.deleteCompanionAsset(asset.id)).toBe(false);
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(result.current.companionAssetStatus).toContain("still saving or publishing");

    const savedAsset = { ...asset, title: "Updated preset", updatedAt: "2026-02-01T00:00:00.000Z" };
    await act(async () => {
      finishSave(jsonResponse({ asset: savedAsset }));
      await save;
    });
    expect(result.current.companionAssets).toContainEqual(savedAsset);
    expect(result.current.companionAssetStatus).toBe("Saved to cloud");
  });

  it("protects queued presets through a partial upload and releases them after the batch", async () => {
    const first = Promise.withResolvers<Response>();
    const fetch = vi.fn().mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(jsonResponse({ error: "Try later" }, 503));
    vi.stubGlobal("fetch", fetch);
    const onDeleted = vi.fn();
    const { result } = renderHook(() => useCompanionAssetManager({
      authUser: owner, initialAssets: [], onDeleted,
    }), { wrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    let batch!: Promise<void>;
    act(() => {
      batch = result.current.importCompanionAssets([
        { title: "First", kind: "filament", content: "{}" },
        { title: "Queued", kind: "filament", content: "{}" },
      ]);
    });
    const [upload, queued] = result.current.companionAssets;
    await act(async () => { expect(await result.current.deleteCompanionAsset(queued.id)).toBe(false); });
    expect(fetch).toHaveBeenCalledOnce();
    await act(async () => {
      first.resolve(jsonResponse({ asset: upload }));
      await batch;
    });
    expect(result.current.companionAssetStatus).toContain("1 synced");
    expect(result.current.companionAssets).toContainEqual(queued);
    fetch.mockResolvedValueOnce(jsonResponse({ ok: true, deletedAssetId: queued.id }));
    await act(async () => { expect(await result.current.deleteCompanionAsset(queued.id)).toBe(true); });
    expect(onDeleted).toHaveBeenCalledWith(queued.id);
  });

  it("ignores a cloud library response after its identity scope unmounts", async () => {
    let finishLoad!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finishLoad = resolve; })));
    const { result, unmount } = renderHook(() => ({
      storage: useAccountStorage(),
      manager: useCompanionAssetManager({ authUser: owner, initialAssets: [asset], onDeleted: vi.fn() }),
    }), { wrapper });
    await waitFor(() => expect(result.current).not.toBeNull());
    const persist = vi.spyOn(result.current.storage, "saveStored");

    let load!: Promise<void>;
    act(() => { load = result.current.manager.loadCompanionAssetsFromCloud(); });
    await waitFor(() => expect(finishLoad).toBeTypeOf("function"));
    unmount();
    await act(async () => {
      finishLoad(jsonResponse({ assets: [{ ...asset, title: "Other account asset" }] }));
      await load;
    });
    expect(persist).not.toHaveBeenCalled();
  });
});
