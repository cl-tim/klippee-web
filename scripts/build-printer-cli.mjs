import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const sourceUrl = new URL("src/cli/printer/", root);
const targetUrl = new URL("public/install/klippee.py", root);
const sourceModules = [
  "core.py",
  "transport.py",
  "workspace_files.py",
  "sync_state.py",
  "host_info.py",
  "commands.py",
  "diagnostics.py",
  "agent.py",
  "installation.py",
  "main.py",
];
const checkOnly = process.argv.includes("--check");
const unexpectedArgs = process.argv.slice(2).filter((argument) => argument !== "--check");

if (unexpectedArgs.length > 0) {
  throw new Error(`Unknown argument: ${unexpectedArgs[0]}`);
}

const fragments = await Promise.all(
  sourceModules.map(async (moduleName) => {
    const source = await readFile(new URL(moduleName, sourceUrl), "utf8");
    return source.replace(/\r\n?/g, "\n").trimEnd();
  }),
);
const generated = `${fragments.join("\n\n\n")}\n`;
if (checkOnly) {
  const existing = (await readFile(targetUrl, "utf8")).replace(/\r\n?/g, "\n");
  if (generated !== existing) {
    throw new Error("public/install/klippee.py is stale. Run npm run build:printer-cli and review the generated CLI diff.");
  }
  process.stdout.write("Printer CLI is up to date.\n");
} else {
  await writeFile(targetUrl, generated, "utf8");
  process.stdout.write("Built public/install/klippee.py.\n");
}
