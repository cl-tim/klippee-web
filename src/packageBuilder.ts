import type { ConfigFile, ConfigPackage, PackageVariable, VariableType } from "./types";

const placeholderPattern = /\$\{KLIPPEE:([a-z][a-z0-9_]*)\}/g;
const importedConfigExtensionPattern = /\.cfg$/i;
const unsafeImportExtensionPattern = /\.(7z|bak|backup|bkp|conf|db|env|gz|ini|json|key|log|mksini|old|orig|pem|rar|secrets|sqlite|swp|tar|tmp|zip)$/i;
const unsafeImportBasenames = new Set([
  "auth.cfg",
  "authorization.cfg",
  "credentials.cfg",
  "credential.cfg",
  "klippee_variables.cfg",
  "mooncord.cfg",
  "moonraker.cfg",
  "moonraker.secrets",
  "mobileraker.cfg",
  "saved_variables.cfg",
  "secret.cfg",
  "secrets.cfg",
  "telegram.cfg",
  "token.cfg",
  "tokens.cfg",
]);

function normalizeIncludePattern(sourcePath: string, includePath: string) {
  const normalizedSource = sourcePath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  const normalizedInclude = includePath.trim().replace(/\\/g, "/");
  const parts = normalizedInclude.startsWith("/")
    ? []
    : normalizedSource.split("/").slice(0, -1).filter(Boolean);

  for (const part of normalizedInclude.replace(/^\/+/, "").split("/")) {
    if (!part || part === ".") {
      continue;
    }
    if (part === "..") {
      if (!parts.length) {
        return null;
      }
      parts.pop();
      continue;
    }
    parts.push(part);
  }

  const normalized = parts.join("/");
  return normalized.endsWith(".cfg") ? normalized : null;
}

function globPattern(pattern: string) {
  let result = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        result += ".*";
        index += 1;
      } else {
        result += "[^/]*";
      }
    } else if (character === "?") {
      result += "[^/]";
    } else {
      result += character.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
    }
  }
  return new RegExp(`${result}$`);
}

export function workspaceIncludeExists(
  sourcePath: string,
  includePath: string,
  filePaths: ReadonlySet<string>,
) {
  const normalized = normalizeIncludePattern(sourcePath, includePath);
  if (!normalized) {
    return false;
  }
  if (!normalized.includes("*") && !normalized.includes("?")) {
    return filePaths.has(normalized);
  }
  const matcher = globPattern(normalized);
  return Array.from(filePaths).some((path) => matcher.test(path.replace(/\\/g, "/")));
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_{2,}/g, "_");
}

function readableLabel(value: string) {
  return value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function inferRole(path: string) {
  const name = path.toLowerCase();
  if (name.endsWith("printer.cfg")) {
    return "entrypoint";
  }
  if (name.includes("macro")) {
    return "macro";
  }
  if (name.includes("kamp") || name.includes("mesh") || name.includes("beacon")) {
    return "calibration";
  }
  return "include";
}

export function normalizeImportPath(file: File & { webkitRelativePath?: string }) {
  return file.webkitRelativePath || file.name;
}

export function unsafeWorkspaceImportReason(path: string) {
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  const parts = normalized.split("/").filter(Boolean);
  const basename = parts[parts.length - 1] ?? "";

  if (!basename) {
    return "empty path";
  }
  if (parts.some((part) => part.startsWith("."))) {
    return "hidden path";
  }
  if (unsafeImportExtensionPattern.test(basename)) {
    return "backup, archive, log, or secret file";
  }
  if (!importedConfigExtensionPattern.test(basename)) {
    return "not a Klipper .cfg file";
  }
  if (unsafeImportBasenames.has(basename) || /(^|[-_.])(auth|credential|secret|token)([-_.]|$)/i.test(basename)) {
    return "sensitive runtime or credential config";
  }

  return null;
}

export function isImportableWorkspaceConfigPath(path: string) {
  return unsafeWorkspaceImportReason(path) === null;
}

export function variablesFromFiles(files: ConfigFile[]) {
  const names = new Set<string>();
  for (const file of files) {
    for (const match of file.content.matchAll(placeholderPattern)) {
      names.add(match[1]);
    }
  }

  return Array.from(names)
    .sort()
    .map<PackageVariable>((name) => {
      const type: VariableType = name.startsWith("secret_") || /_(?:password|passwd|token|secret|api_key|bearer)$/.test(name)
        ? "secret"
        : name.endsWith("_path") || name.endsWith("_serial")
        ? "device-path"
        : name.endsWith("_hostname")
        ? "hostname"
        : name.includes("network_address") || name.endsWith("_address") || name.endsWith("_ip")
        ? "ip-address"
        : name.endsWith("_host")
        ? "hostname"
        : "string";
      return {
        description: `Value for ${name}.`,
        label: readableLabel(name),
        name,
        required: true,
        secret: type === "secret",
        type,
      };
    });
}

export function buildPrivatePackage({
  description,
  files,
  hardware,
  id,
  printer,
  tags,
  title,
  variables,
}: {
  description: string;
  files: ConfigFile[];
  hardware: string[];
  id: string;
  printer: string;
  tags: string[];
  title: string;
  variables: PackageVariable[];
}): ConfigPackage {
  const version = new Date().toISOString().slice(0, 10).replace(/-/g, ".");
  const name = slugify(title).replace(/_/g, "-") || id;

  return {
    description: description.trim() || `Reusable package for ${printer || title}.`,
    files: files.map((file) => ({ ...file, public: false, role: file.role || inferRole(file.path) })),
    hardware,
    id,
    name,
    printer: printer.trim() || "Custom printer",
    tags: Array.from(new Set(["private", ...tags])).filter(Boolean),
    title: title.trim() || "Private printer package",
    variables,
    version,
    warnings: [
      "Review generated variables before installing on a printer.",
      "Create a printer-side backup before applying rendered files.",
    ],
  };
}
