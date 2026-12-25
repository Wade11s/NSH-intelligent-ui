import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  MAX_FRAME_BYTES,
  MAX_HEADER_BYTES,
  MAX_MARKDOWN_CHARS,
  MAX_SPEC_CHARS,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
  McpStdioParser,
  handleMcpLine,
  handleMcpRequest,
  processMcpMessages,
  sliceProtocolSpec,
} from "./mcp.ts";

const SPEC_PATH = path.resolve(import.meta.dir, "..", "docs", "SPEC.md");
const MCP_PATH = path.resolve(import.meta.dir, "mcp.ts");

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function request(id: string | number, method: string, params?: unknown) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    ...(params !== undefined ? { params } : {}),
  };
}

function toolCallRequest(id: string | number, name: string, args?: unknown) {
  return request(id, "tools/call", {
    name,
    ...(args !== undefined ? { arguments: args } : {}),
  });
}

function expectToolPayload(response: unknown): Record<string, any> {
  expect(isRecord(response)).toBe(true);
  const record = response as Record<string, any>;
  expect(record.jsonrpc).toBe("2.0");
  expect(record.error).toBeUndefined();
  expect(isRecord(record.result)).toBe(true);
  const result = record.result as Record<string, any>;
  expect(Array.isArray(result.content)).toBe(true);
  expect(result.content[0].type).toBe("text");
  expect(isRecord(result.structuredContent)).toBe(true);
  if (result.isError === true) {
    expect(result.content[0].text).toStartWith("Error:");
  } else {
    // Text content is the pretty-printed JSON of structuredContent.
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
  }
  return result;
}

describe("MCP JSON-RPC handling", () => {
  test("initialize negotiates only supported protocol versions and reports capabilities", () => {
    const echoSupported = (protocolVersion: unknown) =>
      handleMcpRequest(
        request(1, "initialize", { protocolVersion }),
      ) as Record<string, any>;

    const v2024 = echoSupported("2024-11-05");
    expect(v2024.result.protocolVersion).toBe("2024-11-05");
    expect(v2024.result.capabilities).toEqual({ tools: { listChanged: false } });
    expect(v2024.result.serverInfo).toEqual({
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
    });
    expect(echoSupported("2025-06-18").result.protocolVersion).toBe(
      "2025-06-18",
    );
    expect(echoSupported("9999-99-99").result.protocolVersion).toBe(
      MCP_PROTOCOL_VERSION,
    );
    expect(echoSupported(123).result.protocolVersion).toBe(
      MCP_PROTOCOL_VERSION,
    );

    const fallback = handleMcpRequest(request(2, "initialize", {}));
    expect((fallback as Record<string, any>).result.protocolVersion).toBe(
      MCP_PROTOCOL_VERSION,
    );
    expect((fallback as Record<string, any>).result.serverInfo.name).toBe(
      "nsh-intelligent-ui",
    );
  });

  test("notifications produce no response and ping returns an empty object", () => {
    const notification = handleMcpRequest({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notification).toBeUndefined();

    // An invalid notification (missing jsonrpc) still returns -32600.
    expect(handleMcpRequest({ method: "notifications/initialized" })).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Invalid Request" },
    });

    const ping = handleMcpRequest(request(3, "ping"));
    expect((ping as Record<string, any>).result).toEqual({});
  });

  test("tools/list exposes the three static tools with strict JSON Schemas", () => {
    const response = handleMcpRequest(request(4, "tools/list"));
    const tools = (response as Record<string, any>).result.tools as Array<
      Record<string, any>
    >;
    expect(tools.map((tool) => tool.name)).toEqual([
      "get_protocol_spec",
      "check_answer",
      "render_preview",
    ]);
    expect(MCP_TOOLS.map((tool) => tool.name)).toEqual(
      tools.map((tool) => tool.name),
    );
    for (const tool of tools) {
      expect(typeof tool.description).toBe("string");
      expect(tool.description.length).toBeGreaterThan(10);
      expect(tool.inputSchema).toEqual(
        expect.objectContaining({ type: "object", additionalProperties: false }),
      );
    }
    const preview = tools.find((tool) => tool.name === "render_preview");
    expect(preview?.description).toContain("No pixels");
  });

  test("unknown method returns -32601 Method not found", () => {
    const response = handleMcpRequest(request(5, "does/not/exist"));
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 5,
      error: { code: -32601, message: "Method not found" },
    });
  });

  test("malformed JSON line returns a -32700 parse error without throwing", () => {
    const response = handleMcpLine("{not json");
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
  });

  test("invalid request shapes and ids return -32600 and never throw", () => {
    const invalid = (id: unknown = null) => ({
      jsonrpc: "2.0",
      id,
      error: { code: -32600, message: "Invalid Request" },
    });
    expect(handleMcpRequest(null)).toEqual(invalid());
    expect(handleMcpRequest([])).toEqual(invalid());
    expect(
      handleMcpRequest({ jsonrpc: "1.0", id: 1, method: "ping" }),
    ).toEqual(invalid(1));
    expect(handleMcpRequest({ id: 2, method: "ping" })).toEqual(invalid(2));
    expect(handleMcpRequest({ method: "ping" })).toEqual(invalid());
    for (const badId of [true, false, {}, []]) {
      expect(
        handleMcpRequest({ jsonrpc: "2.0", id: badId, method: "ping" }),
      ).toEqual(invalid());
    }

    // id 0, empty string and null are valid JSON-RPC ids.
    for (const validId of [0, "", null]) {
      const response = handleMcpRequest({
        jsonrpc: "2.0",
        id: validId,
        method: "ping",
      }) as Record<string, any>;
      expect(response.id).toBe(validId);
      expect(response.result).toEqual({});
    }
  });

  test("batch requests collect responses and skip notifications", () => {
    const response = handleMcpRequest([
      request(10, "ping"),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      request(11, "tools/list"),
    ]);
    expect(Array.isArray(response)).toBe(true);
    const list = response as Array<Record<string, any>>;
    expect(list.map((entry) => entry.id)).toEqual([10, 11]);
  });
});

