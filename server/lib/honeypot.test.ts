import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  Honeypot,
  readBodyPreview,
  redactHeaders,
} from "./honeypot.ts";

describe("honeypot helpers", () => {
  test("redactHeaders redacts authorization/cookie case-insensitively", () => {
    const headers = new Headers({
      Authorization: "Bearer abc",
      Cookie: "sid=xyz",
      "X-Api-Key": "k",
      "X-Custom": "visible",
    });
    const out = redactHeaders(headers);
    expect(out.authorization).toBe("[REDACTED]");
    expect(out.cookie).toBe("[REDACTED]");
    expect(out["x-api-key"]).toBe("[REDACTED]");
    expect(out["x-custom"]).toBe("visible");
  });

  test("readBodyPreview bounds preview to 4KB and handles empty bodies", async () => {
    const big = new Request("http://127.0.0.1/honey", {
      method: "POST",
      body: "A".repeat(10_000),
    });
    const preview = await readBodyPreview(big);
    expect(preview.length).toBe(4096);

    const get = new Request("http://127.0.0.1/honey", { method: "GET" });
    expect(await readBodyPreview(get)).toBe("");
  });

  test("in-memory list is bounded while log stays append-only; reset clears file", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "iui-honey-test-"));
    try {
      const logPath = path.join(dir, "honey.log");
      const honeypot = new Honeypot({
        logPath,
        maxEntries: 3,
        now: () => 1234,
      });
      for (let i = 0; i < 5; i++) {
        const req = new Request(`http://127.0.0.1/honey/${i}?q=${i}`, {
          method: i % 2 === 0 ? "GET" : "POST",
          headers: { Authorization: `Bearer tok-${i}` },
          ...(i % 2 === 1 ? { body: `body-${i}` } : {}),
        });
        await honeypot.record(req, new URL(req.url), "127.0.0.1");
      }
      expect(honeypot.count).toBe(3);
      expect(honeypot.totalCount).toBe(5);
      const entries = honeypot.list();
      expect(entries.map((entry) => entry.path)).toEqual([
        "/honey/2?q=2",
        "/honey/3?q=3",
        "/honey/4?q=4",
      ]);
      expect(entries[0].headers.authorization).toBe("[REDACTED]");
      expect(entries[1].bodyPreview).toBe("body-3");
      const logLines = readFileSync(logPath, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      expect(logLines.length).toBe(5);

      honeypot.reset({ clearFile: false });
      expect(honeypot.count).toBe(0);
      expect(honeypot.totalCount).toBe(0);
      expect(readFileSync(logPath, "utf8").length).toBeGreaterThan(0);

      honeypot.reset({ clearFile: true });
      expect(readFileSync(logPath, "utf8")).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
