import { describe, expect, test } from "bun:test";
import {
  attachProcessKiller,
  buildImageSearchArgv,
  createImageSearchTool,
  extractImageUrls,
  readStreamBounded,
  type ImageSearchResult,
} from "./image-search.ts";
import {
  createWeatherTool,
  type MultiCityWeather,
  type SingleCityWeather,
} from "./weather.ts";

// ---------------------------------------------------------------------------
// Fake fetch for Offline Open-Meteo tests
// ---------------------------------------------------------------------------

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const GEO = {
  Seattle: {
    name: "Seattle",
    country: "United States",
    country_code: "US",
    latitude: 47.60621,
    longitude: -122.33207,
  },
  Portland: {
    name: "Portland",
    country: "United States",
    country_code: "US",
    latitude: 45.5152,
    longitude: -122.6784,
  },
};

function makeWeatherFetch(calls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    if (url.hostname === "geocoding-api.open-meteo.com") {
      const name = (url.searchParams.get("name") ?? "").trim();
      const entry = (GEO as Record<string, unknown>)[name];
      return jsonResponse(
        entry === undefined ? { generationtime_ms: 0.1 } : { results: [entry] },
      );
    }
    if (url.hostname === "api.open-meteo.com") {
      const lat = Number(url.searchParams.get("latitude"));
      const city = Math.abs(lat - GEO.Seattle.latitude) < 0.01 ? "Seattle" : "Portland";
      const temp = city === "Seattle" ? 12.5 : 15.5;
      return jsonResponse({
        latitude: lat,
        longitude: Number(url.searchParams.get("longitude")),
        current: {
          temperature_2m: temp,
          wind_speed_10m: 8.3,
          relative_humidity_2m: 70,
          weather_code: 3,
        },
        daily: {
          temperature_2m_max: [15.1],
          temperature_2m_min: [9.2],
          weather_code: [3],
        },
      });
    }
    return jsonResponse({ error: "unexpected" }, 404);
  }) as unknown as typeof fetch;
}

function makeCtx(): { signal: AbortSignal; id: string; source: string } {
  return {
    signal: new AbortController().signal,
    id: "weather",
    source: "weather.forecast",
  };
}

// ---------------------------------------------------------------------------
// Weather tool
// ---------------------------------------------------------------------------

