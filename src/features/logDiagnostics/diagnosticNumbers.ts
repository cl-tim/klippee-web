export function numeric(value: number | string | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function difference(first: number | string | undefined, last: number | string | undefined) {
  return Math.round((numeric(last) ?? 0) - (numeric(first) ?? 0));
}

export function isNumber(value: number | null): value is number {
  return value !== null;
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
