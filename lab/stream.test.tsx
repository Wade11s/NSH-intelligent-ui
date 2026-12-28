import { expect, test } from "nsh/test";
import { TextView } from "nsh/base";
import {
  checkAnswer,
  clearActionCache,
  clearExpressionCache,
  createRegistry,
  createStreamLexer,
  defineComponentSpec,
  E_ANSWER_TOO_LARGE,
  E_EXPR_PARSE,
  E_TAG_MALFORMED,
  E_TAG_UNCLOSED,
  lexStream,
  W_DUPLICATE_ID,
  W_INVALID_ACTION,
  W_PROP_REQUIRED,
  W_PROP_TYPE,
  W_RESERVED_NAME,
  W_SOURCE_NO_ID,
  W_SPREAD_UNSUPPORTED,
  W_TAG_MISMATCH,
  W_UNKNOWN_COMPONENT,
  W_UNKNOWN_PROP,
  type AttrPlan,
  type NodePlan,
  type StreamLexerSnapshot,
} from "nsh-intelligent-ui";

const sliderSpec = defineComponentSpec({
  name: "Slider",
  summary: "Numeric slider",
  props: {
    bind: { type: "string" },
    value: { type: "number" },
    initial: { type: "number", default: 0 },
    min: { type: "number", default: 0 },
    max: { type: "number", default: 100 },
    label: { type: "string", required: true },
    disabled: { type: "boolean" },
    tone: { type: "enum", enum: ["default", "muted"], default: "default" },
  },
  events: { onChange: {} },
  children: "none",
  binding: true,
});

const cardSpec = defineComponentSpec({
  name: "Card",
  summary: "Container card",
  props: {
    title: { type: "string" },
    tone: { type: "enum", enum: ["default", "muted"], default: "default" },
  },
  children: "blocks",
});

const buttonSpec = defineComponentSpec({
  name: "Button",
  summary: "Button",
  props: {
    label: { type: "string", required: true },
    disabled: { type: "boolean" },
  },
  events: { onPress: {} },
  children: "none",
});

const statSpec = defineComponentSpec({
  name: "Stat",
  summary: "Stat display",
  props: {
    label: { type: "string", required: true },
    value: { type: "json" },
  },
  children: "none",
  source: true,
});

const specs = [sliderSpec, cardSpec, buttonSpec, statSpec];

function planSummary(plan: NodePlan): Record<string, unknown> {
  const attrs: Record<string, unknown> = {};
  for (const name of Object.keys(plan.attrs)) {
    const attr: AttrPlan = plan.attrs[name];
    attrs[name] = {
      kind: attr.kind,
      value: attr.value,
      hasAst: attr.ast !== undefined,
      astJson: attr.ast !== undefined ? JSON.stringify(attr.ast) : undefined,
      hasAction: attr.action !== undefined,
      actionJson:
        attr.action !== undefined ? JSON.stringify(attr.action.ast) : undefined,
      raw: attr.raw,
      diagnostics: (attr.diagnostics ?? []).map((d) => d.code),
    };
  }
  return {
    key: plan.key,
    name: plan.name,
    kind: plan.kind,
    attrs,
    childrenAllowed: plan.childrenAllowed,
    position: plan.position,
    source:
      plan.source !== undefined
        ? {
            name: plan.source.name,
            hasId: plan.source.hasId,
            argsJson:
              plan.source.args !== undefined
                ? JSON.stringify(plan.source.args)
                : undefined,
            argsRaw: plan.source.argsRaw,
          }
        : undefined,
    initial: plan.initial,
    diagnostics: plan.diagnostics.map((d) => ({
      code: d.code,
      message: d.message,
      key: d.key,
      attr: d.attr,
    })),
  };
}

function snapshotSummary(snapshot: StreamLexerSnapshot): Record<string, unknown> {
  const plans: Record<string, unknown> = {};
  for (const [key, plan] of snapshot.plans) {
    plans[key] = planSummary(plan);
  }
  return {
    normalized: snapshot.normalized,
    plans,
    diagnostics: snapshot.diagnostics.map((d) => ({
      code: d.code,
      message: d.message,
      key: d.key,
      attr: d.attr,
    })),
    streaming: snapshot.streaming,
    heldBack: snapshot.heldBack,
    truncated: snapshot.truncated,
  };
}

function hasDiagnostic(snapshot: StreamLexerSnapshot, code: string): boolean {
  return snapshot.diagnostics.some((d) => d.code === code);
}

test("rewrites leaf and container tags into markers with NodePlans", () => {
  const snapshot = lexStream(
    `# Weather\n\n<Slider bind="day" min={1} max={365} initial={172} label="Day of year" onChange={(v) => set('day', v)} />\n\n<Card id="main" title="Details">Hello</Card>`,
    { specs, streaming: false },
  );
  expect(snapshot.diagnostics).toEqual([]);
  expect(snapshot.normalized).toBe(
    `# Weather\n\n<IUINode key="n1"/>\n\n<IUIGroup key="main">Hello</IUIGroup>`,
  );
  expect(snapshot.plans.size).toBe(2);

  const slider = snapshot.plans.get("n1");
  expect(slider).toBeDefined();
  if (slider === undefined) return;
  expect(slider.name).toBe("Slider");
  expect(slider.kind).toBe("leaf");
  expect(slider.childrenAllowed).toBe(false);
  expect(slider.position).toBe("block");
  expect(slider.initial).toBe(172);
  expect(slider.diagnostics).toEqual([]);

  expect(slider.attrs.bind.kind).toBe("literal");
  expect(slider.attrs.bind.value).toBe("day");
  expect(slider.attrs.label.kind).toBe("literal");
  expect(slider.attrs.label.value).toBe("Day of year");
  expect(slider.attrs.min.kind).toBe("expr");
  expect(slider.attrs.min.ast?.kind).toBe("literal");
  expect(slider.attrs.min.raw).toBe("1");
  expect(slider.attrs.initial.kind).toBe("expr");
  expect(slider.attrs.initial.ast?.kind).toBe("literal");
  expect(slider.attrs.onChange.kind).toBe("expr");
  expect(slider.attrs.onChange.action?.kind).toBe("action");
  expect(slider.attrs.onChange.action?.ast.kind).toBe("set");
  expect(slider.attrs.onChange.action?.valueParam).toBe("v");

  const card = snapshot.plans.get("main");
  expect(card).toBeDefined();
  if (card === undefined) return;
  expect(card.name).toBe("Card");
  expect(card.kind).toBe("group");
  expect(card.childrenAllowed).toBe(true);
  expect(card.attrs.title.value).toBe("Details");
});

