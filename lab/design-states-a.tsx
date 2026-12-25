import { cleanup, mount, View } from "nsh";
import { createAnswerStore, IntelligentAnswer } from "nsh-intelligent-ui";

const source = `# Loading and error metrics

<Row columns={2} gap={12}>
<Stat label="Loading metric" value={state.missing} />
<Stat label="Error metric" value={state.missing} data={state.errObj} />
</Row>

<Row columns={2} gap={12}>
<Progress label="Loading progress" value={state.missing} />
<Progress label="Error progress" value={state.missing} data={state.errObj} />
</Row>

<Row columns={2} gap={12}>
<Progress label="Unavailable progress" value="not-a-number" max={10} />
<Progress label="Complete progress" value={10} max={10} />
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