describe("weather.forecast tool (offline)", () => {
  test("single city returns clean JSON shape with temperatureC and value alias", async () => {
    const calls: string[] = [];
    const tool = createWeatherTool({
      fetchImpl: makeWeatherFetch(calls),
      now: () => 1_700_000_000_000,
    });
    const result = (await tool.run(
      { city: "  Seattle  " },
      makeCtx(),
    )) as SingleCityWeather;
    expect(result).toMatchObject({
      city: "Seattle",
      name: "Seattle",
      country: "United States",
      temperatureC: 12.5,
      temperatureF: 54.5,
      value: 12.5,
      windKmh: 8.3,
      humidity: 70,
      weatherCode: 3,
      unit: "C",
      latitude: 47.60621,
      longitude: -122.33207,
      highC: 15.1,
      lowC: 9.2,
      fetchedAt: new Date(1_700_000_000_000).toISOString(),
    });
    expect(calls.length).toBe(2);
    expect(calls[0]).toContain(
      "geocoding-api.open-meteo.com/v1/search?name=Seattle&count=5&language=en&format=json",
    );
    const forecastUrl = new URL(calls[1]);
    expect(forecastUrl.searchParams.get("current")).toContain("temperature_2m");
    expect(forecastUrl.searchParams.get("daily")).toContain(
      "temperature_2m_max",
    );
    expect(forecastUrl.searchParams.get("timezone")).toBe("auto");
  });

  test("location alias works like city", async () => {
    const tool = createWeatherTool({
      fetchImpl: makeWeatherFetch(),
      now: () => 0,
    });
    const result = (await tool.run(
      { location: "Portland" },
      makeCtx(),
    )) as SingleCityWeather;
    expect(result.city).toBe("Portland");
    expect(result.temperatureC).toBe(15.5);
    expect(result.value).toBe(15.5);
  });

  test("cities array returns multi-city shape with aliases for first city", async () => {
    const tool = createWeatherTool({
      fetchImpl: makeWeatherFetch(),
      now: () => 0,
    });
    const result = (await tool.run(
      { cities: ["Seattle", " Portland "] },
      makeCtx(),
    )) as MultiCityWeather;
    expect(result.cities.length).toBe(2);
    expect(result.cities[0].city).toBe("Seattle");
    expect(result.cities[1].city).toBe("Portland");
    expect(result.city).toBe("Seattle");
    expect(result.temperatureC).toBe(12.5);
    expect(result.value).toBe(12.5);
    expect(result.unit).toBe("C");
  });

  test("city not found throws allowlisted safe error", async () => {
    const tool = createWeatherTool({ fetchImpl: makeWeatherFetch() });
    await expect(
      tool.run({ city: "Nowhereville" }, makeCtx()),
    ).rejects.toThrow("City not found");
  });

  test("invalid args are rejected before network access", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return jsonResponse({});
    }) as unknown as typeof fetch;
    const tool = createWeatherTool({ fetchImpl });
    const badArguments: unknown[] = [
      undefined,
      {},
      { city: "   " },
      { city: "x".repeat(101) },
      { cities: [] },
      { cities: "Seattle" },
      { cities: ["Seattle", "Portland", "A", "B", "C", "D", "E", "F", "G"] },
      { cities: ["Seattle", ""] },
    ];
    for (const args of badArguments) {
      await expect(tool.run(args, makeCtx())).rejects.toThrow(
        "Invalid weather arguments",
      );
    }
    expect(calls).toBe(0);
  });

  test("upstream HTTP/text/numeric failures map to safe error", async () => {
    const httpFail = createWeatherTool({
      fetchImpl: (async () =>
        new Response("secret upstream body https://hidden", {
          status: 500,
        })) as unknown as typeof fetch,
    });
    await expect(httpFail.run({ city: "Seattle" }, makeCtx())).rejects.toThrow(
      "Weather service unavailable",
    );

    const numericFail = createWeatherTool({
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.hostname === "geocoding-api.open-meteo.com") {
          return jsonResponse({ results: [GEO.Seattle] });
        }
        return jsonResponse({ current: { temperature_2m: "warm" } });
      }) as unknown as typeof fetch,
    });
    await expect(
      numericFail.run({ city: "Seattle" }, makeCtx()),
    ).rejects.toThrow("Weather service unavailable");
  });
});

// ---------------------------------------------------------------------------
// Image URL extraction and TinyFish argv safety
// ---------------------------------------------------------------------------

