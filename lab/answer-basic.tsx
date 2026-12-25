import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import {
  CardImpl,
  cardSpec,
  DiagStrip,
  LabelImpl,
  labelSpec,
} from "./answer-fixtures";

const source = `# Answer Title

Hello **Markdown** world.

<Label label="Host component" text="ready" count={2 + 3} />

<Card title="Card Title">

Inside card **bold**.

</Card>

\`\`\`chart
{"type":"bar","title":"Sales","data":[1,2,3]}
\`\`\`

\`\`\`chart
{not json}
\`\`\`

\`\`\`logic
function hidden() { return 1; }
SHOULD_NOT_RENDER
\`\`\`
`;

export function App() {
  const codes = signal<string[]>([]);
  const onDiagnostic = (diagnostic: Diagnostic) => {
    codes.update((list) =>
      list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
    );
  };
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          Label: { spec: labelSpec, impl: LabelImpl },
          Card: { spec: cardSpec, impl: CardImpl },
        }}
        onDiagnostic={onDiagnostic}
      />
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
