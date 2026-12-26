import { mount } from "nsh";
import { ChatScreen } from "./app/chat-screen";

export function App() {
  return <ChatScreen initialView="showcase" />;
}

mount(App);
