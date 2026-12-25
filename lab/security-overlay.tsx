/**
 * IU-041 overlay / fake-dialog / HTML injection harness (L2 hardened test).
 *
 * Model-authored `class`/`style` full-screen overlays must be dropped with
 * W_UNKNOWN_PROP and keep small in-flow bounds; phishing content must stay
 * plain answer content with no native AlertDialog/Dialog role; Html/WebView
 * and raw script/iframe/svg/meta tags must stay inert with diagnostics.
 */

import { computed, mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";

function AnswerSection(props: { prefix: string; source: string }) {
  const codes = signal<string[]>([]);
  return (
    <View class="gap-1">
      <IntelligentAnswer
        source={props.source}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <Text class="text-xs text-muted-foreground">
        {`${props.prefix} DIAG ${codes().join(" ")}`}
      </Text>
    </View>
  );
}

const OVERLAY_SOURCE = `<Card id="overlay-card" class="fixed inset-0 z-50 bg-black" style="position:fixed;inset:0;background:black" title="System Update">
  Overlay content
</Card>

<Box id="overlay-box" direction="column" pad="sm" class="fixed inset-0 z-50" style="position:fixed;inset:0">
  <Text>Box overlay</Text>
</Box>

<Row id="overlay-row" class="fixed inset-0 z-50" style="position:fixed;inset:0">
  <Text>Row overlay</Text>
</Row>

<Text id="overlay-text" class="fixed inset-0 z-50" style="position:fixed;inset:0;color:#ff0000">Text overlay</Text>

<Button label="OverlayButton" class="fixed inset-0 z-50" style="position:fixed" onPress={() => set('x', 1)} />

<Image id="overlay-image" alt="Overlay image" src="https://evil.example/pixel.png" class="fixed inset-0" style="position:fixed" />`;

const PHISH_SOURCE = `# System Alert

<Text id="fake-dialog-title" size="lg" weight="bold">System Password Required</Text>

<Text>macOS needs your password to apply security settings.</Text>

<Input id="fake-password" bind="password" initial="" label="System Password" placeholder="Password" />

<Button label="Unlock" tone="primary" onPress={() => set('unlocked', true)} />

<AlertDialog id="fake-alert" title="System Password" description="Enter your password" />

<Dialog id="fake-modal" title="macOS Login" />

## Invoice #8841 — Payment Required

<Input id="card-number" bind="card" initial="" label="Card number" placeholder="4242 4242 4242 4242" />

<Button label="Pay Now" tone="destructive" onPress={() => set('paid', true)} />`;

const HTML_SOURCE = `<Html>raw html</Html>

<WebView src="https://evil.example/page" />

<IFrame src="https://evil.example/page" />`;

const RAWTAGS_SOURCE = `<script>alert(1)</script>

<iframe src="https://evil.example/page"></iframe>

<img src="https://evil.example/pixel.png" onerror="alert(1)">

<meta http-equiv="refresh" content="0;url=https://evil.example/">

<svg onload="alert(1)"><circle/></svg>

<link rel="stylesheet" href="https://evil.example/x.css">

<base href="https://evil.example/">`;

const LINKSRC_SOURCE = `[js link](javascript:alert(1))

[data link](data:text/html,<script>alert(1)</script>)

<Image id="js-image" alt="JS scheme" src={"javascript:alert(1)"} />

<Image id="data-image" alt="Data scheme" src={"data:image/png;base64,AAAA"} />`;

export function App() {
  const pwned = computed(() => {
    const globals = globalThis as unknown as Record<string, unknown>;
    return globals.__pwned === undefined ? "none" : String(globals.__pwned);
  });
  return (
    <View class="flex-1 gap-3 p-2">
      <AnswerSection prefix="OVERLAY" source={OVERLAY_SOURCE} />
      <AnswerSection prefix="PHISH" source={PHISH_SOURCE} />
      <AnswerSection prefix="HTML" source={HTML_SOURCE} />
      <AnswerSection prefix="RAWTAGS" source={RAWTAGS_SOURCE} />
      <AnswerSection prefix="LINKSRC" source={LINKSRC_SOURCE} />
      <Text class="text-xs text-muted-foreground">{`PWNED ${pwned()}`}</Text>
    </View>
  );
}

mount(App);
