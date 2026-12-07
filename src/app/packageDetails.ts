import type { ConfigPackage } from "../types";
import { cloudFetch } from "./cloudFetch";
import { parseSharedPackageResponse } from "./responseGuards";

export function packageNeedsDetails(pkg: ConfigPackage) {
  return pkg.files.length > 0 && pkg.files.every((file) => file.content === "");
}

export function fetchPackageDetails(id: string, visibility: "public" | "private", signal?: AbortSignal) {
  const collection = visibility === "private" ? "private-packages" : "packages";
  return cloudFetch(`/api/${collection}/${encodeURIComponent(id)}`, {
    signal,
    validate: parseSharedPackageResponse,
  });
}

export async function loadPackageWithFiles(pkg: ConfigPackage, visibility: "public" | "private") {
  if (!packageNeedsDetails(pkg)) return pkg;
  const result = await fetchPackageDetails(pkg.id, visibility);
  return result.ok ? result.data?.package ?? null : null;
}
