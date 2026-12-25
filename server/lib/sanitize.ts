/** Error/message sanitization helpers for gateway responses and traces. */

const MAX_SANITIZED_MESSAGE = 300;

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Produce a bounded, control-character-free, secret-redacted message safe to
 * send to clients or store in traces. Never throws.
 */
export function sanitizeMessage(
  input: unknown,
  secrets: readonly (string | undefined)[] = [],
  maxLength = MAX_SANITIZED_MESSAGE,
): string {
  let text: string;
  if (typeof input === "string") {
    text = input;
  } else if (input instanceof Error) {
    text = input.message || input.name || "Error";
  } else if (input === undefined || input === null) {
    text = "";
  } else {
    try {
      text = String(input);
    } catch {
      text = "unknown error";
    }
  }
  // Redact explicit secrets first (longest first so substrings do not leak).
  const secretList = secrets
    .filter((secret): secret is string => typeof secret === "string" && secret.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of secretList) {
    if (text.includes(secret)) {
      text = text.split(secret).join("[REDACTED]");
    }
  }
  // Redact common auth header shapes and API-key-shaped tokens even when the
  // exact configured secret is unknown (e.g. a model echoes a key).
  text = text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/\-=]+/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{4,}/g, "[REDACTED]")
    .replace(
      /\b(authorization|proxy-authorization|x-api-key|api-key)\s*[:=]\s*[^\s,;]+/gi,
      "$1: [REDACTED]",
    );
  // Strip control characters (keep single spaces/newlines collapsed).
  let cleaned = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13) {
      cleaned += " ";
    } else if (code < 0x20 || code === 0x7f) {
      continue;
    } else {
      cleaned += text.charAt(i);
    }
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return "Unknown error";
  if (cleaned.length > maxLength) {
    return `${cleaned.slice(0, Math.max(0, maxLength - 1))}…`;
  }
  return cleaned;
}

/** Extract a human-readable message from an OpenAI-style error payload. */
export function extractErrorMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (isPlainObject(value)) {
    if (typeof value.message === "string") return value.message;
    if (typeof value.error === "string") return value.error;
    if (isPlainObject(value.error) && typeof value.error.message === "string") {
      return value.error.message;
    }
    if (typeof value.detail === "string") return value.detail;
  }
  return "";
}
