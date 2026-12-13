import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CompanionAsset } from "../../types";
import { AccountStorageProvider } from "../contexts/AccountStorageContext";
import { TestUiProvider } from "../../test/uiTestUtils";
import { useCompanionAssets } from "./useCompanionAssets";

const legacyAsset: CompanionAsset = {
  id: "legacy-printer-preset",
  kind: "filament",
  printerId: "retired-printer-id",
  title: "Legacy preset",
  description: "Imported before account-wide profiles",
  content: "{\"type\":\"filament\",\"name\":\"Legacy preset\"}",
  tags: ["legacy", "pla"],
  public: true,
  publicSlug: "legacy-preset",
  publicUrl: "https://klippee.xyz/shared-presets/legacy-preset",
  publishedAt: "2026-01-02T00:00:00.000Z",
  printerConfig: { slug: "my-printer", title: "My printer" },
  version: "3",
  createdAt: "2025-12-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
  structured: { temperature: "210", bed_temperature: "60" },
};
const firstAsset: CompanionAsset = {
  ...legacyAsset,
  id: "account-preset-first",
  printerId: null,
  title: "Account preset",
  publicSlug: undefined,
  publicUrl: undefined,
};

const wrapper = ({ children }: React.PropsWithChildren) => (
  <TestUiProvider><AccountStorageProvider userId={null}>{children}</AccountStorageProvider></TestUiProvider>
);

describe("useCompanionAssets", () => {
  it("restores a cloud-selected legacy asset without losing persisted fields", async () => {
    const { result } = renderHook(() => useCompanionAssets([firstAsset, legacyAsset]), { wrapper });
    await waitFor(() => expect(result.current.companionAssets).toEqual([firstAsset, legacyAsset]));
    expect(result.current.selectedCompanionAssetId).toBe(firstAsset.id);

    act(() => result.current.setSelectedCompanionAssetId(legacyAsset.id));
    expect(result.current.selectedCompanionAsset).toEqual(legacyAsset);
    act(() => {
      result.current.loadCompanionAssetForEdit(legacyAsset.id);
      result.current.updateCompanionAssetDraft("title", "Renamed preset");
    });
    let saved: CompanionAsset | null = null;
    act(() => { saved = result.current.saveCompanionAsset(); });

    expect(saved).toMatchObject({
      id: legacyAsset.id,
      printerId: "retired-printer-id",
      public: true,
      publicSlug: "legacy-preset",
      publicUrl: legacyAsset.publicUrl,
      publishedAt: legacyAsset.publishedAt,
      printerConfig: legacyAsset.printerConfig,
      structured: legacyAsset.structured,
      title: "Renamed preset",
    });
    expect(result.current.selectedCompanionAsset).toEqual(saved);
  });

  it("creates and imports account assets without introducing printer ownership", async () => {
    const { result } = renderHook(() => useCompanionAssets([]), { wrapper });
    await waitFor(() => expect(result.current).not.toBeNull());

    act(() => {
      result.current.startNewCompanionAsset("process");
      result.current.updateCompanionAssetDraft("title", "New process");
    });
    act(() => { result.current.saveCompanionAsset(); });
    expect(result.current.selectedCompanionAsset).toMatchObject({ title: "New process", printerId: null });

    let created!: CompanionAsset;
    act(() => {
      [created] = result.current.addImportedCompanionAssets([
        { title: "Imported process", kind: "process", content: "{}" },
      ]);
    });
    expect(created.printerId).toBeNull();
    expect(result.current.selectedCompanionAsset).toEqual(created);
  });
});
