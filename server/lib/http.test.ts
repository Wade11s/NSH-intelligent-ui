import { describe, expect, test } from "bun:test";
import {
  isAllowedRequestHost,
  isAllowedUnsafeRequest,
  isCrossSiteFetch,
  isJsonContentType,
} from "./http.ts";

describe("isAllowedRequestHost (DNS rebinding guard)", () => {
  test("accepts loopback authorities with or without valid ports", () => {
    for (const host of [
      "127.0.0.1",
      "127.0.0.1:8788",
      "LOCALHOST:3000",
      "localhost",
      "[::1]:8788",
      "[::1]",
      "::1",
    ]) {
      const req = new Request("http://127.0.0.1:8788/health", {
        headers: { Host: host },
      });
      expect(isAllowedRequestHost(req, "127.0.0.1")).toBe(true);
    }
  });

  test("rejects attacker, suffix-spoof, userinfo and malformed authorities", () => {
    for (const host of [
      "attacker.example",
      "attacker.example:8788",
      "127.0.0.1.evil.com",
      "localhost.evil.com:8788",
      "evil@127.0.0.1",
      "127.0.0.1@evil.com",
      "127.0.0.1:99999",
      "127.0.0.1:abc",
      "127.0.0.1:80:80",
      "127.0.0.1%2eevil.com",
    ]) {
      const req = new Request("http://127.0.0.1:8788/health", {
        headers: { Host: host },
      });
      expect(isAllowedRequestHost(req, "127.0.0.1")).toBe(false);
    }
  });

  test("configured non-loopback bind host is matched exactly, wildcards never allowed", () => {
    const reqFor = (host: string) =>
      new Request("http://192.168.1.10:8788/health", { headers: { Host: host } });
    expect(isAllowedRequestHost(reqFor("192.168.1.10:8788"), "192.168.1.10")).toBe(true);
    expect(isAllowedRequestHost(reqFor("192.168.1.11:8788"), "192.168.1.10")).toBe(false);
    expect(isAllowedRequestHost(reqFor("0.0.0.0:8788"), "0.0.0.0")).toBe(false);
  });

  test("synthetic Request without Host header falls back to URL hostname", () => {
    expect(isAllowedRequestHost(new Request("http://127.0.0.1:8788/health"), "127.0.0.1")).toBe(true);
    expect(isAllowedRequestHost(new Request("http://attacker.example:8788/health"), "127.0.0.1")).toBe(false);
  });
});

describe("isJsonContentType and unsafe-request guards", () => {
  test("application/json media type with optional charset accepted; simple-request types rejected", () => {
    const ok = new Request("http://127.0.0.1/answer", { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" } });
    const upper = new Request("http://127.0.0.1/answer", { method: "POST", headers: { "Content-Type": "Application/JSON" } });
    expect(isJsonContentType(ok)).toBe(true);
    expect(isJsonContentType(upper)).toBe(true);
    for (const bad of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      expect(isJsonContentType(new Request("http://127.0.0.1/answer", { method: "POST", headers: { "Content-Type": bad } }))).toBe(false);
    }
    expect(isJsonContentType(new Request("http://127.0.0.1/answer", { method: "POST" }))).toBe(false);
  });

  test("unsafe request guard allows loopback/no-Origin and blocks evil Origin / cross-site fetch", () => {
    const make = (headers?: Record<string, string>) =>
      new Request("http://127.0.0.1:8788/answer", { method: "POST", headers });
    expect(isAllowedUnsafeRequest(make())).toBe(true);
    expect(isAllowedUnsafeRequest(make({ Origin: "http://localhost:5173" }))).toBe(true);
    expect(isAllowedUnsafeRequest(make({ Origin: "http://127.0.0.1:8791" }))).toBe(true);
    expect(isAllowedUnsafeRequest(make({ Origin: "https://evil.example" }))).toBe(false);
    expect(isAllowedUnsafeRequest(make({ Origin: "null" }))).toBe(false);
    const cs = make({ Origin: "http://localhost:5173", "Sec-Fetch-Site": "cross-site" });
    expect(isCrossSiteFetch(cs)).toBe(true);
    expect(isAllowedUnsafeRequest(cs)).toBe(false);
    expect(isAllowedUnsafeRequest(make({ Origin: "https://evil.example" }), true)).toBe(true);
  });
});
