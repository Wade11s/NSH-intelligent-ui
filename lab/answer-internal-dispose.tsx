import { mount, signal, Text, View } from "nsh";
import { IntelligentAnswer, type ToolFn } from "nsh-intelligent-ui";
import { ActionButtonImpl, actionButtonSpec } from "./answer-fixtures";

export function App() {
  const visible = signal(true);
  const started = signal(false);
  const aborted = signal(false);
  const tools: Record<string, ToolFn> = {
    slow: (_args, options) => {
      started.set(true);
      options.signal?.addEventListener("abort", () => aborted.set(true));
      return new Promise(() => {});
    },
  };
  return (
    <View class="flex-1 gap-2">
      <View accessibilityLabel="Hide" onPress={() => visible.set(false)}>
        <Text>Hide</Text>
      </View>
      <If when={visible()}>
        <IntelligentAnswer
          source={`<ActionButton label="Start" onPress={call('slow', {})} />`}
          components={{
            ActionButton: { spec: actionButtonSpec, impl: ActionButtonImpl },
          }}
          tools={tools}
        />
      </If>
      <Text>{`Started: ${started()}`}</Text>
      <Text>{`Aborted: ${aborted()}`}</Text>
    </View>
  );
}

mount(App);
