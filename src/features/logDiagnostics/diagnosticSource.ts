import type { LogSourceKind } from "./types";

export function inferSourceKind(fileName: string): LogSourceKind {
  const normalized = fileName.toLowerCase();
  if (/(?:^|\/)(?:usb-events(?:\.previous)?\.log|events\.jsonl(?:\.1)?)$/.test(normalized)) return "usb";
  if (normalized.includes("klippy")) return "klippy";
  if (normalized.includes("moonraker")) return "moonraker";
  if (/(?:dmesg|kern|journal|syslog)/.test(normalized)) return "kernel";
  return "unknown";
}
