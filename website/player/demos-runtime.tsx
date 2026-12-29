/**
 * Runtime and guardrail demos (streaming, logic, inline expr, sources, state,
 * custom host components and intentional guardrail degradation).
 */

import { cleanup, signal, Text, View, type Component } from "nsh";
import { AnswerStore, IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { PAGE_MAP } from "../shared/catalog";
import { ChromeBadge, DemoFrame } from "./chrome";
import { CUSTOM_HOST_COMPONENTS } from "./custom-components";
import { LOCAL_TOOLS, SHOWCASE_IMAGE_HOSTS } from "./local-tools";

export function makeSourceDemo(config: {
  title: string;
  subtitle: string;
  source: string;
  bannerText?: string;
}): Component {
  return function ConfiguredSourceDemo() {
    const diagCount = signal(0);
    const runId = signal(0);
    return (
      <DemoFrame
        title={config.title}
        subtitle={config.subtitle}
        diagnosticCount={() => diagCount()}
        bannerText={config.bannerText}
        onReplay={() => {
          diagCount.set(0);
          runId.set(runId() + 1);
        }}
      >
        <Each
          of={[{ run: runId() }]}
          key={(item: { run: number }) => item.run}
        >
          {() => (
            <IntelligentAnswer
              source={config.source}
              tools={LOCAL_TOOLS}
              components={CUSTOM_HOST_COMPONENTS}
              allowedImageHosts={SHOWCASE_IMAGE_HOSTS}
              onDiagnostic={() => diagCount.set(diagCount() + 1)}
              class="w-full"
            />
          )}
        </Each>
      </DemoFrame>
    );
  };
}

/** Feeds raw IUI text into an AnswerStore in chunks to simulate live token deltas. */
export function TokenStreamDemo(props: {
  title: string;
  subtitle: string;
  fullText: string;
}): ReturnType<Component> {
  const runId = signal(0);
  const speed = signal(1);
  const instant = signal(false);

  return (
    <DemoFrame
      title={props.title}
      subtitle={props.subtitle}
      speedLabel={() => `${speed()}×`}
      onCycleSpeed={() => {
        const next = speed() === 1 ? 2 : speed() === 2 ? 4 : 1;
        speed.set(next);
      }}
      instant={instant()}
      onToggleInstant={() => instant.set(!instant())}
      onReplay={() => {
        instant.set(false);
        runId.set(runId() + 1);
      }}
      bannerText={instant() ? "Instant mode: remaining deltas applied in one frame." : undefined}
    >
      <Each of={[{ run: runId() }]} key={(item: { run: number }) => item.run}>
        {() => <TokenStreamSession fullText={props.fullText} instant={() => instant()} speed={() => speed()} />}
      </Each>
    </DemoFrame>
  );
}

function TokenStreamSession(props: {
  fullText: string;
  instant: () => boolean;
  speed: () => number;
}) {
  const store = new AnswerStore();
  const chunks: string[] = [];
  let buf = "";
  for (const ch of props.fullText) {
    buf += ch;
    if (buf.length >= 14) {
      chunks.push(buf);
      buf = "";
    }
  }
  if (buf.length > 0) chunks.push(buf);

  let index = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const status = signal("Streaming…");

  const finishAll = () => {
    if (timer !== undefined) clearTimeout(timer);
    const rest = chunks.slice(index).join("");
    index = chunks.length;
    if (rest.length > 0) store.ingest({ type: "answer.delta", text: rest });
    store.ingest({ type: "answer.done", finishReason: "stop" });
    status.set("Done · complete answer");
  };

  const step = () => {
    if (disposed) return;
    if (props.instant()) {
      finishAll();
      return;
    }
    if (index >= chunks.length) {
      store.ingest({ type: "answer.done", finishReason: "stop" });
      status.set("Done · complete answer");
      return;
    }
    store.ingest({ type: "answer.delta", text: chunks[index] });
    index += 1;
    timer = setTimeout(step, Math.round(26 / Math.max(1, props.speed())));
  };

  timer = setTimeout(step, 120);
  cleanup(() => {
    disposed = true;
    if (timer !== undefined) clearTimeout(timer);
    store.dispose();
  });

  return (
    <View class="w-full gap-2">
      <View class="w-full flex-row items-center justify-between">
        <Text class="text-xs text-muted-foreground">{status()}</Text>
        <Text class="text-xs text-muted-foreground">{`${store.text().length} / ${props.fullText.length} chars`}</Text>
      </View>
      <IntelligentAnswer
        source={store.text}
        streaming={store.streaming()}
        store={store}
        tools={LOCAL_TOOLS}
        components={CUSTOM_HOST_COMPONENTS}
        allowedImageHosts={SHOWCASE_IMAGE_HOSTS}
        class="w-full"
      />
    </View>
  );
}

const STREAMING_SHOWCASE = `# Live streaming synthesis

Watch partial tags stay withheld until their closing \`>\` arrives, then mount once — without remounting siblings.

<Row columns={2} gap={12}>
  <Card title="North region"><Stat label="Latency" value={118} unit="ms" delta={-9} /></Card>
  <Card title="South region"><Stat label="Latency" value={134} unit="ms" delta={-4} /></Card>
</Row>

## Plan checkpoints

<Slider bind="traffic" initial={40} min={0} max={100} label="Canary traffic" />
<Progress label="Migration progress" value={state.traffic ? state.traffic : 40} max={100} />

Moving **40%** of traffic today keeps error budgets well inside the monthly allowance. We watch saturation, p99 latency and crash-free sessions before each increment, and the rollback switch stays one action away the entire time.`;

function streamingComponent(): Component {
  return function StreamingShowcaseDemo() {
    return TokenStreamDemo({
      title: "Streaming token replay",
      subtitle: "AnswerStore + StreamLexer incremental mount",
      fullText: STREAMING_SHOWCASE,
    });
  };
}

export function makeRuntimeDemo(slug: string): Component {
  if (slug === "streaming") return streamingComponent();

  if (slug === "guardrails") {
    return function GuardrailsDemo() {
      const codes = signal<string[]>([]);
      const runId = signal(0);
      const source = PAGE_MAP.get("guardrails")!.examples[0].code + "\n\n" +
        PAGE_MAP.get("guardrails")!.examples[1].code + "\n\n" +
        '```logic\nfunction drawLoop(w, h) {\n  while (true) {\n    circle(w / 2, h / 2, 10, { fill: "chart-1" });\n  }\n}\n```\n\n<Canvas draw="drawLoop" label="Runaway Canvas loop (budgeted)" height={110} />\n';
      return (
        <DemoFrame
          title="Guardrail isolation lab"
          subtitle="Unknown tag + blocked image + runaway Canvas loop"
          statusLabel={() => `${codes().length} codes seen`}
          onReplay={() => {
            codes.set([]);
            runId.set(runId() + 1);
          }}
        >
          <View class="w-full gap-3">
            <Each of={[{ run: runId() }]} key={(item: { run: number }) => item.run}>
              {() => (
                <IntelligentAnswer
                  source={source}
                  tools={LOCAL_TOOLS}
                  allowedImageHosts={[]}
                  onDiagnostic={(d: Diagnostic) => {
                    const next = codes().includes(d.code) ? codes() : [...codes(), d.code];
                    codes.set(next.slice(0, 12));
                  }}
                  class="w-full"
                />
              )}
            </Each>
            <View class="w-full gap-1.5 rounded-(--radius) border border-border bg-card p-3">
              <Text class="text-xs font-semibold text-card-foreground">
                Live diagnostic codes reported to host
              </Text>
              {codes().length === 0 ? (
                <Text class="text-xs text-muted-foreground">Collecting diagnostics…</Text>
              ) : (
                <View class="flex-row flex-wrap gap-1.5">
                  <Each of={codes()} key={(code: string) => code}>
                    {(code: () => string) => <ChromeBadge label={code()} />}
                  </Each>
                </View>
              )}
            </View>
          </View>
        </DemoFrame>
      );
    };
  }

  const entry = PAGE_MAP.get(slug);
  const sourcesHero =
    '<Row columns={2} gap={12}>\n  <Stat id="src-stat-sea" label="Seattle" source="weather.forecast" args={{ city: "Seattle" }} unit="°C" />\n  <Stat id="src-stat-pdx" label="Portland" source="weather.forecast" args={{ city: "Portland" }} unit="°C" />\n</Row>\n\n' +
    entry?.examples.map((e) => e.code).join("\n\n");
  const source =
    slug === "sources"
      ? sourcesHero
      : slug === "custom-components"
        ? '<Text size="sm" tone="muted">`StockQuote` is a host TSX widget registered with its own `ComponentSpec` and `quote.lookup` tool.</Text>\n\n<Select bind="quoteSym" initial="ACME" label="Symbol" options={[{ value: "ACME", label: "ACME" }, { value: "BETA", label: "BETA" }, { value: "GAMMA", label: "GAMMA" }]} />\n\n<StockQuote id="stock-quote-live" symbol={state.quoteSym ? state.quoteSym : "ACME"} source="quote.lookup" args={{ symbol: state.quoteSym ? state.quoteSym : "ACME" }} currency="USD" note="Change symbol to re-fetch via client SourceScheduler" />'
        : entry?.examples.map((e) => e.code).join("\n\n") ?? "<Text>Demo</Text>";
  return makeSourceDemo({
    title: entry?.title ?? slug,
    subtitle: entry?.description ?? "Runtime feature demo",
    source,
  });
}

/** Overview landing-page tour demo and Themes page demo. */
export function makeSpecialDemo(kind: "overview" | "themes"): Component {
  const source =
    kind === "overview"
      ? `# Generative UI, rendered natively

One model answer mixes Markdown, **live state**, data-bound tools and sandboxed logic — no eval, no raw HTML, no CSS.

<Row columns={2} gap={12}>
  <Stat id="ov-sea" label="Seattle" source="weather.forecast" args={{ city: "Seattle" }} unit="°C" />
  <Stat id="ov-pdx" label="Portland" source="weather.forecast" args={{ city: "Portland" }} unit="°C" />
</Row>

## Interactive recipe logic

\`\`\`logic
function grams(bagels) { return bagels * 60; }
\`\`\`

<Slider bind="bagels" initial={3} min={1} max={12} label="Bagels" />
<Text size="lg" weight="semibold">Flour: {grams(state.bagels ? state.bagels : 3)} g</Text>

<Chart type="bar" title="Weekly focus blocks" height={160} data={[{ label: "Mon", value: 3 }, { label: "Tue", value: 5 }, { label: "Wed", value: 4 }, { label: "Thu", value: 6 }]} />

<Box direction="row" gap="sm" wrap>
  <Button label="Ship checklist ✓" tone="primary" onPress={() => set("shipped", true)} />
  <Button label="Reset" tone="ghost" onPress={() => set("shipped", false)} />
</Box>
<Text tone="primary">{state.shipped ? "Ready to ship — thanks for exploring!" : "Press the button to update reactive state."}</Text>`
      : `# Semantic theme tokens

Switch **Palette** or **Light / Dark** in the toolbar above. Every color below is a theme token — never a model-supplied hex value.

<Row columns={2} gap={12}>
  <Card title="Primary surface" tone="primary"><Text>primary</Text></Card>
  <Card title="Muted surface" tone="muted"><Text>muted</Text></Card>
</Row>

<Chart type="bar" title="chart-1 palette" height={150} data={[{ label: "A", value: 30 }, { label: "B", value: 52 }, { label: "C", value: 44 }]} />

<Box direction="row" gap="sm" wrap>
  <Button label="Primary" tone="primary" onPress={() => set("toneClick", "primary")} />
  <Button label="Secondary" tone="secondary" onPress={() => set("toneClick", "secondary")} />
  <Button label="Destructive" tone="destructive" onPress={() => set("toneClick", "destructive")} />
</Box>
<Switch bind="notifications" initial={true} label="Live notifications" />
<Slider bind="level" initial={65} min={0} max={100} label="Level" />
<Progress label="Token-bound progress" value={state.level ? state.level : 65} max={100} />`;

  return makeSourceDemo({
    title: kind === "overview" ? "Interactive answer tour" : "Semantic token preview",
    subtitle:
      kind === "overview"
        ? "Rendered live by <IntelligentAnswer>"
        : "Palette & appearance switches apply live via setTheme / setColorScheme",
    source,
  });
}
