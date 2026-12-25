import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";
import {
  BoundControlImpl,
  boundControlSpec,
} from "./answer-fixtures";

const source = `{'Level: ' + (state.level ? state.level : 0)}

<BoundControl bind="level" initial={3} label="BoundControl" />
`;

export function App() {
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{
          BoundControl: { spec: boundControlSpec, impl: BoundControlImpl },
        }}
      />
    </View>
  );
}

mount(App);
