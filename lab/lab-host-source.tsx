import { mount, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";

const tools = {
  "weather.sample": () => ({
    city: "Seattle",
    name: "Seattle",
    temperatureC: 99,
    value: 99,
    windKmh: 5,
    humidity: 11,
    weatherCode: 0,
    highC: 101,
    lowC: 90,
    unit: "C",
  }),
};

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen
        initialMode="direct"
        autoLoadModels={false}
        directTools={tools}
      />
    </View>
  );
}

mount(App);
