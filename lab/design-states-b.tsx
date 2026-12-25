import { cleanup, mount, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Loading, empty and error states

<Row columns={2} gap={12}>
<Chart type="line" title="Loading chart" data={state.missing} height={140} />
<Chart type="bar" title="Empty chart" data={[]} emptyText="No data yet" height={140} />
</Row>

<Chart type="line" title="Error chart" data={state.errObj} height={140} />

<Row columns={2} gap={12}>
<Diff before={state.missing} after={state.missing} />
<Diff before={state.missing} after={state.missing} data={state.errObj} />
</Row>
`;

export function App() {
  const store = createAnswerStore();
  cleanup(() => store.dispose());
  store.set("errObj", { error: "boom" });
  return (
    <View class="flex-1 gap-2 bg-background p-3">
      <IntelligentAnswer source={source} store={store} />
    </View>
  );
}

mount(App);
