/**
 * Bounded LRU cache used for compiled IU-Expr/IU-Action plans (SPEC §3.4:
 * compiled ASTs are cached by source string, LRU 512).
 */

export const EXPRESSION_CACHE_CAPACITY = 512;
export const ACTION_CACHE_CAPACITY = 512;

export class LruCache<K, V> {
  readonly capacity: number;
  private entries = new Map<K, V>();

  constructor(capacity: number) {
    this.capacity = capacity >= 1 ? Math.floor(capacity) : 1;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined && !this.entries.has(key)) return undefined;
    // Refresh recency.
    this.entries.delete(key);
    this.entries.set(key, value as V);
    return value;
  }

  set(key: K, value: V): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.capacity) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(key, value);
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  keys(): K[] {
    const result: K[] = [];
    for (const key of this.entries.keys()) result.push(key);
    return result;
  }
}