test("parses boolean shorthand, nested expressions, and string escapes", () => {
  const snapshot = lexStream(
    `<Slider label="a \\"quoted\\" value" disabled min={Math.max(1, ({ a: 2 }).a)} onChange={set('x', 3)} />`,
    { specs, streaming: false },
  );
  expect(snapshot.diagnostics).toEqual([]);
  const plan = snapshot.plans.get("n1");
  expect(plan?.attrs.disabled.kind).toBe("bool");
  expect(plan?.attrs.disabled.value).toBe(true);
  expect(plan?.attrs.label.value).toBe('a "quoted" value');
  expect(plan?.attrs.min.kind).toBe("expr");
  expect(plan?.attrs.min.ast?.kind).toBe("call");
  expect(plan?.attrs.onChange.action?.ast.kind).toBe("set");
});

test("reports unknown, reserved, spread, prop, and duplicate-id diagnostics", () => {
  const snapshot = lexStream(
    [
      `<Mystery label="x" class="h-screen" style="color:red" />`,
      `<IUINode key="spoof" />`,
      `<Slider label="dup" id="dup" {...props} />`,
      `<Slider label="dup" id="dup" min="1" unknownProp={1} />`,
      `<Card id="bad id" title="x"></Card>`,
      `<Stat label="Weather" source="weather" args={{ city: 'Seattle' }} />`,
    ].join("\n"),
    { specs, streaming: false },
  );
  expect(hasDiagnostic(snapshot, W_UNKNOWN_COMPONENT)).toBe(true);
  expect(hasDiagnostic(snapshot, W_RESERVED_NAME)).toBe(true);
  expect(hasDiagnostic(snapshot, W_SPREAD_UNSUPPORTED)).toBe(true);
  expect(hasDiagnostic(snapshot, W_DUPLICATE_ID)).toBe(true);
  expect(hasDiagnostic(snapshot, W_PROP_TYPE)).toBe(true);
  expect(hasDiagnostic(snapshot, W_UNKNOWN_PROP)).toBe(true);
  expect(hasDiagnostic(snapshot, W_SOURCE_NO_ID)).toBe(true);

  const missingRequired = lexStream(`<Slider min={1} />`, {
    specs,
    streaming: false,
  });
  expect(hasDiagnostic(missingRequired, W_PROP_REQUIRED)).toBe(true);
  expect(missingRequired.plans.get("n1")?.diagnostics[0].code).toBe(
    W_PROP_REQUIRED,
  );

  // Unknown/reserved tags are still rewritten to markers (never raw HTML).
  const mystery = snapshot.plans.get("n1");
  expect(mystery?.name).toBe("Mystery");
  expect(mystery?.attrs.class).toBeUndefined();
  expect(mystery?.attrs.style).toBeUndefined();
  const reserved = snapshot.plans.get("n2");
  expect(reserved?.name).toBe("IUINode");
  expect(snapshot.normalized).toContain(`<IUINode key="n1"/>`);
  expect(snapshot.normalized).toContain(`<IUINode key="n2"/>`);

  // Duplicate id keeps first and suffixes the second.
  const first = snapshot.plans.get("dup");
  const second = snapshot.plans.get("dup-2");
  expect(first?.attrs.label.value).toBe("dup");
  expect(second?.attrs.label.value).toBe("dup");
  expect(second?.attrs.min).toBeUndefined();
  expect(second?.attrs.unknownProp).toBeUndefined();

  // Invalid id falls back to generated key without throwing.
  const generated = snapshot.plans.get("n3");
  expect(generated?.name).toBe("Card");

  // Source without a valid explicit id records W_SOURCE_NO_ID; with id it compiles args.
  const stat = snapshot.plans.get("n4");
  expect(stat?.source?.name).toBe("weather");
  expect(stat?.source?.hasId).toBe(false);
  expect(stat?.source?.args?.kind).toBe("object");

  const withId = lexStream(
    `<Stat id="weather" label="W" source="weather" args={{ city: 'Seattle' }} />`,
    { specs, streaming: false },
  );
  expect(withId.diagnostics).toEqual([]);
  const weather = withId.plans.get("weather");
  expect(weather?.source?.name).toBe("weather");
  expect(weather?.source?.hasId).toBe(true);
  expect(weather?.source?.argsRaw).toBe("{ city: 'Seattle' }");
});

test("expression/action parse failures fall back to defaults with diagnostics", () => {
  const snapshot = lexStream(
    `<Slider label="x" min={1 +} onChange={() => } />`,
    { specs, streaming: false },
  );
  expect(hasDiagnostic(snapshot, E_EXPR_PARSE)).toBe(true);
  expect(hasDiagnostic(snapshot, W_INVALID_ACTION)).toBe(true);
  const plan = snapshot.plans.get("n1");
  expect(plan?.attrs.min.kind).toBe("expr");
  expect(plan?.attrs.min.ast).toBeUndefined();
  expect(plan?.attrs.min.value).toBe(0);
  expect(plan?.attrs.min.diagnostics?.[0].code).toBe(E_EXPR_PARSE);
  expect(plan?.attrs.onChange.action).toBeUndefined();
  expect(plan?.attrs.onChange.diagnostics?.[0].code).toBe(W_INVALID_ACTION);
  expect(plan?.diagnostics.length).toBe(2);
});

