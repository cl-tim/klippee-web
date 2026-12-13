import { useState } from "react";
import type { CompanionAsset } from "../../types";
import type { CompanionAssetDraft, CompanionAssetImport } from "../types";
import { usePersistedState } from "./usePersistedState";

const emptyDraft: CompanionAssetDraft = {
  content: "",
  description: "",
  kind: "filament",
  tags: "",
  title: "",
};

type CompanionAssetEditorState = {
  draft: CompanionAssetDraft;
  editingAssetId: string | null;
  selectedAssetId: string;
};

function initialEditorState(assets: CompanionAsset[]): CompanionAssetEditorState {
  const firstAsset = assets[0];
  return {
    draft: emptyDraft,
    editingAssetId: null,
    selectedAssetId: firstAsset?.id ?? "",
  };
}

function draftFromAsset(asset: CompanionAsset): CompanionAssetDraft {
  return {
    content: asset.content,
    description: asset.description,
    kind: asset.kind,
    tags: asset.tags.join(", "),
    title: asset.title,
  };
}

export function useCompanionAssets(initialAssets: CompanionAsset[]) {
  const [companionAssets, setCompanionAssets] = usePersistedState<CompanionAsset[]>(
    "companionAssets",
    initialAssets,
  );
  const [editorState, setEditorState] = useState<CompanionAssetEditorState>(
    () => initialEditorState(initialAssets),
  );
  const { draft: companionAssetDraft, editingAssetId: editingCompanionAssetId, selectedAssetId: selectedCompanionAssetId } = editorState;

  const selectedCompanionAsset = companionAssets.find((asset) => asset.id === selectedCompanionAssetId) ?? null;

  function updateCompanionAssetDraft(field: keyof CompanionAssetDraft, value: string) {
    setEditorState((current) => ({ ...current, draft: { ...current.draft, [field]: value } }));
  }

  /** Load an existing account asset into the edit form. */
  function loadCompanionAssetForEdit(id: string) {
    const asset = companionAssets.find((candidate) => candidate.id === id);
    if (!asset) return;
    setEditorState((current) => ({
      ...current,
      draft: draftFromAsset(asset),
      editingAssetId: id,
      selectedAssetId: id,
    }));
  }

  /** Reset the account-wide form to create a new asset of the given kind. */
  function startNewCompanionAsset(kind: CompanionAsset["kind"]) {
    setEditorState((current) => ({
      ...current,
      draft: { ...emptyDraft, kind },
      editingAssetId: null,
    }));
  }

  /**
   * Create account assets from imported presets (bundles can yield several at
   * once), bypassing the single-slot draft. Selects the first for editing and
   * returns created assets so callers can persist them to the cloud.
   */
  function addImportedCompanionAssets(inputs: CompanionAssetImport[]): CompanionAsset[] {
    if (!inputs.length) return [];
    const now = new Date().toISOString();
    const base = Date.now().toString(36);
    const created: CompanionAsset[] = inputs.map((input, index) => ({
      id: `companion-${base}-${index}`,
      kind: input.kind,
      printerId: null,
      title: input.title,
      description: "",
      content: input.content,
      tags: input.tags ?? [],
      public: false,
      version: "1",
      createdAt: now,
      updatedAt: now,
    }));
    setCompanionAssets((current) => {
      return [...created, ...current];
    });
    const first = created[0];
    setEditorState((current) => ({
      ...current,
      draft: draftFromAsset(first),
      editingAssetId: first.id,
      selectedAssetId: first.id,
    }));
    return created;
  }

  /** Delete a saved asset by id from this account's workspace. */
  function deleteCompanionAsset(id: string) {
    const asset = companionAssets.find((candidate) => candidate.id === id);
    if (!asset) return;
    setCompanionAssets((current) => current.filter((candidate) => candidate.id !== id));
    setEditorState((current) => ({
      ...current,
      draft: current.editingAssetId === id ? emptyDraft : current.draft,
      editingAssetId: current.editingAssetId === id ? null : current.editingAssetId,
      selectedAssetId: current.selectedAssetId === id ? "" : current.selectedAssetId,
    }));
  }

  /** Save the current draft, returning null if it is invalid or stale. */
  function saveCompanionAsset(): CompanionAsset | null {
    const title = companionAssetDraft.title.trim();
    if (!title) return null;

    const now = new Date().toISOString();
    const tags = companionAssetDraft.tags.split(",").map((tag) => tag.trim()).filter(Boolean);

    if (editingCompanionAssetId) {
      const existing = companionAssets.find((asset) => asset.id === editingCompanionAssetId);
      if (!existing) return null;
      const updated: CompanionAsset = {
        ...existing,
        title,
        description: companionAssetDraft.description.trim(),
        content: companionAssetDraft.content,
        tags,
        updatedAt: now,
      };
      setCompanionAssets((current) => current.map((asset) => (
        asset.id === updated.id ? updated : asset
      )));
      return updated;
    }

    const asset: CompanionAsset = {
      content: companionAssetDraft.content,
      createdAt: now,
      description: companionAssetDraft.description.trim(),
      id: `companion-${Date.now().toString(36)}`,
      kind: companionAssetDraft.kind,
      printerId: null,
      public: false,
      tags,
      title,
      updatedAt: now,
      version: "1",
    };
    setCompanionAssets((current) => [asset, ...current]);
    setEditorState((current) => ({
      ...current,
      draft: draftFromAsset(asset),
      editingAssetId: asset.id,
      selectedAssetId: asset.id,
    }));
    return asset;
  }

  function setSelectedCompanionAssetId(id: string) {
    setEditorState((current) => ({ ...current, selectedAssetId: id }));
  }

  return {
    companionAssetDraft,
    companionAssets,
    editingCompanionAssetId,
    addImportedCompanionAssets,
    deleteCompanionAsset,
    loadCompanionAssetForEdit,
    saveCompanionAsset,
    selectedCompanionAsset,
    selectedCompanionAssetId,
    setCompanionAssets,
    setSelectedCompanionAssetId,
    startNewCompanionAsset,
    updateCompanionAssetDraft,
  };
}
