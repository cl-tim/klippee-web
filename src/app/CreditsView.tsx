import { Anchor, Group, List, Paper, SimpleGrid, Stack, Title } from "@mantine/core";
import { cadModelAttribution } from "../features/cadEditors/attribution";
import { klippeeSourceUrl } from "./constants";

const creditSections = [
  {
    title: "Bundled CAD designs",
    projects: Object.values(cadModelAttribution).flat(),
  },
  {
    title: "Browser CAD",
    projects: [
      { label: "OpenSCAD", url: "https://github.com/openscad/openscad" },
      { label: "Manifold", url: "https://github.com/elalish/manifold" },
      { label: "BOSL2", url: "https://github.com/BelfrySCAD/BOSL2" },
      { label: "build123d", url: "https://github.com/gumyr/build123d" },
      { label: "CadQuery OCP", url: "https://github.com/CadQuery/OCP" },
      { label: "Open CASCADE Technology", url: "https://github.com/Open-Cascade-SAS/OCCT" },
      { label: "Pyodide", url: "https://pyodide.org/" },
      { label: "OCP.wasm", url: "https://github.com/yeicor/OCP.wasm" },
      { label: "lib3mf", url: "https://github.com/3MFConsortium/lib3mf" },
      { label: "Liberation Sans", url: "https://github.com/liberation-fonts/liberation-fonts" },
      { label: "Python", url: "https://www.python.org/" },
    ],
  },
  {
    title: "Printer and slicer integrations",
    projects: [
      { label: "Klipper", url: "https://www.klipper3d.org/" },
      { label: "Moonraker", url: "https://github.com/Arksine/moonraker" },
      { label: "OrcaSlicer", url: "https://github.com/OrcaSlicer/OrcaSlicer" },
      { label: "hlab", url: "https://github.com/cl-tim/hlab" },
    ],
  },
  {
    title: "Web app and hosting",
    columnWidth: "10rem",
    projects: [
      { label: "React", url: "https://react.dev/" },
      { label: "React Router", url: "https://reactrouter.com/" },
      { label: "React Aria Components", url: "https://react-aria.adobe.com/" },
      { label: "Mantine", url: "https://mantine.dev/" },
      { label: "shadcn/ui and cn", url: "https://ui.shadcn.com/" },
      { label: "Radix Primitives", url: "https://www.radix-ui.com/primitives" },
      { label: "Tailwind CSS", url: "https://tailwindcss.com/" },
      { label: "Lucide", url: "https://lucide.dev/" },
      { label: "CodeMirror", url: "https://codemirror.net/" },
      { label: "Lezer", url: "https://lezer.codemirror.net/" },
      { label: "Three.js", url: "https://threejs.org/" },
      { label: "TanStack Query", url: "https://tanstack.com/query" },
      { label: "Drizzle ORM", url: "https://orm.drizzle.team/" },
      { label: "fflate", url: "https://github.com/101arrowz/fflate" },
      { label: "Cloudflare Workers", url: "https://developers.cloudflare.com/workers/" },
      { label: "Miniflare", url: "https://github.com/cloudflare/workers-sdk/tree/main/packages/miniflare" },
      { label: "Node.js", url: "https://nodejs.org/" },
      { label: "Vite", url: "https://vite.dev/" },
      { label: "TypeScript", url: "https://www.typescriptlang.org/" },
    ],
  },
];

const licenseLinks = [
  { label: "Klippee license", path: "LICENSE" },
  { label: "Project notices", path: "NOTICE.md" },
  { label: "CAD runtime notices", path: "server/CAD_NOTICE.md" },
  { label: "Third-party library reference", path: "docs/reference/third-party.md" },
  { label: "JavaScript dependency inventory", path: "package-lock.json" },
  { label: "Browser CAD dependency list", path: "src/features/cad/browserCadRuntime.json" },
];

export function CreditsView() {
  return (
    <Stack gap="lg" maw={960} mx="auto" pb="xl" w="100%">
      <Title order={1}>Credits</Title>
      <Group gap="md">
        {licenseLinks.map(({ label, path }) => (
          <Anchor key={path} href={`${klippeeSourceUrl}/blob/main/${path}`} underline="always">{label}</Anchor>
        ))}
      </Group>
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
        {creditSections.map(({ title, projects, columnWidth }) => (
          <Paper component="section" key={title} p="lg" withBorder>
            <Title order={2} mb="sm">{title}</Title>
            <List spacing="xs" style={{ columnWidth, columnGap: "var(--mantine-spacing-lg)" }}>
              {projects.map(({ label, url }) => (
                <List.Item key={label} style={{ breakInside: "avoid" }}>
                  <Anchor href={url} underline="always">{label}</Anchor>
                </List.Item>
              ))}
            </List>
          </Paper>
        ))}
      </SimpleGrid>
    </Stack>
  );
}
