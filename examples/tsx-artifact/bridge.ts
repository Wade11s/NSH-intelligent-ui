/**
 * Pure bridge protocol helpers for the TSX artifact host (Issue #27 / IU-052).
 *
 * Parent -> iframe:
 *   { type: "iui:init", payload? }
 *   { type: "iui:data", payload? }
 *
 * Iframe -> parent:
 *   { type: "iui:ready", artifactId?, loadId }
 *   { type: "iui:ack", count, chars, preview? }
 *   { type: "iui:error", message }
 *
 * No DOM or NSH imports here: the same helpers are used by the TSX host app
 * and by Bun tests.
 */

export interface ArtifactInitMessage {
  type: "iui:init";
  payload?: unknown;
}

export interface ArtifactDataMessage {
  type: "iui:data";
  payload?: unknown;
}

export type ParentToArtifactMessage = ArtifactInitMessage | ArtifactDataMessage;

export interface ArtifactReadyMessage {
  type: "iui:ready";
  artifactId?: string;
  loadId: string;
}

export interface ArtifactAckMessage {
  type: "iui:ack";
  count: number;
  chars: number;
  preview?: string;
}

export interface ArtifactErrorMessage {
  type: "iui:error";
  message: string;
}

export type ArtifactToParentMessage =
  | ArtifactReadyMessage
  | ArtifactAckMessage
  | ArtifactErrorMessage;

export interface MessageEventLike {
  origin?: unknown;
  source?: unknown;
  data?: unknown;
}

/**
 * True only when a message event came from the exact artifact origin and the
 * expected iframe window. Rejects missing/opaque/wildcard origins and missing
 * sources so `'*'` and `"null"` can never be trusted.
 */
export function isTrustedArtifactMessage(
  event: MessageEventLike | null | undefined,
  expectedOrigin: string | null | undefined,
  expectedSource: unknown,
): boolean {
  if (!event || typeof event !== "object") return false;
  if (typeof expectedOrigin !== "string" || expectedOrigin.length === 0) return false;
  if (expectedOrigin === "*" || expectedOrigin === "null") return false;
  if (expectedSource === null || expectedSource === undefined) return false;
  return event.origin === expectedOrigin && event.source === expectedSource;
}

/** Build a parent -> iframe init message. */
export function createInitMessage(payload?: unknown): ArtifactInitMessage {
  return payload === undefined
    ? { type: "iui:init" }
    : { type: "iui:init", payload };
}

/** Build a parent -> iframe streaming data message. */
export function createDataMessage(payload?: unknown): ArtifactDataMessage {
  return payload === undefined
    ? { type: "iui:data" }
    : { type: "iui:data", payload };
}

/** Narrow and validate an iframe -> parent message; returns null if invalid. */
export function parseArtifactMessage(data: unknown): ArtifactToParentMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const type = record.type;
  if (type === "iui:ready") {
    if (typeof record.loadId !== "string" || record.loadId.length === 0) return null;
    if (record.artifactId !== undefined && typeof record.artifactId !== "string") return null;
    return {
      type: "iui:ready",
      loadId: record.loadId,
      ...(typeof record.artifactId === "string" ? { artifactId: record.artifactId } : {}),
    };
  }
  if (type === "iui:ack") {
    if (typeof record.count !== "number" || !Number.isFinite(record.count)) return null;
    if (typeof record.chars !== "number" || !Number.isFinite(record.chars)) return null;
    if (record.preview !== undefined && typeof record.preview !== "string") return null;
    return {
      type: "iui:ack",
      count: record.count,
      chars: record.chars,
      ...(typeof record.preview === "string" ? { preview: record.preview } : {}),
    };
  }
  if (type === "iui:error") {
    if (typeof record.message !== "string") return null;
    return { type: "iui:error", message: record.message };
  }
  return null;
}

/**
 * Validate and normalize a loopback artifact server URL. Returns its origin
 * (no trailing slash/path) or null when the URL is not a loopback http(s) URL.
 */
export function normalizeLoopbackArtifactServer(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]" && host !== "::1") {
    return null;
  }
  if (url.username.length > 0 || url.password.length > 0) return null;
  return url.origin;
}