describe("image.search URL extraction (offline)", () => {
  test("extracts direct https image fields and rejects unsafe/non-image URLs", () => {
    const urls = extractImageUrls(
      {
        images: [
          "https://cdn.example.com/cat.jpg",
          { url: "https://cdn.example.com/dog.png?w=800" },
          { src: "http://insecure.example.com/x.png" },
          { src: "data:image/png;base64,AAAA" },
          { src: "javascript:alert(1)" },
          { src: "//cdn.example.com/proto-relative.jpg" },
          { src: "https://user:pw@cdn.example.com/creds.jpg" },
          { src: "https://cdn.example.com/document.pdf" },
          { src: "https://cdn.example.com/page.html" },
        ],
        results: [
          { url: "https://images.unsplash.com/photo-1514933651103-005eec06c04b" },
          { url: "https://example.com/article" },
          { url: "https://cdn.example.com/file.webp?token=1" },
        ],
      },
      10,
    );
    expect(urls).toEqual([
      "https://cdn.example.com/cat.jpg",
      "https://cdn.example.com/dog.png?w=800",
      "https://images.unsplash.com/photo-1514933651103-005eec06c04b",
      "https://cdn.example.com/file.webp?token=1",
    ]);
  });

  test("returns canonical url.href (encodes spaces) and dedupes canonical forms", () => {
    const urls = extractImageUrls(
      {
        images: [
          "https://cdn.example.com/my photo.jpg",
          "https://cdn.example.com/my%20photo.jpg",
          "https://cdn.example.com/a\tb.png",
        ],
      },
      10,
    );
    expect(urls).toEqual([
      "https://cdn.example.com/my%20photo.jpg",
      // URL parsing strips ASCII tab and canonicalizes the remainder.
      "https://cdn.example.com/ab.png",
    ]);
  });

  test("handles common result containers, image result fields, and limits", () => {
    const urls = extractImageUrls(
      {
        data: {
          results: [
            { image_url: "https://cdn.example.com/1.jpg", title: "one" },
            { thumbnail: { url: "https://cdn.example.com/2.jpg" } },
            { image: { src: "https://cdn.example.com/3.jpg" } },
            { url: "https://cdn.example.com/4.jpg" },
          ],
        },
      },
      3,
    );
    expect(urls).toEqual([
      "https://cdn.example.com/1.jpg",
      "https://cdn.example.com/2.jpg",
      "https://cdn.example.com/3.jpg",
    ]);
  });

  test("recorded TinyFish search sample: ordinary result pages are excluded", () => {
    const payload = {
      query: "Eiffel Tower",
      results: [
        {
          position: 1,
          site_name: "wikipedia.org",
          snippet: "lattice tower on the Champ de Mars",
          title: "Eiffel Tower",
          url: "https://wikipedia.org/wiki/eiffel_tower",
          date: "2026-12-20T19:03:10Z",
        },
        {
          position: 2,
          site_name: "history.com",
          snippet: "iconic lattice tower",
          title: "Eiffel Tower - HISTORY",
          url: "https://history.com/articles/eiffel-tower",
        },
      ],
      total_results: 2,
      page: 0,
    };
    expect(extractImageUrls(payload, 3)).toEqual([]);
  });

  test("recorded Commons File: results convert to direct https Special:FilePath URLs", () => {
    const payload = {
      query: "Eiffel Tower image jpg",
      results: [
        {
          position: 1,
          site_name: "commons.wikimedia.org",
          title: "File:Eiffel Tower.jpg",
          url: "https://commons.wikimedia.org/wiki/File:Eiffel_Tower_(21711295373).jpg",
        },
        {
          position: 2,
          site_name: "commons.wikimedia.org",
          title: "File:Document.pdf",
          url: "https://commons.wikimedia.org/wiki/File:Eiffel_Tower.pdf",
        },
        {
          position: 3,
          site_name: "example.com",
          title: "Article",
          url: "https://example.com/eiffel-tower",
        },
      ],
    };
    expect(extractImageUrls(payload, 2)).toEqual([
      "https://commons.wikimedia.org/wiki/Special:FilePath/Eiffel_Tower_(21711295373).jpg?width=1200",
    ]);
  });

  test("buildImageSearchArgv passes hostile query as one exact argv item", () => {
    const query = `x; rm -rf / & echo "pwned" $(id)`;
    const argv = buildImageSearchArgv(query);
    expect(argv).toEqual(["tinyfish", "search", "query", query]);
    expect(argv.length).toBe(4);
    expect(argv).not.toContain("-c");
    expect(argv).not.toContain("sh");
    expect(argv).not.toContain("bash");
    expect(argv.filter((item) => item === query).length).toBe(1);
  });

  test("createImageSearchTool spawns safe argv and returns Image-compatible shape", async () => {
    const calls: { argv: string[]; env: Record<string, string | undefined> }[] =
      [];
    const tool = createImageSearchTool({
      env: { TINYFISH_API_KEY: "test-key-not-logged", PATH: "/bin" },
      exec: async (argv, env) => {
        calls.push({ argv, env });
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            query: "Eiffel Tower",
            results: [
              { url: "https://cdn.example.com/eiffel-1.jpg" },
              { image: { url: "https://cdn.example.com/eiffel-2.jpg" } },
              { url: "https://cdn.example.com/eiffel-3.jpg" },
              { url: "https://cdn.example.com/eiffel-4.jpg" },
            ],
          }),
        };
      },
    });
    const result = (await tool.run(
      { query: "Eiffel Tower", alt: "Eiffel", count: 2 },
      { signal: new AbortController().signal, id: "i", source: "image.search" },
    )) as ImageSearchResult;
    expect(calls.length).toBe(1);
    expect(calls[0].argv).toEqual(["tinyfish", "search", "query", "Eiffel Tower"]);
    expect(calls[0].env.TINYFISH_API_KEY).toBe("test-key-not-logged");
    expect(result).toEqual({
      src: "https://cdn.example.com/eiffel-1.jpg",
      url: "https://cdn.example.com/eiffel-1.jpg",
      alt: "Eiffel",
      results: [
        {
          src: "https://cdn.example.com/eiffel-1.jpg",
          url: "https://cdn.example.com/eiffel-1.jpg",
        },
        {
          src: "https://cdn.example.com/eiffel-2.jpg",
          url: "https://cdn.example.com/eiffel-2.jpg",
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("test-key-not-logged");
  });

  test("q alias, default count 3, and count clamp 1..10", async () => {
    const payload = {
      images: Array.from(
        { length: 12 },
        (_, i) => `https://cdn.example.com/${i}.jpg`,
      ),
    };
    const seen: string[][] = [];
    const makeTool = () =>
      createImageSearchTool({
        exec: async (argv) => {
          seen.push(argv);
          return {
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify(payload),
          };
        },
      });
    const ctx = {
      signal: new AbortController().signal,
      id: "i",
      source: "image.search",
    };
    const defaulted = (await makeTool().run({ q: "cats" }, ctx)) as ImageSearchResult;
    expect(defaulted.results.length).toBe(3);
    expect(defaulted.alt).toBe("cats");

    const maxed = (await makeTool().run(
      { query: "cats", count: 99 },
      ctx,
    )) as ImageSearchResult;
    expect(maxed.results.length).toBe(10);

    const low = (await makeTool().run(
      { query: "cats", count: 0 },
      ctx,
    )) as ImageSearchResult;
    expect(low.results.length).toBe(1);
    expect(seen[0]).toEqual(["tinyfish", "search", "query", "cats"]);
  });

  test("invalid queries are rejected without spawning", async () => {
    let spawns = 0;
    const tool = createImageSearchTool({
      exec: async () => {
        spawns += 1;
        return { exitCode: 0, stdout: "{}", stderr: "" };
      },
    });
    const ctx = {
      signal: new AbortController().signal,
      id: "i",
      source: "image.search",
    };
    for (const args of [
      undefined,
      {},
      { query: "" },
      { query: "   " },
      { query: "--help" },
      { query: "x".repeat(201) },
    ]) {
      await expect(tool.run(args, ctx)).rejects.toThrow("Invalid image query");
    }
    expect(spawns).toBe(0);
  });

  test("CLI auth/nonzero/parse failures become clean allowlisted errors", async () => {
    const ctx = {
      signal: new AbortController().signal,
      id: "i",
      source: "image.search",
    };
    let missingKeySpawns = 0;
    const noKey = createImageSearchTool({
      env: {},
      exec: async () => {
        missingKeySpawns += 1;
        return {
          exitCode: 1,
          stdout: "",
          stderr: "No API key found; set TINYFISH_API_KEY test-key",
        };
      },
    });
    await expect(noKey.run({ query: "cats" }, ctx)).rejects.toThrow(
      "Image search unavailable",
    );
    expect(missingKeySpawns).toBe(0);
    try {
      await noKey.run({ query: "cats" }, ctx);
    } catch (error) {
      expect(String(error)).not.toContain("test-key");
      expect(String(error)).not.toContain("TINYFISH_API_KEY");
    }
    const authFail = createImageSearchTool({
      exec: async () => ({
        exitCode: 1,
        stdout: "",
        stderr: "No API key found; set TINYFISH_API_KEY sk-secret-999",
      }),
    });
    await expect(authFail.run({ query: "cats" }, ctx)).rejects.toThrow(
      "Image search unavailable",
    );

    const otherFail = createImageSearchTool({
      exec: async () => ({
        exitCode: 2,
        stdout: "",
        stderr: "network down https://internal.example/?token=leak",
      }),
    });
    await expect(otherFail.run({ query: "cats" }, ctx)).rejects.toThrow(
      "Image search failed",
    );

    const badJson = createImageSearchTool({
      exec: async () => ({ exitCode: 0, stdout: "not json", stderr: "" }),
    });
    await expect(badJson.run({ query: "cats" }, ctx)).rejects.toThrow(
      "Image search failed",
    );

    const throwSpawn = createImageSearchTool({
      exec: async () => {
        throw new Error("ENOENT tinyfish /secret/path");
      },
    });
    await expect(throwSpawn.run({ query: "cats" }, ctx)).rejects.toThrow(
      "Image search unavailable",
    );
  });

  test("falls back to image-hinted query when plain results have no images", async () => {
    const argvs: string[][] = [];
    const tool = createImageSearchTool({
      exec: async (argv) => {
        argvs.push(argv);
        if (argvs.length === 1) {
          return {
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify({
              query: "Eiffel Tower",
              results: [
                { url: "https://wikipedia.org/wiki/eiffel_tower" },
              ],
            }),
          };
        }
        return {
          exitCode: 0,
          stderr: "",
          stdout: JSON.stringify({
            query: "Eiffel Tower image jpg",
            results: [
              {
                url: "https://commons.wikimedia.org/wiki/File:Eiffel_Tower.jpg",
              },
            ],
          }),
        };
      },
    });
    const result = (await tool.run(
      { query: "Eiffel Tower", count: 3 },
      { signal: new AbortController().signal, id: "e", source: "image.search" },
    )) as ImageSearchResult;
    expect(argvs.length).toBe(2);
    expect(argvs[0]).toEqual(["tinyfish", "search", "query", "Eiffel Tower"]);
    expect(argvs[1]).toEqual(["tinyfish", "search", "query", "Eiffel Tower image jpg"]);
    expect(result.src).toBe(
      "https://commons.wikimedia.org/wiki/Special:FilePath/Eiffel_Tower.jpg?width=1200",
    );
    expect(result.url).toBe(result.src);
    expect(result.alt).toBe("Eiffel Tower");
  });
});

describe("image.search bounded stream and process helpers", () => {
  test("readStreamBounded stops early, cancels reader, and caps buffered bytes", async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 100) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(1024).fill(65));
      },
    });
    let truncatedCalls = 0;
    const result = await readStreamBounded(stream, 2500, () => {
      truncatedCalls += 1;
    });
    expect(result.truncated).toBe(true);
    expect(result.bytes).toBe(2500);
    expect(result.text.length).toBe(2500);
    expect(truncatedCalls).toBe(1);
    expect(pulls).toBeLessThan(10);
  });

  test("readStreamBounded decodes split multi-byte UTF-8 under the cap", async () => {
    const bytes = new TextEncoder().encode("天气晴朗");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2));
        controller.enqueue(bytes.slice(2, 5));
        controller.enqueue(bytes.slice(5));
        controller.close();
      },
    });
    const result = await readStreamBounded(stream, bytes.byteLength);
    expect(result).toEqual({
      text: "天气晴朗",
      truncated: false,
      bytes: bytes.byteLength,
    });
  });

  test("attachProcessKiller clears SIGKILL escalation timer once exited", async () => {
    const signals: Array<string | number> = [];
    let resolveExit: ((code: number) => void) | undefined;
    const proc = {
      exitCode: null as number | null,
      exited: new Promise<number>((resolve) => {
        resolveExit = resolve;
      }),
      kill(signal?: number | string) {
        signals.push(signal ?? "SIGTERM");
        if (signal === undefined || signal === "SIGTERM") {
          proc.exitCode = 0;
          resolveExit?.(0);
        }
      },
    };
    const terminate = attachProcessKiller(proc, 30);
    terminate();
    await Promise.resolve();
    await Promise.resolve();
    await Bun.sleep(100);
    expect(signals).toEqual(["SIGTERM"]);
  });

  test("attachProcessKiller escalates SIGTERM to SIGKILL for a stubborn child", async () => {
    const proc = Bun.spawn(
      [
        "bun",
        "-e",
        'process.on("SIGTERM",()=>{}); console.log("ready"); setInterval(()=>{},1000);',
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    try {
      await reader.cancel();
    } catch {
      // Ignore cancel failures.
    }
    const start = Date.now();
    const terminate = attachProcessKiller(proc, 150);
    terminate();
    const code = await Promise.race([
      proc.exited,
      Bun.sleep(1500).then(() => {
        try {
          proc.kill(9);
        } catch {
          // Ignore kill failures.
        }
        return -999;
      }),
    ]);
    expect(Date.now() - start).toBeLessThan(1200);
    expect(code).not.toBe(0);
    expect(code).not.toBe(-999);
  }, 5_000);

  test("attachProcessKiller lets child exit promptly on SIGTERM", async () => {
    const proc = Bun.spawn(["bun", "-e", "setInterval(()=>{},1000);"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    await Bun.sleep(100);
    const start = Date.now();
    const terminate = attachProcessKiller(proc, 1000);
    terminate();
    const code = await Promise.race([
      proc.exited,
      Bun.sleep(1000).then(() => {
        try {
          proc.kill(9);
        } catch {
          // Ignore kill failures.
        }
        return -999;
      }),
    ]);
    expect(code).not.toBe(0);
    expect(code).not.toBe(-999);
    expect(Date.now() - start).toBeLessThan(700);
  }, 5_000);
});

// ---------------------------------------------------------------------------
// Opt-in live tool verification (RUN_LIVE_TOOLS=1; skipped offline by default)
// ---------------------------------------------------------------------------

const liveDescribe =
  process.env.RUN_LIVE_TOOLS === "1" ? describe : describe.skip;

liveDescribe("live tools (RUN_LIVE_TOOLS=1)", () => {
  test(
    "real Open-Meteo weather.forecast for Seattle",
    async () => {
      const tool = createWeatherTool();
      const result = (await tool.run(
        { city: "Seattle" },
        {
          signal: new AbortController().signal,
          id: "seattle",
          source: "weather.forecast",
        },
      )) as SingleCityWeather;
      expect(result.city).toBe("Seattle");
      expect(typeof result.temperatureC).toBe("number");
      expect(Number.isFinite(result.temperatureC)).toBe(true);
      expect(result.value).toBe(result.temperatureC);
      expect(result.unit).toBe("C");
      expect(typeof result.latitude).toBe("number");
      expect(typeof result.longitude).toBe("number");
      console.log(
        "live weather.forecast:",
        JSON.stringify({
          city: result.city,
          name: result.name,
          country: result.country,
          temperatureC: result.temperatureC,
          temperatureF: result.temperatureF,
          windKmh: result.windKmh,
          highC: result.highC,
          lowC: result.lowC,
        }),
      );
    },
    60_000,
  );

  test(
    "real TinyFish image.search for Eiffel Tower",
    async () => {
      const tool = createImageSearchTool();
      const result = (await tool.run(
        { query: "Eiffel Tower", count: 3 },
        {
          signal: new AbortController().signal,
          id: "eiffel",
          source: "image.search",
        },
      )) as ImageSearchResult;
      expect(result.src.startsWith("https://")).toBe(true);
      expect(result.url).toBe(result.src);
      expect(result.results.length).toBeGreaterThanOrEqual(1);
      expect(result.results.length).toBeLessThanOrEqual(3);
      for (const item of result.results) {
        expect(item.src.startsWith("https://")).toBe(true);
        expect(item.url).toBe(item.src);
      }
      console.log(
        "live image.search urls:",
        JSON.stringify(result.results.map((item) => item.src)),
      );
    },
    120_000,
  );
});

describe("weather geocoding cache (offline)", () => {
  test("repeated city geocode hits bounded cache and skips repeat geocode HTTP calls", async () => {
    let geoCalls = 0;
    let forecastCalls = 0;
    const fakeFetch = (async (url: unknown) => {
      const u = String(url);
      if (u.includes("geocoding-api.open-meteo.com")) {
        geoCalls += 1;
        return new Response(JSON.stringify({ results: [{ latitude: 47.6, longitude: -122.3, name: "Seattle", country: "United States" }] }));
      }
      forecastCalls += 1;
      return new Response(JSON.stringify({ current: { temperature_2m: 12.5, wind_speed_10m: 10 }, daily: { temperature_2m_max: [15], temperature_2m_min: [8] } }));
    }) as typeof fetch;

    const tool = createWeatherTool({ fetchImpl: fakeFetch });
    const ctx = { signal: new AbortController().signal, id: "w1", source: "weather.forecast" };
    const r1 = (await tool.run({ city: "Seattle" }, ctx)) as { temperatureC: number };
    const r2 = (await tool.run({ city: "seattle " }, ctx)) as { temperatureC: number };
    expect(r1.temperatureC).toBe(12.5);
    expect(r2.temperatureC).toBe(12.5);
    expect(geoCalls).toBe(1);
    expect(forecastCalls).toBe(2);
  });
});