test("mismatched and stray closing tags are dropped with W_TAG_MISMATCH", () => {
  const snapshot = lexStream(
    `<Card title="a"><Card title="b">x</Card></Card></Card>`,
    { specs, streaming: false },
  );
  expect(snapshot.normalized).toBe(
    `<IUIGroup key="n1"><IUIGroup key="n2">x</IUIGroup></IUIGroup>`,
  );
  expect(
    snapshot.diagnostics.filter((d) => d.code === W_TAG_MISMATCH).length,
  ).toBe(1);
  expect(snapshot.plans.size).toBe(2);

  const mismatch = lexStream(`<Card>hi</Button>`, { specs, streaming: false });
  expect(hasDiagnostic(mismatch, W_TAG_MISMATCH)).toBe(true);
  expect(mismatch.normalized).toBe(`<IUIGroup key="n1">hi</IUIGroup>`);
});

test("code blocks, inline code, and math are preserved untouched", () => {
  const doc = [
    "`<Slider label=\"inline\"/>`",
    "",
    "$<Slider label=\"math\"/>$",
    "",
    "$$<Slider label=\"display\"/>$$",
    "",
    "```tsx",
    `<Slider label="fence"/>`,
    "```",
    "",
    "~~~md",
    `<Slider label="tilde"/>`,
    "~~~",
    "",
    `<Slider label="real"/>`,
  ].join("\n");
  const snapshot = lexStream(doc, { specs, streaming: false });
  expect(snapshot.diagnostics).toEqual([]);
  expect(snapshot.plans.size).toBe(1);
  expect(snapshot.plans.get("n1")?.attrs.label.value).toBe("real");
  expect(snapshot.normalized).toContain("`<Slider label=\"inline\"/>`");
  expect(snapshot.normalized).toContain("$<Slider label=\"math\"/>$");
  expect(snapshot.normalized).toContain("$$<Slider label=\"display\"/>$$");
  expect(snapshot.normalized).toContain("```tsx\n<Slider label=\"fence\"/>\n```");
  expect(snapshot.normalized).toContain("~~~md\n<Slider label=\"tilde\"/>\n~~~");
  expect(snapshot.normalized).toContain(`<IUINode key="n1"/>`);
  expect(snapshot.normalized.match(/<Slider/g)?.length).toBe(5);
});

test("streaming holds back incomplete tag tails and virtually closes groups", () => {
  const lexer = createStreamLexer({ specs, streaming: true });
  let snapshot = lexer.push("<Sl");
  expect(snapshot.normalized).toBe("");
  expect(snapshot.heldBack).toBe("<Sl");
  expect(snapshot.plans.size).toBe(0);

  snapshot = lexer.push(`ider label="x" onChange={st`);
  expect(snapshot.normalized).toBe("");
  expect(snapshot.heldBack).toBe(`<Slider label="x" onChange={st`);
  expect(snapshot.plans.size).toBe(0);

  snapshot = lexer.push("ate.day}");
  expect(snapshot.normalized).toBe("");
  expect(snapshot.heldBack).toBe(`<Slider label="x" onChange={state.day}`);
  expect(snapshot.diagnostics).toEqual([]);

  snapshot = lexer.push(" />");
  expect(snapshot.heldBack).toBe("");
  expect(snapshot.normalized).toBe(`<IUINode key="n1"/>`);
  expect(snapshot.plans.size).toBe(1);

  // Open container: synthetic closer while streaming, replaced by the real one.
  snapshot = lexer.push(`\n<Card title="t">Hello`);
  expect(snapshot.normalized).toBe(
    `<IUINode key="n1"/>\n<IUIGroup key="n2">Hello</IUIGroup>`,
  );
  snapshot = lexer.push("\nmore");
  expect(snapshot.normalized).toBe(
    `<IUINode key="n1"/>\n<IUIGroup key="n2">Hello\nmore</IUIGroup>`,
  );
  snapshot = lexer.push("</Card>");
  expect(snapshot.normalized).toBe(
    `<IUINode key="n1"/>\n<IUIGroup key="n2">Hello\nmore</IUIGroup>`,
  );
  expect(snapshot.normalized.match(/<\/IUIGroup>/g)?.length).toBe(1);
  expect(snapshot.plans.size).toBe(2);

  // Nested partial tag inside an open container is withheld; container still closes.
  const nested = createStreamLexer({ specs, streaming: true });
  const partial = nested.push("<Card>hi<Sl");
  expect(partial.normalized).toBe(`<IUIGroup key="n1">hi</IUIGroup>`);
  expect(partial.heldBack).toBe("<Sl");
});

