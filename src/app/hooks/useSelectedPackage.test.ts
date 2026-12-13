import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { packages } from "../../data";
import { useSelectedPackage } from "./useSelectedPackage";

describe("useSelectedPackage", () => {
  it("selects private overrides and filters the catalog for registry browsing", () => {
    const catalogPackage = { ...packages[0], hardware: ["Klipper"], id: "shared-package", title: "Shared config", tags: ["corexy"] };
    const privateOverride = { ...catalogPackage, title: "Private workspace copy", tags: ["private"] };
    const otherPackage = { ...packages[1], hardware: ["Klipper"], id: "other-package", title: "Other config", tags: ["cartesian"] };
    const options = {
      packageCatalog: [catalogPackage, otherPackage],
      privatePackages: [privateOverride],
      registryQuery: "private workspace",
      registryTag: "private",
      selectedPackageId: "shared-package",
    };

    const { result, rerender } = renderHook(
      (input) => useSelectedPackage(input),
      { initialProps: options },
    );

    expect(result.current.selectedPackage?.title).toBe("Private workspace copy");
    expect(result.current.fullPackageCatalog.map((pkg) => pkg.id)).toEqual(["shared-package", "other-package"]);
    expect(result.current.filteredPackages.map((pkg) => pkg.id)).toEqual(["shared-package"]);

    rerender({ ...options, registryTag: "cartesian" });
    expect(result.current.filteredPackages).toHaveLength(0);
  });
});
