import { useMemo } from "react";
import type { ConfigPackage } from "../../types";

type SelectedPackageOptions = {
  packageCatalog: ConfigPackage[];
  privatePackages: ConfigPackage[];
  registryQuery: string;
  registryTag: string;
  selectedPackageId: string;
};

export function useSelectedPackage({
  packageCatalog,
  privatePackages,
  registryQuery,
  registryTag,
  selectedPackageId,
}: SelectedPackageOptions) {
  const fullPackageCatalog = useMemo(
    () => [...privatePackages, ...packageCatalog.filter((pkg) => !privatePackages.some((local) => local.id === pkg.id))],
    [packageCatalog, privatePackages],
  );
  const selectedPackage = fullPackageCatalog.find((pkg) => pkg.id === selectedPackageId) ?? fullPackageCatalog[0] ?? null;
  const filteredPackages = useMemo(() => {
    const query = registryQuery.trim().toLowerCase();
    return fullPackageCatalog.filter((pkg) => {
      const matchesQuery =
        !query ||
        [pkg.title, pkg.description, pkg.printer, pkg.hardware.join(" "), pkg.tags.join(" ")]
          .join(" ")
          .toLowerCase()
          .includes(query);
      const matchesTag = registryTag === "all" || pkg.tags.includes(registryTag);
      return matchesQuery && matchesTag;
    });
  }, [fullPackageCatalog, registryQuery, registryTag]);
  return {
    filteredPackages,
    fullPackageCatalog,
    selectedPackage,
  };
}
