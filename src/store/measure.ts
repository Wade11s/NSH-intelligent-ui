/**
 * Bounded JSON byte-size measurement for data slots (SPEC §3.6, §4.2).
 *
 * Avoids `JSON.stringify` on untrusted/huge values: traversal stops as soon
 * as the configured byte budget is exceeded, so oversized patches cannot
 * allocate proportional memory or overflow the stack.
 */

export type MeasureResult =
  | { readonly ok: true; readonly bytes: number }
  | { readonly ok: false; readonly reason: "too-large" | "invalid" };

const MAX_JSON_DEPTH = 128;

/** UTF-8 bytes of a JSON string literal (including quotes), bounded early. */
function stringJsonBytes(value: string, remaining: number): number {
  let bytes = 2; // opening and closing quotes
  if (bytes > remaining) return remaining + 1;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 0x22 || code === 0x5c) {
      // `\"` or `\\`
      bytes += 2;
    } else if (code < 0x20) {
      // Worst-case JSON escape (`\u00xx`); common escapes are shorter.
      bytes += 6;
    } else if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > remaining) return remaining + 1;
  }
  return bytes;
}

export function measureJsonBytes(value: unknown, limit: number): MeasureResult {
  const budget = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 0;
  let bytes = 0;
  let exceeded = false;
  let invalid = false;
  const seen = new Set<object>();

  const spend = (amount: number): void => {
    if (exceeded) return;
    bytes += amount;
    if (bytes > budget) exceeded = true;
  };

  const walk = (current: unknown, depth: number): void => {
    if (exceeded || invalid) return;
    if (depth > MAX_JSON_DEPTH) {
      invalid = true;
      return;
    }
    if (current === null) {
      spend(4);
      return;
    }
    const kind = typeof current;
    if (kind === "string") {
      spend(stringJsonBytes(current as string, budget - bytes));
      return;
    }
    if (kind === "boolean") {
      spend(current ? 4 : 5);
      return;
    }
    if (kind === "number") {
      const number = current as number;
      spend(Number.isFinite(number) ? String(number).length : 4);
      return;
    }
    if (typeof current !== "object") {
      invalid = true;
      return;
    }

    if (Array.isArray(current)) {
      if (seen.has(current)) {
        invalid = true;
        return;
      }
      seen.add(current);
      spend(2); // []
      for (let i = 0; i < current.length; i++) {
        if (exceeded || invalid) break;
        if (i > 0) spend(1);
        walk(current[i], depth + 1);
      }
      seen.delete(current);
      return;
    }

    const proto = Object.getPrototypeOf(current);
    if (proto !== Object.prototype && proto !== null) {
      invalid = true;
      return;
    }
    if (seen.has(current)) {
      invalid = true;
      return;
    }
    seen.add(current);
    spend(2); // {}
    const record = current as Record<string, unknown>;
    const keys = Object.keys(record);
    for (let i = 0; i < keys.length; i++) {
      if (exceeded || invalid) break;
      if (i > 0) spend(1);
      const key = keys[i];
      spend(stringJsonBytes(key, budget - bytes));
      spend(1); // colon
      const descriptor = Object.getOwnPropertyDescriptor(record, key);
      if (descriptor === undefined || !("value" in descriptor)) {
        invalid = true;
        break;
      }
      walk(descriptor.value, depth + 1);
    }
    seen.delete(current);
  };

  try {
    walk(value, 0);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (invalid) return { ok: false, reason: "invalid" };
  if (exceeded) return { ok: false, reason: "too-large" };
  return { ok: true, bytes };
}