describe("get_protocol_spec", () => {
  test("outline lists numbered sections from docs/SPEC.md", () => {
    const response = handleMcpRequest(
      toolCallRequest(20, "get_protocol_spec", {}),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.ok).toBe(true);
    expect(payload.section).toBe("outline");
    expect(payload.title).toContain("SPEC");
    const numbers = payload.sections.map((entry: any) => entry.number);
    expect(numbers).toContain("3.5");
    expect(numbers).toContain("3.5.1");
    expect(numbers).toContain("5");
    expect(numbers).toContain("7.4");
    expect(payload.sections.find((s: any) => s.number === "3.5").title).toBe(
      "Action language (IU-Action) and state binding",
    );
  });

  test("section slicing returns only the requested section and its subsections", () => {
    const response = handleMcpRequest(
      toolCallRequest(21, "get_protocol_spec", { section: "3.5" }),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.ok).toBe(true);
    expect(payload.section).toBe("3.5");
    expect(payload.markdown).toContain("Action language (IU-Action) and state binding");
    expect(payload.markdown).toContain("IU-Logic blocks");
    expect(payload.markdown).toContain("3.5.1");
    expect(payload.markdown).not.toContain("### 3.6 Data binding");

    const whole = handleMcpRequest(
      toolCallRequest(22, "get_protocol_spec", { section: "3" }),
    );
    const wholePayload = expectToolPayload(whole).structuredContent;
    expect(wholePayload.section).toBe("3");
    expect(wholePayload.markdown).toContain("### 3.5.1 IU-Logic blocks");
    expect(wholePayload.markdown).toContain("### 3.10 Versioning");
    expect(wholePayload.markdown).not.toContain("## 4. Security Model");

    const five = sliceProtocolSpec(
      readFileSync(SPEC_PATH, "utf8"),
      "5",
    );
    expect(five.ok).toBe(true);
    expect(five.markdown).toContain("### 5.0 Low-level primitives");
    expect(five.markdown).toContain("### 5.3 Data display");
    expect(five.markdown).not.toContain("## 6. Design");
  });

  test("unknown section returns available section titles without crashing", () => {
    const response = handleMcpRequest(
      toolCallRequest(23, "get_protocol_spec", { section: "99.9" }),
    );
    const result = expectToolPayload(response);
    expect(result.isError).toBeUndefined();
    const payload = result.structuredContent;
    expect(payload.ok).toBe(false);
    expect(payload.error).toContain('Unknown SPEC section "99.9"');
    expect(Array.isArray(payload.sections)).toBe(true);
    expect(payload.sections.some((entry: any) => entry.number === "3.5")).toBe(
      true,
    );
  });

  test("all returns the full spec bounded by MAX_SPEC_CHARS", () => {
    const spec = readFileSync(SPEC_PATH, "utf8");
    const response = handleMcpRequest(
      toolCallRequest(24, "get_protocol_spec", { section: "all" }),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.ok).toBe(true);
    expect(payload.section).toBe("all");
    expect(payload.markdown.length).toBe(Math.min(spec.length, MAX_SPEC_CHARS));
    expect(payload.truncated).toBe(spec.length > MAX_SPEC_CHARS);
  });

  test("bad argument type returns an isError tool result", () => {
    const response = handleMcpRequest(
      toolCallRequest(25, "get_protocol_spec", { section: 5 }),
    );
    const result = expectToolPayload(response);
    expect(result.isError).toBe(true);
    expect(result.structuredContent.ok).toBe(false);
    expect(result.content[0].text).toStartWith("Error:");
  });
});

