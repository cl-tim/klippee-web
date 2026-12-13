import type { DesiredConfiguration } from "./desiredConfiguration";
import { json } from "./http";
import { tryUpdateAutomaticPublications } from "./packageAutoUpdates";
import { PrinterRepository } from "./repositories/PrinterRepository";
import { RepositoryRepository } from "./repositories/RepositoryRepository";
import { loadRepositoryFiles, repositoryFilesRevision } from "./repositoryFiles";
import { createRepositoryVersionFromFiles } from "./repositoryVersions";
import type { D1Client, Env, StoredConfigFile } from "./types";
import { nowIso } from "./util";

type Target = { repositoryId: string; userId: string; printerId?: string | null };
type Snapshot = { files: StoredConfigFile[]; revision: string };

/** Materialize a validated physical snapshot once, even if a different draft is pending. */
export async function recordPhysicalSnapshot(
  env: Env, db: D1Client, target: Target, snapshot: Snapshot, desired: DesiredConfiguration | null,
  report: { source: "capture"; message: string } | { source: "printer-apply"; printerId: string },
) {
  const { repositoryId, userId } = target;
  const { files, revision } = snapshot;
  const latest = await RepositoryRepository.getLatestVersionWithFiles(db, repositoryId);
  // Only an exact confirmation of this draft may consume it. The guarded
  // clear cannot delete an edit which arrived after validation.
  async function clearMatchingDraft() {
    if (desired?.pendingFilesJson && desired.revision === revision) {
      await RepositoryRepository.clearPending(db, repositoryId, desired.pendingFilesJson);
    }
  }
  if (latest) {
    const latestFiles = await loadRepositoryFiles(env, latest.files_json);
    if (!latestFiles) return { error: json({ error: "Stored desired configuration is invalid" }, { status: 422 }) } as const;
    if (await repositoryFilesRevision(latestFiles) === revision) {
      await clearMatchingDraft();
      const { created_at, id, message, previous_version_id, source, version_number } = latest;
      return { unchanged: true, version: { created_at, files: latestFiles, id, message, previous_version_id, source, version_number } } as const;
    }
  }
  const message = report.source === "capture" ? report.message
    : `Installed on ${(await PrinterRepository.getSyncName(db, report.printerId, repositoryId, userId))?.name?.trim() || "printer"}`;
  const created = await createRepositoryVersionFromFiles(env, userId, repositoryId, files, message, report.source, db);
  if (created.response || !created.version) {
    return { error: created.response ?? json({ error: "Could not record the installed configuration" }, { status: 500 }) } as const;
  }
  await clearMatchingDraft();
  return { unchanged: false, version: created.version } as const;
}

export async function markPrinterAppliedVersion(
  env: Env, db: D1Client, { repositoryId, userId, printerId }: Target,
  version: { id: string | null; version_number: number },
) {
  if (!printerId) return true;
  const applied = await PrinterRepository.markAppliedVersion(db, {
    repositoryId, userId, printerId, versionId: version.id, versionNumber: version.version_number, timestamp: nowIso(),
  });
  const marked = (applied.meta.changes ?? 0) === 1;
  if (marked) await tryUpdateAutomaticPublications(env, userId, repositoryId, printerId);
  return marked;
}
