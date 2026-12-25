import { mount, View } from "nsh";
import { canvasComponent, IntelligentAnswer } from "nsh-intelligent-ui";

const source = `\`\`\`logic
function drawDefault(w, h) {
  clear("background");
  rect(0, 0, 24, 24, { fill: "primary" });
  text(4, 14, "Default", { fill: "foreground" });
}
\`\`\`

<Canvas draw="drawDefault" label="Default canvas" height={120} />
`;

export function App() {
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        components={{ ...canvasComponent }}
      />
    </View>
  );
}

mount(App);
