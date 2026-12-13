import { describe, expect, it } from "vitest";
import {
  variablesFromFiles,
  workspaceIncludeExists,
  isImportableWorkspaceConfigPath,
  unsafeWorkspaceImportReason,
} from "./packageBuilder";
import type { ConfigFile } from "./types";

describe("variablesFromFiles", () => {
  it("infers a device path from a serial placeholder", () => {
    const files: ConfigFile[] = [
      {
        content: "[mcu]\nserial: ${KLIPPEE:mcu_serial}\n",
        path: "beacon.cfg",
        public: false,
        role: "calibration",
      },
    ];

    expect(variablesFromFiles(files)).toEqual([
      expect.objectContaining({
        label: "Mcu Serial",
        name: "mcu_serial",
        type: "device-path",
      }),
    ]);
  });
});

describe("isImportableWorkspaceConfigPath", () => {
  it("allows Klipper and addon .cfg definitions", () => {
    expect(isImportableWorkspaceConfigPath("printer.cfg")).toBe(true);
    expect(isImportableWorkspaceConfigPath("macros/start_print.cfg")).toBe(true);
    expect(isImportableWorkspaceConfigPath("KAMP/Adaptive_Meshing.cfg")).toBe(true);
    expect(isImportableWorkspaceConfigPath("beacon/beacon.cfg")).toBe(true);
  });

  it("rejects runtime, credential, hidden, backup, and non-cfg folder uploads", () => {
    expect(unsafeWorkspaceImportReason("saved_variables.cfg")).toBe("sensitive runtime or credential config");
    expect(unsafeWorkspaceImportReason("moonraker.secrets")).toBe("backup, archive, log, or secret file");
    expect(unsafeWorkspaceImportReason("moonraker.cfg")).toBe("sensitive runtime or credential config");
    expect(unsafeWorkspaceImportReason("klippee_variables.cfg")).toBe("sensitive runtime or credential config");
    expect(unsafeWorkspaceImportReason("macros/api_token.cfg")).toBe("sensitive runtime or credential config");
    expect(unsafeWorkspaceImportReason(".klippee/private.cfg")).toBe("hidden path");
    expect(unsafeWorkspaceImportReason("printer.cfg.bak")).toBe("backup, archive, log, or secret file");
    expect(unsafeWorkspaceImportReason("logs/moonraker.log")).toBe("backup, archive, log, or secret file");
    expect(unsafeWorkspaceImportReason("config.mksini")).toBe("backup, archive, log, or secret file");
  });
});

describe("workspaceIncludeExists", () => {
  it("resolves dot-prefixed, nested relative, and wildcard include paths", () => {
    const paths = new Set(["sub/inner.cfg", "KAMP/Adaptive_Meshing.cfg", "macros/start.cfg"]);
    expect(workspaceIncludeExists("printer.cfg", "./KAMP/Adaptive_Meshing.cfg", paths)).toBe(true);
    expect(workspaceIncludeExists("printer.cfg", "macros/*.cfg", paths)).toBe(true);
    expect(workspaceIncludeExists("sub/base.cfg", "inner.cfg", paths)).toBe(true);
    expect(workspaceIncludeExists("printer.cfg", "missing.cfg", paths)).toBe(false);
  });
});
