import { mount, View } from "nsh";
import { ChatScreen } from "./app/chat-screen";

export function App() {
  return (
    <View class="flex-1">
      <ChatScreen initialMode="direct" autoLoadModels={false} />
    </View>
  );
}

mount(App);
