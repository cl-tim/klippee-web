import { createContext, useContext } from "react";
import type { PackageDraft, PrinterPublicationCandidate } from "../types";
import type { ConfigPackage, EditorValueSelection } from "../../types";
import type { VariableValues } from "../../rendering";

export type PackageContextValue = {
  selectedPackage: ConfigPackage | null;
  selectedPackageId: string;
  privatePackages: ConfigPackage[];
  privatePackageStatus: string;
  availablePackages: ConfigPackage[];
  filteredPackages: ConfigPackage[];
  registryQuery: string;
  registryTag: string;
  catalogStatus: string;
  values: VariableValues;
  packageDraft: PackageDraft;
  buildStatus: string;
  publishStatus: string;
  workspacePublishable: boolean;
  selectPackage: (id: string) => void;
  setRegistryQuery: (value: string) => void;
  setRegistryTag: (value: string) => void;
  updateVariable: (name: string, value: string) => void;
  convertSelectionToVariable: (filePath: string, selection: EditorValueSelection, name: string) => boolean;
  publishWorkspacePackage: (
    draft: PackageDraft,
    candidate: PrinterPublicationCandidate,
    acknowledgeSafetyWarnings?: boolean,
  ) => Promise<string | null>;
  updatePublicPackageListing: (packageId: string, draft: PackageDraft) => Promise<boolean>;
  forgetDeletedPrivatePackage: (packageId: string) => void;
};

export const PackageContext = createContext<PackageContextValue | null>(null);

export function usePackageContext(): PackageContextValue {
  const context = useContext(PackageContext);
  if (!context) {
    throw new Error("usePackageContext must be used inside <PackageProvider>");
  }
  return context;
}