test("final state turns incomplete trailing tags into plain text with diagnostics", () => {
  const lexer = createStreamLexer({ specs, streaming: true });
  const partial = lexer.push(`<Slider label="x"`);
  expect(partial.normalized).toBe("");
  expect(partial.heldBack).toBe(`<Slider label="x"`);
  expect(partial.diagnostics).toEqual([]);

  const final = lexer.finalize();
  expect(final.streaming).toBe(false);
  expect(final.heldBack).toBe("");
  expect(final.normalized).toBe(`<Slider label="x"`);
  expect(final.plans.size).toBe(0);
  expect(final.diagnostics.map((d) => d.code)).toContain(E_TAG_UNCLOSED);

  const unclosedQuote = lexStream(`<Slider label="x>`, {
    specs,
    streaming: false,
  });
  expect(unclosedQuote.normalized).toBe(`<Slider label="x>`);
  expect(hasDiagnostic(unclosedQuote, E_TAG_UNCLOSED)).toBe(true);

  const malformed = lexStream(`<Slider min=1/>`, { specs, streaming: false });
  expect(malformed.normalized).toBe(`<Slider min=1/>`);
  expect(hasDiagnostic(malformed, E_TAG_MALFORMED)).toBe(true);
  expect(malformed.plans.size).toBe(0);

  const unclosedContainer = lexStream(`<Card>hi`, {
    specs,
    streaming: false,
  });
  expect(unclosedContainer.normalized).toBe(
    `<IUIGroup key="n1">hi</IUIGroup>`,
  );
  expect(hasDiagnostic(unclosedContainer, E_TAG_UNCLOSED)).toBe(true);
  expect(unclosedContainer.plans.size).toBe(1);
});

test("synthetic virtual closure separates block close tags from body text", () => {
  const unclosed = lexStream(
    `<Card title="Open">\n\nBody without closing tag.`,
    { specs, streaming: false },
  );
  expect(unclosed.normalized).toBe(
    `<IUIGroup key="n1">\n\nBody without closing tag.\n\n</IUIGroup>`,
  );
  const doc = TextView.parse(unclosed.normalized, { mdx: true });
  const json = JSON.stringify(doc);
  expect(json).not.toContain("<IUIGroup");
  expect(json).not.toContain("</IUIGroup>");
  expect(json).toContain(`"name":"IUIGroup"`);
  expect(json).toContain("Body without closing tag.");

  // Streaming virtual closure while the group is still open must also start
  // its synthetic close tag on a fresh block.
  const lexer = createStreamLexer({ specs, streaming: true });
  const partial = lexer.push(
    `<Card title="Open">\n\nBody without closing tag.`,
  );
  expect(partial.normalized).toBe(
    `<IUIGroup key="n1">\n\nBody without closing tag.\n\n</IUIGroup>`,
  );
  const partialJson = JSON.stringify(
    TextView.parse(partial.normalized, { mdx: true }),
  );
  expect(partialJson).not.toContain("<IUIGroup");
  expect(partialJson).not.toContain("</IUIGroup>");
  expect(partialJson).toContain(`"name":"IUIGroup"`);

  // Inline open/content groups keep direct inline closing so TextView still
  // parses them as inline custom nodes rather than literal marker text.
  const inline = lexStream(`<Card>hi`, { specs, streaming: false });
  expect(inline.normalized).toBe(`<IUIGroup key="n1">hi</IUIGroup>`);
  const inlineJson = JSON.stringify(
    TextView.parse(inline.normalized, { mdx: true }),
  );
  expect(inlineJson).not.toContain("<IUIGroup");
  expect(inlineJson).not.toContain("</IUIGroup>");
  expect(inlineJson).toContain(`"name":"IUIGroup"`);
});

test("split invariance across every character position and random splits", () => {
  const docs: string[] = [
    `Plain text with <Slider label="Day" min={1} max={31} /> done.`,
    `<Card title="A">Hello **world**</Card>`,
    "```tsx\n<Slider label=\"code\"/>\n```\n<Slider label=\"real\"/>",
    "Use `<Slider/>` and $<Slider/>$ plus $$<Slider/>$$ then <Slider label='ok'/>",
    `<Slider label="a > b" min={{ a: 1 }.a} max={Math.max(2, 3)} disabled />`,
    `<Mystery label="x" /><Card><Row /></Card>`,
    `<Slider min=1/> after`,
    `<Card id="a">1</Card><Card id="a">2</Card>`,
    `<Stat id="w" label="Weather" source="weather" args={{ city: 'Paris' }} />`,
    `<Card>unclosed <Slider label="x"/>`,
    `<Card title="m">mix</Card></Row><Slider label="tail"`,
    `Total: {state.total} <Stat label="Total" value={state.total} />`,
    `Escaped \\<Slider/> and {state.x + 1} and {set('a', 1)}`,
    "`unclosed <Slider/> and $unclosed <Slider/> and $$<Slider/>",
  ];
  expect(docs.length).toBeGreaterThanOrEqual(10);

  for (const doc of docs) {
    const oneShot = lexStream(doc, { specs, streaming: false });
    for (let split = 0; split <= doc.length; split += 1) {
      const lexer = createStreamLexer({ specs, streaming: true });
      lexer.push(doc.slice(0, split));
      lexer.push(doc.slice(split));
      const incremental = lexer.finalize();
      expect(snapshotSummary(incremental)).toEqual(snapshotSummary(oneShot));
    }

    // Deterministic pseudo-random multi-chunk splits.
    let seed = doc.length * 2654435761;
    for (let round = 0; round < 5; round += 1) {
      const lexer = createStreamLexer({ specs, streaming: true });
      let offset = 0;
      while (offset < doc.length) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const step = 1 + (seed % 9);
        lexer.push(doc.slice(offset, offset + step));
        offset += step;
      }
      const incremental = lexer.finalize();
      expect(snapshotSummary(incremental)).toEqual(snapshotSummary(oneShot));
    }
  }
});

