import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const source = "Literal: {2 + 3}";

export function App() {
  return (
    <View class="flex-1">
      <IntelligentAnswer source={source} allowInlineExpressions={false} />
    </View>
  );
}

mount(App);