describe("check_answer", () => {
  test("valid answer returns ok, diagnostics and plan summary", () => {
    const markdown = [
      '# Hello',
      '',
      '<Card title="Demo">',
      'Body with **markdown**.',
      '</Card>',
      '',
      '```logic',
      'function double(n) { return n * 2; }',
      '```',
    ].join("\n");
    const response = handleMcpRequest(
      toolCallRequest(30, "check_answer", { markdown }),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.ok).toBe(true);
    expect(payload.valid).toBe(true);
    expect(payload.planCount).toBe(1);
    expect(payload.plansSummary).toEqual([
      {
        key: expect.any(String),
        name: "Card",
        kind: "group",
        childrenAllowed: true,
        position: "block",
        hasSource: false,
      },
    ]);
    expect(payload.stats.logicFunctions).toBe(1);
    expect(Array.isArray(payload.diagnostics)).toBe(true);
  });

  test("invalid expression yields ok=false with E_EXPR_PARSE", () => {
    const markdown = '<Stat label="Broken" value={1 + } />';
    const response = handleMcpRequest(
      toolCallRequest(31, "check_answer", { markdown }),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.ok).toBe(false);
    expect(payload.valid).toBe(false);
    expect(
      payload.diagnostics.some((diagnostic: any) => diagnostic.code === "E_EXPR_PARSE"),
    ).toBe(true);
    expect(payload.stats.valid).toBe(false);
  });

  test("allowLogic=false skips logic block validation", () => {
    const markdown = "```logic\nfunction broken( {\n```";
    const enabled = handleMcpRequest(
      toolCallRequest(32, "check_answer", { markdown }),
    );
    expect(
      expectToolPayload(enabled).structuredContent.diagnostics.some(
        (diagnostic: any) => diagnostic.code === "E_LOGIC_PARSE",
      ),
    ).toBe(true);

    const disabled = handleMcpRequest(
      toolCallRequest(33, "check_answer", { markdown, allowLogic: false }),
    );
    const payload = expectToolPayload(disabled).structuredContent;
    expect(payload.ok).toBe(true);
    expect(payload.stats.logicBlocks).toBe(0);
  });

  test("oversized markdown and bad arguments return isError results", () => {
    const oversized = "a".repeat(MAX_MARKDOWN_CHARS + 1);
    const response = handleMcpRequest(
      toolCallRequest(34, "check_answer", { markdown: oversized }),
    );
    const result = expectToolPayload(response);
    expect(result.isError).toBe(true);
    expect(result.structuredContent.ok).toBe(false);
    expect(result.content[0].text).toContain("exceeds");

    const missing = handleMcpRequest(
      toolCallRequest(35, "check_answer", {}),
    );
    expect(expectToolPayload(missing).isError).toBe(true);

    const badFlag = handleMcpRequest(
      toolCallRequest(36, "check_answer", { markdown: "", allowLogic: "no" }),
    );
    expect(expectToolPayload(badFlag).isError).toBe(true);
  });

  test("unknown tool returns isError result and still matches request id", () => {
    const response = handleMcpRequest(
      toolCallRequest(37, "no_such_tool", {}),
    );
    expect((response as Record<string, any>).id).toBe(37);
    const result = expectToolPayload(response);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Unknown tool "no_such_tool"');
  });
});

