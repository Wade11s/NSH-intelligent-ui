/**
 * Stable node-key allocation with duplicate-id handling (SPEC §3.3).
 */

import { createDiagnostic, type Diagnostic, W_DUPLICATE_ID } from "./diagnostics";

/** Valid explicit node ids: `[A-Za-z_][A-Za-z0-9_.-]{0,63}`. */
export const NODE_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
export const NODE_ID_MAX_LENGTH = 64;

export function isValidNodeId(value: unknown): value is string {
  return typeof value === "string" && NODE_ID_PATTERN.test(value);
}

export interface IdClaim {
  /** The id as requested (empty string when none was supplied). */
  id: string;
  /** The unique key to use (original id, suffixed duplicate, or generated n<seq>). */
  key: string;
  /** True when the requested id was a valid explicit id. */
  valid: boolean;
  /** True when the key was generated (`n<seq>`) instead of an explicit id. */
  generated: boolean;
  /** True when a valid explicit id collided and was suffixed. */
  duplicate: boolean;
  diagnostic?: Diagnostic;
}

/**
 * Tracks explicit node ids in completion order. The first claim keeps the id;
 * later claims get a unique suffix (`-2`, `-3`, ...) and a `W_DUPLICATE_ID`
 * diagnostic, matching the "keep the first and suffix later ones" rule.
 *
 * `claim` never throws: missing or malformed explicit ids fall back to a
 * monotonic generated `n<seq>` key per SPEC §3.3.
 */
export class NodeIdTracker {
  private used = new Set<string>();
  private nextSuffix = new Map<string, number>();
  private generatedSeq = 0;

  has(id: string): boolean {
    return this.used.has(id);
  }

  /** Number of ids claimed so far (including suffixed and generated keys). */
  get size(): number {
    return this.used.size;
  }

  /** Allocate and reserve the next unused `n<seq>` key. */
  nextGeneratedKey(): string {
    this.generatedSeq += 1;
    let key = `n${this.generatedSeq}`;
    while (this.used.has(key)) {
      this.generatedSeq += 1;
      key = `n${this.generatedSeq}`;
    }
    this.used.add(key);
    return key;
  }

  claim(requested?: unknown): IdClaim {
    if (requested === undefined || requested === null) {
      return {
        id: "",
        key: this.nextGeneratedKey(),
        valid: false,
        generated: true,
        duplicate: false,
      };
    }
    if (!isValidNodeId(requested)) {
      return {
        id: typeof requested === "string" ? requested : String(requested),
        key: this.nextGeneratedKey(),
        valid: false,
        generated: true,
        duplicate: false,
      };
    }

    const id = requested;
    if (!this.used.has(id)) {
      this.used.add(id);
      return {
        id,
        key: id,
        valid: true,
        generated: false,
        duplicate: false,
      };
    }

    let suffix = (this.nextSuffix.get(id) ?? 1) + 1;
    let candidate = id;
    while (true) {
      const tail = `-${suffix}`;
      const room = NODE_ID_MAX_LENGTH - tail.length;
      const base = id.length > room ? id.slice(0, room) : id;
      candidate = `${base}${tail}`;
      if (!this.used.has(candidate)) break;
      suffix += 1;
    }
    this.nextSuffix.set(id, suffix);
    this.used.add(candidate);
    return {
      id,
      key: candidate,
      valid: true,
      generated: false,
      duplicate: true,
      diagnostic: createDiagnostic(
        W_DUPLICATE_ID,
        `Duplicate id "${id}"; using "${candidate}"`,
        { key: candidate, attr: "id", detail: { id, key: candidate } },
      ),
    };
  }

  reset(): void {
    this.used.clear();
    this.nextSuffix.clear();
    this.generatedSeq = 0;
  }
}

export function createIdTracker(): NodeIdTracker {
  return new NodeIdTracker();
}
