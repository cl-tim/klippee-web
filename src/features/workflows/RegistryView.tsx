import { tabLabels } from "../../app/constants";
import { ArrowLeft } from "lucide-react";
import { Badge, Button, Group, NativeSelect, SimpleGrid, Stack, Text, UnstyledButton } from "@mantine/core";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useState } from "react";
import { useAppShellContext } from "../../app/contexts/useAppShellContext";
import { OrcaRegistryCatalog } from "../orca/OrcaRegistryCatalog";
import { usePackageContext } from "../../app/contexts/usePackageContext";
import { usePublicPackageApprovalStatus } from "../../app/hooks/usePublicPackageApprovalStatus";
import { PageHeader, RiskWarning, SearchField } from "../../components/common";
import { PublicConfigWorkspace } from "./PublicConfigWorkspace";
import { PrivatePackagesModal } from "./components/PrivatePackagesModal";

function isCatalogLoading(catalogStatus: string) {
  const normalized = catalogStatus.toLowerCase();
  return normalized.includes("loading") || normalized.includes("searching");
}

export function RegistryView({ onConfigure }: { onConfigure: (id: string) => void }) {
  const [managingPrivatePackages, setManagingPrivatePackages] = useState(false);
  const { authUser } = useAppShellContext();
  const {
    availablePackages,
    catalogStatus,
    filteredPackages,
    privatePackageStatus,
    privatePackages,
    publishStatus,
    registryQuery,
    registryTag,
    selectedPackageId,
    selectPackage,
    setRegistryQuery,
    setRegistryTag,
    updatePublicPackageListing,
    forgetDeletedPrivatePackage,
  } = usePackageContext();

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const showOrca = searchParams.get("type") === "orca";
  const { packageId: routedPackageId = "" } = useParams();
  const registryPackages = filteredPackages.filter(
    (pkg) => !privatePackages.some((privatePackage) => privatePackage.id === pkg.id),
  );
  const registryTags = Array.from(new Set([
    ...availablePackages.filter(pkg => !privatePackages.some(privatePackage => privatePackage.id === pkg.id)).flatMap(pkg => pkg.tags),
    ...(registryTag === "all" ? [] : [registryTag]),
  ])).sort();
  const catalogLoading = isCatalogLoading(catalogStatus);
  const routinePrivateStatus = /^(Loaded \d+ private packages?|No cloud private packages yet|Sign in to sync private packages|Loading private packages)$/.test(privatePackageStatus);
  const routedPackage = routedPackageId
    ? registryPackages.find((pkg) => (
        pkg.publicSlug === routedPackageId ||
        pkg.id === routedPackageId ||
        pkg.name === routedPackageId
      )) ?? null
    : null;
  const routedSourcePackageId = routedPackage?.sourcePackageId ?? routedPackage?.id ?? "";
  const ownsPrivateSource = Boolean(
    routedPackage && privatePackages.some((pkg) => pkg.id === routedSourcePackageId),
  );
  const { status: approvalStatus } = usePublicPackageApprovalStatus(
    routedPackage && authUser && (routedPackage.publicSlug || ownsPrivateSource)
      ? routedPackage.publicSlug ?? routedPackage.id : null,
  );
  // Public snapshots retain their owner after the private source is deleted.
  // The owner-scoped status endpoint supplies that independent permission.
  const canEditRoutedPackage = Boolean(authUser && (ownsPrivateSource || approvalStatus));

  function openDetail(id: string) {
    selectPackage(id);
    const pkg = registryPackages.find((candidate) => candidate.id === id);
    void navigate(`/packages/${encodeURIComponent(pkg?.publicSlug ?? id)}`);
  }

  if (routedPackageId) {
    if (!routedPackage) {
      return (
        <Stack className="registry-view" gap="md">
          <PageHeader
            leading={<Button component={Link} leftSection={<ArrowLeft aria-hidden="true" size={16} />} to="/shared-configs" variant="default">
              Back to Shared Configs
            </Button>}
            mb={0}
            title={catalogLoading ? "Loading shared configuration…" : "Shared configuration not found."}
          />
        </Stack>
      );
    }

    return (
      <PublicConfigWorkspace
        approvalStatus={approvalStatus}
        availablePackages={availablePackages}
        canEdit={canEditRoutedPackage}
        key={routedPackage.id}
        onConfigure={() => onConfigure(routedPackage.id)}
        onUpdateListing={(draft) => updatePublicPackageListing(routedPackage.publicSlug ?? routedPackage.id, draft)}
        pkg={routedPackage}
        publishStatus={publishStatus}
      />
    );
  }

  const catalogHeader = (
    <>
      <PageHeader
        help="Publish printer configs from Klipper Workspace and printer, filament, and process profiles from Orca Workspace."
        mb={0}
        title={tabLabels.Registry}
      />
      <SimpleGrid aria-label="Shared Configs category" cols={2} component="nav" spacing="xs" w={{ base: "100%", xs: "fit-content" }}>
        <Button aria-current={!showOrca ? "page" : undefined} component={Link} to="/shared-configs" variant={showOrca ? "default" : "light"}>
          Printer configs
        </Button>
        <Button aria-current={showOrca ? "page" : undefined} component={Link} to="/shared-configs?type=orca" variant={showOrca ? "light" : "default"}>
          Orca profiles
        </Button>
      </SimpleGrid>
      <RiskWarning
        collapsible
        title={showOrca ? "Community profiles require review" : "Community configs require review"}
        warnings={showOrca ? [
          "Shared profiles from the community are untested by Klippee.",
          "Review every setting and custom G-code before use.",
        ] : [
          "Shared configs may be published by community members and are not tested or endorsed by Klippee.",
          "Review every setting before installing; incorrect pins, heaters, motion limits, or macros can damage a printer.",
        ]}
      />
    </>
  );

  if (showOrca) return <Stack className="registry-view" gap="md">{catalogHeader}<OrcaRegistryCatalog /></Stack>;

  return (
    <Stack className="registry-view" gap="md">
      {catalogHeader}
      <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md" style={{ alignItems: "end" }}>
        <SearchField label="Search packages" onChange={(event) => setRegistryQuery(event.target.value)} value={registryQuery} />
        <NativeSelect label="Filter packages by tag" value={registryTag}
          onChange={event => setRegistryTag(event.currentTarget.value)}
          data={[{ value: "all", label: "All tags" }, ...registryTags.filter(tag => tag !== "all").map(tag => ({ value: tag, label: tag }))]} />
        {authUser && <Group><Button variant="default" onClick={() => setManagingPrivatePackages(true)}>Private packages</Button></Group>}
      </SimpleGrid>
      {privatePackageStatus && !routinePrivateStatus && <Text role="status">{privatePackageStatus}</Text>}

      <div className="package-grid" aria-live="polite">
        {registryPackages.length === 0 ? (
          catalogLoading ? (
            <div className="empty-state" role="status">Loading packages…</div>
          ) : (
            <div className="empty-state">No packages match this filter.</div>
          )
        ) : null}
        {registryPackages.map((pkg) => (
          <UnstyledButton
            className={pkg.id === selectedPackageId ? "package-card is-selected" : "package-card"}
            key={pkg.id}
            onClick={() => openDetail(pkg.id)}
            style={{
              alignItems: "stretch",
              background: pkg.id === selectedPackageId ? "var(--accent-soft)" : "var(--card)",
              border: `1px solid ${pkg.id === selectedPackageId ? "var(--primary)" : "var(--border)"}`,
              borderRadius: "var(--radius-md)",
              cursor: "pointer",
              display: "flex",
              flexDirection: "column",
              gap: 6,
              minWidth: 0,
              padding: 16,
              textAlign: "left",
              transition: "border-color 150ms ease, box-shadow 150ms ease",
              width: "100%",
            }}
            type="button"
          >
            <strong className="package-title">{pkg.title}</strong>
            <span className="package-description">{pkg.description}</span>
            <span className="tag-row">
              <Badge className="package-version" variant="light">
                {pkg.tracksAppliedConfiguration ? "Community" : pkg.version}
              </Badge>
              {pkg.tags.slice(0, 4).map((tag) => (
                <Badge key={tag} variant="light">
                  {tag}
                </Badge>
              ))}
              {pkg.tags.length > 4 && <Badge variant="outline">+{pkg.tags.length - 4} more</Badge>}
            </span>
          </UnstyledButton>
        ))}
      </div>
      <PrivatePackagesModal open={managingPrivatePackages} onClose={() => setManagingPrivatePackages(false)} onDeleted={forgetDeletedPrivatePackage} />
    </Stack>
  );
}
