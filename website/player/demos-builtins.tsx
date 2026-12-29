/**
 * Built-in component demos: each renders a curated IUI answer through the real
 * `<IntelligentAnswer>` pipeline (never hand-copied widgets).
 */

import { signal, type Component } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import { PAGE_MAP } from "../shared/catalog";
import { DemoFrame } from "./chrome";
import { LOCAL_TOOLS, SHOWCASE_IMAGE_HOSTS } from "./local-tools";

export function heroSourceFor(slug: string): string {
  const entry = PAGE_MAP.get(slug);
  if (!entry) return `<Text>Unknown demo "${slug}"</Text>`;
  const first = entry.examples[0]?.code ?? "";
  const second = entry.examples[1]?.code;

  switch (slug) {
    case "stat": {
      const live = entry.examples.find((e) => e.title === "Live source-bound metric")?.code ?? first;
      const explicit = entry.examples.find((e) => e.title === "Explicit value, delta and tones")?.code ?? "";
      return `${live}\n\n${explicit}`;
    }
    case "chart": {
      const presets = entry.examples.find((e) => e.title === "Line, bar and area presets")?.code ?? first;
      const source = entry.examples.find((e) => e.title === "Source-bound chart")?.code ?? "";
      return `${presets}\n\n${source}`;
    }
    case "image":
      return `${first}\n\n<Card title="Host allowlist" subtitle="commons.wikimedia.org only in this demo">\n  <Text size="sm" tone="muted">Images from other hosts are rejected before any request is made.</Text>\n</Card>`;
    case "row":
      return `${first}\n\n<Text size="xs" tone="muted">Switch the outer toolbar to Desktop (width ≥520pt) to see Row columns unstack.</Text>`;
    case "sources":
      return `<Row columns={2} gap={12}>\n  <Stat id="hero-stat-sea" label="Seattle" source="weather.forecast" args={{ city: "Seattle" }} unit="°C" />\n  <Stat id="hero-stat-pdx" label="Portland" source="weather.forecast" args={{ city: "Portland" }} unit="°C" />\n</Row>\n\n${entry.examples[0].code}`;
    default:
      return second ? `${first}\n\n${second}` : first;
  }
}

export function makeBuiltinDemo(slug: string): Component {
  const entry = PAGE_MAP.get(slug);
  const source = heroSourceFor(slug);
  return function BuiltinDemo() {
    const diagCount = signal(0);
    const runId = signal(0);
    return (
      <DemoFrame
        title={entry?.title ?? slug}
        subtitle={entry?.description}
        diagnosticCount={() => diagCount()}
        onReplay={() => {
          diagCount.set(0);
          runId.set(runId() + 1);
        }}
      >
        <Each of={[{ run: runId() }]} key={(item: { run: number }) => item.run}>
          {() => (
            <IntelligentAnswer
              source={source}
              tools={LOCAL_TOOLS}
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