test("size and node budgets stop parsing further with E_ANSWER_TOO_LARGE", () => {
  const long = `<Slider label="x" />` + " ".repeat(50) + `<Slider label="y" />`;
  const limited = lexStream(long, {
    specs,
    streaming: false,
    maxAnswerChars: 30,
  });
  expect(limited.truncated).toBe(true);
  expect(hasDiagnostic(limited, E_ANSWER_TOO_LARGE)).toBe(true);
  expect(limited.plans.size).toBe(1);
  expect(limited.normalized.trim()).toBe(`<IUINode key="n1"/>`);
  expect(limited.normalized).not.toContain("<Slider");

  const many =
    `<Slider label="1"/><Slider label="2"/><Slider label="3"/> tail **text**`;
  const nodeLimited = lexStream(many, { specs, streaming: false, maxNodes: 2 });
  expect(nodeLimited.truncated).toBe(true);
  expect(hasDiagnostic(nodeLimited, E_ANSWER_TOO_LARGE)).toBe(true);
  expect(nodeLimited.plans.size).toBe(2);
  expect(nodeLimited.normalized).toBe(
    `<IUINode key="n1"/><IUINode key="n2"/><Slider label="3"/> tail **text**`,
  );
  expect(nodeLimited.normalized).not.toContain("IUINode key=\"n3\"");

  // maxAnswerChars truncating mid-tag at finalization keeps the truncated text
  // as plain text (never swallowed) with both budget and unclosed-tag diagnostics.
  const cutDoc = `<Slider label="abcdefghij" />`;
  const cut = lexStream(cutDoc, {
    specs,
    streaming: false,
    maxAnswerChars: 15,
  });
  expect(cut.truncated).toBe(true);
  expect(cut.plans.size).toBe(0);
  expect(cut.normalized).toBe(`<Slider label="`);
  expect(hasDiagnostic(cut, E_ANSWER_TOO_LARGE)).toBe(true);
  expect(hasDiagnostic(cut, E_TAG_UNCLOSED)).toBe(true);

  const cutLexer = createStreamLexer({
    specs,
    streaming: true,
    maxAnswerChars: 15,
  });
  const cutStream = cutLexer.setRaw(cutDoc);
  expect(cutStream.normalized).toBe("");
  expect(cutStream.heldBack).toBe(`<Slider label="`);
  expect(hasDiagnostic(cutStream, E_ANSWER_TOO_LARGE)).toBe(true);
  const cutFinal = cutLexer.finalize();
  expect(cutFinal.normalized).toBe(`<Slider label="`);
  expect(cutFinal.plans.size).toBe(0);
});

test("tag-like lowercase/hyphenated tags are MDX-inert literal text while autolinks stay links", () => {
  const inputs = [
    `<div/>`,
    `<script src="https://evil.example/a.js"/>`,
    `<custom-tag/>`,
    `<Foo-Bar/>`,
  ];
  for (const src of inputs) {
    const snap = lexStream(src, { specs, streaming: false });
    const doc = TextView.parse(snap.normalized, { mdx: true });
    const json = JSON.stringify(doc);
    expect(json).not.toContain(`"type":"custom"`);
    expect(json).not.toContain(`"name":"script"`);
    expect(json).not.toContain(`"name":"div"`);
    expect(snap.diagnostics.length).toBeGreaterThan(0);
  }

  for (const autolink of [`<https://example.com/page>`, `<https://a.test>`, `a < b`]) {
    const snap = lexStream(autolink, { specs, streaming: false });
    expect(snap.normalized).toBe(autolink);
    expect(snap.diagnostics).toEqual([]);
  }
  const uriDoc = TextView.parse(lexStream(`<https://example.com/page>`, { specs, streaming: false }).normalized, { mdx: true });
  expect(JSON.stringify(uriDoc)).toContain("example.com");
});

test("per-node diagnostics are capped at maxDiagnostics and retained raw buffer is bounded", () => {
  const tag = `<Card ${Array.from({ length: 3000 }, (_, i) => `u${i}="v"`).join(" ")} />`;
  const snap = lexStream(tag, { specs, streaming: false, maxDiagnostics: 100 });
  expect(snap.diagnostics.length).toBeLessThanOrEqual(100);
  expect(snap.plans.get("n1")?.diagnostics.length).toBeLessThanOrEqual(100);
  expect(hasDiagnostic(snap, "W_DIAGNOSTIC_LIMIT")).toBe(true);

  const lx = createStreamLexer({ specs, streaming: true, maxAnswerChars: 1000 });
  const start = performance.now();
  for (let i = 0; i < 5000; i++) lx.push("abcde");
  const elapsed = performance.now() - start;
  const finalSnap = lx.snapshot();
  expect(lx.raw.length).toBeLessThanOrEqual(1000);
  expect(finalSnap.truncated).toBe(true);
  expect(finalSnap.diagnostics.filter((d) => d.code === E_ANSWER_TOO_LARGE)).toHaveLength(1);
  expect(finalSnap.plans.size).toBe(0);
  // Generous non-flaky wall-time bound (observed ~350 ms in hardened QuickJS).
  expect(elapsed).toBeLessThan(5000);

  lx.setRaw("short text");
  expect(lx.raw).toBe("short text");
  expect(lx.snapshot().truncated).toBe(false);
  lx.reset();
  expect(lx.raw).toBe("");
  console.log("StreamLexer 25k 5-char push cycles ms:", Math.round(elapsed));

  // Returned checkAnswer plans also share the public maxDiagnostics cap.
  const checked = checkAnswer(tag);
  expect(checked.diagnostics.length).toBeLessThanOrEqual(100);
  expect(checked.plans[0].diagnostics.length).toBeLessThanOrEqual(100);
});