describe("render_preview", () => {
  test("final mode normalizes tags to internal markers and lists plans", () => {
    const markdown = [
      'Intro **bold**.',
      '',
      '<Card title="Outer">',
      '',
      'Inside <Text size="lg">Hello</Text>',
      '',
      '</Card>',
      '',
      '<Slider bind="v" min={0} max={10} label="V" />',
    ].join("\n");
    const response = handleMcpRequest(
      toolCallRequest(40, "render_preview", { markdown }),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.ok).toBe(true);
    expect(payload.streaming).toBe(false);
    expect(payload.normalized).toContain("<IUIGroup");
    expect(payload.normalized).toContain("<IUINode");
    expect(payload.normalized).not.toContain("<Card");
    expect(payload.heldBack).toBe("");
    expect(payload.totalPlans).toBe(3);
    expect(payload.plans.map((plan: any) => plan.name)).toEqual([
      "Card",
      "Text",
      "Slider",
    ]);
    expect(payload.plans[0].kind).toBe("group");
    expect(payload.plans[0].childrenAllowed).toBe(true);
    expect(payload.plans[2].kind).toBe("leaf");
    expect(payload.note).toContain("no pixels");
    expect(Array.isArray(payload.diagnostics)).toBe(true);
    expect(typeof payload.stats.chars).toBe("number");
    expect(payload.finalCheck.valid).toBe(true);
    expect(payload.finalCheck.diagnostics).toEqual(payload.diagnostics);
  });

  test("streaming mode withholds an incomplete tag tail and reports ok without E_TAG_UNCLOSED", () => {
    const markdown = 'Hello\n\n<Slider label="Day" min={1}';
    const response = handleMcpRequest(
      toolCallRequest(41, "render_preview", { markdown, streaming: true }),
    );
    const payload = expectToolPayload(response).structuredContent;
    expect(payload.streaming).toBe(true);
    expect(payload.ok).toBe(true);
    expect(payload.valid).toBe(true);
    expect(payload.stats.valid).toBe(true);
    expect(payload.normalized).not.toContain("<Slider");
    expect(payload.heldBack).toBe('<Slider label="Day" min={1}');
    expect(payload.totalPlans).toBe(0);
    expect(
      payload.diagnostics.some(
        (diagnostic: any) => diagnostic.code === "E_TAG_UNCLOSED",
      ),
    ).toBe(false);
    // finalCheck still documents what a final-mode parse would report.
    expect(payload.finalCheck.valid).toBe(false);
    expect(
      payload.finalCheck.diagnostics.some(
        (diagnostic: any) => diagnostic.code === "E_TAG_UNCLOSED",
      ),
    ).toBe(true);
    expect(payload.finalCheck.stats.valid).toBe(false);
  });

  test("render_preview rejects invalid markdown arguments with isError", () => {
    const response = handleMcpRequest(
      toolCallRequest(42, "render_preview", { markdown: 123 }),
    );
    expect(expectToolPayload(response).isError).toBe(true);
  });
});

