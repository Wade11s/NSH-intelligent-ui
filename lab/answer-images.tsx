import { mount, signal, View } from "nsh";
import { IntelligentAnswer, type Diagnostic } from "nsh-intelligent-ui";
import { DiagStrip } from "./answer-fixtures";

const source = `![Allowed loopback](http://127.0.0.1:8080/pic.png)

![Allowed localhost](http://localhost:3000/pic.png)

![Allowed exact](https://cdn.example.com/pic.png)

![Allowed wildcard](https://a.images.example.com/pic.png)

![Blocked https](https://evil.com/pic.png)

![Blocked userinfo](http://localhost@evil.com/pic.png)

![Blocked subdomain](http://127.0.0.1.evil.com/pic.png)

![Blocked localhost suffix](http://localhost.evil.com/pic.png)

![Blocked invalid port](http://localhost:abc/pic.png)

![Blocked port userinfo](http://127.0.0.1:pw@evil.com/pic.png)

![Blocked suffix](https://evilimages.example.com/pic.png)

![Blocked https userinfo](https://user@cdn.example.com/pic.png)
`;

export function App() {
  const codes = signal<string[]>([]);
  return (
    <View class="flex-1">
      <IntelligentAnswer
        source={source}
        allowedImageHosts={["cdn.example.com", "*.images.example.com"]}
        onDiagnostic={(diagnostic: Diagnostic) => {
          codes.update((list) =>
            list.includes(diagnostic.code) ? list : [...list, diagnostic.code],
          );
        }}
      />
      <DiagStrip codes={() => codes()} />
    </View>
  );
}

mount(App);
