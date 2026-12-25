/**
 * Outer TSX host for the full-TSX artifact escape hatch (Issue #27 / IU-052).
 *
 * This host app is compiled ONCE by `nsh package --target web`. It compiles a
 * model-authored artifact TSX through the artifact server (bundle.js only),
 * loads the packaged artifact into a cross-origin sandboxed iframe on a
 * cookie-less origin, and streams updates through the origin-validated
 * postMessage bridge without reloading the iframe.
 */

import { host, mount, signal, Text, View, type JSX } from "nsh";
import { Button as BaseButton, Input as BaseInput } from "nsh/base";
import { parseArtifactMessage } from "./bridge";
import { SAMPLE_ARTIFACT_TSX } from "./sample-artifact";

function HostButton(props: {
  label: string;
  testID?: string;
  tone?: "primary" | "secondary";
  disabled?: boolean;
  onPress?: () => void;
}): JSX.Element {
  const tone = (): "primary" | "secondary" => props.tone ?? "primary";
  const disabled = (): boolean => props.disabled === true;
  return (
    <BaseButton
      testID={props.testID}
      class={`min-h-11 flex-row items-center justify-center gap-2 rounded-(--radius) px-3 py-2 text-sm font-medium transition-all duration-150 ease-out active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100 ${
        tone() === "primary"
          ? "bg-primary text-primary-foreground hover:opacity-95 active:opacity-90"
          : "border border-border bg-secondary text-secondary-foreground hover:opacity-95 active:opacity-90"
      }`}
      accessibilityLabel={props.label}
      disabled={disabled()}
      onPress={() => {
        if (disabled()) return;
        if (typeof props.onPress === "function") props.onPress();
      }}
    >
      <Text
        class={`text-sm font-medium ${
          tone() === "primary" ? "text-primary-foreground" : "text-secondary-foreground"
        }`}
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

export function App(): JSX.Element {
  const tsxSource = signal(SAMPLE_ARTIFACT_TSX);
  const status = signal<"idle" | "compiling" | "ready" | "error">("idle");
  const statusText = signal("Ready to compile");
  const bundleInfo = signal("No artifact compiled yet");
  const warnings = signal<string[]>([]);
  const errorMessage = signal("");
  const artifactId = signal("");
  const loadId = signal("");
  const readyCount = signal(0);
  const reloadDetected = signal(false);
  const ackCount = signal(0);
  const lastAckCount = signal(0);
  const lastAckChars = signal(0);
  const ackLines = signal<string[]>([]);
  const streaming = signal(false);
  const streamStatus = signal("No updates sent yet");
  let compileSeq = 0;

  host.on("artifact:message", (payload: unknown) => {
    const message = parseArtifactMessage(payload);
    if (!message) return;
    if (message.type === "iui:ready") {
      if (loadId().length === 0) {
        loadId.set(message.loadId);
      } else if (message.loadId !== loadId()) {
        reloadDetected.set(true);
        loadId.set(message.loadId);
      }
      if (message.artifactId && artifactId().length === 0) {
        artifactId.set(message.artifactId);
      }
      readyCount.update((value) => value + 1);
      return;
    }
    if (message.type === "iui:ack") {
      ackCount.update((value) => value + 1);
      lastAckCount.set(message.count);
      lastAckChars.set(message.chars);
      ackLines.update((lines) =>
        [
          ...lines,
          `#${message.count} ${message.chars} chars${message.preview ? ` · ${message.preview}` : ""}`,
        ].slice(-6),
      );
      return;
    }
    if (message.type === "iui:error") {
      status.set("error");
      statusText.set("Artifact error");
      errorMessage.set(message.message);
    }
  });

  const compileAndRun = (): void => {
    if (status() === "compiling") return;
    const seq = ++compileSeq;
    status.set("compiling");
    statusText.set("Compiling TSX artifact…");
    bundleInfo.set("Compiling…");
    warnings.set([]);
    errorMessage.set("");
    artifactId.set("");
    loadId.set("");
    readyCount.set(0);
    reloadDetected.set(false);
    ackCount.set(0);
    lastAckCount.set(0);
    lastAckChars.set(0);
    ackLines.set([]);
    streaming.set(false);
    streamStatus.set("No updates sent yet");
    void host
      .call("artifact.compile", { tsx: tsxSource() })
      .then((raw: any) => {
        if (seq !== compileSeq) return;
        if (!raw || raw.ok !== true) {
          status.set("error");
          statusText.set("Compile failed");
          bundleInfo.set("No bundle produced");
          errorMessage.set(String(raw && raw.error ? raw.error : "Compile failed"));
          return;
        }
        status.set("ready");
        statusText.set(raw.cached ? "Ready (cached compile)" : "Ready");
        bundleInfo.set(
          `bundle.js: ${raw.bundleBytes} bytes · package: ${raw.packageBytes ?? "?"} bytes · cached: ${raw.cached ? "yes" : "no"}`,
        );
        warnings.set(
          Array.isArray(raw.warnings) ? raw.warnings.map((item: unknown) => String(item)) : [],
        );
        artifactId.set(String(raw.id));
      })
      .catch((error: any) => {
        if (seq !== compileSeq) return;
        status.set("error");
        statusText.set("Compile failed");
        bundleInfo.set("No bundle produced");
        errorMessage.set(String(error && error.message ? error.message : error));
      });
  };

  const streamUpdates = (): void => {
    if (streaming() || artifactId().length === 0) return;
    streaming.set(true);
    streamStatus.set("Sending 5 incremental updates…");
    void host
      .call("artifact.stream", { count: 5, delayMs: 70 })
      .then((raw: any) => {
        streaming.set(false);
        if (!raw || raw.ok !== true) {
          streamStatus.set(
            `Stream failed: ${String(raw && raw.error ? raw.error : "unknown")}`,
          );
          return;
        }
        const unchanged = raw.reloadDetected !== true;
        streamStatus.set(
          `Sent ${raw.sent} updates · loadId ${unchanged ? "unchanged" : "changed"} · acks ${raw.acksReceived}`,
        );
      })
      .catch((error: any) => {
        streaming.set(false);
        streamStatus.set(
          `Stream failed: ${String(error && error.message ? error.message : error)}`,
        );
      });
  };

  const architectureNote =
    "Outer host TSX is compiled once by nsh package. The artifact TSX compiles to bundle.js only and runs in a cookie-less cross-origin iframe (strict CSP, sandbox). Streaming updates use origin-validated postMessage data signals; the iframe is never reloaded.";

  return (
    <View testID="host-root" class="flex-1 bg-background">
      <View class="w-full gap-1 border-b border-border bg-card px-4 py-3">
        <Text testID="host-title" class="text-lg font-semibold text-foreground">
          TSX Artifact Host
        </Text>
        <Text testID="architecture-note" class="text-xs text-muted-foreground">
          {architectureNote}
        </Text>
      </View>

      <View testID="host-main" class="flex-1 w-full flex-row gap-4 p-4">
        <View class="flex-1 gap-3">
          <View class="gap-1">
            <Text class="text-sm font-medium text-foreground">Artifact TSX source</Text>
            <BaseInput
              testID="source-input"
              style={{ height: 200 }}
              class="rounded-(--radius) border border-input bg-background px-3 py-2 text-xs font-mono text-foreground transition-colors duration-150 ease-out placeholder:text-muted-foreground hover:border-ring focus:border-ring focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
              accessibilityLabel="Artifact TSX source"
              value={tsxSource()}
              placeholder="Enter standalone NSH TSX…"
              multiline={true}
              submitBehavior="newline"
              onChange={(event) => tsxSource.set(event.value)}
            />
          </View>

          <View class="w-full flex-row flex-wrap items-center gap-2">
            <HostButton
              testID="compile-button"
              label="Compile & Run"
              tone="primary"
              disabled={status() === "compiling"}
              onPress={compileAndRun}
            />
            <HostButton
              testID="stream-button"
              label="Stream updates"
              tone="secondary"
              disabled={streaming() || artifactId().length === 0}
              onPress={streamUpdates}
            />
          </View>

          <View class="w-full gap-1 rounded-(--radius) border border-border bg-card p-3">
            <Text testID="compile-status" class="text-sm font-medium text-foreground">
              {`Status: ${statusText()}`}
            </Text>
            <Text testID="bundle-info" class="text-xs text-muted-foreground">
              {bundleInfo()}
            </Text>
            <Text testID="compile-warnings" class="text-xs text-muted-foreground">
              {`Warnings: ${warnings().length === 0 ? "none" : warnings().join(" | ")}`}
            </Text>
            <If when={errorMessage().length > 0}>
              <Text testID="compile-error" class="text-xs text-destructive">
                {`Error: ${errorMessage()}`}
              </Text>
            </If>
          </View>

          <View class="w-full gap-1 rounded-(--radius) border border-border bg-card p-3">
            <Text testID="artifact-load-id-parent" class="text-sm font-medium text-foreground">
              {`Load ID: ${loadId().length > 0 ? loadId() : "(waiting)"} · ready events: ${readyCount()} · reloads: ${reloadDetected() ? "detected" : "none"}`}
            </Text>
            <Text testID="artifact-ack-count" class="text-sm font-medium text-foreground">
              {`Updates acknowledged: ${ackCount()} · last count: ${lastAckCount()} · chars: ${lastAckChars()}`}
            </Text>
            <Text testID="stream-status" class="text-xs text-muted-foreground">
              {streamStatus()}
            </Text>
            <Text testID="artifact-ack-log" class="text-xs text-muted-foreground">
              {ackLines().length === 0 ? "Ack log: (none)" : `Ack log: ${ackLines().join(" | ")}`}
            </Text>
          </View>
        </View>

        <View class="flex-1 gap-2">
          <Text class="text-sm font-medium text-foreground">
            Artifact preview (cross-origin iframe)
          </Text>
          <Text class="text-xs text-muted-foreground">
            sandbox="allow-scripts allow-same-origin" · different port = cookie-less origin
          </Text>
          <View
            testID="artifact-frame-slot"
            class="w-full overflow-hidden rounded-(--radius) border border-border bg-card"
            style={{ height: 600 }}
          />
        </View>
      </View>
    </View>
  );
}

mount(App);
