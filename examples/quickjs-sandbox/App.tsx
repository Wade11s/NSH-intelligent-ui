import { mount, Scroll, signal, Text, View, type JSX } from "nsh";
import { Button as BaseButton, Input as BaseInput } from "nsh/base";
import { Sandbox } from "iui-sandbox";

const INITIAL_CODE =
  "({ doubled: [1, 2, 3].map(n => n * 2), sum: 12 })";
const INITIAL_INPUT = '{"city":"Seattle"}';
const INITIAL_OPTIONS = '{"timeMs":200}';

const INFINITE_LOOP = "while (true) {}";
const INFINITE_LOOP_OPTIONS = '{"timeMs":100}';
const MEMORY_BOMB =
  "let a = []; for (let i = 0; i < 100000; i++) { a.push(new Array(1024).fill(i)); } a.length";
const MEMORY_BOMB_OPTIONS = '{"memoryBytes":1048576,"timeMs":1000}';

interface SandboxError {
  kind: string;
  message: string;
}

interface SandboxStats {
  elapsedMs: number;
  ops: number;
  memoryLimitBytes: number;
  maxOps: number;
  timeLimitMs: number;
  outputBytes: number;
}

interface SandboxResult {
  ok: boolean;
  value: unknown;
  valueJson: string;
  error: SandboxError | null;
  stats: SandboxStats;
}

function parseResult(raw: string): SandboxResult {
  try {
    return JSON.parse(raw) as SandboxResult;
  } catch {
    return {
      ok: false,
      value: null,
      valueJson: "null",
      error: { kind: "internal", message: "Could not parse sandbox response" },
      stats: {
        elapsedMs: 0,
        ops: 0,
        memoryLimitBytes: 0,
        maxOps: 0,
        timeLimitMs: 0,
        outputBytes: 0,
      },
    };
  }
}

function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  testID: string;
  placeholder?: string;
  multiline?: boolean;
}): JSX.Element {
  return (
    <View class="gap-1">
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <BaseInput
        testID={props.testID}
        role="textbox"
        class={`rounded-(--radius) border border-input bg-background px-3 py-2 text-sm text-foreground transition-colors duration-150 ease-out placeholder:text-muted-foreground hover:border-ring focus:border-ring focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring active:opacity-95 motion-reduce:transition-none ${
          props.multiline === true ? "min-h-24" : "min-h-11"
        }`}
        accessibilityLabel={props.label}
        value={props.value}
        placeholder={props.placeholder ?? ""}
        multiline={props.multiline === true}
        submitBehavior={props.multiline === true ? "newline" : "blurAndSubmit"}
        onChange={(event) => props.onChange(event.value)}
      />
    </View>
  );
}

function ActionButton(props: {
  label: string;
  onPress: () => void;
  testID: string;
  tone?: "primary" | "secondary";
}): JSX.Element {
  const tone = props.tone ?? "primary";
  const buttonClass =
    tone === "secondary"
      ? "min-h-11 flex-row items-center justify-center gap-2 rounded-(--radius) border border-border bg-secondary px-3 py-2 text-sm font-medium text-secondary-foreground transition-all duration-150 ease-out hover:opacity-95 active:opacity-90 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:active:scale-100"
      : "min-h-11 flex-row items-center justify-center gap-2 rounded-(--radius) bg-primary px-3 py-2 text-sm font-medium text-primary-foreground transition-all duration-150 ease-out hover:opacity-95 active:opacity-90 active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none motion-reduce:active:scale-100";
  return (
    <BaseButton
      testID={props.testID}
      class={buttonClass}
      accessibilityLabel={props.label}
      onPress={() => props.onPress()}
    >
      <Text
        class={
          tone === "secondary"
            ? "text-sm font-medium text-secondary-foreground"
            : "text-sm font-medium text-primary-foreground"
        }
      >
        {props.label}
      </Text>
    </BaseButton>
  );
}

export function App(): JSX.Element {
  const code = signal(INITIAL_CODE);
  const inputJson = signal(INITIAL_INPUT);
  const optionsJson = signal(INITIAL_OPTIONS);
  const result = signal<SandboxResult | null>(null);

  const run = (codeValue: string, inputValue: string, optionsValue: string): void => {
    const raw = Sandbox.run(codeValue, inputValue, optionsValue);
    result.set(parseResult(raw));
  };

  const statusText = (): string => {
    const current = result();
    if (current === null) return "Ready";
    if (current.ok) return "ok";
    return `error · ${current.error?.kind ?? "internal"}`;
  };

  const valueText = (): string => {
    const current = result();
    if (current === null) return "valueJson: (none)";
    return `valueJson: ${current.valueJson}`;
  };

  const errorText = (): string => {
    const current = result();
    if (current === null || current.ok) return "no error";
    return `message: ${current.error?.message ?? ""}`;
  };

  const statsText = (): string => {
    const current = result();
    if (current === null) return "stats: (none)";
    const stats = current.stats;
    return `elapsedMs ${stats.elapsedMs} · ops ${stats.ops} · memoryLimitBytes ${stats.memoryLimitBytes} · maxOps ${stats.maxOps} · timeLimitMs ${stats.timeLimitMs} · outputBytes ${stats.outputBytes}`;
  };

  return (
    <View class="flex-1 bg-background">
      <Scroll class="flex-1">
        <View class="gap-3 p-4">
          <Text class="text-lg font-semibold text-foreground">
            QuickJS Sandbox Demo
          </Text>
          <Text class="text-sm text-muted-foreground">
            Opt-in Rust nshm · fresh QuickJS runtime per call · JSON channel only
          </Text>

          <Field
            label="Code"
            testID="code-input"
            value={code()}
            onChange={(value) => code.set(value)}
            placeholder="JavaScript expression or statements"
            multiline={true}
          />
          <Field
            label="Input JSON"
            testID="input-input"
            value={inputJson()}
            onChange={(value) => inputJson.set(value)}
            placeholder='{"city":"Seattle"}'
          />
          <Field
            label="Options JSON"
            testID="options-input"
            value={optionsJson()}
            onChange={(value) => optionsJson.set(value)}
            placeholder='{"timeMs":200}'
          />

          <View class="flex-row flex-wrap gap-2">
            <ActionButton
              label="Run"
              testID="run-button"
              onPress={() => run(code(), inputJson(), optionsJson())}
            />
            <ActionButton
              label="Run infinite loop preset"
              testID="loop-button"
              tone="secondary"
              onPress={() => {
                code.set(INFINITE_LOOP);
                optionsJson.set(INFINITE_LOOP_OPTIONS);
                run(INFINITE_LOOP, inputJson(), INFINITE_LOOP_OPTIONS);
              }}
            />
            <ActionButton
              label="Run memory preset"
              testID="memory-button"
              tone="secondary"
              onPress={() => {
                code.set(MEMORY_BOMB);
                optionsJson.set(MEMORY_BOMB_OPTIONS);
                run(MEMORY_BOMB, inputJson(), MEMORY_BOMB_OPTIONS);
              }}
            />
          </View>

          <View class="gap-2 rounded-(--radius) border border-border bg-card p-3">
            <Text testID="result-status" class="text-sm font-medium text-foreground">
              {statusText()}
            </Text>
            <Text testID="result-value" class="text-xs font-mono text-foreground">
              {valueText()}
            </Text>
            <Text testID="result-error" class="text-xs text-destructive">
              {errorText()}
            </Text>
            <Text testID="result-stats" class="text-xs text-muted-foreground">
              {statsText()}
            </Text>
          </View>
        </View>
      </Scroll>
    </View>
  );
}

mount(App);