describe("stdio framing and transport", () => {
  test("parser handles newline-delimited and Content-Length frames across chunks", () => {
    const parser = new McpStdioParser();
    const body = JSON.stringify(request(1, "ping"));
    const frame = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
    const chunks = [frame.slice(0, 12), frame.slice(12), '\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n'];
    const messages: string[] = [];
    for (const chunk of chunks) messages.push(...parser.push(chunk));
    expect(messages).toHaveLength(2);
    expect(JSON.parse(messages[0])).toEqual(request(1, "ping"));
    expect(JSON.parse(messages[1])).toEqual(request(2, "ping"));
  });

  test("parser rejects malformed Content-Length and resyncs to following messages", () => {
    const responses: any[] = [];
    const io = {
      write: (text: string) => responses.push(JSON.parse(text)),
      writeError: () => {},
    };

    // '20junk' is not a valid Content-Length; only the header block is dropped
    // and the following newline-delimited ping still dispatches.
    const parser = new McpStdioParser();
    processMcpMessages(
      parser.push(
        'Content-Length: 20junk\r\n\r\n{"jsonrpc":"2.0","id":7,"method":"ping"}\n',
      ),
      io,
    );
    expect(responses.map((r) => r.id)).toEqual([null, 7]);
    expect(responses[0].error.code).toBe(-32700);
    expect(responses[1].result).toEqual({});
    expect(parser.bufferedBytes).toBe(0);

    // Huge Content-Length split across pushes: parse error once, bounded
    // buffer, then the next push dispatches normally.
    const hugeParser = new McpStdioParser();
    const hugeResponses: any[] = [];
    const hugeIo = {
      write: (text: string) => hugeResponses.push(JSON.parse(text)),
      writeError: () => {},
    };
    processMcpMessages(
      hugeParser.push("Content-Length: 999999999999999999999\r\n\r\n"),
      hugeIo,
    );
    expect(hugeResponses).toHaveLength(1);
    expect(hugeResponses[0].error.code).toBe(-32700);
    expect(hugeParser.bufferedBytes).toBe(0);
    processMcpMessages(
      hugeParser.push('{"jsonrpc":"2.0","id":8,"method":"ping"}\n'),
      hugeIo,
    );
    expect(hugeResponses).toHaveLength(2);
    expect(hugeResponses[1].id).toBe(8);
    expect(hugeResponses[1].result).toEqual({});

    // Valid syntax but above MAX_FRAME_BYTES is also rejected.
    const tooBig = new McpStdioParser();
    const tooBigResponses: any[] = [];
    processMcpMessages(
      tooBig.push(
        `Content-Length: ${MAX_FRAME_BYTES + 1}\r\n\r\n{"jsonrpc":"2.0","id":9,"method":"ping"}\n`,
      ),
      {
        write: (text: string) => tooBigResponses.push(JSON.parse(text)),
        writeError: () => {},
      },
    );
    expect(tooBigResponses.map((r) => r.id)).toEqual([null, 9]);
    expect(tooBigResponses[0].error.code).toBe(-32700);
    expect(tooBig.bufferedBytes).toBe(0);
  });

  test("parser caps oversized header blocks and recovers without wedging", () => {
    const giant = "Content-Length: " + "9".repeat(MAX_HEADER_BYTES + 1024);
    const pingLine = '{"jsonrpc":"2.0","id":11,"method":"ping"}';

    // Giant header line followed by a newline-delimited ping in the same push.
    const parser = new McpStdioParser();
    const responses: any[] = [];
    const io = {
      write: (text: string) => responses.push(JSON.parse(text)),
      writeError: () => {},
    };
    processMcpMessages(parser.push(`${giant}\n${pingLine}\n`), io);
    expect(responses.map((r) => r.id)).toEqual([null, 11]);
    expect(responses[0].error.code).toBe(-32700);
    expect(responses[1].result).toEqual({});
    expect(parser.bufferedBytes).toBe(0);

    // Giant header with no newline is dropped (bounded) and the parser recovers.
    const noNewline = new McpStdioParser();
    const noNewlineResponses: any[] = [];
    const noNewlineIo = {
      write: (text: string) => noNewlineResponses.push(JSON.parse(text)),
      writeError: () => {},
    };
    processMcpMessages(noNewline.push(giant), noNewlineIo);
    expect(noNewlineResponses).toHaveLength(1);
    expect(noNewlineResponses[0].error.code).toBe(-32700);
    expect(noNewline.bufferedBytes).toBe(0);
    processMcpMessages(noNewline.push(`${pingLine}\n`), noNewlineIo);
    expect(noNewlineResponses).toHaveLength(2);
    expect(noNewlineResponses[1].id).toBe(11);
    expect(noNewlineResponses[1].result).toEqual({});
  });

  test("parser frames Content-Length bodies by UTF-8 bytes across split chunks", () => {
    const markdown = '<Card title="中文标题">你好，世界 🌍</Card>';
    const body = JSON.stringify(
      toolCallRequest(12, "check_answer", { markdown }),
    );
    const bodyBytes = Buffer.byteLength(body, "utf8");
    expect(bodyBytes).toBeGreaterThan(body.length);

    const frame = Buffer.from(
      `Content-Length: ${bodyBytes}\r\n\r\n${body}`,
      "utf8",
    );
    const parser = new McpStdioParser();
    const messages: string[] = [];
    // Feed tiny chunks so multi-byte UTF-8 sequences and headers split.
    for (let i = 0; i < frame.length; i += 5) {
      messages.push(...parser.push(frame.subarray(i, Math.min(i + 5, frame.length))));
    }
    expect(messages).toEqual([body]);
    expect(parser.bufferedBytes).toBe(0);

    const responses: any[] = [];
    processMcpMessages(messages, {
      write: (text: string) => responses.push(JSON.parse(text)),
      writeError: () => {},
    });
    expect(responses).toHaveLength(1);
    expect(responses[0].id).toBe(12);
    expect(responses[0].result.structuredContent.ok).toBe(true);
  });

  test("processMcpMessages writes only JSON lines and routes errors to stderr", () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    processMcpMessages(
      ['{"jsonrpc":"2.0","id":1,"method":"ping"}', "{broken"],
      {
        write: (text) => stdout.push(text),
        writeError: (text) => stderr.push(text),
      },
    );
    expect(stderr).toEqual([]);
    expect(stdout).toHaveLength(2);
    for (const line of stdout) {
      expect(line.endsWith("\n")).toBe(true);
      expect(line.trimEnd().includes("\n")).toBe(false);
      const parsed = JSON.parse(line);
      expect(parsed.jsonrpc).toBe("2.0");
    }
  });

  test("subprocess round-trip over stdio stays JSON-RPC-clean and exits 0 on EOF", async () => {
    const proc = Bun.spawn([process.execPath, MCP_PATH], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const stdoutPromise = new Response(proc.stdout).text();
      const stderrPromise = new Response(proc.stderr).text();

      const initializeBody = JSON.stringify(
        request(1, "initialize", { protocolVersion: "2025-06-18" }),
      );
      const framedInit = `Content-Length: ${Buffer.byteLength(initializeBody, "utf8")}\r\n\r\n${initializeBody}`;
      const markdown = '<Card title="Hi"><Stat label="N" value={2 + 2} /></Card>';
      const lines = [
        framedInit,
        JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
        JSON.stringify(request(2, "ping")),
        JSON.stringify(request(3, "tools/list")),
        JSON.stringify(
          toolCallRequest(4, "check_answer", { markdown }),
        ),
        JSON.stringify(
          toolCallRequest(5, "check_answer", { markdown: "<Stat label=\"X\" value={1 + } />" }),
        ),
        JSON.stringify(
          toolCallRequest(6, "render_preview", { markdown }),
        ),
        "{not valid json",
        JSON.stringify(
          toolCallRequest(7, "get_protocol_spec", { section: "3.5" }),
        ),
        JSON.stringify(toolCallRequest(8, "missing_tool", {})),
      ];
      proc.stdin.write(`${lines.join("\n")}\n`);
      await proc.stdin.flush();
      proc.stdin.end();

      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("mcp subprocess timed out")),
          15_000,
        );
      });
      const exitCode = await Promise.race([proc.exited, timeout]);
      const stdout = await stdoutPromise;
      const stderr = await stderrPromise;

      expect(exitCode).toBe(0);
      const outLines = stdout
        .split("\n")
        .filter((line) => line.trim().length > 0);
      // Every stdout line must be valid JSON-RPC (no debug logs on stdout).
      const responses = outLines.map((line) => JSON.parse(line));
      for (const response of responses) {
        expect(response.jsonrpc).toBe("2.0");
      }
      // No error-level stderr output during normal requests.
      expect(stderr).toBe("");

      const byId = new Map<string, any>();
      for (const response of responses) {
        const key = response.id === null ? "null" : String(response.id);
        byId.set(key, response);
      }
      expect(responses).toHaveLength(9);
      expect(byId.get("1").result.serverInfo.name).toBe("nsh-intelligent-ui");
      expect(byId.get("1").result.protocolVersion).toBe("2025-06-18");
      expect(byId.get("2").result).toEqual({});
      expect(byId.get("3").result.tools).toHaveLength(3);
      expect(byId.get("4").result.structuredContent.ok).toBe(true);
      expect(byId.get("5").result.structuredContent.ok).toBe(false);
      expect(byId.get("6").result.structuredContent.normalized).toContain(
        "<IUIGroup",
      );
      expect(byId.get("null").error.code).toBe(-32700);
      expect(byId.get("7").result.structuredContent.markdown).toContain(
        "IU-Logic blocks",
      );
      expect(byId.get("8").result.isError).toBe(true);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (proc.exitCode === null) {
        proc.kill();
        await proc.exited.catch(() => undefined);
      }
    }
  });
});
