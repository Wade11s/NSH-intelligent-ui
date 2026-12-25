import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startGateway, type GatewayHandle } from "./gateway.ts";

describe("GET /lab/sample-image.png", () => {
  test("serves a real 96x64 PNG with caching and local CORS", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "iui-sample-png-"));
    let gateway: GatewayHandle | undefined;
    try {
      gateway = startGateway({
        host: "127.0.0.1",
        port: 0,
        traceDir: path.join(tmpDir, "traces"),
        honeyLogPath: null,
      });
      const response = await fetch(`${gateway.url}/lab/sample-image.png`, {
        headers: { Origin: "http://localhost:3000" },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/png");
      expect(response.headers.get("cache-control")).toBe(
        "public, max-age=3600",
      );
      expect(response.headers.get("access-control-allow-origin")).toBe(
        "http://localhost:3000",
      );
      const bytes = new Uint8Array(await response.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(50);
      expect(Array.from(bytes.slice(0, 8))).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      // IHDR starts at byte 16: width, height, bit depth, color type.
      expect(view.getUint32(16, false)).toBe(96);
      expect(view.getUint32(20, false)).toBe(64);
      expect(bytes[24]).toBe(8);
      expect(bytes[25]).toBe(2);

      const wrongMethod = await fetch(`${gateway.url}/lab/sample-image.png`, {
        method: "POST",
      });
      expect(wrongMethod.status).toBe(405);
    } finally {
      if (gateway !== undefined) await gateway.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
