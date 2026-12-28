import { mount, View } from "nsh";
import { IntelligentAnswer } from "nsh-intelligent-ui";

const SOURCE =
  '<script src="https://evil.example/a.js"/>\n\n<div/>\n\n<Foo-Bar/>\n\nSee <https://example.com/page> and a < b';

export function App() {
  return (
    <View class="flex-1">
      <IntelligentAnswer source={SOURCE} />
    </View>
  );
}

mount(App);