test("autolink detection has linear bounded cost on many tag-like '<' prefixes", async () => {
  const hostile = "<a ".repeat(26666); // ~80k chars, many '<a ' and no '>'
  const t0 = performance.now();
  const snap = lexStream(hostile, { specs, streaming: false });
  const singleMs = performance.now() - t0;
  expect(snap.truncated).toBe(false);
  expect(snap.plans.size).toBe(0);
  // Wide ~30x headroom over local ~48ms (and native 2s watchdog also guards):
  // avoids flakiness on slower shared CI runners while catching O(n^2) scans.
  expect(singleMs).toBeLessThan(1500);

  const lx = createStreamLexer({ specs, streaming: true });
  for (let batch = 0; batch < 24; batch++) {
    const b0 = performance.now();
    for (let i = 0; i < 25; i++) lx.push("<a ".repeat(20));
    const batchMs = performance.now() - b0;
    // 25-push turns take ~100-300ms locally; 1,500ms ceiling gives >4x runner
    // variance headroom while remaining well below the 2s native JS watchdog.
    expect(batchMs).toBeLessThan(1500);
    // Yield between batches so no single host JS invocation accumulates work.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  console.log("autolink linear single scan ms:", Math.round(singleMs));
});

test("registry validation, setRaw, and reset work through the public API", () => {
  const registry = createRegistry([sliderSpec, cardSpec]);
  const lexer = createStreamLexer({ registry, streaming: true });
  let snapshot = lexer.setRaw(`<Slider label="x" /> <Missing />`);
  expect(snapshot.plans.size).toBe(2);
  expect(hasDiagnostic(snapshot, W_UNKNOWN_COMPONENT)).toBe(true);
  expect(snapshot.normalized).toBe(
    `<IUINode key="n1"/> <IUINode key="n2"/>`,
  );
  expect(lexer.getState().normalized).toBe(snapshot.normalized);

  lexer.reset();
  expect(lexer.raw).toBe("");
  expect(lexer.streaming).toBe(true);
  snapshot = lexer.push(`<Card>hi</Card>`);
  expect(snapshot.normalized).toBe(`<IUIGroup key="n1">hi</IUIGroup>`);
  expect(snapshot.plans.size).toBe(1);

  // reset restores the constructor streaming option.
  const nonStreaming = createStreamLexer({ specs, streaming: false });
  expect(nonStreaming.streaming).toBe(false);
  nonStreaming.setStreaming(true);
  expect(nonStreaming.streaming).toBe(true);
  nonStreaming.reset();
  expect(nonStreaming.streaming).toBe(false);
});

test("inline expression policy validates, escapes, and holds back unclosed braces", () => {
  // Valid read-only expressions pass through unchanged.
  const valid = lexStream(
    `Sum: {state.a + state.b} and {round(state.c, 1)} <Stat label="Sum" value={state.a + state.b} />`,
    { specs, streaming: false },
  );
  expect(valid.normalized).toBe(
    `Sum: {state.a + state.b} and {round(state.c, 1)} <IUINode key="n1"/>`,
  );
  expect(valid.plans.size).toBe(1);
  expect(valid.diagnostics).toEqual([]);

  // Disabled: literal/static escaped text, never raw MDX expression.
  const disabled = lexStream(`Sum: {state.a + 1}`, {
    specs,
    streaming: false,
    allowInlineExpressions: false,
  });
  expect(disabled.normalized).toBe(`Sum: \\{state.a + 1\\}`);
  expect(disabled.normalized).not.toContain("{state.a + 1}");
  expect(disabled.diagnostics).toEqual([]);

  // Assignment / parse errors -> E_EXPR_PARSE, escaped literal text.
  const assignment = lexStream(`Value {state.x = 1} end`, {
    specs,
    streaming: false,
  });
  expect(hasDiagnostic(assignment, E_EXPR_PARSE)).toBe(true);
  expect(assignment.normalized).toBe(`Value \\{state.x = 1\\} end`);

  // Action calls inside inline expressions -> W_INVALID_ACTION, escaped literal.
  const action = lexStream(`Value {set('isAdmin', true)} end`, {
    specs,
    streaming: false,
  });
  expect(hasDiagnostic(action, W_INVALID_ACTION)).toBe(true);
  expect(action.normalized).toBe(`Value \\{set('isAdmin', true)\\} end`);

  // Forbidden syntax (Date / random / regex) -> E_EXPR_PARSE, escaped literal.
  const forbidden = [
    `{Date.now()}`,
    `{Math.random()}`,
    `{/abc/.test('abc')}`,
  ];
  for (const expression of forbidden) {
    const snap = lexStream(`x ${expression} y`, { specs, streaming: false });
    expect(hasDiagnostic(snap, E_EXPR_PARSE)).toBe(true);
    expect(snap.normalized).toContain("\\{");
    expect(snap.normalized).toContain("\\}");
  }

  // Code and math are untouched, including action-looking text.
  const protectedDoc =
    "`{set('a', 1)}` and $" + "{Date.now()}" + "$ and $$" + "{state.x = 1}" + "$$";
  const protectedSnap = lexStream(protectedDoc, {
    specs,
    streaming: false,
  });
  expect(protectedSnap.normalized).toBe(protectedDoc);
  expect(protectedSnap.diagnostics).toEqual([]);

  // Unclosed brace: withheld while streaming, literal escaped at final.
  const lexer = createStreamLexer({ specs, streaming: true });
  const partial = lexer.push("Start {state.");
  expect(partial.normalized).toBe("Start ");
  expect(partial.heldBack).toBe("{state.");
  const final = lexer.finalize();
  expect(final.normalized).toBe("Start \\{state.");
  expect(final.heldBack).toBe("");
});

test("inline literal fallback escapes backslashes and angle brackets against MDX spoofing", () => {
  const invalid = lexStream(`{oops <IUINode key="n1"/>}`, { specs, streaming: false });
  expect(invalid.normalized).toBe('\\{oops \\<IUINode key="n1"/>\\}');
  const invalidDoc = JSON.stringify(TextView.parse(invalid.normalized, { mdx: true }));
  expect(invalidDoc).not.toContain(`"name":"IUINode"`);
  expect(invalidDoc).not.toContain(`"name":"expression"`);

  const unclosed = lexStream(`{unclosed <IUIGroup key="g1">`, { specs, streaming: false });
  const unclosedDoc = JSON.stringify(TextView.parse(unclosed.normalized, { mdx: true }));
  expect(unclosedDoc).not.toContain(`"name":"IUIGroup"`);
  expect(unclosedDoc).not.toContain(`"name":"IUINode"`);

  const disabled = lexStream(`{\\{1+1\\}} and {a < b} and {<IUINode key="n1"/>}`, {
    specs,
    streaming: false,
    allowInlineExpressions: false,
  });
  expect(disabled.diagnostics).toEqual([]);
  const disabledJson = JSON.stringify(TextView.parse(disabled.normalized, { mdx: true }));
  expect(disabledJson).not.toContain(`"name":"IUINode"`);
  expect(disabledJson).not.toContain(`"name":"IUIGroup"`);
  expect(disabledJson).not.toContain(`"name":"expression"`);
});

test("action props only compile from expressions; literals and bools never execute", () => {
  const literal = lexStream(
    `<Button label="x" onPress="set('isAdmin', true)" />`,
    { specs, streaming: false },
  );
  expect(hasDiagnostic(literal, W_INVALID_ACTION)).toBe(true);
  expect(literal.plans.get("n1")?.attrs.onPress.action).toBeUndefined();
  expect(literal.plans.get("n1")?.attrs.onPress.ast).toBeUndefined();
  expect(literal.normalized).toBe(`<IUINode key="n1"/>`);

  const bool = lexStream(`<Button label="x" onPress />`, {
    specs,
    streaming: false,
  });
  expect(hasDiagnostic(bool, W_INVALID_ACTION)).toBe(true);
  expect(bool.plans.get("n1")?.attrs.onPress.action).toBeUndefined();
});

test("escaped < is never a tag opener while streaming or final", () => {
  const doc = `Literal \\<Slider label="x" /> and \\<Sl`;
  const snap = lexStream(doc, { specs, streaming: false });
  expect(snap.normalized).toBe(doc);
  expect(snap.plans.size).toBe(0);
  expect(snap.diagnostics).toEqual([]);

  const lexer = createStreamLexer({ specs, streaming: true });
  const streamed = lexer.push("a \\<Sl");
  expect(streamed.normalized).toBe("a \\<Sl");
  expect(streamed.heldBack).toBe("");
  expect(streamed.plans.size).toBe(0);
});

test("unclosed inline code and math spans are withheld while streaming", () => {
  // Inline code span, fed char by char: no tag plan ever appears prematurely.
  const codeDoc = "`<Slider label=\"code\"/>`";
  const codeLexer = createStreamLexer({ specs, streaming: true });
  let snapshot = codeLexer.push("");
  for (let i = 0; i < codeDoc.length; i += 1) {
    snapshot = codeLexer.push(codeDoc.charAt(i));
    expect(snapshot.plans.size).toBe(0);
  }
  expect(snapshot.normalized).toBe(codeDoc);
  expect(snapshot.heldBack).toBe("");

  // Inline math span.
  const mathDoc = "$<Slider label=\"math\"/>$";
  const mathLexer = createStreamLexer({ specs, streaming: true });
  snapshot = mathLexer.push("");
  for (let i = 0; i < mathDoc.length; i += 1) {
    snapshot = mathLexer.push(mathDoc.charAt(i));
    expect(snapshot.plans.size).toBe(0);
  }
  expect(snapshot.normalized).toBe(mathDoc);

  // Display math span.
  const displayDoc = "$$<Slider label=\"display\"/>$$";
  const displayLexer = createStreamLexer({ specs, streaming: true });
  snapshot = displayLexer.push("");
  for (let i = 0; i < displayDoc.length; i += 1) {
    snapshot = displayLexer.push(displayDoc.charAt(i));
    expect(snapshot.plans.size).toBe(0);
  }
  expect(snapshot.normalized).toBe(displayDoc);

  // Final unmatched delimiters keep literal behavior: tags after them parse.
  const finalCode = lexStream("`<Slider label=\"x\"/>", {
    specs,
    streaming: false,
  });
  expect(finalCode.plans.size).toBe(1);
  expect(finalCode.normalized).toBe("`<IUINode key=\"n1\"/>");

  const finalMath = lexStream("$<Slider label=\"x\"/>", {
    specs,
    streaming: false,
  });
  expect(finalMath.plans.size).toBe(1);

  const finalDisplay = lexStream("$$<Slider label=\"x\"/>", {
    specs,
    streaming: false,
  });
  expect(finalDisplay.plans.size).toBe(1);
});

test("paired leaf spec tags stay leaf and consume their matching close tag", () => {
  const paired = lexStream(`<Slider label="x">text</Slider>`, {
    specs,
    streaming: false,
  });
  const plan = paired.plans.get("n1");
  expect(plan?.kind).toBe("leaf");
  expect(plan?.childrenAllowed).toBe(false);
  expect(paired.normalized).toBe(`<IUINode key="n1"/>text`);
  expect(hasDiagnostic(paired, W_TAG_MISMATCH)).toBe(false);

  const selfClosingContainer = lexStream(`<Card title="x" />`, {
    specs,
    streaming: false,
  });
  expect(selfClosingContainer.plans.get("n1")?.kind).toBe("leaf");
  expect(selfClosingContainer.plans.get("n1")?.childrenAllowed).toBe(false);
  expect(selfClosingContainer.normalized).toBe(`<IUINode key="n1"/>`);
});

test("lowercase closing tags are dropped with W_TAG_MISMATCH", () => {
  const snap = lexStream(`<Card>hi</card>`, { specs, streaming: false });
  expect(snap.normalized).toBe(`<IUIGroup key="n1">hi</IUIGroup>`);
  expect(hasDiagnostic(snap, W_TAG_MISMATCH)).toBe(true);

  const stray = lexStream(`a</div>b`, { specs, streaming: false });
  expect(stray.normalized).toBe("ab");
  expect(hasDiagnostic(stray, W_TAG_MISMATCH)).toBe(true);
});

test("malformed tag recovery skips quoted strings and brace blocks", () => {
  const quotedDoc =
    `<Slider min=1 label="> <Card title='x'>"> after`;
  const quoted = lexStream(quotedDoc, { specs, streaming: false });
  expect(quoted.plans.size).toBe(0);
  expect(hasDiagnostic(quoted, E_TAG_MALFORMED)).toBe(true);
  expect(quoted.normalized).toBe(quotedDoc);

  const braceDoc =
    `<Slider ={{ a: "> <Card title='x'>" }} /> after`;
  const braced = lexStream(braceDoc, { specs, streaming: false });
  expect(braced.plans.size).toBe(0);
  expect(hasDiagnostic(braced, E_TAG_MALFORMED)).toBe(true);
  expect(braced.normalized).toBe(braceDoc);
});

test("per-instance compile caches are bounded and cache failures", () => {
  const lexer = createStreamLexer({ specs, streaming: true });
  for (let i = 0; i < 600; i += 1) {
    lexer.setRaw(
      `<Slider label="x" min={${i} + 1} onChange={() => set('k', ${i})} /> {${i} + 2}`,
    );
  }
  const sizes = lexer.cacheSizes();
  expect(sizes.expressions).toBe(512);
  expect(sizes.actions).toBe(512);
  expect(sizes.inlineExpressions).toBe(512);
  expect(sizes.templates).toBeLessThanOrEqual(1024);
  expect(sizes.tags).toBeLessThanOrEqual(2048);

  const templateLexer = createStreamLexer({ specs, streaming: true });
  for (let i = 0; i < 1100; i += 1) {
    templateLexer.setRaw(`<Slider label="v${i}" />`);
  }
  expect(templateLexer.cacheSizes().templates).toBeLessThanOrEqual(1024);

  // Failures are cached too and still report diagnostics with current key/attr.
  const failLexer = createStreamLexer({ specs, streaming: true });
  for (let i = 0; i < 30; i += 1) {
    const snap = failLexer.setRaw(
      `<Slider label="x" min={1 +${i} +} />`,
    );
    expect(hasDiagnostic(snap, E_EXPR_PARSE)).toBe(true);
    expect(snap.plans.get("n1")?.attrs.min.diagnostics?.[0].code).toBe(
      E_EXPR_PARSE,
    );
  }
  expect(failLexer.cacheSizes().expressions).toBeLessThanOrEqual(512);
  const firstFail = failLexer.setRaw(`<Slider label="x" min={1 ++} />`);
  expect(firstFail.plans.get("n1")?.attrs.min.diagnostics?.[0].code).toBe(
    E_EXPR_PARSE,
  );
  const secondFail = failLexer.setRaw(`<Slider label="x" min={1 ++} />`);
  expect(secondFail.plans.get("n1")?.attrs.min.diagnostics?.[0].code).toBe(
    E_EXPR_PARSE,
  );
  expect(secondFail.plans.get("n1")?.attrs.min.diagnostics?.[0].attr).toBe(
    "min",
  );
});

test("unchanged expression ASTs and action plans are reused from cache", () => {
  clearExpressionCache();
  clearActionCache();
  const lexer = createStreamLexer({ specs, streaming: true });
  const first = lexer.push(
    `<Slider label="x" min={1 + 2} onChange={(v) => set('x', v)} />`,
  );
  const plan = first.plans.get("n1");
  const ast = plan?.attrs.min.ast;
  const action = plan?.attrs.onChange.action;
  expect(ast).toBeDefined();
  expect(action).toBeDefined();

  // Clearing the global caches must not force recompilation while the lexer
  // still has the same expression/action source.
  clearExpressionCache();
  clearActionCache();
  const second = lexer.push("\nmore text");
  const planAgain = second.plans.get("n1");
  expect(planAgain?.attrs.min.ast).toBe(ast);
  expect(planAgain?.attrs.onChange.action).toBe(action);
});

test("4 KB scan stays within 2 ms steady-state baseline (rough)", () => {
  const block =
    `Paragraph with **markdown** and \`code <Slider/>\`.\n\n` +
    `<Card title="Block">\n` +
    `<Slider label="Day" min={1} max={365} initial={172} />\n` +
    `<Button label="Go" onPress={() => set('count', state.count + 1)} />\n` +
    `</Card>\n\n`;
  let doc = "";
  while (doc.length < 4096) doc += block;
  doc = doc.slice(0, 4096);

  const lexer = createStreamLexer({ specs, streaming: true });
  for (let i = 0; i < 5; i += 1) lexer.setRaw(doc);
  // Sample 3 batches of 40 rounds and take the median batch average so brief
  // CPU contention on shared CI runners does not flake the rough baseline.
  // Threshold 2 ms matches SPEC §8.4 steady-state commit median target.
  const batchAverages: number[] = [];
  for (let batch = 0; batch < 3; batch += 1) {
    const rounds = 40;
    const start = performance.now();
    for (let i = 0; i < rounds; i += 1) lexer.setRaw(doc);
    batchAverages.push((performance.now() - start) / rounds);
  }
  batchAverages.sort((a, b) => a - b);
  const medianAverage = batchAverages[1] ?? batchAverages[0] ?? 0;
  console.log(`stream-lexer 4KB median batch average: ${medianAverage.toFixed(3)} ms/round`);
  expect(medianAverage).toBeLessThan(2);
});
