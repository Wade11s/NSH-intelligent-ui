/**
 * Pure helpers shared by the lab host modules (no NSH views, no side effects).
 */

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Unknown error";
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Deterministic JSON serialization for argument fingerprints. */
export function canonicalStringify(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  if (kind === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalStringify(record[key])}`)
      .join(",")}}`;
  }
  return String(value);
}

/** JSON.stringify never throwing; bounded to `maxChars` characters. */
export function boundedJson(value: unknown, maxChars = 240): string {
  let text: string;
  try {
    const encoded = JSON.stringify(value);
    text = encoded === undefined ? "undefined" : encoded;
  } catch {
    text = String(value);
  }
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function joinNonEmpty(parts: string[], separator = " · "): string {
  return parts.filter((part) => part.length > 0).join(separator);
}
